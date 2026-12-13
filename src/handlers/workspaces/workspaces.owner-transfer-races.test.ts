import { and, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { workspaceMemberships, workspaces } from '@/schema.ts'
import {
  addMember,
  bearer,
  createAccount,
  createWorkspace,
  startApp,
} from '@/test-support/real-app.ts'

// Races on their own file: a file has its own app, so these rounds get the whole request limit
// (100 for each 15 minutes). Fixtures go straight to the database; only the racing requests count.
const ROUNDS = 20

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

const transfer = (id: string, as: string, accountId: string) =>
  request(ctx.app)
    .put(`/workspaces/${id}/owner`)
    .set('Authorization', bearer(as))
    .send({ accountId })

/** Valid: the workspace is gone with no members left, or its owner is an admin member of it. */
async function stateOf(workspaceId: string) {
  const [workspace] = await ctx.db.select().from(workspaces).where(eq(workspaces.uuid, workspaceId))
  const members = await ctx.db
    .select()
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, workspaceId))
  if (!workspace) return members.length === 0 ? 'gone' : 'members outlived the workspace'
  const owner = members.find((m) => m.accountId === workspace.accountId)
  return owner?.role === 'admin' ? 'owner is an admin member' : 'owner is not an admin member'
}

describe('ownership transfer races', () => {
  it('given a transfer and a delete by the owner at the same time, then the workspace is gone or owned by an admin member', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const owner = await createAccount(ctx.db)
      const workspaceId = await createWorkspace(ctx.db, owner)
      const admin = await createAccount(ctx.db)
      await addMember(ctx.db, workspaceId, admin, 'admin')

      const [transferred, deleted] = await Promise.all([
        transfer(workspaceId, owner, admin),
        request(ctx.app).delete(`/workspaces/${workspaceId}`).set('Authorization', bearer(owner)),
      ])

      // Transfer first: the old owner may no longer delete (403). Delete first: 404 or 403.
      expect([
        [200, 403],
        [403, 200],
        [404, 200],
      ]).toContainEqual([transferred.status, deleted.status])
      expect(['gone', 'owner is an admin member']).toContain(await stateOf(workspaceId))
    }
  })

  it('given a transfer to an admin and a demotion of that admin at the same time, then the owner is an admin member', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const owner = await createAccount(ctx.db)
      const workspaceId = await createWorkspace(ctx.db, owner)
      const admin = await createAccount(ctx.db)
      const adminMembership = await addMember(ctx.db, workspaceId, admin, 'admin')

      const [transferred, demoted] = await Promise.all([
        transfer(workspaceId, owner, admin),
        request(ctx.app)
          .put(`/workspaces/${workspaceId}/members/${adminMembership}/role`)
          .set('Authorization', bearer(owner))
          .send({ role: 'user' }),
      ])

      // Transfer first: the new owner cannot be demoted (403). Demotion first: not an admin (400).
      expect([
        [200, 403],
        [400, 200],
      ]).toContainEqual([transferred.status, demoted.status])
      expect(await stateOf(workspaceId)).toBe('owner is an admin member')
      const [row] = await ctx.db
        .select({ role: workspaceMemberships.role })
        .from(workspaceMemberships)
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.accountId, admin)
          )
        )
      expect(row?.role).toBe(transferred.status === 200 ? 'admin' : 'user')
    }
  })
})
