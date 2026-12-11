import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { expect, it, vi } from 'vitest'
import { buildApp } from '@/test-support/authorization-app.ts'

// Expected failure: signUp leaves the Supabase user behind when the accounts insert fails.
// Drop `.fails` with the fix.
it.fails(
  'given the accounts insert failed during signup, when the same email signs up again, then the signup succeeds',
  async () => {
    const app = await buildApp()
    const { supabase } = await import('@/services/supabase.ts')
    const { createDbAccount } = await import('@/handlers/accounts/accounts.methods.ts')

    // Supabase with email confirmation off: signing up a registered email is an error.
    const registered = new Set<string>()
    vi.mocked(supabase.auth.signUp).mockImplementation((async ({ email }: { email: string }) => {
      if (registered.has(email)) {
        return { data: { user: null }, error: new Error('User already registered') }
      }
      registered.add(email)
      return { data: { user: { id: randomUUID(), email } }, error: null }
    }) as never)
    vi.mocked(createDbAccount).mockRejectedValueOnce(new Error('insert failed'))

    const body = { email: 'retry@example.com', password: 'password123!', fullName: 'Retry' }
    await request(app).post('/signup').send(body)
    const retry = await request(app).post('/signup').send(body)

    expect(retry.status).toBe(200)
  }
)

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
