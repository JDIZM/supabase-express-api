import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { expect, it, vi } from 'vitest'
import { buildApp } from '@/test-support/authorization-app.ts'

// Supabase with email confirmation off: signing up a registered email is an error.
async function buildSignupApp() {
  const app = await buildApp()
  const { supabase, getSupabaseAdmin } = await import('@/services/supabase.ts')
  const { createDbAccount } = await import('@/handlers/accounts/accounts.methods.ts')

  const users = new Map<string, string>()
  vi.mocked(supabase.auth.signUp).mockImplementation((async ({ email }: { email: string }) => {
    if ([...users.values()].includes(email)) {
      return { data: { user: null }, error: new Error('User already registered') }
    }
    const id = randomUUID()
    users.set(id, email)
    return { data: { user: { id, email }, session: {} }, error: null }
  }) as never)
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    auth: {
      admin: { deleteUser: async (id: string) => ({ error: users.delete(id) ? null : {} }) },
    },
  } as never)

  return { app, users, createDbAccount: vi.mocked(createDbAccount) }
}

const signupBody = { email: 'retry@example.com', password: 'password123!', fullName: 'Retry' }

it('given the accounts insert failed during signup, when the same email signs up again, then the signup succeeds', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(new Error('insert failed'))

  const first = await request(app).post('/signup').send(signupBody)
  const retry = await request(app).post('/signup').send(signupBody)

  expect(first.status).toBe(500)
  expect(retry.status).toBe(200)
})

it('given the accounts insert failed and the Supabase delete also fails, when signup replies, then the reply is the insert failure', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const { getSupabaseAdmin } = await import('@/services/supabase.ts')
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    auth: { admin: { deleteUser: async () => ({ error: new Error('delete failed') }) } },
  } as never)
  createDbAccount.mockRejectedValueOnce(new Error('insert failed'))

  const res = await request(app).post('/signup').send(signupBody)

  expect(res.body).toMatchObject({ code: 500, message: 'insert failed' })
})

it('given a phone number longer than the accounts column, when a user signs up, then the request is rejected before Supabase is called', async () => {
  const { app } = await buildSignupApp()
  const { supabase } = await import('@/services/supabase.ts')
  vi.mocked(supabase.auth.signUp).mockClear()

  const res = await request(app)
    .post('/signup')
    .send({ ...signupBody, phone: '0'.repeat(257) })

  expect(res.status).toBe(400)
  expect(supabase.auth.signUp).not.toHaveBeenCalled()
})

it('given an accounts row already exists, when the insert fails on the unique constraint, then the Supabase user is kept', async () => {
  const { app, users, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), { cause: { code: '23505' } })
  )

  await request(app).post('/signup').send(signupBody)

  expect([...users.values()]).toEqual([signupBody.email])
})

it('given email confirmation is on and a user has not confirmed yet, when a second signup for that email fails at the accounts insert, then the Supabase user is kept', async () => {
  const { app, users, createDbAccount } = await buildSignupApp()
  const { supabase } = await import('@/services/supabase.ts')
  const existingId = randomUUID()
  users.set(existingId, signupBody.email)
  // With confirmation on, Supabase returns the existing unconfirmed user: no error, no session.
  vi.mocked(supabase.auth.signUp).mockResolvedValueOnce({
    data: { user: { id: existingId, email: signupBody.email }, session: null },
    error: null,
  } as never)
  createDbAccount.mockRejectedValueOnce(new Error('Account validation failed'))

  await request(app).post('/signup').send(signupBody)

  expect(users.has(existingId)).toBe(true)
})

it('given Supabase returns its full sign-in result, when a user logs in, then only the tokens, expiry and user id and email are returned', async () => {
  const app = await buildApp()
  const { supabase } = await import('@/services/supabase.ts')
  const user = { id: randomUUID(), email: 'login@example.com', app_metadata: { provider: 'email' } }
  supabase.auth.signInWithPassword = vi.fn(async () => ({
    data: {
      user,
      session: {
        access_token: 'a',
        refresh_token: 'r',
        expires_in: 3600,
        provider_token: 'p',
        user,
      },
    },
    error: null,
  })) as never

  const res = await request(app)
    .post('/login')
    .send({ email: user.email, password: 'password123!' })

  expect(res.body.data).toEqual({
    accessToken: 'a',
    refreshToken: 'r',
    expiresIn: 3600,
    user: { id: user.id, email: user.email },
  })
})
