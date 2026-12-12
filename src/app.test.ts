import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bearer, createAccount, createWorkspace, startApp } from '@/test-support/real-app.ts'

// Sentry is the outside service here: the tests read what the app sends to it.
const captureException = vi.hoisted(() => vi.fn())
vi.mock('@sentry/node', () => ({ captureException, init: vi.fn() }))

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

  it('given the membership query fails, when a member reads the workspace, then 403 with no query text', async () => {
    const admin = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, admin)

    const res = await withTableMissing('workspace_memberships', () =>
      request(ctx.app).get(`/workspaces/${workspaceId}`).set('Authorization', bearer(admin))
    )

    expect(res.status).toBe(403)
    expect(res.text).not.toMatch(/Failed query|select|workspace_memberships/)
  })

  it('given a malformed JSON body, when it is posted, then 400 instead of 500', async () => {
    const res = await request(ctx.app)
      .post('/signup')
      .set('Content-Type', 'application/json')
      .send('{"email": ')

    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Malformed request body')
  })

  it('given a malformed JSON body, when it is rejected with 400, then nothing goes to Sentry', async () => {
    await request(ctx.app)
      .post('/signup')
      .set('Content-Type', 'application/json')
      .send('{"email": ')

    expect(captureException).not.toHaveBeenCalled()
  })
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

  // Without TRUST_PROXY a client cannot pick its own rate-limit key by sending X-Forwarded-For.
  it('given TRUST_PROXY is not set, when six logins arrive with different X-Forwarded-For addresses, then the sixth is rate limited', async () => {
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
