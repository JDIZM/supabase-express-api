import { asc, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { profiles, workspaceMemberships, workspaces } from '@/schema.ts'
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

/** A workspace owned by `owner`, with a second admin and a super admin who is also an admin. */
async function ownedWorkspace() {
  const owner = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, owner)
  const otherAdmin = await createAccount(ctx.db)
  const otherAdminMembership = await addMember(ctx.db, workspaceId, otherAdmin, 'admin')
  const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
  await addMember(ctx.db, workspaceId, superAdmin, 'admin')
  const [ownerMembership] = await ctx.db
    .select()
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.accountId, owner))
  return {
    owner,
    ownerMembership: ownerMembership!.uuid,
    otherAdmin,
    otherAdminMembership,
    superAdmin,
    workspaceId,
  }
}

/** The workspace row and every membership and profile row of it, to compare before and after. */
async function rowsOf(workspaceId: string) {
  return {
    workspace: await ctx.db.select().from(workspaces).where(eq(workspaces.uuid, workspaceId)),
    memberships: await ctx.db
      .select()
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId))
      .orderBy(asc(workspaceMemberships.uuid)),
    profiles: await ctx.db
      .select()
      .from(profiles)
      .where(eq(profiles.workspaceId, workspaceId))
      .orderBy(asc(profiles.uuid)),
  }
}

async function roleOf(membershipId: string) {
  const [row] = await ctx.db
    .select({ role: workspaceMemberships.role })
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.uuid, membershipId))
  return row?.role
}

const deleteWorkspace = (id: string, as: string) =>
  request(ctx.app).delete(`/workspaces/${id}`).set('Authorization', bearer(as))

const setRole = (id: string, memberId: string, as: string, role: 'admin' | 'user') =>
  request(ctx.app)
    .put(`/workspaces/${id}/members/${memberId}/role`)
    .set('Authorization', bearer(as))
    .send({ role })

const removeMember = (id: string, memberId: string, as: string) =>
  request(ctx.app).delete(`/workspaces/${id}/members/${memberId}`).set('Authorization', bearer(as))

describe('an admin who is not the owner', () => {
  it('given a second admin, when deleting the workspace, then 403 and no row changes', async () => {
    const f = await ownedWorkspace()
    const before = await rowsOf(f.workspaceId)

    const res = await deleteWorkspace(f.workspaceId, f.otherAdmin)

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })

  it('given a second admin, when demoting the owner, then 403 and the owner stays admin', async () => {
    const f = await ownedWorkspace()
    const before = await rowsOf(f.workspaceId)

    const res = await setRole(f.workspaceId, f.ownerMembership, f.otherAdmin, 'user')

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })

  it('given a second admin, when removing the owner, then 403 and the owner stays a member', async () => {
    const f = await ownedWorkspace()
    const before = await rowsOf(f.workspaceId)

    const res = await removeMember(f.workspaceId, f.ownerMembership, f.otherAdmin)

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })

  it('given a second admin, when demoting another member, then the role changes', async () => {
    const f = await ownedWorkspace()
    const user = await addMember(ctx.db, f.workspaceId, await createAccount(ctx.db), 'admin')

    const res = await setRole(f.workspaceId, user, f.otherAdmin, 'user')

    expect(res.status).toBe(200)
    expect(await roleOf(user)).toBe('user')
  })

  it('given a second admin, when removing another member, then the membership is gone', async () => {
    const f = await ownedWorkspace()
    const user = await addMember(ctx.db, f.workspaceId, await createAccount(ctx.db), 'user')

    const res = await removeMember(f.workspaceId, user, f.otherAdmin)

    expect(res.status).toBe(200)
    expect(await roleOf(user)).toBeUndefined()
  })
})

describe('the owner', () => {
  it('given the owner, when deleting the workspace, then the workspace row is gone', async () => {
    const f = await ownedWorkspace()

    const res = await deleteWorkspace(f.workspaceId, f.owner)

    expect(res.status).toBe(200)
    expect((await rowsOf(f.workspaceId)).workspace).toEqual([])
  })

  it('given the owner and a second admin, when the owner demotes themself, then 403 and no row changes', async () => {
    const f = await ownedWorkspace()
    const before = await rowsOf(f.workspaceId)

    const res = await setRole(f.workspaceId, f.ownerMembership, f.owner, 'user')

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })

  it('given the owner and a second admin, when the owner removes themself, then 403 and no row changes', async () => {
    const f = await ownedWorkspace()
    const before = await rowsOf(f.workspaceId)

    const res = await removeMember(f.workspaceId, f.ownerMembership, f.owner)

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })

  it('given an owner whose membership is already user, when a second admin promotes them, then the role is admin', async () => {
    const f = await ownedWorkspace()
    await ctx.db
      .update(workspaceMemberships)
      .set({ role: 'user' })
      .where(eq(workspaceMemberships.uuid, f.ownerMembership))

    const res = await setRole(f.workspaceId, f.ownerMembership, f.otherAdmin, 'admin')

    expect(res.status).toBe(200)
    expect(await roleOf(f.ownerMembership)).toBe('admin')
  })
})

describe('a super admin who is an admin of the workspace', () => {
  it('given a super admin, when deleting the workspace, then the workspace row is gone', async () => {
    const f = await ownedWorkspace()

    const res = await deleteWorkspace(f.workspaceId, f.superAdmin)

    expect(res.status).toBe(200)
    expect((await rowsOf(f.workspaceId)).workspace).toEqual([])
  })

  it('given a super admin whose role here is user, when deleting the workspace, then 403 and no row changes', async () => {
    const f = await ownedWorkspace()
    const superUser = await createAccount(ctx.db, { isSuperAdmin: true })
    await addMember(ctx.db, f.workspaceId, superUser, 'user')
    const before = await rowsOf(f.workspaceId)

    const res = await deleteWorkspace(f.workspaceId, superUser)

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })

  it('given a super admin, when demoting the owner, then 403 and no row changes', async () => {
    const f = await ownedWorkspace()
    const before = await rowsOf(f.workspaceId)

    const res = await setRole(f.workspaceId, f.ownerMembership, f.superAdmin, 'user')

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })

  it('given a super admin, when removing the owner, then 403 and no row changes', async () => {
    const f = await ownedWorkspace()
    const before = await rowsOf(f.workspaceId)

    const res = await removeMember(f.workspaceId, f.ownerMembership, f.superAdmin)

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceId)).toEqual(before)
  })
})
