import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { accounts, auditLogs } from '@/schema.ts'
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { bearer, createAccount, startApp, supabaseStub } from '@/test-support/real-app.ts'

// The lock tests wait up to 10s, twice in the role test, for requests to queue: past the 5s default.
vi.setConfig({ testTimeout: 30_000 })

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

describe('account change audit rows', () => {
  /** Wait until this many requests are queued on a row lock, or fail saying they never got there. */
  async function waitForLockWaiters(count: number) {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
      const { rows } = await ctx.db.$client.query(
        "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"
      )
      if (rows[0].n >= count) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`${count} requests never reached the row lock (refused early?)`)
  }

  /**
   * Hold the target's row lock while `queue` starts the requests and waits for them to queue on it,
   * then let them run. `queue` hands the replies back wrapped: returned bare, the transaction would
   * wait for them and never let go of the lock.
   */
  async function withRowLockHeld(
    target: string,
    queue: () => Promise<{ replies: Promise<request.Response[]> }>
  ) {
    const { replies } = await ctx.db.transaction(async (tx) => {
      await tx.select().from(accounts).where(eq(accounts.uuid, target)).for('update')
      return queue()
    })
    return replies
  }

  const auditDetails = async (target: string) =>
    (
      await ctx.db
        .select({ details: auditLogs.details })
        .from(auditLogs)
        .where(eq(auditLogs.entityId, target))
    ).map((row) => row.details as Record<string, string>)

  // Each audit row must name the value its own change replaced. A value read before the change
  // took its lock can be stale: two changes at once would both record the same "old" value.
  it('given two status changes held at the same row lock, when both run, then each audit row names the status the other left', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const target = await createAccount(ctx.db)
    const setStatus = (status: string) =>
      request(ctx.app)
        .put(`/admin/accounts/${target}/status`)
        .set('Authorization', bearer(superAdmin))
        .send({ status })

    const replies = await withRowLockHeld(target, async () => {
      const replies = Promise.all([setStatus('suspended'), setStatus('inactive')])
      await waitForLockWaiters(2)
      return { replies }
    })

    const changes = await auditDetails(target)
    expect(replies.map((res) => res.status)).toEqual([200, 200])
    expect(changes).toHaveLength(2)
    const first = changes.find((change) => change.oldStatus === 'active')
    const second = changes.find((change) => change !== first)
    expect(second?.oldStatus).toBe(first?.newStatus)
  })

  // Promoting takes a different path from demoting (no "last super admin" check), so it is tested
  // on its own. The demote is queued first, so the promote must record the role the demote left.
  it('given a demote then a promote held at the same row lock, when both run, then each audit row names the role the change replaced', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const target = await createAccount(ctx.db, { isSuperAdmin: true })
    const setRole = (isSuperAdmin: boolean) =>
      request(ctx.app)
        .put(`/admin/accounts/${target}/role`)
        .set('Authorization', bearer(superAdmin))
        .send({ isSuperAdmin })

    const replies = await withRowLockHeld(target, async () => {
      const demoted = setRole(false).then((res) => res)
      await waitForLockWaiters(1)
      const promoted = setRole(true).then((res) => res)
      await waitForLockWaiters(2)
      return { replies: Promise.all([demoted, promoted]) }
    })

    const changes = await auditDetails(target)
    expect(replies.map((res) => res.status)).toEqual([200, 200])
    expect(changes).toEqual(
      expect.arrayContaining([
        { oldRole: 'SuperAdmin', newRole: 'User' },
        { oldRole: 'User', newRole: 'SuperAdmin' },
      ])
    )
    expect(changes).toHaveLength(2)
  })
})

// An admin-created account must be one its person can sign in to: its id is the Supabase user id
// that signs in. So the route creates a Supabase user, gives the account its id, and emails an
// invitation last. It must never take over or delete a Supabase user it did not create.
describe('POST /admin/accounts invites the person through Supabase', () => {
  beforeEach(() => {
    supabaseStub.createUser.mockClear()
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

  const unreachable = () => ({
    data: { user: null },
    error: new AuthRetryableFetchError('fetch failed', 0),
  })

  it('given a new email, when a super admin creates the account, then 201, the account id is the new user id and the invitation is sent', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const newId = randomUUID()
    supabaseStub.createUser.mockResolvedValueOnce({ data: { user: { id: newId } }, error: null })

    const res = await create(superAdmin, 'Dana@Example.com')

    expect(res.status).toBe(201)
    expect((await accountsWith('dana@example.com')).map((row) => row.uuid)).toEqual([newId])
    expect(supabaseStub.inviteUserByEmail).toHaveBeenCalledExactlyOnceWith('dana@example.com')
  })

  // Supabase's invite returns an existing unconfirmed user instead of refusing it, so a repeat
  // create must stop at createUser, or its clean-up would delete the first person's login.
  it('given an account created a moment ago, when a super admin creates it again, then 409 and the first person keeps their login', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    await create(superAdmin, 'twice@example.com')

    const res = await create(superAdmin, 'twice@example.com')

    expect(res.status).toBe(409)
    expect(supabaseStub.deleteUser).not.toHaveBeenCalled()
    expect(await accountsWith('twice@example.com')).toHaveLength(1)
  })

  // Someone who signed up with the email but never confirmed, or an attacker who signed up first
  // with a victim's email and their own password: the account must not take over that user.
  it('given a Supabase user with the email that has no account, when a super admin creates the account, then 409, no account and the user is left alone', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    await supabaseStub.createUser({ email: 'signed-up-first@example.com' })
    supabaseStub.createUser.mockClear()

    const res = await create(superAdmin, 'signed-up-first@example.com')

    expect(res.status).toBe(409)
    expect(await accountsWith('signed-up-first@example.com')).toHaveLength(0)
    expect(supabaseStub.deleteUser).not.toHaveBeenCalled()
    expect(supabaseStub.inviteUserByEmail).not.toHaveBeenCalled()
  })

  it('given Supabase cannot be reached, when a super admin creates the account, then 503 and no account', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    supabaseStub.createUser.mockResolvedValueOnce(unreachable())

    const res = await create(superAdmin, 'outage@example.com')

    expect(res.status).toBe(503)
    expect(await accountsWith('outage@example.com')).toHaveLength(0)
  })

  it('given any other Supabase error, when a super admin creates the account, then 500 and no account', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    supabaseStub.createUser.mockResolvedValueOnce({
      data: { user: null },
      error: new AuthApiError('Database error creating new user', 400, 'unexpected_failure'),
    })

    const res = await create(superAdmin, 'other-error@example.com')

    expect(res.status).toBe(500)
    expect(await accountsWith('other-error@example.com')).toHaveLength(0)
  })

  // An account nobody was told about is no use: a failed email undoes the account and the user.
  it('given the invitation email fails, when a super admin creates the account, then 503, no account and the new user is deleted', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const newId = randomUUID()
    supabaseStub.createUser.mockResolvedValueOnce({ data: { user: { id: newId } }, error: null })
    supabaseStub.inviteUserByEmail.mockResolvedValueOnce(unreachable())

    const res = await create(superAdmin, 'mail-down@example.com')

    expect(res.status).toBe(503)
    expect(await accountsWith('mail-down@example.com')).toHaveLength(0)
    expect(supabaseStub.deleteUser).toHaveBeenCalledExactlyOnceWith(newId)
  })

  // The person signed up between createUser and the insert: signup saved its own row for that user.
  // The user is theirs now, so it must not be deleted.
  it('given signup saved a row for the new user first, when the insert fails on it, then 409 and the user is kept', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const signedUpId = await createAccount(ctx.db, { email: 'mid-create@example.com' })
    supabaseStub.createUser.mockResolvedValueOnce({
      data: { user: { id: signedUpId } },
      error: null,
    })

    const res = await create(superAdmin, 'admin-typed@example.com')

    expect(res.status).toBe(409)
    expect(supabaseStub.deleteUser).not.toHaveBeenCalled()
  })

  // An accounts row with no Supabase user (a seed, say) blocks the insert. The new user would have
  // no account, so it is deleted, and no invitation goes out for a link that could not work.
  it('given an accounts row that already has the email, when a super admin creates the account, then 409, the new user is deleted and no invitation is sent', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    await createAccount(ctx.db, { email: 'seeded@example.com' })
    const newId = randomUUID()
    supabaseStub.createUser.mockResolvedValueOnce({ data: { user: { id: newId } }, error: null })

    const res = await create(superAdmin, 'seeded@example.com')

    expect(res.status).toBe(409)
    expect(supabaseStub.deleteUser).toHaveBeenCalledExactlyOnceWith(newId)
    expect(supabaseStub.inviteUserByEmail).not.toHaveBeenCalled()
  })
})
