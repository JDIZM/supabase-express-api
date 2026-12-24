import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  bearer,
  CORRECT_PASSWORD,
  createAccount,
  startApp,
  SUPABASE_DOWN,
} from '@/test-support/real-app.ts'

// Login and refresh allow 5 failures per 15 minutes, and admin routes 20. A 503 is not the caller's
// failure, or an outage would keep people locked out after Supabase recovers.
// This file has its own counters.

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

const login = (account: string, password: string) =>
  request(ctx.app)
    .post('/login')
    .send({ email: `${account}@example.com`, password })

const refresh = (refreshToken: string) => request(ctx.app).post('/refresh').send({ refreshToken })

it('given more 503 logins than the limit, when Supabase is back, then the person can log in', async () => {
  const account = await createAccount(ctx.db)
  const outage: number[] = []
  for (let i = 0; i < 6; i++) outage.push((await login(account, SUPABASE_DOWN)).status)

  const res = await login(account, CORRECT_PASSWORD)

  expect(outage).toEqual([503, 503, 503, 503, 503, 503])
  expect(res.status).toBe(200)
})

it('given more 503 refreshes than the limit, when Supabase is back, then the client can refresh', async () => {
  const account = await createAccount(ctx.db)
  const outage: number[] = []
  for (let i = 0; i < 6; i++) outage.push((await refresh(SUPABASE_DOWN)).status)

  const res = await refresh(`refresh:${account}`)

  expect(outage).toEqual([503, 503, 503, 503, 503, 503])
  expect(res.status).toBe(200)
})

it('given more 503 admin requests than the limit, when Supabase is back, then a super admin can use the admin routes', async () => {
  const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
  const list = (token: string) =>
    request(ctx.app).get('/admin/accounts').set('Authorization', bearer(token))
  const outage: number[] = []
  for (let i = 0; i < 21; i++) outage.push((await list(SUPABASE_DOWN)).status)

  const res = await list(superAdmin)

  expect(outage).toEqual(Array(21).fill(503))
  expect(res.status).toBe(200)
})
