import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { accounts, auditLogs } from '@/schema.ts'
import { bearer, createAccount, createWorkspace, startApp } from '@/test-support/real-app.ts'

// Sentry is the outside service here: the tests read what the app sends to it.
const captureException = vi.hoisted(() => vi.fn())
vi.mock('@sentry/node', () => ({ captureException, init: vi.fn(), expressIntegration: vi.fn() }))

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

beforeEach(() => {
  captureException.mockClear()
})

// A missing table makes every query on it fail the way a real database fault does, with the
// failed SQL and its parameters in the error text.
async function withTableMissing<T>(table: string, act: () => Promise<T>): Promise<T> {
  await ctx.db.execute(sql.raw(`alter table ${table} rename to ${table}_hidden`))
  try {
    return await act()
  } finally {
    await ctx.db.execute(sql.raw(`alter table ${table}_hidden rename to ${table}`))
  }
}

describe('error replies', () => {
  it('given a query fails inside a handler, when the request ends, then 500 with a generic message and no query text', async () => {
    const account = await createAccount(ctx.db, { email: `${randomUUID()}@private.example` })

    const res = await withTableMissing('workspaces', () =>
      request(ctx.app).get('/me').set('Authorization', bearer(account))
    )

    expect(res.status).toBe(500)
    expect(res.body.message).toBe('Internal server error')
    expect(res.text).not.toMatch(/Failed query|select|workspaces|private\.example/)
  })

  it('given a query fails inside a handler, when the request ends, then Sentry receives the full error', async () => {
    const account = await createAccount(ctx.db)

    await withTableMissing('workspaces', () =>
      request(ctx.app).get('/me').set('Authorization', bearer(account))
    )

    expect(captureException).toHaveBeenCalledTimes(1)
    expect(String(captureException.mock.calls[0]?.[0])).toContain('Failed query')
  })

  // Each of these changes an account and writes its audit entry in one transaction.
  const auditedChanges = [
    {
      name: 'creating an account',
      send: (superAdmin: string, target: string) =>
        request(ctx.app)
          .post('/admin/accounts')
          .set('Authorization', bearer(superAdmin))
          .send({ email: `${target}@example.com`, fullName: 'New' }),
      changed: async (target: string) =>
        (
          await ctx.db
            .select()
            .from(accounts)
            .where(eq(accounts.email, `${target}@example.com`))
        ).length > 0,
    },
    {
      name: 'promoting an account',
      send: (superAdmin: string, target: string) =>
        request(ctx.app)
          .put(`/admin/accounts/${target}/role`)
          .set('Authorization', bearer(superAdmin))
          .send({ isSuperAdmin: true }),
      changed: async (target: string) =>
        (await ctx.db.select().from(accounts).where(eq(accounts.uuid, target)))[0]?.isSuperAdmin,
    },
    {
      name: 'suspending an account',
      send: (superAdmin: string, target: string) =>
        request(ctx.app)
          .put(`/admin/accounts/${target}/status`)
          .set('Authorization', bearer(superAdmin))
          .send({ status: 'suspended' }),
      changed: async (target: string) =>
        (await ctx.db.select().from(accounts).where(eq(accounts.uuid, target)))[0]?.status !==
        'active',
    },
  ]

  it.each(auditedChanges)(
    'given the audit insert fails, when a super admin is $name, then 500 with a generic message and the change is rolled back',
    async ({ send, changed }) => {
      const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
      const target = await createAccount(ctx.db)

      const res = await withTableMissing('audit_logs', () => send(superAdmin, target))

      expect(res.status).toBe(500)
      expect(res.body.message).toBe('Internal server error')
      expect(res.text).not.toMatch(/Failed query|audit_logs/)
      expect(await changed(target)).toBeFalsy()
    }
  )

  // checkAccountStatus runs before every handler: a fault in its query must be reported once.
  it('given the accounts query fails in the account status check, when the request ends, then 500 with a generic message and one Sentry report', async () => {
    const account = await createAccount(ctx.db)

    // /workspaces, not /me: its handler never reads accounts, so only the check can fail here.
    const res = await withTableMissing('accounts', () =>
      request(ctx.app).get('/workspaces').set('Authorization', bearer(account))
    )

    expect(res.status).toBe(500)
    expect(res.body.message).toBe('Internal server error')
    expect(res.text).not.toMatch(/Failed query|select|accounts/)
    expect(captureException).toHaveBeenCalledTimes(1)
  })

  // Postgres refuses a NUL byte in text (code 22021). The caller sent it, so it is their mistake.
  it.each([
    {
      part: 'a body',
      send: (superAdmin: string) =>
        request(ctx.app)
          .post('/workspaces')
          .set('Authorization', bearer(superAdmin))
          .send({ name: 'a', description: 'a\u0000b' }),
    },
    {
      part: 'a query',
      send: (superAdmin: string) =>
        request(ctx.app)
          .get('/admin/audit-logs?action=%00')
          .set('Authorization', bearer(superAdmin)),
    },
  ])(
    'given a NUL character in $part, when it reaches the database, then 400 with a fixed message and no Sentry report',
    async ({ send }) => {
      const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })

      const res = await send(superAdmin)

      expect([res.status, res.body.message]).toEqual([400, 'Invalid request'])
      expect(captureException).not.toHaveBeenCalled()
    }
  )

  // A database fault is not a denial: it must be reported, not hidden behind a 403.
  it('given the membership query fails, when a member reads the workspace, then 500 with no query text', async () => {
    const admin = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, admin)

    const res = await withTableMissing('workspace_memberships', () =>
      request(ctx.app).get(`/workspaces/${workspaceId}`).set('Authorization', bearer(admin))
    )

    expect(res.status).toBe(500)
    expect(res.text).not.toMatch(/Failed query|select|workspace_memberships/)
  })

  it('given a member of A, when reading workspace B, then the 403 goes nowhere near Sentry', async () => {
    const adminA = await createAccount(ctx.db)
    await createWorkspace(ctx.db, adminA)
    const workspaceB = await createWorkspace(ctx.db, await createAccount(ctx.db))

    const res = await request(ctx.app)
      .get(`/workspaces/${workspaceB}`)
      .set('Authorization', bearer(adminA))

    expect(res.status).toBe(403)
    expect(captureException).not.toHaveBeenCalled()
  })

  // Client mistakes that the body parsers and CORS reject before any handler runs.
  const clientMistakes = [
    {
      name: 'a malformed JSON body',
      status: 400,
      send: () =>
        request(ctx.app).post('/signup').set('Content-Type', 'application/json').send('{"email": '),
    },
    {
      name: 'a body over the size limit',
      status: 413,
      send: () =>
        request(ctx.app)
          .post('/signup')
          .set('Content-Type', 'application/json')
          .send(JSON.stringify({ email: 'x'.repeat(200_000) })),
    },
    {
      name: 'an unknown Content-Encoding',
      status: 415,
      send: () =>
        request(ctx.app)
          .post('/signup')
          .set('Content-Type', 'application/json')
          .set('Content-Encoding', 'made-up')
          .send('{}'),
    },
    {
      name: 'too many form fields',
      status: 413,
      send: () =>
        request(ctx.app)
          .post('/signup')
          .type('form')
          .send(Array.from({ length: 1001 }, (_, i) => `f${i}=1`).join('&')),
    },
    {
      name: 'a path that cannot be decoded',
      status: 400,
      send: () => request(ctx.app).get('/workspaces/%E0%A4%A'),
    },
    {
      name: 'a refused CORS origin',
      status: 403,
      send: () => request(ctx.app).get('/health').set('Origin', 'https://evil.example'),
    },
  ]

  it.each(clientMistakes)(
    'given $name, when it arrives, then $status with a fixed message',
    async ({ send, status }) => {
      const res = await send()

      expect(res.status).toBe(status)
      expect(res.body.message).toMatch(/^(Invalid request|Origin not allowed)$/)
    }
  )

  it.each(clientMistakes)(
    'given $name, when it is rejected, then nothing goes to Sentry',
    async ({ send }) => {
      await send()

      expect(captureException).not.toHaveBeenCalled()
    }
  )
})

describe('app wiring', () => {
  it('given an allowed origin, when the browser sends a pre-flight request, then CORS answers it', async () => {
    const res = await request(ctx.app)
      .options('/me')
      .set('Origin', 'http://localhost:3000')
      .set('Access-Control-Request-Method', 'GET')

    expect(res.status).toBe(204)
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000')
  })

  // express-rate-limit warns about an unexpected X-Forwarded-For only when the setting is exactly
  // false; 0 would hide a forgotten TRUST_PROXY behind a load balancer.
  it('given TRUST_PROXY is not set, when the app starts, then trust proxy is false so the rate limiter can warn', () => {
    expect(ctx.app.get('trust proxy')).toBe(false)
  })

  it('given TRUST_PROXY is not set, when a client sends X-Real-IP, then the audit log stores the connection address instead', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const target = await createAccount(ctx.db)

    await request(ctx.app)
      .put(`/admin/accounts/${target}/role`)
      .set('Authorization', bearer(superAdmin))
      .set('X-Real-IP', '198.51.100.7')
      .send({ isSuperAdmin: true })

    const rows = await ctx.db
      .select({ ipAddress: auditLogs.ipAddress })
      .from(auditLogs)
      .where(eq(auditLogs.targetId, target))
    expect(rows.map((r) => r.ipAddress)).toEqual([expect.stringMatching(/127\.0\.0\.1$/)])
  })

  // Without TRUST_PROXY a client cannot pick its own rate-limit key by sending X-Forwarded-For.
  // Only failed logins count, so these use a wrong password.
  it('given TRUST_PROXY is not set, when six failed logins arrive with different X-Forwarded-For addresses, then the sixth is rate limited', async () => {
    const statuses: number[] = []
    for (let i = 1; i <= 6; i++) {
      const res = await request(ctx.app)
        .post('/login')
        .set('X-Forwarded-For', `203.0.113.${i}`)
        .send({ email: 'nobody@example.com', password: 'password123!' })
      statuses.push(res.status)
    }

    expect(statuses.at(-1)).toBe(429)
  })
})
