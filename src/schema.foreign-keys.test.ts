import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  accounts,
  auditLogs,
  profiles,
  workspaceInvitations,
  workspaceMemberships,
  workspaces,
} from '@/schema.ts'
import {
  addMember,
  createAccount,
  createPendingInvitation,
  createWorkspace,
  startApp,
} from '@/test-support/real-app.ts'

// Postgres enforces these, so the tests write to the database directly.

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

it('given an account that owns a workspace, when the account is deleted, then Postgres refuses and the account stays', async () => {
  const owner = await createAccount(ctx.db)
  await createWorkspace(ctx.db, owner)

  await expect(ctx.db.delete(accounts).where(eq(accounts.uuid, owner))).rejects.toMatchObject({
    cause: { code: '23503' },
  })

  expect(await ctx.db.select().from(accounts).where(eq(accounts.uuid, owner))).toHaveLength(1)
})

it('given a member of a workspace they do not own, when the account is deleted, then their membership and profile go with it', async () => {
  const owner = await createAccount(ctx.db)
  const member = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, owner)
  await addMember(ctx.db, workspaceId, member, 'user')

  await ctx.db.delete(accounts).where(eq(accounts.uuid, member))

  expect(
    await ctx.db
      .select()
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.accountId, member))
  ).toHaveLength(0)
  expect(await ctx.db.select().from(profiles).where(eq(profiles.accountId, member))).toHaveLength(0)
})

it('given a workspace with a member and an invitation, when the workspace is deleted, then its memberships, profiles and invitations go with it', async () => {
  const owner = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, owner)
  await createPendingInvitation(ctx.db, { workspaceId, email: 'new@example.com', createdBy: owner })

  await ctx.db.delete(workspaces).where(eq(workspaces.uuid, workspaceId))

  expect(
    await ctx.db
      .select()
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId))
  ).toHaveLength(0)
  expect(
    await ctx.db.select().from(profiles).where(eq(profiles.workspaceId, workspaceId))
  ).toHaveLength(0)
  expect(
    await ctx.db
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.workspaceId, workspaceId))
  ).toHaveLength(0)
})

it('given a membership for an account that does not exist, when it is inserted, then Postgres refuses', async () => {
  const owner = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, owner)

  await expect(
    ctx.db
      .insert(workspaceMemberships)
      .values({ workspaceId, accountId: randomUUID(), role: 'user' })
  ).rejects.toMatchObject({ cause: { code: '23503' } })
})

it('given an audit row about an account, when the account and its workspace are deleted, then the audit row stays', async () => {
  const owner = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, owner)
  const [log] = await ctx.db
    .insert(auditLogs)
    .values({
      action: 'workspace_deleted',
      entityType: 'workspace',
      entityId: workspaceId,
      actorId: owner,
      actorEmail: 'owner@example.com',
      workspaceId,
    })
    .returning()

  await ctx.db.delete(workspaces).where(eq(workspaces.uuid, workspaceId))
  await ctx.db.delete(accounts).where(eq(accounts.uuid, owner))

  expect(await ctx.db.select().from(auditLogs).where(eq(auditLogs.uuid, log!.uuid))).toHaveLength(1)
})
