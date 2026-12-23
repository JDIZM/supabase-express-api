import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request, { type Test } from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  accounts,
  auditLogs,
  profiles,
  workspaceInvitations,
  workspaceMemberships,
  workspaces,
} from '@/schema.ts'
import {
  bearer,
  createAccount,
  createPendingInvitation,
  createWorkspaceWithAdminsAndMember,
  startApp,
} from '@/test-support/real-app.ts'

// An audited change and its audit_logs row succeed or fail together. Both halves are tested by
// planting a failure inside the database: at the audit insert, and at the commit of the change.

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
  // A sequence is not rolled back, so it shows that the planted failure is the one that ran.
  await ctx.db.$client.query(`
    create sequence refusals;
    create function refuse() returns trigger language plpgsql as $$
    begin
      perform nextval('refusals');
      raise exception 'refused by the test';
    end $$;
  `)
})

afterAll(async () => {
  await ctx?.stop()
})

/** Send the request with the trigger in place. `refused` says whether the trigger fired. */
async function sendRefused(createTrigger: string, table: string, send: () => Test) {
  await ctx.db.$client.query(`alter sequence refusals restart; ${createTrigger}`)
  try {
    const res = await send()
    const { rows } = await ctx.db.$client.query('select is_called from refusals')
    return { status: res.status, body: res.body, refused: rows[0].is_called as boolean }
  } finally {
    await ctx.db.$client.query(`drop trigger refuse on ${table}`)
  }
}

const INTERNAL_ERROR = {
  status: 500,
  body: { code: 500, error: 'INTERNAL_SERVER_ERROR', message: 'Internal server error' },
  refused: true,
}

const accountRow = (id: string) => ctx.db.select().from(accounts).where(eq(accounts.uuid, id))
const workspaceRow = (id: string) => ctx.db.select().from(workspaces).where(eq(workspaces.uuid, id))
const membershipRow = (id: string) =>
  ctx.db.select().from(workspaceMemberships).where(eq(workspaceMemberships.uuid, id))
const invitationRows = (workspaceId: string) =>
  ctx.db
    .select()
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.workspaceId, workspaceId))

interface Arranged {
  actor: string
  send: () => Test
  /** Every row the request would change. */
  read: () => Promise<unknown>
}

/** `changes` is the write the request makes: a deferred trigger on it fails the commit. */
const cases: { action: string; changes: [string, string]; arrange: () => Promise<Arranged> }[] = [
  {
    action: 'account_created',
    changes: ['insert', 'accounts'],
    arrange: async () => {
      const actor = await createAccount(ctx.db, { isSuperAdmin: true })
      const email = `${randomUUID()}@example.com`
      return {
        actor,
        send: () =>
          request(ctx.app)
            .post('/admin/accounts')
            .set('Authorization', bearer(actor))
            .send({ email, fullName: 'New Account' }),
        read: () => ctx.db.select().from(accounts).where(eq(accounts.email, email)),
      }
    },
  },
  {
    action: 'account_role_updated',
    changes: ['update', 'accounts'],
    arrange: async () => {
      const actor = await createAccount(ctx.db, { isSuperAdmin: true })
      const target = await createAccount(ctx.db)
      return {
        actor,
        send: () =>
          request(ctx.app)
            .put(`/admin/accounts/${target}/role`)
            .set('Authorization', bearer(actor))
            .send({ isSuperAdmin: true }),
        read: () => accountRow(target),
      }
    },
  },
  {
    action: 'account_status_updated',
    changes: ['update', 'accounts'],
    arrange: async () => {
      const actor = await createAccount(ctx.db, { isSuperAdmin: true })
      const target = await createAccount(ctx.db)
      return {
        actor,
        send: () =>
          request(ctx.app)
            .put(`/admin/accounts/${target}/status`)
            .set('Authorization', bearer(actor))
            .send({ status: 'suspended' }),
        read: () => accountRow(target),
      }
    },
  },
  {
    action: 'workspace_created',
    changes: ['insert', 'workspaces'],
    arrange: async () => {
      const actor = await createAccount(ctx.db)
      return {
        actor,
        send: () =>
          request(ctx.app)
            .post('/workspaces')
            .set('Authorization', bearer(actor))
            .send({ name: 'Refused' }),
        read: async () => [
          await ctx.db.select().from(workspaces).where(eq(workspaces.accountId, actor)),
          await ctx.db
            .select()
            .from(workspaceMemberships)
            .where(eq(workspaceMemberships.accountId, actor)),
          await ctx.db.select().from(profiles).where(eq(profiles.accountId, actor)),
        ],
      }
    },
  },
  {
    action: 'workspace_deleted',
    changes: ['delete', 'workspaces'],
    arrange: async () => {
      const { owner, workspaceId } = await createWorkspaceWithAdminsAndMember(ctx.db)
      return {
        actor: owner,
        send: () =>
          request(ctx.app).delete(`/workspaces/${workspaceId}`).set('Authorization', bearer(owner)),
        read: () => workspaceRow(workspaceId),
      }
    },
  },
  {
    action: 'workspace_owner_transferred',
    changes: ['update', 'workspaces'],
    arrange: async () => {
      const { owner, otherAdmin, workspaceId } = await createWorkspaceWithAdminsAndMember(ctx.db)
      return {
        actor: owner,
        send: () =>
          request(ctx.app)
            .put(`/workspaces/${workspaceId}/owner`)
            .set('Authorization', bearer(owner))
            .send({ accountId: otherAdmin }),
        read: () => workspaceRow(workspaceId),
      }
    },
  },
  {
    action: 'member_role_updated',
    changes: ['update', 'workspace_memberships'],
    arrange: async () => {
      const { owner, memberId, workspaceId } = await createWorkspaceWithAdminsAndMember(ctx.db)
      return {
        actor: owner,
        send: () =>
          request(ctx.app)
            .put(`/workspaces/${workspaceId}/members/${memberId}/role`)
            .set('Authorization', bearer(owner))
            .send({ role: 'admin' }),
        read: () => membershipRow(memberId),
      }
    },
  },
  {
    action: 'member_removed',
    changes: ['delete', 'workspace_memberships'],
    arrange: async () => {
      const { owner, member, memberId, workspaceId } = await createWorkspaceWithAdminsAndMember(
        ctx.db
      )
      return {
        actor: owner,
        send: () =>
          request(ctx.app)
            .delete(`/workspaces/${workspaceId}/members/${memberId}`)
            .set('Authorization', bearer(owner)),
        read: async () => [
          await membershipRow(memberId),
          await ctx.db.select().from(profiles).where(eq(profiles.accountId, member)),
        ],
      }
    },
  },
  {
    action: 'invitation_created',
    changes: ['insert', 'workspace_invitations'],
    arrange: async () => {
      const { owner, workspaceId } = await createWorkspaceWithAdminsAndMember(ctx.db)
      return {
        actor: owner,
        send: () =>
          request(ctx.app)
            .post(`/workspaces/${workspaceId}/members`)
            .set('Authorization', bearer(owner))
            .send({ email: `${randomUUID()}@example.com`, role: 'user' }),
        read: () => invitationRows(workspaceId),
      }
    },
  },
  {
    action: 'invitation_cancelled',
    changes: ['update', 'workspace_invitations'],
    arrange: async () => {
      const { owner, workspaceId } = await createWorkspaceWithAdminsAndMember(ctx.db)
      const { id } = await createPendingInvitation(ctx.db, {
        workspaceId,
        email: `${randomUUID()}@example.com`,
        createdBy: owner,
      })
      return {
        actor: owner,
        send: () =>
          request(ctx.app)
            .delete(`/workspaces/${workspaceId}/invitations/${id}`)
            .set('Authorization', bearer(owner)),
        read: () => invitationRows(workspaceId),
      }
    },
  },
  {
    // Accepting an invitation.
    action: 'member_added',
    changes: ['insert', 'workspace_memberships'],
    arrange: async () => {
      const { owner, workspaceId } = await createWorkspaceWithAdminsAndMember(ctx.db)
      const email = `${randomUUID()}@example.com`
      const invitee = await createAccount(ctx.db, { email })
      const { token } = await createPendingInvitation(ctx.db, {
        workspaceId,
        email,
        createdBy: owner,
      })
      return {
        actor: invitee,
        send: () =>
          request(ctx.app)
            .post('/invitations/accept')
            .set('Authorization', bearer(invitee, email))
            .send({ token }),
        read: async () => [
          await invitationRows(workspaceId),
          await ctx.db
            .select()
            .from(workspaceMemberships)
            .where(eq(workspaceMemberships.accountId, invitee)),
          await ctx.db.select().from(profiles).where(eq(profiles.accountId, invitee)),
        ],
      }
    },
  },
]

it('has a case for every audit action', async () => {
  // Imported here: the module loads config, which startApp() must set first.
  const { AUDIT_ACTIONS } = await import('@/services/auditLog.ts')

  expect(cases.map(({ action }) => action).sort()).toEqual(Object.values(AUDIT_ACTIONS).sort())
})

describe.each(cases)('$action', ({ action, changes: [event, table], arrange }) => {
  it('given the audit insert fails, when the change is requested, then 500 and nothing changes', async () => {
    const { send, read } = await arrange()
    const before = await read()

    const reply = await sendRefused(
      `create trigger refuse before insert on audit_logs
         for each row when (new.action = '${action}') execute function refuse()`,
      'audit_logs',
      send
    )

    expect(reply).toEqual(INTERNAL_ERROR)
    expect(await read()).toEqual(before)
  })

  it('given the change fails at commit, when the change is requested, then 500 and no audit row is written', async () => {
    const { actor, send } = await arrange()

    const reply = await sendRefused(
      `create constraint trigger refuse after ${event} on ${table}
         deferrable initially deferred for each row execute function refuse()`,
      table,
      send
    )

    expect(reply).toEqual(INTERNAL_ERROR)
    expect(await ctx.db.select().from(auditLogs).where(eq(auditLogs.actorId, actor))).toEqual([])
  })
})
