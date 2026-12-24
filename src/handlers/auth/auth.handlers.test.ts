import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { expect, it, vi } from 'vitest'
import { buildApp } from '@/test-support/signup-app.ts'

// Sentry is the outside service here: the tests read what the error handler sends to it.
const captureException = vi.hoisted(() => vi.fn())
vi.mock('@sentry/node', () => ({ captureException }))

// Supabase with email confirmation off: signing up a registered email is an error.
async function buildSignupApp() {
  const app = await buildApp()
  const { supabase, getSupabaseAdmin } = await import('@/services/supabase.ts')
  const { createDbAccount } = await import('@/handlers/accounts/accounts.methods.ts')

  const users = new Map<string, string>()
  vi.mocked(supabase.auth.signUp).mockImplementation((async ({ email }: { email: string }) => {
    if ([...users.values()].includes(email)) {
      // Supabase's AuthApiError for this case carries the code user_already_exists.
      const error = Object.assign(new Error('User already registered'), {
        code: 'user_already_exists',
      })
      return { data: { user: null }, error }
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

  // Drop any failure a previous test queued and did not use.
  vi.mocked(createDbAccount).mockReset()
  return { app, users, createDbAccount: vi.mocked(createDbAccount) }
}

const signupBody = { email: 'retry@example.com', password: 'password123!', fullName: 'Retry' }

// A registered email gets the same reply as a new one, so a retry's reply proves nothing: the
// fake Supabase is read instead.
it('given the accounts insert failed during signup, when signup replies, then the Supabase user is deleted so a retry starts clean', async () => {
  const { app, users, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(new Error('insert failed'))

  await request(app).post('/signup').send(signupBody)

  expect([...users.values()]).toEqual([])
})

it('given the accounts insert fails with a query error, when signup replies, then the reply is a generic 500 without the query or the email', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(
    new Error(`Failed query: insert into "accounts" values ($1) params: ${signupBody.email}`)
  )

  const res = await request(app).post('/signup').send(signupBody)

  expect(res.body).toMatchObject({ code: 500, message: 'Internal server error' })
  expect(res.text).not.toMatch(/Failed query|retry@example\.com/)
})

// Only the body parsers and the router are trusted to mark a client mistake; a status on any other
// error (a library error with status 400) is still a fault.
it('given the accounts insert fails with an error that carries status 400, when signup replies, then 500 and Sentry is told', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 400 }))
  captureException.mockClear()

  const res = await request(app).post('/signup').send(signupBody)

  expect([res.status, captureException.mock.calls.length]).toEqual([500, 1])
})

it('given the accounts insert failed and the Supabase delete also fails, when signup replies, then Sentry receives the insert failure', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const { getSupabaseAdmin } = await import('@/services/supabase.ts')
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    auth: { admin: { deleteUser: async () => ({ error: new Error('delete failed') }) } },
  } as never)
  createDbAccount.mockRejectedValueOnce(new Error('insert failed'))
  captureException.mockClear()

  await request(app).post('/signup').send(signupBody)

  expect(captureException.mock.calls.map(([err]) => (err as Error).message)).toEqual([
    'insert failed',
  ])
})

it('given email confirmation is off, when a registered email signs up, then the reply is the same as for a new email', async () => {
  const { app } = await buildSignupApp()
  const asNew = await request(app).post('/signup').send(signupBody)

  const asRegistered = await request(app).post('/signup').send(signupBody)

  expect(asNew.status).toBe(200)
  expect([asRegistered.status, asRegistered.body]).toEqual([asNew.status, asNew.body])
})

// With confirmation on, Supabase answers a registered email with a placeholder user that has no
// identities (from Supabase's documentation and source; not measured on a live project).
it('given email confirmation is on, when a registered email signs up, then the reply is the same as for a new email', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const { supabase } = await import('@/services/supabase.ts')
  const asNew = await request(app)
    .post('/signup')
    .send({ ...signupBody, email: 'new@example.com' })
  vi.mocked(supabase.auth.signUp).mockResolvedValueOnce({
    data: { user: { id: randomUUID(), email: signupBody.email, identities: [] }, session: null },
    error: null,
  } as never)
  // An insert for the placeholder would hit the registered email's row.
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'accounts_email_lower_unique' },
    })
  )

  const asRegistered = await request(app).post('/signup').send(signupBody)

  expect(asNew.status).toBe(200)
  expect([asRegistered.status, asRegistered.body]).toEqual([asNew.status, asNew.body])
})

it('given email confirmation is on and the user has not confirmed yet, when the same user signs up again, then the reply is the same as for a new email', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const { supabase } = await import('@/services/supabase.ts')
  const asNew = await request(app)
    .post('/signup')
    .send({ ...signupBody, email: 'new@example.com' })
  // Supabase returns the same unconfirmed user, whose accounts row the first signup made.
  vi.mocked(supabase.auth.signUp).mockResolvedValueOnce({
    data: { user: { id: randomUUID(), email: signupBody.email, identities: [{}] }, session: null },
    error: null,
  } as never)
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'accounts_pkey' },
    })
  )

  const asRepeat = await request(app).post('/signup').send(signupBody)

  expect([asRepeat.status, asRepeat.body]).toEqual([asNew.status, asNew.body])
})

// The new user could confirm and sign in, but every request would then fail: Account not found.
it("given email confirmation is on and an admin already made an accounts row for the email, when a new user signs up, then the reply is 'Signup received' so it does not reveal the email is known, and Sentry is told", async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const { supabase } = await import('@/services/supabase.ts')
  vi.mocked(supabase.auth.signUp).mockResolvedValueOnce({
    data: { user: { id: randomUUID(), email: signupBody.email, identities: [{}] }, session: null },
    error: null,
  } as never)
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'accounts_email_lower_unique' },
    })
  )
  captureException.mockClear()

  const res = await request(app).post('/signup').send(signupBody)

  expect([res.status, res.body.data]).toEqual([200, 'Signup received'])
  expect(captureException).toHaveBeenCalledTimes(1)
})

// Only Supabase being unavailable goes unreported: a 503 thrown by other code is a fault.
it('given other code throws a 503, when the request ends, then 503 and Sentry is told', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const { HttpErrors } = await import('@/helpers/Http.ts')
  createDbAccount.mockRejectedValueOnce(HttpErrors.ServiceUnavailable())
  captureException.mockClear()

  const res = await request(app).post('/signup').send(signupBody)

  expect([res.status, captureException.mock.calls.length]).toEqual([503, 1])
})

it('given a phone number longer than the accounts column, when a user signs up, then the fixed 400 and no Supabase user is created', async () => {
  const { app, users } = await buildSignupApp()

  const res = await request(app)
    .post('/signup')
    .send({ ...signupBody, phone: '0'.repeat(257) })

  expect([res.status, res.body.message, users.size]).toEqual([400, 'Invalid request body', 0])
  expect(res.text).not.toMatch(/phone/)
})

it('given a body with no email, when a user signs up, then the fixed 400 without the field name and no Supabase user is created', async () => {
  const { app, users } = await buildSignupApp()

  const res = await request(app).post('/signup').send({ password: 'password123!', fullName: 'X' })

  expect([res.status, res.body.message, users.size]).toEqual([400, 'Invalid request body', 0])
  expect(res.text).not.toMatch(/email/)
})

// With a session, Supabase created a new user, so a unique violation is a stale accounts row.
it('given email confirmation is off and a stale accounts row holds the email, when that email signs up, then the reply is the same as for a new email, so it cannot be used to find accounts', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const asNew = await request(app)
    .post('/signup')
    .send({ ...signupBody, email: 'new@example.com' })
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'accounts_email_lower_unique' },
    })
  )

  const res = await request(app).post('/signup').send(signupBody)

  expect([res.status, res.body]).toEqual([asNew.status, asNew.body])
})

// Kept, the new user would block the email: a retry would get 200 and no account.
it('given email confirmation is off and another accounts row holds the email, when the insert fails on the unique email, then the new Supabase user is deleted', async () => {
  const { app, users, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'accounts_email_lower_unique' },
    })
  )

  await request(app).post('/signup').send(signupBody)

  expect([...users.values()]).toEqual([])
})

it('given email confirmation is off and another accounts row holds the email, when the same email signs up again, then the reply is still "Signup received", so a retry reveals nothing', async () => {
  const { app, createDbAccount } = await buildSignupApp()
  const emailTaken = Object.assign(new Error('Failed query'), {
    cause: { code: '23505', constraint: 'accounts_email_lower_unique' },
  })
  createDbAccount.mockRejectedValueOnce(emailTaken).mockRejectedValueOnce(emailTaken)
  await request(app).post('/signup').send(signupBody)

  const retry = await request(app).post('/signup').send(signupBody)

  expect([retry.status, retry.body.data]).toEqual([200, 'Signup received'])
})

it("given a session and a conflict on the new user's own accounts row, when signup replies, then the Supabase user is kept", async () => {
  const { app, users, createDbAccount } = await buildSignupApp()
  createDbAccount.mockRejectedValueOnce(
    Object.assign(new Error('Failed query'), {
      cause: { code: '23505', constraint: 'accounts_pkey' },
    })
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
