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
    return { data: { user: { id, email } }, error: null }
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

  await request(app).post('/signup').send(signupBody)
  const retry = await request(app).post('/signup').send(signupBody)

  expect(retry.status).toBe(200)
})

it('given an accounts row already exists, when the insert fails on the unique constraint, then the Supabase user is kept', async () => {
  const { app, users, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), { cause: { code: '23505' } })
  )

  await request(app).post('/signup').send(signupBody)

  expect([...users.values()]).toEqual([signupBody.email])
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
