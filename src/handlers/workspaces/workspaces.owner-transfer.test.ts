import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accounts, workspaceMemberships, workspaces } from '@/schema.ts'
import {
  addMember,
  bearer,
  createAccount,
  createWorkspace,
  startApp,
} from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

/** A workspace owned by `owner`, with a second admin, a user-role member and a super admin who is an admin. */
async function ownedWorkspace() {
  const owner = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, owner)
  const otherAdmin = await createAccount(ctx.db)
  await addMember(ctx.db, workspaceId, otherAdmin, 'admin')
  const member = await createAccount(ctx.db)
  await addMember(ctx.db, workspaceId, member, 'user')
  const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
  await addMember(ctx.db, workspaceId, superAdmin, 'admin')
  return { owner, otherAdmin, member, superAdmin, workspaceId }
}

async function ownerOf(workspaceId: string) {
  const [row] = await ctx.db
    .select({ accountId: workspaces.accountId })
    .from(workspaces)
    .where(eq(workspaces.uuid, workspaceId))
  return row?.accountId
}

async function membershipOf(workspaceId: string, accountId: string) {
  const [row] = await ctx.db
    .select()
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId)
      )
    )
  return row
}

const transfer = (id: string, as: string, accountId: string) =>
  request(ctx.app)
    .put(`/workspaces/${id}/owner`)
    .set('Authorization', bearer(as))
    .send({ accountId })

const refusal = {
  code: 400,
  error: 'BAD_REQUEST',
  message: 'The new owner must be an active admin of this workspace',
}

describe('a transfer that goes through', () => {
  it('given the owner, when they transfer to another admin, then the other admin owns the workspace', async () => {
    const f = await ownedWorkspace()

    const res = await transfer(f.workspaceId, f.owner, f.otherAdmin)

    expect(res.status).toBe(200)
    expect(await ownerOf(f.workspaceId)).toBe(f.otherAdmin)
  })

  it('given a super admin who is an admin, when they transfer to another admin, then the other admin owns the workspace', async () => {
    const f = await ownedWorkspace()

    const res = await transfer(f.workspaceId, f.superAdmin, f.otherAdmin)

    expect(res.status).toBe(200)
    expect(await ownerOf(f.workspaceId)).toBe(f.otherAdmin)
  })

  it('given a transfer, when the new owner deletes the workspace, then the workspace row is gone', async () => {
    const f = await ownedWorkspace()
    await transfer(f.workspaceId, f.owner, f.otherAdmin)

    const res = await request(ctx.app)
      .delete(`/workspaces/${f.workspaceId}`)
      .set('Authorization', bearer(f.otherAdmin))

    expect(res.status).toBe(200)
    expect(await ownerOf(f.workspaceId)).toBeUndefined()
  })

  it('given a transfer, when an admin demotes the old owner, then the old owner is a user', async () => {
    const f = await ownedWorkspace()
    await transfer(f.workspaceId, f.owner, f.otherAdmin)
    const oldOwner = await membershipOf(f.workspaceId, f.owner)

    const res = await request(ctx.app)
      .put(`/workspaces/${f.workspaceId}/members/${oldOwner!.uuid}/role`)
      .set('Authorization', bearer(f.otherAdmin))
      .send({ role: 'user' })

    expect(res.status).toBe(200)
    expect((await membershipOf(f.workspaceId, f.owner))?.role).toBe('user')
  })

  it('given a transfer, when the old owner demotes the new owner, then 403 and the new owner stays admin', async () => {
    const f = await ownedWorkspace()
    await transfer(f.workspaceId, f.owner, f.otherAdmin)
    const newOwner = await membershipOf(f.workspaceId, f.otherAdmin)

    const res = await request(ctx.app)
      .put(`/workspaces/${f.workspaceId}/members/${newOwner!.uuid}/role`)
      .set('Authorization', bearer(f.owner))
      .send({ role: 'user' })

    expect(res.status).toBe(403)
    expect((await membershipOf(f.workspaceId, f.otherAdmin))?.role).toBe('admin')
  })

  it('given a transfer, when the old owner removes the new owner, then 403 and the new owner stays a member', async () => {
    const f = await ownedWorkspace()
    await transfer(f.workspaceId, f.owner, f.otherAdmin)
    const newOwner = await membershipOf(f.workspaceId, f.otherAdmin)

    const res = await request(ctx.app)
      .delete(`/workspaces/${f.workspaceId}/members/${newOwner!.uuid}`)
      .set('Authorization', bearer(f.owner))

    expect(res.status).toBe(403)
    expect(await membershipOf(f.workspaceId, f.otherAdmin)).toBeDefined()
  })

  it('given the owner, when they name themself, then 200 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()

    const res = await transfer(f.workspaceId, f.owner, f.owner)

    expect(res.status).toBe(200)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })
})

describe('a caller who may not transfer', () => {
  it('given an admin who is not the owner, when they transfer to themself, then 403 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()

    const res = await transfer(f.workspaceId, f.otherAdmin, f.otherAdmin)

    expect(res.status).toBe(403)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })

  it('given a user-role member, when they transfer to an admin, then 403 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()

    const res = await transfer(f.workspaceId, f.member, f.otherAdmin)

    expect(res.status).toBe(403)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })

  it('given a super admin whose role here is user, when they transfer to an admin, then 403 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()
    const superUser = await createAccount(ctx.db, { isSuperAdmin: true })
    await addMember(ctx.db, f.workspaceId, superUser, 'user')

    const res = await transfer(f.workspaceId, superUser, f.otherAdmin)

    expect(res.status).toBe(403)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })

  it('given a suspended owner, when they transfer to another admin, then 403 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()
    await ctx.db.update(accounts).set({ status: 'suspended' }).where(eq(accounts.uuid, f.owner))

    const res = await transfer(f.workspaceId, f.owner, f.otherAdmin)

    expect(res.status).toBe(403)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })

  it('given the owner of another workspace, when they transfer this one to themself, then 403 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()
    const outsider = await createAccount(ctx.db)
    await createWorkspace(ctx.db, outsider)

    const res = await transfer(f.workspaceId, outsider, outsider)

    expect(res.status).toBe(403)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })
})

describe('a new owner who may not own the workspace', () => {
  it('given a user-role member, when the owner transfers to them, then 400 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()

    const res = await transfer(f.workspaceId, f.owner, f.member)

    expect(res.status).toBe(400)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })

  it('given a suspended admin, when the owner transfers to them, then 400 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()
    await ctx.db
      .update(accounts)
      .set({ status: 'suspended' })
      .where(eq(accounts.uuid, f.otherAdmin))

    const res = await transfer(f.workspaceId, f.owner, f.otherAdmin)

    expect(res.status).toBe(400)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })

  it('given an unknown account id, when the owner transfers to it, then 400 and the owner is unchanged', async () => {
    const f = await ownedWorkspace()

    const res = await transfer(f.workspaceId, f.owner, randomUUID())

    expect(res.status).toBe(400)
    expect(res.body).toEqual(refusal)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })

  it('given an admin of another workspace, when the owner transfers to them, then the same reply as an unknown id and the owner is unchanged', async () => {
    const f = await ownedWorkspace()
    const elsewhere = await createAccount(ctx.db)
    await createWorkspace(ctx.db, elsewhere)

    const res = await transfer(f.workspaceId, f.owner, elsewhere)

    expect(res.status).toBe(400)
    expect(res.body).toEqual(refusal)
    expect(await ownerOf(f.workspaceId)).toBe(f.owner)
  })
})
