import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { accounts } from '@/schema.ts'
import { bearer, createAccount, startApp } from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

// The rule is global ("no active super admin left"), so each test starts with no accounts.
beforeEach(async () => {
  await ctx.db.delete(accounts)
})

const as = (accountId: string, method: 'role' | 'status', targetId: string, body: object) =>
  request(ctx.app)
    .put(`/admin/accounts/${targetId}/${method}`)
    .set('Authorization', bearer(accountId))
    .send(body)

const demote = (accountId: string, targetId: string) =>
  as(accountId, 'role', targetId, { isSuperAdmin: false })

const suspend = (accountId: string, targetId: string) =>
  as(accountId, 'status', targetId, { status: 'suspended' })

async function activeSuperAdmins() {
  const rows = await ctx.db.select().from(accounts).where(eq(accounts.isSuperAdmin, true))
  return rows.filter((row) => row.status === 'active')
}

// The admin limiter counts failed requests, 20 per 15 minutes. This file sends at most 8.
describe('the last active super admin', () => {
  it('given the only super admin, when they remove their own rights, then 400 and they stay a super admin', async () => {
    const only = await createAccount(ctx.db, { isSuperAdmin: true })

    const res = await demote(only, only)

    expect(res.status).toBe(400)
    expect(await activeSuperAdmins()).toHaveLength(1)
  })

  it('given the only super admin, when they suspend themself, then 400 and they stay active', async () => {
    const only = await createAccount(ctx.db, { isSuperAdmin: true })

    const res = await suspend(only, only)

    expect(res.status).toBe(400)
    expect(await activeSuperAdmins()).toHaveLength(1)
  })

  it('given the other super admin is suspended, when the active one removes their own rights, then 400', async () => {
    const active = await createAccount(ctx.db, { isSuperAdmin: true })
    const other = await createAccount(ctx.db, { isSuperAdmin: true })
    await ctx.db.update(accounts).set({ status: 'suspended' }).where(eq(accounts.uuid, other))

    const res = await demote(active, active)

    expect(res.status).toBe(400)
    expect(await activeSuperAdmins()).toHaveLength(1)
  })

  it('given two active super admins, when one removes their own rights, then 200 and the other remains', async () => {
    const first = await createAccount(ctx.db, { isSuperAdmin: true })
    const second = await createAccount(ctx.db, { isSuperAdmin: true })

    const res = await demote(first, first)

    expect(res.status).toBe(200)
    expect((await activeSuperAdmins()).map((row) => row.uuid)).toEqual([second])
  })

  it('given an account that is not a super admin, when a super admin suspends it, then 200', async () => {
    const admin = await createAccount(ctx.db, { isSuperAdmin: true })
    const user = await createAccount(ctx.db)

    const res = await suspend(admin, user)

    expect(res.status).toBe(200)
    expect(await activeSuperAdmins()).toHaveLength(1)
  })

  it('given two super admins who remove each other at once, when both requests run, then one succeeds and one super admin is left', async () => {
    // The race is timing, so one round can miss it. Several rounds make a missing lock show.
    for (let round = 0; round < 5; round++) {
      await ctx.db.delete(accounts)
      const first = await createAccount(ctx.db, { isSuperAdmin: true })
      const second = await createAccount(ctx.db, { isSuperAdmin: true })

      const results = await Promise.all([demote(first, second), demote(second, first)])

      // The loser is 400 (it reached the check) or 403 (the winner had already committed).
      const [winner, loser] = results.map((res) => res.status).sort()
      expect(winner).toBe(200)
      expect([400, 403]).toContain(loser)
      expect(await activeSuperAdmins()).toHaveLength(1)
    }
  })
})
