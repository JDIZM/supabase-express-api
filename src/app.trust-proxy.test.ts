import request from 'supertest'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { startApp } from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  vi.stubEnv('TRUST_PROXY', '1')
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
  vi.unstubAllEnvs()
})

// Behind one load balancer every request comes from the balancer's address. With TRUST_PROXY=1
// the rate limiter keys on the client address that the balancer puts in X-Forwarded-For.
it('given TRUST_PROXY=1, when six logins arrive from six client addresses, then none is rate limited', async () => {
  const statuses: number[] = []
  for (let i = 1; i <= 6; i++) {
    const res = await request(ctx.app)
      .post('/login')
      .set('X-Forwarded-For', `203.0.113.${i}`)
      .send({ email: 'nobody@example.com', password: 'password123!' })
    statuses.push(res.status)
  }

  expect(statuses).not.toContain(429)
})
