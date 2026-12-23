import request from 'supertest'
import type { z } from 'zod'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { permissions, type Route } from '@/helpers/permissions.ts'
import { workspaceMemberships } from '@/schema.ts'
import {
  addMember,
  bearer,
  createAccount,
  createWorkspace,
  startApp,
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

// Served by the app but not part of the API contract.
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
      if (need?.signIn) needed.push('401', '403')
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

  beforeAll(async () => {
    owner = await createAccount(ctx.db)
    superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    workspaceId = await createWorkspace(ctx.db, owner)
    memberMembershipId = await addMember(ctx.db, workspaceId, await createAccount(ctx.db), 'user')
    // A membership with no profile row, which GET /workspaces/{id} reports as a null profile.
    await ctx.db
      .insert(workspaceMemberships)
      .values({ workspaceId, accountId: await createAccount(ctx.db), role: 'user' })
    deletableWorkspaceId = await createWorkspace(ctx.db, owner)
  })

  const get = (path: string, as: () => string) =>
    request(ctx.app).get(path).set('Authorization', bearer(as()))

  // Each case sends one request and names the route in the spec that documents it.
  // Order matters: the audit log has a row only once an account has been created.
  const cases: [route: string, status: number, send: () => PromiseLike<request.Response>][] = [
    ['GET /me', 200, () => get('/me', () => owner)],
    ['GET /workspaces', 200, () => get('/workspaces', () => owner)],
    [
      'POST /workspaces',
      200,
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
    ['GET /workspaces/{id}', 200, () => get(`/workspaces/${workspaceId}`, () => owner)],
    [
      'GET /workspaces/{id}/members',
      200,
      () => get(`/workspaces/${workspaceId}/members`, () => owner),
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
      // A key the schema does not name is dropped by parse, so the comparison catches it.
      expect(schema.parse(res.body)).toEqual(res.body)
    }
  )
})
