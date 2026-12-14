import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { profiles, workspaceInvitations, workspaceMemberships } from '@/schema.ts'
import {
  bearer,
  createAccount,
  createPendingInvitation,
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

const newEmail = () => `${randomUUID()}@example.com`

const deleteWorkspace = (workspaceId: string, admin: string) =>
  request(ctx.app).delete(`/workspaces/${workspaceId}`).set('Authorization', bearer(admin))

/** Every row that belongs to the workspace and must not outlive it. */
async function leftoversOf(workspaceId: string) {
  return {
    memberships: await ctx.db
      .select()
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId)),
    profiles: await ctx.db.select().from(profiles).where(eq(profiles.workspaceId, workspaceId)),
    invitations: await ctx.db
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.workspaceId, workspaceId)),
  }
}

const nothingLeft = { memberships: [], profiles: [], invitations: [] }

describe('workspace delete races', () => {
  it('given an accept and a delete of the same workspace at the same time, then no row outlives the workspace', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const admin = await createAccount(ctx.db)
      const workspaceId = await createWorkspace(ctx.db, admin)
      const email = newEmail()
      const invitee = await createAccount(ctx.db, { email })
      const { token } = await createPendingInvitation(ctx.db, {
        workspaceId,
        email,
        createdBy: admin,
      })

      const [deleted, accepted] = await Promise.all([
        deleteWorkspace(workspaceId, admin),
        request(ctx.app)
          .post('/invitations/accept')
          .set('Authorization', bearer(invitee, email))
          .send({ token }),
      ])

      expect(deleted.status).toBe(200)
      // Before the delete: 200, and the delete then removes the membership. After it: 404.
      expect([200, 404]).toContain(accepted.status)
      expect(await leftoversOf(workspaceId)).toEqual(nothingLeft)
    }
  })

  it('given a create and a delete of the same workspace at the same time, then no invitation outlives the workspace', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const admin = await createAccount(ctx.db)
      const workspaceId = await createWorkspace(ctx.db, admin)

      const [deleted, created] = await Promise.all([
        deleteWorkspace(workspaceId, admin),
        request(ctx.app)
          .post(`/workspaces/${workspaceId}/members`)
          .set('Authorization', bearer(admin))
          .send({ email: newEmail(), role: 'user' }),
      ])

      expect(deleted.status).toBe(200)
      // Before the delete: 201. During it: 404, the workspace is gone. After it: 403.
      expect([201, 403, 404]).toContain(created.status)
      expect(await leftoversOf(workspaceId)).toEqual(nothingLeft)
    }
  })
})
