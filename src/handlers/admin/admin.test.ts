import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accounts, auditLogs } from '@/schema.ts'
import { bearer, createAccount, startApp } from '@/test-support/real-app.ts'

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

  it('given an account in lower case, when a super admin creates one with the same email in mixed case, then 409, still one account and no audit row', async () => {
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    await createAccount(ctx.db, { email: 'alice@example.com' })

    const res = await request(ctx.app)
      .post('/admin/accounts')
      .set('Authorization', bearer(superAdmin))
      .send({ email: 'Alice@Example.com', fullName: 'Second Alice' })

    expect(res.status).toBe(409)
    expect(await ctx.db.select({ email: accounts.email }).from(accounts)).not.toContainEqual({
      email: 'Alice@Example.com',
    })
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
