import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { workspaceInvitations, workspaceMemberships } from '@/schema.ts'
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

/** A workspace with its admin, and a pending invitation for a person with an account. */
async function pendingInvitation() {
  const admin = await createAccount(ctx.db)
  const workspaceId = await createWorkspace(ctx.db, admin)
  const email = `${randomUUID()}@example.com`
  const invitee = await createAccount(ctx.db, { email })
  const { token, id } = await createPendingInvitation(ctx.db, {
    workspaceId,
    email,
    createdBy: admin,
  })
  return { admin, workspaceId, email, invitee, token, id }
}

const accept = (token: string, accountId: string, email: string) =>
  request(ctx.app)
    .post('/invitations/accept')
    .set('Authorization', bearer(accountId, email))
    .send({ token })

async function membershipsOf(workspaceId: string, accountId: string) {
  const rows = await ctx.db
    .select()
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, workspaceId))
  return rows.filter((m) => m.accountId === accountId)
}

async function statusOf(id: string) {
  const [row] = await ctx.db
    .select({ status: workspaceInvitations.status })
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.uuid, id))
  return row?.status
}

describe('accept races', () => {
  it('given two accepts of one invitation at the same time, then exactly one succeeds and one membership exists', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const f = await pendingInvitation()

      const answers = await Promise.all([
        accept(f.token, f.invitee, f.email),
        accept(f.token, f.invitee, f.email),
      ])

      expect(answers.map((r) => r.status).sort()).toEqual([200, 400])
      expect(await membershipsOf(f.workspaceId, f.invitee)).toHaveLength(1)
    }
  })

  it('given a cancel and an accept of one invitation at the same time, then the answers agree with the rows', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const f = await pendingInvitation()

      // Left alone, the cancel always wins. Starting it 0 to 4 ms later lets the accept win in
      // some rounds, so both outcomes are checked.
      const [cancelled, accepted] = await Promise.all([
        new Promise((resolve) => setTimeout(resolve, round % 5)).then(() =>
          request(ctx.app)
            .delete(`/workspaces/${f.workspaceId}/invitations/${f.id}`)
            .set('Authorization', bearer(f.admin))
        ),
        accept(f.token, f.invitee, f.email),
      ])

      // Exactly one wins, and a cancel that answered 200 leaves no member behind.
      expect([cancelled.status, accepted.status].sort()).toEqual(
        cancelled.status === 200 ? [200, 400] : [200, 404]
      )
      expect(await statusOf(f.id)).toBe(cancelled.status === 200 ? 'cancelled' : 'accepted')
      expect(await membershipsOf(f.workspaceId, f.invitee)).toHaveLength(
        accepted.status === 200 ? 1 : 0
      )
    }
  })
})
