import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { CORRECT_PASSWORD, createAccount, startApp } from '@/test-support/real-app.ts'

// Each login and refresh is a Supabase call from the server's own address, so successful ones are
// limited too, on one counter for both routes. This file has its own app, so the counter starts at 0.

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

it('given 60 successful logins and refreshes from one address, when the 61st arrives, then it is refused', async () => {
  const account = await createAccount(ctx.db)
  const statuses: number[] = []
  for (let i = 0; i < 30; i++) {
    const login = await request(ctx.app)
      .post('/login')
      .send({ email: `${account}@example.com`, password: CORRECT_PASSWORD })
    const refresh = await request(ctx.app)
      .post('/refresh')
      .send({ refreshToken: `refresh:${account}` })
    statuses.push(login.status, refresh.status)
  }

  const res = await request(ctx.app)
    .post('/refresh')
    .send({ refreshToken: `refresh:${account}` })

  expect(statuses.every((status) => status === 200)).toBe(true)
  expect(res.status).toBe(429)
})
