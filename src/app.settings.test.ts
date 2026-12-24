import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { startApp } from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  // So each test can send from its own client address and have its own quota.
  vi.stubEnv('TRUST_PROXY', '1')
  ctx = await startApp({
    CORS_ORIGINS: 'https://app.example.com',
    RATE_LIMIT_MAX: '2',
    RATE_LIMIT_WINDOW_MINUTES: '1',
  })
})

afterAll(async () => {
  await ctx?.stop()
  vi.unstubAllEnvs()
})

const get = (path: string, client: string) =>
  request(ctx.app).get(path).set('X-Forwarded-For', client)

describe('CORS_ORIGINS', () => {
  it('given an origin on the list, when it calls, then the reply allows that origin', async () => {
    const res = await get('/health', '203.0.113.1').set('Origin', 'https://app.example.com')

    expect(res.headers['access-control-allow-origin']).toBe('https://app.example.com')
  })

  // The default origin is refused too: a set list replaces the defaults.
  it.each(['http://localhost:3000', 'https://app.example.com.evil.example'])(
    'given the origin %s is not on the list, when it calls, then 403 in the error envelope',
    async (origin) => {
      const res = await get('/health', '203.0.113.2').set('Origin', origin)

      expect(res.status).toBe(403)
      expect(res.body).toMatchObject({ code: 403, message: 'Origin not allowed' })
      expect(res.headers['access-control-allow-origin']).toBeUndefined()
    }
  )
})

// A browser shows a reply without the CORS header as a network error, not as this 4xx.
describe('a body the parser refuses', () => {
  it.each([
    { fault: 'is not JSON', body: '{"email":', status: 400, client: '203.0.113.9' },
    {
      fault: 'is too large',
      body: JSON.stringify({ email: 'a'.repeat(200_000) }),
      status: 413,
      client: '203.0.113.10',
    },
  ])(
    'given a body that $fault from an allowed origin, when it is sent, then $status with the CORS header',
    async ({ body, status, client }) => {
      const res = await request(ctx.app)
        .post('/login')
        .set('X-Forwarded-For', client)
        .set('Origin', 'https://app.example.com')
        .set('Content-Type', 'application/json')
        .send(body)

      expect(res.status).toBe(status)
      expect(res.headers['access-control-allow-origin']).toBe('https://app.example.com')
    }
  )
})

describe('the standard rate limit', () => {
  it('given RATE_LIMIT_MAX=2, when a client sends a third request, then 429', async () => {
    await get('/me', '203.0.113.3')
    await get('/me', '203.0.113.3')

    const res = await get('/me', '203.0.113.3')

    expect(res.status).toBe(429)
  })

  it('given RATE_LIMIT_WINDOW_MINUTES=1, when a client calls, then the quota resets within a minute', async () => {
    const res = await get('/me', '203.0.113.4')

    expect(Number(res.headers['x-ratelimit-reset'])).toBeLessThanOrEqual(Date.now() / 1000 + 61)
  })

  it('given more health checks than the limit, when they arrive, then each answers 200', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 3; i++) statuses.push((await get('/health', '203.0.113.5')).status)

    expect(statuses).toEqual([200, 200, 200])
  })

  it('given more health checks than the limit, when the client calls another route, then its quota is untouched', async () => {
    for (let i = 0; i < 3; i++) await get('/health', '203.0.113.6')

    const res = await get('/me', '203.0.113.6')

    expect(res.status).toBe(401)
    expect(res.headers['x-ratelimit-remaining']).toBe('1')
  })
})

describe('an unknown route', () => {
  it.each(['get', 'post'] as const)(
    'given no route serves the path, when it gets a %s request, then 404 in the error envelope',
    async (method) => {
      const res = await request(ctx.app)
        [method]('/no-such-route')
        .set('X-Forwarded-For', `203.0.113.${method === 'get' ? 7 : 8}`)

      expect(res.status).toBe(404)
      expect(res.headers['content-type']).toMatch(/json/)
      expect(res.body).toMatchObject({ code: 404, message: 'Route not found' })
    }
  )
})
