import { randomUUID } from 'node:crypto'
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { accounts } from '@/schema.ts'
import {
  bearer,
  createAccount,
  REJECTED_TOKEN,
  startApp,
  SUPABASE_BUSY,
  SUPABASE_DOWN,
  supabaseStub,
} from '@/test-support/real-app.ts'

// Supabase unreachable, or refusing this server for too many requests, says nothing about the
// caller: every route that asks Supabase answers 503 "try again", never 401.

// Sentry is the outside service here: the tests read what the app sends to it.
const captureException = vi.hoisted(() => vi.fn())
vi.mock('@sentry/node', () => ({ captureException, init: vi.fn(), expressIntegration: vi.fn() }))

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

beforeEach(() => {
  captureException.mockClear()
})

// The whole body: fixed text, with nothing about the email. Signup answers 200, not this, for the
// email limit, which only an unregistered email can meet (auth.enumeration.test.ts).
const UNAVAILABLE = {
  code: 503,
  error: 'SERVICE_UNAVAILABLE',
  message: 'Service unavailable, please try again later',
}

const unreachable = () => new AuthRetryableFetchError('fetch failed', 0)
const tooMany = (code: string) => new AuthApiError('rate limit exceeded', 429, code)

const signUp = (email: string) =>
  request(ctx.app).post('/signup').send({ email, password: 'password123!', fullName: 'New' })

describe.each([
  { failure: 'cannot be reached', token: SUPABASE_DOWN, error: unreachable },
  {
    failure: 'refuses for too many requests',
    token: SUPABASE_BUSY,
    error: () => tooMany('over_request_rate_limit'),
  },
])('given Supabase $failure', ({ token, error }) => {
  it('when a signed-in route is called, then 503 and no Sentry report', async () => {
    const res = await request(ctx.app).get('/me').set('Authorization', bearer(token))

    expect([res.status, res.body]).toEqual([503, UNAVAILABLE])
    expect(captureException).not.toHaveBeenCalled()
  })

  it('when someone logs in, then 503 and no Sentry report', async () => {
    const res = await request(ctx.app)
      .post('/login')
      .send({ email: `${randomUUID()}@example.com`, password: token })

    expect([res.status, res.body]).toEqual([503, UNAVAILABLE])
    expect(captureException).not.toHaveBeenCalled()
  })

  it('when a client refreshes, then 503 and no Sentry report', async () => {
    const res = await request(ctx.app).post('/refresh').send({ refreshToken: token })

    expect([res.status, res.body]).toEqual([503, UNAVAILABLE])
    expect(captureException).not.toHaveBeenCalled()
  })

  it('when someone signs up, then 503 and no account', async () => {
    const email = `${randomUUID()}@example.com`
    supabaseStub.signUp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: error(),
    })

    const res = await signUp(email)

    expect([res.status, res.body]).toEqual([503, UNAVAILABLE])
    expect(await ctx.db.select().from(accounts).where(eq(accounts.email, email))).toEqual([])
    expect(captureException).not.toHaveBeenCalled()
  })
})

it('given Supabase cannot be reached, when the request answers 503, then the request log line is at error', async () => {
  const write = vi.spyOn(process.stdout, 'write')

  await request(ctx.app).get('/me').set('Authorization', bearer(SUPABASE_DOWN))

  const lines = write.mock.calls.map(([line]) => String(line))
  write.mockRestore()
  const requestLine = lines.find((line) => line.includes('"msg":"request errored"'))
  expect(JSON.parse(requestLine ?? '{}')).toMatchObject({ level: 50, res: { statusCode: 503 } })
})

it('given Supabase cannot be reached, when someone signs up, then one error line, not two', async () => {
  supabaseStub.signUp.mockResolvedValueOnce({
    data: { user: null, session: null },
    error: unreachable(),
  })
  const write = vi.spyOn(process.stdout, 'write')

  await signUp(`${randomUUID()}@example.com`)

  const lines = write.mock.calls.map(([line]) => String(line))
  write.mockRestore()
  expect(lines.filter((line) => line.includes('"level":50'))).toHaveLength(1)
})

describe('given Supabase has used up its email limit', () => {
  const limit = () => ({ data: { user: null }, error: tooMany('over_email_send_rate_limit') })

  const create = async (email: string) => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    return request(ctx.app)
      .post('/admin/accounts')
      .set('Authorization', bearer(superAdmin))
      .send({ email, fullName: 'Invited' })
  }

  it('when a super admin creates an account and the invitation is refused, then 503, no account and the new user is deleted', async () => {
    const newId = randomUUID()
    supabaseStub.createUser.mockResolvedValueOnce({ data: { user: { id: newId } }, error: null })
    supabaseStub.inviteUserByEmail.mockResolvedValueOnce(limit())

    const res = await create('over-limit@example.com')

    expect([res.status, res.body]).toEqual([503, UNAVAILABLE])
    expect(await ctx.db.select().from(accounts).where(eq(accounts.uuid, newId))).toEqual([])
    expect(supabaseStub.deleteUser).toHaveBeenCalledWith(newId)
    expect(captureException).not.toHaveBeenCalled()
  })

  it('when a super admin creates an account and the user is refused, then 503', async () => {
    supabaseStub.createUser.mockResolvedValueOnce(limit())

    const res = await create('refused-user@example.com')

    expect([res.status, res.body]).toEqual([503, UNAVAILABLE])
  })
})

describe('given Supabase answers', () => {
  it('when the password is wrong, then still 401', async () => {
    const res = await request(ctx.app)
      .post('/login')
      .send({ email: 'someone@example.com', password: 'wrong-password' })

    expect([res.status, res.body.message]).toEqual([401, 'Unable to sign in'])
  })

  it('when it does not accept the access token, then still 401', async () => {
    const res = await request(ctx.app).get('/me').set('Authorization', bearer(REJECTED_TOKEN))

    expect([res.status, res.body.message]).toEqual([401, 'Invalid or expired token'])
  })

  it('when it refuses a signup for another reason, then still 401', async () => {
    supabaseStub.signUp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: new AuthApiError('Password is too weak', 422, 'weak_password'),
    })

    const res = await signUp('weak@example.com')

    expect([res.status, res.body.message]).toEqual([401, 'Unable to sign up'])
  })
})
