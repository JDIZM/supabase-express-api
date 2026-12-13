import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { AccountStatus, accounts } from '@/schema.ts'
import {
  CORRECT_PASSWORD,
  SUPABASE_DOWN,
  bearer,
  createAccount,
  startApp,
} from '@/test-support/real-app.ts'

// The auth limiters allow 5 counted requests per 15 minutes per address, and this file has one app,
// so the tests share the counters. The tests that reach a limit run last for that reason.

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

const refresh = (refreshToken: string) => request(ctx.app).post('/refresh').send({ refreshToken })

it('given a valid refresh token, when a client refreshes, then only the tokens, expiry and user id and email are returned', async () => {
  const account = await createAccount(ctx.db)

  const res = await refresh(`refresh:${account}`)

  expect(res.body.data).toEqual({
    accessToken: account,
    refreshToken: `refresh:${account}`,
    expiresIn: 3600,
    user: { id: account, email: `${account}@example.com` },
  })
})

it('given Supabase rejects the refresh token, when a client refreshes, then 401 with a generic message and no Supabase error text', async () => {
  const res = await refresh('revoked-token')

  expect([res.status, res.body.message]).toEqual([401, 'Unable to refresh session'])
  expect(res.text).not.toMatch(/Refresh Token Not Found/)
})

it('given Supabase cannot be reached, when a client refreshes, then 503 so the client retries instead of signing in again', async () => {
  const res = await refresh(SUPABASE_DOWN)

  expect(res.status).toBe(503)
})

it('given Supabase cannot be reached, when a user logs in, then 503 so the client retries', async () => {
  const res = await request(ctx.app)
    .post('/login')
    .send({ email: 'someone@example.com', password: SUPABASE_DOWN })

  expect(res.status).toBe(503)
})

// The stub signs in any email whose password is CORRECT_PASSWORD and refreshes any "refresh:" token,
// so a 200 here would mean the body reached Supabase unchecked.
it('given a login body whose email is not an email, when a user logs in, then the fixed 400 without the field name', async () => {
  const res = await request(ctx.app)
    .post('/login')
    .send({ email: 'not-an-email', password: CORRECT_PASSWORD })

  expect([res.status, res.body.message]).toEqual([400, 'Invalid request body'])
  expect(res.text).not.toMatch(/email/)
})

it('given a refresh body with an empty token, when a client refreshes, then the fixed 400 without the field name', async () => {
  const res = await refresh('')

  expect([res.status, res.body.message]).toEqual([400, 'Invalid request body'])
  expect(res.text).not.toMatch(/refreshToken/)
})

// Refresh does not check the account status; every signed-in route does.
it('given a suspended account, when it refreshes and uses the new access token, then the route refuses it', async () => {
  const account = await createAccount(ctx.db)
  await ctx.db
    .update(accounts)
    .set({ status: AccountStatus.SUSPENDED })
    .where(eq(accounts.uuid, account))

  const { body } = await refresh(`refresh:${account}`)
  const me = await request(ctx.app).get('/me').set('Authorization', bearer(body.data.accessToken))

  expect(me.status).toBe(403)
})

// An office of six people shares one address.
it('given six people sign in from one address, when each login succeeds, then none is rate limited', async () => {
  const people = await Promise.all(Array.from({ length: 6 }, () => createAccount(ctx.db)))

  const statuses: number[] = []
  for (const person of people) {
    const res = await request(ctx.app)
      .post('/login')
      .send({ email: `${person}@example.com`, password: CORRECT_PASSWORD })
    statuses.push(res.status)
  }

  expect(statuses).toEqual([200, 200, 200, 200, 200, 200])
})

it('given failed logins have reached the login limit, when the same address refreshes, then the refresh still succeeds', async () => {
  const account = await createAccount(ctx.db)
  const logins: number[] = []
  for (let i = 0; i < 6; i++) {
    const res = await request(ctx.app)
      .post('/login')
      .send({ email: `${randomUUID()}@example.com`, password: 'wrong-password' })
    logins.push(res.status)
  }

  const res = await refresh(`refresh:${account}`)

  expect(logins.at(-1)).toBe(429)
  expect(res.status).toBe(200)
})

it('given six people refresh from one address, when each refresh succeeds, then none is rate limited', async () => {
  const people = await Promise.all(Array.from({ length: 6 }, () => createAccount(ctx.db)))

  const statuses: number[] = []
  for (const person of people) statuses.push((await refresh(`refresh:${person}`)).status)

  expect(statuses).toEqual([200, 200, 200, 200, 200, 200])
})

it('given failed refreshes from one address, when they pass the limit, then the next one is refused', async () => {
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) statuses.push((await refresh('revoked-token')).status)

  expect(statuses.at(-1)).toBe(429)
})
