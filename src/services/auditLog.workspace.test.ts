import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { auditLogs, workspaceInvitations } from '@/schema.ts'
import {
  addMember,
  bearer,
  createAccount,
  createPendingInvitation,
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

/** The audit rows of one action in one workspace. */
const rowsOf = (workspaceId: string, action: string) =>
  ctx.db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.action, action)))

/** A workspace with an owner (admin), a second admin and a user-role member. */
async function setup() {
  const owner = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, owner)
  const otherAdmin = await createAccount(ctx.db)
  await addMember(ctx.db, workspaceId, otherAdmin, 'admin')
  const member = await createAccount(ctx.db)
  const memberId = await addMember(ctx.db, workspaceId, member, 'user')
  return { owner, otherAdmin, member, memberId, workspaceId }
}

describe('workspace changes are audited', () => {
  it('given a signed-in account, when it creates a workspace, then workspace_created names the account and the workspace', async () => {
    const account = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .post('/workspaces')
      .set('Authorization', bearer(account))
      .send({ name: 'Audited' })
    const workspaceId = res.body.data.workspace.uuid

    const [row] = await rowsOf(workspaceId, 'workspace_created')
    expect(row).toMatchObject({ actorId: account, entityType: 'workspace', entityId: workspaceId })
  })

  it('given an owner, when it deletes the workspace, then workspace_deleted survives the workspace', async () => {
    const { owner, workspaceId } = await setup()

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceId}`)
      .set('Authorization', bearer(owner))
    expect(res.status).toBe(200)

    const [row] = await rowsOf(workspaceId, 'workspace_deleted')
    expect(row).toMatchObject({ actorId: owner, entityId: workspaceId })
  })

  it('given an owner and another admin, when ownership moves, then workspace_owner_transferred names both', async () => {
    const { owner, otherAdmin, workspaceId } = await setup()

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceId}/owner`)
      .set('Authorization', bearer(owner))
      .send({ accountId: otherAdmin })
    expect(res.status).toBe(200)

    const [row] = await rowsOf(workspaceId, 'workspace_owner_transferred')
    expect(row).toMatchObject({
      actorId: owner,
      targetId: otherAdmin,
      details: { previousOwnerId: owner },
    })
  })

  it('given the current owner is named, when the transfer changes nothing, then no row is written', async () => {
    const { owner, workspaceId } = await setup()

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceId}/owner`)
      .set('Authorization', bearer(owner))
      .send({ accountId: owner })
    expect(res.status).toBe(200)

    expect(await rowsOf(workspaceId, 'workspace_owner_transferred')).toEqual([])
  })
})

describe('member changes are audited', () => {
  it('given a user-role member, when an admin promotes them, then member_role_updated holds the old and new role', async () => {
    const { owner, member, memberId, workspaceId } = await setup()

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceId}/members/${memberId}/role`)
      .set('Authorization', bearer(owner))
      .send({ role: 'admin' })
    expect(res.status).toBe(200)

    const [row] = await rowsOf(workspaceId, 'member_role_updated')
    expect(row).toMatchObject({
      actorId: owner,
      targetId: member,
      entityId: memberId,
      details: { oldRole: 'user', newRole: 'admin' },
    })
  })

  it('given a member, when an admin sets the role they already have, then 200 and no member_role_updated row', async () => {
    const { owner, memberId, workspaceId } = await setup()

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceId}/members/${memberId}/role`)
      .set('Authorization', bearer(owner))
      .send({ role: 'user' })
    expect(res.status).toBe(200)

    expect(await rowsOf(workspaceId, 'member_role_updated')).toEqual([])
  })

  it('given a member, when an admin removes them, then member_removed names the admin and the member', async () => {
    const { owner, member, memberId, workspaceId } = await setup()

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceId}/members/${memberId}`)
      .set('Authorization', bearer(owner))
    expect(res.status).toBe(200)

    const [row] = await rowsOf(workspaceId, 'member_removed')
    expect(row).toMatchObject({ actorId: owner, targetId: member, entityId: memberId })
  })

  it('given the last admin, when removal is refused, then no member_removed row is written', async () => {
    const owner = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, owner)
    const [membership] = await ctx.db.query.workspaceMemberships.findMany({
      where: (m, { eq }) => eq(m.workspaceId, workspaceId),
    })

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceId}/members/${membership!.uuid}`)
      .set('Authorization', bearer(owner))
    expect(res.status).toBe(403)

    expect(await rowsOf(workspaceId, 'member_removed')).toEqual([])
  })
})

describe('invitation changes are audited', () => {
  it('given an admin, when they invite an email, then invitation_created holds the email and role', async () => {
    const { owner, workspaceId } = await setup()
    const email = `${randomUUID()}@example.com`

    const res = await request(ctx.app)
      .post(`/workspaces/${workspaceId}/members`)
      .set('Authorization', bearer(owner))
      .send({ email, role: 'user' })
    expect(res.status).toBe(201)

    const [row] = await rowsOf(workspaceId, 'invitation_created')
    expect(row).toMatchObject({
      actorId: owner,
      entityId: res.body.data.invitation.uuid,
      details: { email, role: 'user' },
    })
  })

  it('given an invitation, when it is created, then its audit row holds neither the token nor its hash', async () => {
    const { owner, workspaceId } = await setup()

    const res = await request(ctx.app)
      .post(`/workspaces/${workspaceId}/members`)
      .set('Authorization', bearer(owner))
      .send({ email: `${randomUUID()}@example.com`, role: 'user' })

    const { token, invitation } = res.body.data
    const [stored] = await ctx.db
      .select({ tokenHash: workspaceInvitations.tokenHash })
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.uuid, invitation.uuid))
    const [row] = await rowsOf(workspaceId, 'invitation_created')
    expect(token).toEqual(expect.any(String))
    expect(JSON.stringify(row)).not.toContain(token)
    expect(JSON.stringify(row)).not.toContain(stored!.tokenHash)
  })

  it('given a pending invitation, when an admin cancels it, then invitation_cancelled names the admin', async () => {
    const { owner, workspaceId } = await setup()
    const { id } = await createPendingInvitation(ctx.db, {
      workspaceId,
      email: `${randomUUID()}@example.com`,
      createdBy: owner,
    })

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceId}/invitations/${id}`)
      .set('Authorization', bearer(owner))
    expect(res.status).toBe(200)

    const [row] = await rowsOf(workspaceId, 'invitation_cancelled')
    expect(row).toMatchObject({ actorId: owner, entityId: id })
  })

  it('given an invitation, when the invitee accepts, then member_added names the invitee', async () => {
    const { owner, workspaceId } = await setup()
    const email = `${randomUUID()}@example.com`
    const invitee = await createAccount(ctx.db, { email })
    const { token, id } = await createPendingInvitation(ctx.db, {
      workspaceId,
      email,
      createdBy: owner,
    })

    const res = await request(ctx.app)
      .post('/invitations/accept')
      .set('Authorization', bearer(invitee, email))
      .send({ token })
    expect(res.status).toBe(200)

    const [row] = await rowsOf(workspaceId, 'member_added')
    expect(row).toMatchObject({
      actorId: invitee,
      targetId: invitee,
      entityType: 'membership',
      details: { role: 'user', invitedBy: owner, invitationId: id },
    })
    expect(row!.entityId).toBe(res.body.data.membership.uuid)
  })
})
