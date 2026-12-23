import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { accounts, auditLogs } from '@/schema.ts'
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { bearer, createAccount, startApp, supabaseStub } from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

async function isSuperAdmin(accountId: string) {
  const [row] = await ctx.db
    .select({ isSuperAdmin: accounts.isSuperAdmin })
    .from(accounts)
    .where(eq(accounts.uuid, accountId))
  return row?.isSuperAdmin
}

describe('super-admin routes', () => {
  it('given a super admin, when listing all accounts, then 200', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })

    const res = await request(ctx.app)
      .get('/admin/accounts')
      .set('Authorization', bearer(superAdmin))

    expect(res.status).toBe(200)
  })

  it('given an email that already has an account, when a super admin creates an account with it, then 409, still one account and no audit row', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const email = 'taken@example.com'
    await createAccount(ctx.db, { email })

    const res = await request(ctx.app)
      .post('/admin/accounts')
      .set('Authorization', bearer(superAdmin))
      .send({ email, fullName: 'Second' })

    expect(res.status).toBe(409)
    expect(await ctx.db.select().from(accounts).where(eq(accounts.email, email))).toHaveLength(1)
    expect(
      await ctx.db.select().from(auditLogs).where(eq(auditLogs.actorId, superAdmin))
    ).toHaveLength(0)
  })

  it('given an old account stored in mixed case, when a super admin creates one with the same email in lower case, then 409, still one account and no audit row', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    await ctx.db.insert(accounts).values({ fullName: 'Alice', email: 'Alice@Example.com' })

    const res = await request(ctx.app)
      .post('/admin/accounts')
      .set('Authorization', bearer(superAdmin))
      .send({ email: 'alice@example.com', fullName: 'Second Alice' })

    expect(res.status).toBe(409)
    expect(
      await ctx.db
        .select()
        .from(accounts)
        .where(sql`lower(${accounts.email}) = 'alice@example.com'`)
    ).toHaveLength(1)
    expect(
      await ctx.db.select().from(auditLogs).where(eq(auditLogs.actorId, superAdmin))
    ).toHaveLength(0)
  })

  it('given a new email in mixed case, when a super admin creates the account, then it is stored in lower case', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })

    const res = await request(ctx.app)
      .post('/admin/accounts')
      .set('Authorization', bearer(superAdmin))
      .send({ email: 'Carol@Example.com', fullName: 'Carol' })

    expect(res.status).toBe(201)
    expect(res.body.data.account.email).toBe('carol@example.com')
  })

  it('given two identical create requests at once, when both reach the database, then one 201 and one 409, never a 500', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })

    // The race is timing, so one round can miss it. Several rounds make a missing guard show.
    for (let round = 0; round < 5; round++) {
      const email = `race-${round}-${randomUUID()}@example.com`
      const send = () =>
        request(ctx.app)
          .post('/admin/accounts')
          .set('Authorization', bearer(superAdmin))
          .send({ email, fullName: 'Racer' })

      const statuses = (await Promise.all([send(), send()])).map((res) => res.status).sort()

      expect(statuses).toEqual([201, 409])
      expect(await ctx.db.select().from(accounts).where(eq(accounts.email, email))).toHaveLength(1)
    }
  })

  it('given a normal user, when listing all accounts, then 403 and no data', async () => {
    const user = await createAccount(ctx.db)

    const res = await request(ctx.app).get('/admin/accounts').set('Authorization', bearer(user))

    expect(res.status).toBe(403)
    expect(res.body.data).toBeUndefined()
  })

  it('given a super admin, when promoting another account, then it becomes a super admin', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const target = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .put(`/admin/accounts/${target}/role`)
      .set('Authorization', bearer(superAdmin))
      .send({ isSuperAdmin: true })

    expect(res.status).toBe(200)
    expect(await isSuperAdmin(target)).toBe(true)
  })

  it('given a normal user, when promoting themself, then 403 and the account is unchanged', async () => {
    const user = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .put(`/admin/accounts/${user}/role`)
      .set('Authorization', bearer(user))
      .send({ isSuperAdmin: true })

    expect(res.status).toBe(403)
    expect(await isSuperAdmin(user)).toBe(false)
  })
})

// An admin-created account must be one its person can sign in to: its id is the Supabase user id
// that signs in, so the account row takes the id of the user Supabase invited.
describe('POST /admin/accounts invites the person through Supabase', () => {
  beforeEach(() => {
    supabaseStub.inviteUserByEmail.mockClear()
    supabaseStub.deleteUser.mockClear()
  })

  const create = (superAdmin: string, email: string) =>
    request(ctx.app)
      .post('/admin/accounts')
      .set('Authorization', bearer(superAdmin))
      .send({ email, fullName: 'Invited' })

  const accountsWith = (email: string) =>
    ctx.db.select().from(accounts).where(eq(accounts.email, email))

  it('given a new email, when a super admin creates the account, then 201 and the account id is the invited user id', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const invitedId = randomUUID()
    supabaseStub.inviteUserByEmail.mockResolvedValueOnce({
      data: { user: { id: invitedId } },
      error: null,
    })

    const res = await create(superAdmin, 'Dana@Example.com')

    expect(res.status).toBe(201)
    expect(supabaseStub.inviteUserByEmail).toHaveBeenCalledExactlyOnceWith('dana@example.com')
    expect((await accountsWith('dana@example.com')).map((row) => row.uuid)).toEqual([invitedId])
  })

  it('given Supabase already has a user with the email, when a super admin creates the account, then 409 and no account', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    supabaseStub.inviteUserByEmail.mockResolvedValueOnce({
      data: { user: null },
      error: new AuthApiError(
        'A user with this email address has already been registered',
        422,
        'email_exists'
      ),
    })

    const res = await create(superAdmin, 'existing-user@example.com')

    expect(res.status).toBe(409)
    expect(await accountsWith('existing-user@example.com')).toHaveLength(0)
    expect(supabaseStub.deleteUser).not.toHaveBeenCalled()
  })

  it('given Supabase cannot be reached, when a super admin creates the account, then 503 and no account', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    supabaseStub.inviteUserByEmail.mockResolvedValueOnce({
      data: { user: null },
      error: new AuthRetryableFetchError('fetch failed', 0),
    })

    const res = await create(superAdmin, 'outage@example.com')

    expect(res.status).toBe(503)
    expect(await accountsWith('outage@example.com')).toHaveLength(0)
  })

  it('given any other Supabase error, when a super admin creates the account, then 500 and no account', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    supabaseStub.inviteUserByEmail.mockResolvedValueOnce({
      data: { user: null },
      error: new AuthApiError('Email rate limit exceeded', 429, 'over_email_send_rate_limit'),
    })

    const res = await create(superAdmin, 'rate-limited@example.com')

    expect(res.status).toBe(500)
    expect(await accountsWith('rate-limited@example.com')).toHaveLength(0)
  })

  // An accounts row with no Supabase user (a seed, say) blocks the insert. The invited user would
  // have no account and could never sign in, so it is deleted.
  it('given an accounts row that already has the email, when a super admin creates the account, then 409 and the invited user is deleted', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    await createAccount(ctx.db, { email: 'seeded@example.com' })
    const invitedId = randomUUID()
    supabaseStub.inviteUserByEmail.mockResolvedValueOnce({
      data: { user: { id: invitedId } },
      error: null,
    })

    const res = await create(superAdmin, 'seeded@example.com')

    expect(res.status).toBe(409)
    expect(supabaseStub.deleteUser).toHaveBeenCalledExactlyOnceWith(invitedId)
  })
})
