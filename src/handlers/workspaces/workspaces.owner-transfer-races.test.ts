import { and, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { workspaceMemberships, workspaces } from '@/schema.ts'
import {
  addMember,
  bearer,
  createAccount,
  createWorkspace,
  startApp,
} from '@/test-support/real-app.ts'

// Each test runs 20 rounds of racing requests; on a busy machine that passes 5 seconds.
vi.setConfig({ testTimeout: 20_000 })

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

  it('given a super admin waiting on the workspace lock, when their membership is demoted before the lock is released, then 403 and the owner is unchanged', async () => {
    const owner = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, owner)
    const admin = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceId, admin, 'admin')
    const superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
    const superMembership = await addMember(ctx.db, workspaceId, superAdmin, 'admin')
    const holder = await ctx.db.$client.connect()

    // isAuthorized sees an admin; the demotion lands while the transfer waits for the lock.
    let pending
    try {
      await holder.query('begin')
      await holder.query('select 1 from workspaces where uuid = $1 for update', [workspaceId])
      pending = transfer(workspaceId, superAdmin, admin).then((res) => res)
      await untilWaitingOnLock()
      await holder.query(`update workspace_memberships set role = 'user' where uuid = $1`, [
        superMembership,
      ])
      await holder.query('commit')
    } finally {
      await holder.query('rollback') // a no-op after the commit; releases the lock after a failure
      holder.release()
    }
    const res = await pending

    expect(res.status).toBe(403)
    const [row] = await ctx.db.select().from(workspaces).where(eq(workspaces.uuid, workspaceId))
    expect(row?.accountId).toBe(owner)
  })
})

/**
 * Resolve once a session of this database is blocked on a lock. Poll from the pool, outside the
 * holder's transaction: pg_stat_activity is read once per transaction, so polls inside it never
 * see the request arrive.
 */
async function untilWaitingOnLock() {
  // Fails the test rather than hanging it if the request never blocks.
  for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
    const { rows } = await ctx.db.$client.query(
      `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
    )
    if (rows.length > 0) return
  }
  throw new Error('The request never waited on the workspace lock')
}
