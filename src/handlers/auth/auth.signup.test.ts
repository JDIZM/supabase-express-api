import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { accounts } from '@/schema.ts'
import { createAccount, startApp, supabaseStub } from '@/test-support/real-app.ts'

// Signup decides from the real database error whether the Supabase user is new, so these tests
// let the real insert fail instead of faking the error. Only Supabase is stubbed.

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

beforeEach(() => {
  supabaseStub.deleteUser.mockClear()
})

const identities = [{ id: 'identity' }]

it("given the user's own accounts row exists, when they sign up again without a session, then it replies 'Signup received', keeps the row and deletes no Supabase user", async () => {
  const id = await createAccount(ctx.db, { email: 'own@example.com' })
  supabaseStub.signUp.mockResolvedValueOnce({
    data: { user: { id, email: 'own@example.com', identities }, session: null },
    error: null,
  })

  const res = await request(ctx.app)
    .post('/signup')
    .send({ email: 'own@example.com', password: 'password123!', fullName: 'Own' })

  expect(res.status).toBe(200)
  expect(res.body.data).toBe('Signup received')
  const rows = await ctx.db.select().from(accounts).where(eq(accounts.uuid, id))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.fullName).toBe('Test User')
  expect(supabaseStub.deleteUser).not.toHaveBeenCalled()
})

it("given the user's own accounts row exists, when Supabase also returns a session, then it replies 'Signup received' and deletes no Supabase user", async () => {
  const id = await createAccount(ctx.db, { email: 'own-session@example.com' })
  supabaseStub.signUp.mockResolvedValueOnce({
    data: { user: { id, email: 'own-session@example.com', identities }, session: {} },
    error: null,
  })

  const res = await request(ctx.app)
    .post('/signup')
    .send({ email: 'own-session@example.com', password: 'password123!', fullName: 'Own' })

  expect(res.status).toBe(200)
  expect(await ctx.db.select().from(accounts).where(eq(accounts.uuid, id))).toHaveLength(1)
  expect(supabaseStub.deleteUser).not.toHaveBeenCalled()
})

it("given another account has this email in another case, when a new Supabase user signs up, then it replies 'Signup received' so the email is not revealed, makes no account and deletes their Supabase user", async () => {
  await createAccount(ctx.db, { email: 'bob@example.com' })
  const newId = randomUUID()
  supabaseStub.signUp.mockResolvedValueOnce({
    data: { user: { id: newId, email: 'Bob@Example.com', identities }, session: {} },
    error: null,
  })

  const res = await request(ctx.app)
    .post('/signup')
    .send({ email: 'Bob@Example.com', password: 'password123!', fullName: 'Bob' })

  expect([res.status, res.body.data]).toEqual([200, 'Signup received'])
  expect(await ctx.db.select().from(accounts).where(eq(accounts.uuid, newId))).toHaveLength(0)
  expect(supabaseStub.deleteUser).toHaveBeenCalledExactlyOnceWith(newId)
})

it('given a new Supabase user, when they sign up with a mixed-case email, then the account is stored in lower case', async () => {
  const newId = randomUUID()
  supabaseStub.signUp.mockResolvedValueOnce({
    data: { user: { id: newId, email: 'Dana@Example.com', identities }, session: null },
    error: null,
  })

  const res = await request(ctx.app)
    .post('/signup')
    .send({ email: 'Dana@Example.com', password: 'password123!', fullName: 'Dana' })

  expect(res.status).toBe(200)
  const rows = await ctx.db.select().from(accounts).where(eq(accounts.uuid, newId))
  expect(rows.map((r) => r.email)).toEqual(['dana@example.com'])
})

// A workspace profile with no name of its own takes the account's, so a blank one shows as nothing.
it('given a full name of only spaces, when someone signs up, then 400 and Supabase is not asked', async () => {
  supabaseStub.signUp.mockClear()

  const res = await request(ctx.app)
    .post('/signup')
    .send({ email: 'blank-name@example.com', password: 'password123!', fullName: '   ' })

  expect(res.status).toBe(400)
  expect(supabaseStub.signUp).not.toHaveBeenCalled()
})
