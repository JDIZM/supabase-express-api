import { randomUUID } from 'node:crypto'
import { AuthApiError } from '@supabase/supabase-js'
import request from 'supertest'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createAccount, startApp, supabaseStub } from '@/test-support/real-app.ts'

// Signup must give the same reply whether or not the email is registered, or anyone can find out
// who has an account.

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  // So each request can come from its own address: signup allows 5 per 15 minutes per address.
  vi.stubEnv('TRUST_PROXY', '1')
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
  vi.unstubAllEnvs()
})

let client = 0
const signUp = (email: string, extra = {}) =>
  request(ctx.app)
    .post('/signup')
    .set('X-Forwarded-For', `203.0.113.${++client}`)
    .send({ email, password: 'password123!', fullName: 'A', ...extra })

// What Supabase answers for a registered, confirmed email.
const registered = () => ({
  data: { user: { id: randomUUID(), identities: [] }, session: null },
  error: null,
})

it('given Supabase will not send another email yet, when a new email signs up again, then the reply is the same as for a registered email', async () => {
  supabaseStub.signUp.mockResolvedValueOnce(registered())
  const known = await signUp('known@example.com')
  supabaseStub.signUp.mockResolvedValueOnce({
    data: { user: null, session: null },
    error: new AuthApiError('wait 59 seconds', 429, 'over_email_send_rate_limit'),
  })

  const again = await signUp('new@example.com')

  expect([again.status, again.body]).toEqual([known.status, known.body])
})

// A registered email never reaches the insert, so an insert that fails on a NUL would mean "new".
it.each([{ fullName: 'a\u0000b' }, { phone: '1\u0000' }])(
  'given a NUL character in %o, when someone signs up, then 400 before Supabase is asked',
  async (extra) => {
    supabaseStub.signUp.mockClear()

    const res = await signUp('any@example.com', extra)

    expect(res.status).toBe(400)
    expect(supabaseStub.signUp).not.toHaveBeenCalled()
  }
)

it('given an accounts row with no Supabase user, when its email signs up, then the reply is the same as for a registered email', async () => {
  await createAccount(ctx.db, { email: 'left@example.com' })
  supabaseStub.signUp.mockResolvedValueOnce(registered())
  const known = await signUp('known@example.com')
  supabaseStub.signUp.mockResolvedValueOnce({
    data: { user: { id: randomUUID(), identities: [{ id: 'i' }] }, session: null },
    error: null,
  })

  const left = await signUp('left@example.com')

  expect([left.status, left.body]).toEqual([known.status, known.body])
})
