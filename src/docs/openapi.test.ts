import { randomUUID } from 'node:crypto'
import request from 'supertest'
import type { z } from 'zod'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { permissions, type Route } from '@/helpers/permissions.ts'
import { workspaceMemberships } from '@/schema.ts'
import {
  addMember,
  bearer,
  CORRECT_PASSWORD,
  createAccount,
  createPendingInvitation,
  createWorkspace,
  createWorkspaceWithAdminsAndMember,
  startApp,
  SUPABASE_DOWN,
  supabaseStub,
} from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>
let openapi: typeof import('@/docs/openapi.ts')

beforeAll(async () => {
  ctx = await startApp()
  // After startApp: openapi.ts loads src/config.ts, which must see the test database settings.
  openapi = await import('@/docs/openapi.ts')
})

afterAll(async () => {
  await ctx?.stop()
})

// Served by the app but not part of the API contract: the only routes the spec leaves out, and the
// only ones that need no reply case below.
const NOT_DOCUMENTED = ['GET /docs', 'GET /openapi.json']

type Layer = { route?: { path: string; stack: { method?: string; handle?: unknown }[] } }

// The mark validateRequest puts on its middleware (see markAsValidator in src/helpers/permissions.ts).
const VALIDATOR_MARKER = Symbol.for('supabase-express-api:validateRequestMiddleware')

/** What the app itself says about each route: does it need a sign-in, can it answer 400. */
function needsOnApp(): Map<string, { signIn: boolean; badRequest: boolean }> {
  const { stack } = (ctx.app as unknown as { router: { stack: Layer[] } }).router
  const needs = new Map<string, { signIn: boolean; badRequest: boolean }>()

  for (const { route } of stack) {
    if (!route) continue
    for (const method of new Set(route.stack.map((layer) => layer.method?.toUpperCase()))) {
      if (!method) continue
      const validated = route.stack.some(
        (layer) =>
          typeof layer.handle === 'function' &&
          (layer.handle as unknown as Record<symbol, unknown>)[VALIDATOR_MARKER]
      )
      needs.set(`${method} ${route.path.replace(/:(\w+)/g, '{$1}')}`, {
        signIn: permissions.get(route.path as Route)?.authenticated === true,
        // The path id is checked against the x-workspace-id header on every workspace route.
        badRequest: validated || route.path.startsWith('/workspaces/:id'),
      })
    }
  }

  return needs
}

/** "METHOD /path/{id}" for every route on the app, read from the router as permissions.ts does. */
function routesOnApp(): string[] {
  const { stack } = (ctx.app as unknown as { router: { stack: Layer[] } }).router

  return stack
    .flatMap(({ route }) =>
      route
        ? [...new Set(route.stack.map((layer) => layer.method?.toUpperCase()))].map(
            (method) => `${method} ${route.path.replace(/:(\w+)/g, '{$1}')}`
          )
        : []
    )
    .filter((route) => !NOT_DOCUMENTED.includes(route))
    .sort()
}

type Operation = {
  security?: unknown
  requestBody?: unknown
  parameters?: unknown[]
  responses: Record<string, unknown>
}

function operationsInSpec(): [string, Operation][] {
  const paths = openapi.generateOpenAPIDocument().paths as Record<string, Record<string, Operation>>

  return Object.entries(paths)
    .flatMap(([path, item]) =>
      Object.entries(item).map(([method, op]): [string, Operation] => [
        `${method.toUpperCase()} ${path}`,
        op,
      ])
    )
    .sort(([a], [b]) => a.localeCompare(b))
}

describe('the OpenAPI document lists the routes the app serves', () => {
  it('given every route on the app, when read against the spec, then none is missing from it', () => {
    const documented = operationsInSpec().map(([route]) => route)

    expect(routesOnApp().filter((route) => !documented.includes(route))).toEqual([])
  })

  it('given every path in the spec, when read against the app, then none is a route nothing serves', () => {
    const served = routesOnApp()

    expect(
      operationsInSpec()
        .map(([route]) => route)
        .filter((route) => !served.includes(route))
    ).toEqual([])
  })

  it('given each route, when read in the spec, then it lists the errors its middleware can send', () => {
    const needs = needsOnApp()
    const missing = operationsInSpec().flatMap(([route, op]) => {
      // What a route needs comes from the app, not the spec, so a route left out of the spec's
      // security, parameters or body cannot excuse itself. Every route but the health check has the
      // rate limit.
      const need = needs.get(route)
      const needed = route === 'GET /health' ? [] : ['429']
      if (need?.signIn) needed.push('401', '403', '503')
      if (need?.badRequest) needed.push('400')

      return [
        ...(need?.signIn && !op.security ? [`${route} security`] : []),
        ...needed.filter((code) => !(code in op.responses)).map((code) => `${route} ${code}`),
      ]
    })

    expect(missing).toEqual([])
  })
})

describe('a reply matches the schema the spec registers for it', () => {
  let owner: string
  let superAdmin: string
  let workspaceId: string
  let memberMembershipId: string
  let deletableWorkspaceId: string
  let noProfileMember: string
  let transfer: Awaited<ReturnType<typeof createWorkspaceWithAdminsAndMember>>
  let otherAccount: string
  let invitee: string
  let acceptToken: string
  let memberToken: string
  let cancelId: string

  const inviteeEmail = 'invitee@example.com'

  beforeAll(async () => {
    owner = await createAccount(ctx.db)
    superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    workspaceId = await createWorkspace(ctx.db, owner)
    memberMembershipId = await addMember(ctx.db, workspaceId, await createAccount(ctx.db), 'user')
    // A membership with no profile row, which GET /workspaces/{id} reports as a null profile.
    noProfileMember = await createAccount(ctx.db)
    await ctx.db
      .insert(workspaceMemberships)
      .values({ workspaceId, accountId: noProfileMember, role: 'user' })
    deletableWorkspaceId = await createWorkspace(ctx.db, owner)
    transfer = await createWorkspaceWithAdminsAndMember(ctx.db)
    otherAccount = await createAccount(ctx.db)
    invitee = await createAccount(ctx.db, { email: inviteeEmail })
    const invite = (email: string) =>
      createPendingInvitation(ctx.db, { workspaceId, email, createdBy: owner })
    acceptToken = (await invite(inviteeEmail)).token
    memberToken = (await invite('member@example.com')).token
    cancelId = (await invite('cancelled@example.com')).id
  })

  const get = (path: string, as: () => string) =>
    request(ctx.app).get(path).set('Authorization', bearer(as()))

  const login = (password: string) =>
    request(ctx.app)
      .post('/login')
      .send({ email: `${owner}@example.com`, password })

  const refresh = (refreshToken: string) => request(ctx.app).post('/refresh').send({ refreshToken })

  const signUp = (email: string) =>
    request(ctx.app)
      .post('/signup')
      .send({ email, password: CORRECT_PASSWORD, fullName: 'Signed Up' })

  // A new Supabase user with no session, as with email confirmation on.
  const supabaseCreatesUser = () =>
    supabaseStub.signUp.mockResolvedValueOnce({
      data: { user: { id: randomUUID(), identities: [{}] }, session: null },
      error: null,
    })

  const accept = (token: string, accountId: string, email: string) =>
    request(ctx.app)
      .post('/invitations/accept')
      .set('Authorization', bearer(accountId, email))
      .send({ token })

  // Each case sends one request and names the route in the spec that documents it.
  // Cases run in order and some rely on an earlier one: a repeat request is what gets the 400 and
  // 409 replies, and the audit log has a row only once an account has been created.
  // GET and DELETE /workspaces/{id} have no 404 case: authorization answers 403 for a workspace
  // that is gone, so only a race can reach it.
  const cases: [route: string, status: number, send: () => PromiseLike<request.Response>][] = [
    ['GET /health', 200, () => request(ctx.app).get('/health')],
    ['POST /login', 200, () => login(CORRECT_PASSWORD)],
    ['POST /login', 401, () => login('wrong-password')],
    ['POST /login', 503, () => login(SUPABASE_DOWN)],
    ['POST /refresh', 200, () => refresh(`refresh:${owner}`)],
    ['POST /refresh', 401, () => refresh('unknown-token')],
    ['POST /refresh', 503, () => refresh(SUPABASE_DOWN)],
    [
      'POST /signup',
      200,
      () => {
        supabaseCreatesUser()
        return signUp('signup@example.com')
      },
    ],
    // The stub's default reply is a Supabase error.
    ['POST /signup', 401, () => signUp('refused@example.com')],
    [
      'POST /signup',
      500,
      () => {
        // A user id that is not a uuid, so the insert fails.
        supabaseStub.signUp.mockResolvedValueOnce({
          data: { user: { id: 'not-a-uuid', identities: [{}] }, session: null },
          error: null,
        })
        return signUp('broken@example.com')
      },
    ],
    ['GET /me', 200, () => get('/me', () => owner)],
    ['GET /workspaces', 200, () => get('/workspaces', () => owner)],
    [
      'POST /workspaces',
      201,
      () =>
        request(ctx.app)
          .post('/workspaces')
          .set('Authorization', bearer(owner))
          .send({ name: 'Created', description: 'A new workspace', profileName: 'Me' }),
    ],
    [
      'PATCH /workspaces/{id}/profile',
      200,
      () =>
        request(ctx.app)
          .patch(`/workspaces/${workspaceId}/profile`)
          .set('Authorization', bearer(owner))
          .send({ name: 'Renamed' }),
    ],
    [
      'PATCH /workspaces/{id}/profile',
      404,
      () =>
        request(ctx.app)
          .patch(`/workspaces/${workspaceId}/profile`)
          .set('Authorization', bearer(noProfileMember))
          .send({ name: 'Renamed' }),
    ],
    ['GET /workspaces/{id}', 200, () => get(`/workspaces/${workspaceId}`, () => owner)],
    [
      'PUT /workspaces/{id}/owner',
      200,
      () =>
        request(ctx.app)
          .put(`/workspaces/${transfer.workspaceId}/owner`)
          .set('Authorization', bearer(transfer.owner))
          .send({ accountId: transfer.otherAdmin }),
    ],
    [
      'GET /workspaces/{id}/members',
      200,
      () => get(`/workspaces/${workspaceId}/members`, () => owner),
    ],
    [
      'POST /workspaces/{id}/members',
      201,
      () =>
        request(ctx.app)
          .post(`/workspaces/${workspaceId}/members`)
          .set('Authorization', bearer(owner))
          .send({ email: 'new-person@example.com', role: 'user' }),
    ],
    [
      'POST /workspaces/{id}/members',
      409,
      () =>
        request(ctx.app)
          .post(`/workspaces/${workspaceId}/members`)
          .set('Authorization', bearer(owner))
          // Setup left a pending invitation for this email.
          .send({ email: 'member@example.com', role: 'user' }),
    ],
    [
      'GET /workspaces/{id}/invitations',
      200,
      async () => {
        const res = await get(`/workspaces/${workspaceId}/invitations`, () => owner)
        // An empty list parses with any item schema, so the case would prove nothing.
        expect(res.body.data.invitations.length).toBeGreaterThan(0)
        return res
      },
    ],
    [
      'DELETE /workspaces/{id}/invitations/{invitationId}',
      200,
      () =>
        request(ctx.app)
          .delete(`/workspaces/${workspaceId}/invitations/${cancelId}`)
          .set('Authorization', bearer(owner)),
    ],
    [
      'DELETE /workspaces/{id}/invitations/{invitationId}',
      404,
      () =>
        request(ctx.app)
          .delete(`/workspaces/${workspaceId}/invitations/${randomUUID()}`)
          .set('Authorization', bearer(owner)),
    ],
    ['POST /invitations/accept', 403, () => accept(acceptToken, otherAccount, 'other@example.com')],
    ['POST /invitations/accept', 404, () => accept('unknown-token', invitee, inviteeEmail)],
    ['POST /invitations/accept', 200, () => accept(acceptToken, invitee, inviteeEmail)],
    ['POST /invitations/accept', 400, () => accept(acceptToken, invitee, inviteeEmail)],
    // The signed-in account is already a member; its token carries the invited email.
    ['POST /invitations/accept', 409, () => accept(memberToken, owner, 'member@example.com')],
    [
      'PUT /workspaces/{id}/members/{memberId}/role',
      200,
      () =>
        request(ctx.app)
          .put(`/workspaces/${workspaceId}/members/${memberMembershipId}/role`)
          .set('Authorization', bearer(owner))
          .send({ role: 'admin' }),
    ],
    [
      'PUT /workspaces/{id}/members/{memberId}/role',
      404,
      () =>
        request(ctx.app)
          .put(`/workspaces/${workspaceId}/members/${randomUUID()}/role`)
          .set('Authorization', bearer(owner))
          .send({ role: 'admin' }),
    ],
    [
      'DELETE /workspaces/{id}/members/{memberId}',
      200,
      () =>
        request(ctx.app)
          .delete(`/workspaces/${workspaceId}/members/${memberMembershipId}`)
          .set('Authorization', bearer(owner)),
    ],
    [
      'DELETE /workspaces/{id}/members/{memberId}',
      404,
      () =>
        request(ctx.app)
          .delete(`/workspaces/${workspaceId}/members/${randomUUID()}`)
          .set('Authorization', bearer(owner)),
    ],
    [
      'DELETE /workspaces/{id}',
      200,
      () =>
        request(ctx.app)
          .delete(`/workspaces/${deletableWorkspaceId}`)
          .set('Authorization', bearer(owner)),
    ],
    [
      'POST /admin/accounts',
      201,
      () =>
        request(ctx.app)
          .post('/admin/accounts')
          .set('Authorization', bearer(superAdmin))
          .send({ email: 'created@example.com', fullName: 'Created', isSuperAdmin: false }),
    ],
    [
      'POST /admin/accounts',
      409,
      () =>
        request(ctx.app)
          .post('/admin/accounts')
          .set('Authorization', bearer(superAdmin))
          // Setup made an account with this email.
          .send({ email: inviteeEmail, fullName: 'Created' }),
    ],
    [
      'PUT /admin/accounts/{id}/role',
      200,
      () =>
        request(ctx.app)
          .put(`/admin/accounts/${otherAccount}/role`)
          .set('Authorization', bearer(superAdmin))
          .send({ isSuperAdmin: true }),
    ],
    [
      'PUT /admin/accounts/{id}/role',
      404,
      () =>
        request(ctx.app)
          .put(`/admin/accounts/${randomUUID()}/role`)
          .set('Authorization', bearer(superAdmin))
          .send({ isSuperAdmin: true }),
    ],
    [
      'PUT /admin/accounts/{id}/status',
      200,
      () =>
        request(ctx.app)
          .put(`/admin/accounts/${otherAccount}/status`)
          .set('Authorization', bearer(superAdmin))
          .send({ status: 'suspended' }),
    ],
    [
      'PUT /admin/accounts/{id}/status',
      404,
      () =>
        request(ctx.app)
          .put(`/admin/accounts/${randomUUID()}/status`)
          .set('Authorization', bearer(superAdmin))
          .send({ status: 'suspended' }),
    ],
    ['GET /admin/accounts', 200, () => get('/admin/accounts', () => superAdmin)],
    ['GET /admin/workspaces', 200, () => get('/admin/workspaces', () => superAdmin)],
    ['GET /admin/memberships', 200, () => get('/admin/memberships', () => superAdmin)],
    ['GET /admin/audit-logs/stats', 200, () => get('/admin/audit-logs/stats', () => superAdmin)],
    [
      'GET /admin/audit-logs',
      200,
      async () => {
        const res = await get('/admin/audit-logs?entityType=account', () => superAdmin)
        // An empty list parses with any item schema, so the case would prove nothing.
        expect(res.body.data.auditLogs.length).toBeGreaterThan(0)
        return res
      },
    ],
  ]

  it('given every route on the app, when read against the cases, then each has a success case', () => {
    const covered = cases.filter(([, status]) => status < 300).map(([route]) => route)

    expect([...new Set(covered)].sort()).toEqual(routesOnApp())
  })

  it.each(cases)(
    'given %s, when it answers %i, then the body parses with the spec schema and nothing is left over',
    async (route, status, send) => {
      const [method, path] = route.split(' ')
      const definition = openapi.registry.definitions.find(
        (def) =>
          def.type === 'route' &&
          def.route.method === method!.toLowerCase() &&
          def.route.path === path
      )
      const content = definition?.type === 'route' ? definition.route.responses[status] : undefined
      const schema = (content as { content: Record<string, { schema: z.ZodType }> }).content[
        'application/json'
      ]!.schema

      const res = await send()

      expect(res.status).toBe(status)
      // The catch-all 404 for an unknown path would also pass, so a stale URL must not.
      expect(res.body.message).not.toBe('Route not found')
      // A key the schema does not name is dropped by parse, so the comparison catches it.
      expect(schema.parse(res.body)).toEqual(res.body)
    }
  )
})
