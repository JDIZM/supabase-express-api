import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accounts } from '@/schema.ts'
import { bearer, createAccount, startApp } from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>
let superAdmin: string

beforeAll(async () => {
  ctx = await startApp()
  superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
})

afterAll(async () => {
  await ctx?.stop()
})

const asSuperAdmin = (req: request.Test) => req.set('Authorization', bearer(superAdmin))

// The admin limiter counts failed requests, 20 per 15 minutes. Keep this file under that.
describe('admin write routes', () => {
  it('given an empty body, when creating an account, then 400 and no account is added', async () => {
    const before = await ctx.db.$count(accounts)

    const res = await asSuperAdmin(request(ctx.app).post('/admin/accounts')).send({})

    expect(res.status).toBe(400)
    expect(await ctx.db.$count(accounts)).toBe(before)
  })

  it('given a full name of only spaces, when creating an account, then 400 and no account is added', async () => {
    const before = await ctx.db.$count(accounts)

    const res = await asSuperAdmin(request(ctx.app).post('/admin/accounts')).send({
      email: 'blank-name@example.com',
      fullName: '   ',
    })

    expect(res.status).toBe(400)
    expect(await ctx.db.$count(accounts)).toBe(before)
  })

  it('given an account id that is not a uuid, when changing a status, then 400', async () => {
    const res = await asSuperAdmin(request(ctx.app).put('/admin/accounts/abc/status')).send({
      status: 'suspended',
    })

    expect(res.status).toBe(400)
  })

  it('given a status that does not exist, when changing a status, then 400 and the account is unchanged', async () => {
    const target = await createAccount(ctx.db)

    const res = await asSuperAdmin(request(ctx.app).put(`/admin/accounts/${target}/status`)).send({
      status: 'banned',
    })

    expect(res.status).toBe(400)
    const [row] = await ctx.db.select().from(accounts).where(eq(accounts.uuid, target))
    expect(row?.status).toBe('active')
  })

  it('given an isSuperAdmin that is not a boolean, when changing a role, then 400 and the account is unchanged', async () => {
    const target = await createAccount(ctx.db)

    const res = await asSuperAdmin(request(ctx.app).put(`/admin/accounts/${target}/role`)).send({
      isSuperAdmin: 'yes',
    })

    expect(res.status).toBe(400)
    const [row] = await ctx.db.select().from(accounts).where(eq(accounts.uuid, target))
    expect(row?.isSuperAdmin).toBe(false)
  })

  it('given an account that is not a super admin, when it sends a bad body, then 403 and not 400', async () => {
    const user = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .post('/admin/accounts')
      .set('Authorization', bearer(user))
      .send({})

    expect(res.status).toBe(403)
  })

  it('given an unknown account id, when changing a status, then 404', async () => {
    const res = await asSuperAdmin(
      request(ctx.app).put(`/admin/accounts/${randomUUID()}/status`)
    ).send({ status: 'suspended' })

    expect(res.status).toBe(404)
  })
})
