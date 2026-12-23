import { createHash, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accounts, profiles, workspaceInvitations, workspaceMemberships } from '@/schema.ts'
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

const newEmail = () => `${randomUUID()}@example.com`

/** An account with its email, so a test can sign in with that email claim. */
async function person() {
  const email = newEmail()
  return { id: await createAccount(ctx.db, { email }), email }
}

/** A workspace with its admin. */
async function workspace() {
  const admin = await createAccount(ctx.db)
  return { admin, id: await createWorkspace(ctx.db, admin) }
}

/** Invite through the API, as an admin does. Returns the token and the invitation id. */
async function invite(ws: { admin: string; id: string }, email: string, role = 'user') {
  const res = await request(ctx.app)
    .post(`/workspaces/${ws.id}/members`)
    .set('Authorization', bearer(ws.admin))
    .send({ email, role })
  expect(res.status).toBe(201)
  return { token: res.body.data.token as string, id: res.body.data.invitation.uuid as string }
}

const accept = (token: string, accountId: string, email?: string) =>
  request(ctx.app)
    .post('/invitations/accept')
    .set('Authorization', bearer(accountId, email))
    .send({ token })

async function invitationsOf(workspaceId: string) {
  return ctx.db
    .select()
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.workspaceId, workspaceId))
    .orderBy(asc(workspaceInvitations.uuid))
}

async function invitation(id: string) {
  const [row] = await ctx.db
    .select()
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.uuid, id))
  return row
}

async function membershipsOf(workspaceId: string) {
  return ctx.db
    .select()
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, workspaceId))
}

async function profilesOf(workspaceId: string) {
  return ctx.db.select().from(profiles).where(eq(profiles.workspaceId, workspaceId))
}

async function isMember(workspaceId: string, accountId: string) {
  return (await membershipsOf(workspaceId)).some((m) => m.accountId === accountId)
}

const setInvitation = (id: string, values: Partial<typeof workspaceInvitations.$inferInsert>) =>
  ctx.db.update(workspaceInvitations).set(values).where(eq(workspaceInvitations.uuid, id))

describe('create an invitation', () => {
  it('given an admin, when inviting an email that has an account, then a pending invitation exists and no membership', async () => {
    const ws = await workspace()
    const invitee = await person()

    await invite(ws, invitee.email)

    expect((await invitationsOf(ws.id)).map((i) => [i.email, i.status])).toEqual([
      [invitee.email, 'pending'],
    ])
    expect(await isMember(ws.id, invitee.id)).toBe(false)
  })

  it('given an admin, when inviting an email with an account and one without, then both answers have the same shape', async () => {
    const ws = await workspace()
    const withAccount = await person()

    const answers = await Promise.all(
      [withAccount.email, newEmail()].map((email) =>
        request(ctx.app)
          .post(`/workspaces/${ws.id}/members`)
          .set('Authorization', bearer(ws.admin))
          .send({ email, role: 'user' })
      )
    )

    const shape = (res: request.Response) => ({
      status: res.status,
      message: res.body.message,
      keys: Object.keys(res.body.data).sort(),
      invitationKeys: Object.keys(res.body.data.invitation).sort(),
    })
    expect(shape(answers[0]!)).toEqual(shape(answers[1]!))
  })

  it('given a user who is not an admin, when inviting, then 403 and no invitation is stored', async () => {
    const ws = await workspace()
    const user = await createAccount(ctx.db)
    await addMember(ctx.db, ws.id, user, 'user')

    const res = await request(ctx.app)
      .post(`/workspaces/${ws.id}/members`)
      .set('Authorization', bearer(user))
      .send({ email: newEmail(), role: 'admin' })

    expect(res.status).toBe(403)
    expect(await invitationsOf(ws.id)).toEqual([])
  })

  // The role column is text, so a hand-edited row can hold any string. A role must match exactly:
  // 'adm' and '' are substrings of 'admin' and must not count as admin.
  it.each(['adm', ''])(
    'given a member whose stored role is %j, when inviting, then 403 and no invitation is stored',
    async (role) => {
      const ws = await workspace()
      const member = await createAccount(ctx.db)
      const membershipId = await addMember(ctx.db, ws.id, member, 'user')
      await ctx.db.$client.query('update workspace_memberships set role = $1 where uuid = $2', [
        role,
        membershipId,
      ])

      const res = await request(ctx.app)
        .post(`/workspaces/${ws.id}/members`)
        .set('Authorization', bearer(member))
        .send({ email: newEmail(), role: 'user' })

      expect(res.status).toBe(403)
      expect(await invitationsOf(ws.id)).toEqual([])
    }
  )

  it('given an admin of A, when inviting into B, then 403 and B has no invitation', async () => {
    const a = await workspace()
    const b = await workspace()

    const res = await request(ctx.app)
      .post(`/workspaces/${b.id}/members`)
      .set('Authorization', bearer(a.admin))
      .send({ email: newEmail(), role: 'admin' })

    expect(res.status).toBe(403)
    expect(await invitationsOf(b.id)).toEqual([])
  })

  it('given a role that does not exist, when inviting, then 400 and no invitation is stored', async () => {
    const ws = await workspace()

    const res = await request(ctx.app)
      .post(`/workspaces/${ws.id}/members`)
      .set('Authorization', bearer(ws.admin))
      .send({ email: newEmail(), role: 'owner' })

    expect(res.status).toBe(400)
    expect(await invitationsOf(ws.id)).toEqual([])
  })

  it('given a pending invitation, when inviting the same email in other case, then 409 and one invitation remains', async () => {
    const ws = await workspace()
    const email = newEmail()
    await invite(ws, email)

    const res = await request(ctx.app)
      .post(`/workspaces/${ws.id}/members`)
      .set('Authorization', bearer(ws.admin))
      .send({ email: email.toUpperCase(), role: 'user' })

    expect(res.status).toBe(409)
    expect(await invitationsOf(ws.id)).toHaveLength(1)
  })

  it('given a member of the workspace, when inviting their email in other case, then 409 and no invitation is stored', async () => {
    const ws = await workspace()
    const member = await person()
    await addMember(ctx.db, ws.id, member.id, 'user')

    const res = await request(ctx.app)
      .post(`/workspaces/${ws.id}/members`)
      .set('Authorization', bearer(ws.admin))
      .send({ email: member.email.toUpperCase(), role: 'admin' })

    expect(res.status).toBe(409)
    expect(await invitationsOf(ws.id)).toEqual([])
  })

  it('given an expired pending invitation, when inviting the same email, then a new pending one replaces it', async () => {
    const ws = await workspace()
    const email = newEmail()
    const old = await invite(ws, email)
    await setInvitation(old.id, { expiresAt: new Date(Date.now() - 1000) })

    const fresh = await invite(ws, email)

    expect((await invitation(old.id))?.status).toBe('expired')
    expect((await invitation(fresh.id))?.status).toBe('pending')
  })

  it('given a new invitation, when it is stored, then the row holds the SHA-256 of the token and not the token', async () => {
    const ws = await workspace()

    const { token, id } = await invite(ws, newEmail())

    // 32 random bytes in base64url: guessing is not practical.
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const row = await invitation(id)
    expect(row?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(JSON.stringify(row)).not.toContain(token)
  })
})

describe('list invitations', () => {
  it('given pending invitations in A and B, when an admin of A lists A, then only the invitation of A is returned', async () => {
    const a = await workspace()
    const b = await workspace()
    const inA = await invite(a, newEmail())
    await invite(b, newEmail())

    const res = await request(ctx.app)
      .get(`/workspaces/${a.id}/invitations`)
      .set('Authorization', bearer(a.admin))

    expect(res.status).toBe(200)
    expect(res.body.data.invitations.map((i: { uuid: string }) => i.uuid)).toEqual([inA.id])
  })

  it('given a cancelled and an expired invitation, when an admin lists, then neither is returned', async () => {
    const ws = await workspace()
    const cancelled = await invite(ws, newEmail())
    const expired = await invite(ws, newEmail())
    await setInvitation(cancelled.id, { status: 'cancelled' })
    await setInvitation(expired.id, { expiresAt: new Date(Date.now() - 1000) })

    const res = await request(ctx.app)
      .get(`/workspaces/${ws.id}/invitations`)
      .set('Authorization', bearer(ws.admin))

    expect(res.status).toBe(200)
    expect(res.body.data.invitations).toEqual([])
  })

  it('given a user who is not an admin, when listing, then 403', async () => {
    const ws = await workspace()
    const user = await createAccount(ctx.db)
    await addMember(ctx.db, ws.id, user, 'user')

    const res = await request(ctx.app)
      .get(`/workspaces/${ws.id}/invitations`)
      .set('Authorization', bearer(user))

    expect(res.status).toBe(403)
  })

  it('given an admin of A, when listing B, then 403', async () => {
    const a = await workspace()
    const b = await workspace()
    await invite(b, newEmail())

    const res = await request(ctx.app)
      .get(`/workspaces/${b.id}/invitations`)
      .set('Authorization', bearer(a.admin))

    expect(res.status).toBe(403)
    expect(res.body.data).toBeUndefined()
  })
})

describe('cancel an invitation', () => {
  it('given a pending invitation, when an admin cancels it, then its status is cancelled', async () => {
    const ws = await workspace()
    const { id } = await invite(ws, newEmail())

    const res = await request(ctx.app)
      .delete(`/workspaces/${ws.id}/invitations/${id}`)
      .set('Authorization', bearer(ws.admin))

    expect(res.status).toBe(200)
    expect((await invitation(id))?.status).toBe('cancelled')
  })

  it('given an invitation of A, when an admin of B cancels it through B, then 404 and the row does not change', async () => {
    const a = await workspace()
    const b = await workspace()
    const { id } = await invite(a, newEmail())
    const before = await invitation(id)

    const res = await request(ctx.app)
      .delete(`/workspaces/${b.id}/invitations/${id}`)
      .set('Authorization', bearer(b.admin))

    expect(res.status).toBe(404)
    expect(await invitation(id)).toEqual(before)
  })

  it('given an accepted invitation, when an admin cancels it, then 404 and it stays accepted', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token, id } = await invite(ws, invitee.email)
    await accept(token, invitee.id, invitee.email)

    const res = await request(ctx.app)
      .delete(`/workspaces/${ws.id}/invitations/${id}`)
      .set('Authorization', bearer(ws.admin))

    expect(res.status).toBe(404)
    expect((await invitation(id))?.status).toBe('accepted')
  })

  it('given a user who is not an admin, when cancelling, then 403 and the row does not change', async () => {
    const ws = await workspace()
    const user = await createAccount(ctx.db)
    await addMember(ctx.db, ws.id, user, 'user')
    const { id } = await invite(ws, newEmail())

    const res = await request(ctx.app)
      .delete(`/workspaces/${ws.id}/invitations/${id}`)
      .set('Authorization', bearer(user))

    expect(res.status).toBe(403)
    expect((await invitation(id))?.status).toBe('pending')
  })
})

describe('accept an invitation', () => {
  it('given a pending invitation, when the invitee accepts with the invited email, then the membership, profile and status are written', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token, id } = await invite(ws, invitee.email, 'admin')

    const res = await accept(token, invitee.id, invitee.email)

    expect(res.status).toBe(200)
    const membership = (await membershipsOf(ws.id)).find((m) => m.accountId === invitee.id)
    expect(membership?.role).toBe('admin')
    expect((await profilesOf(ws.id)).some((p) => p.accountId === invitee.id)).toBe(true)
    expect((await invitation(id))?.status).toBe('accepted')
  })

  it('given an email claim in other case, when the invitee accepts, then the membership is created', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token } = await invite(ws, invitee.email)

    const res = await accept(token, invitee.id, invitee.email.toUpperCase())

    expect(res.status).toBe(200)
    expect(await isMember(ws.id, invitee.id)).toBe(true)
  })

  it('given a signed-in user with a different email, when accepting, then 403, no membership and the invitation stays pending', async () => {
    const ws = await workspace()
    const { token, id } = await invite(ws, newEmail())
    const other = await person()

    const res = await accept(token, other.id, other.email)

    expect(res.status).toBe(403)
    expect(await isMember(ws.id, other.id)).toBe(false)
    expect((await invitation(id))?.status).toBe('pending')
  })

  it('given a token without an email claim, when accepting, then 403 and no membership', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token } = await invite(ws, invitee.email)

    const res = await accept(token, invitee.id)

    expect(res.status).toBe(403)
    expect(await isMember(ws.id, invitee.id)).toBe(false)
  })

  it('given a token without an email claim and the invitee email in the body, when accepting, then 403 and no membership', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token } = await invite(ws, invitee.email)

    const res = await request(ctx.app)
      .post('/invitations/accept')
      .set('Authorization', bearer(invitee.id))
      .send({ token, email: invitee.email })

    expect(res.status).toBe(403)
    expect(await isMember(ws.id, invitee.id)).toBe(false)
  })

  it('given an inviter who is no longer an admin, when the invitee accepts, then 400 and no membership', async () => {
    const ws = await workspace()
    const inviter = await createAccount(ctx.db)
    const inviterMembership = await addMember(ctx.db, ws.id, inviter, 'admin')
    const invitee = await person()
    const { token } = await invite({ admin: inviter, id: ws.id }, invitee.email, 'admin')
    await ctx.db
      .update(workspaceMemberships)
      .set({ role: 'user' })
      .where(eq(workspaceMemberships.uuid, inviterMembership))

    const res = await accept(token, invitee.id, invitee.email)

    expect(res.status).toBe(400)
    expect(await isMember(ws.id, invitee.id)).toBe(false)
  })

  it('given an inviter whose account is suspended, when the invitee accepts, then 400 and no membership', async () => {
    const ws = await workspace()
    const inviter = await createAccount(ctx.db)
    await addMember(ctx.db, ws.id, inviter, 'admin')
    const invitee = await person()
    const { token } = await invite({ admin: inviter, id: ws.id }, invitee.email, 'admin')
    await ctx.db.update(accounts).set({ status: 'suspended' }).where(eq(accounts.uuid, inviter))

    const res = await accept(token, invitee.id, invitee.email)

    expect(res.status).toBe(400)
    expect(await isMember(ws.id, invitee.id)).toBe(false)
  })

  it('given an expired invitation, when the invitee accepts, then 400 and no membership', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token, id } = await invite(ws, invitee.email)
    await setInvitation(id, { expiresAt: new Date(Date.now() - 1000) })

    const res = await accept(token, invitee.id, invitee.email)

    expect(res.status).toBe(400)
    expect(await isMember(ws.id, invitee.id)).toBe(false)
  })

  it('given a cancelled invitation, when the invitee accepts, then 400 and no membership', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token, id } = await invite(ws, invitee.email)
    await setInvitation(id, { status: 'cancelled' })

    const res = await accept(token, invitee.id, invitee.email)

    expect(res.status).toBe(400)
    expect(await isMember(ws.id, invitee.id)).toBe(false)
  })

  it('given an accepted invitation, when the invitee accepts again, then 400 and one membership remains', async () => {
    const ws = await workspace()
    const invitee = await person()
    const { token } = await invite(ws, invitee.email)
    await accept(token, invitee.id, invitee.email)

    const res = await accept(token, invitee.id, invitee.email)

    expect(res.status).toBe(400)
    expect((await membershipsOf(ws.id)).filter((m) => m.accountId === invitee.id)).toHaveLength(1)
  })

  it('given a member of the workspace, when they accept an invitation to it, then 409 and their role does not change', async () => {
    const ws = await workspace()
    const member = await person()
    // Invited first: create refuses the email of a member.
    const { token } = await invite(ws, member.email, 'admin')
    await addMember(ctx.db, ws.id, member.id, 'user')

    const res = await accept(token, member.id, member.email)

    expect(res.status).toBe(409)
    expect((await membershipsOf(ws.id)).find((m) => m.accountId === member.id)?.role).toBe('user')
  })

  it('given an unknown token, when accepting, then 404', async () => {
    const invitee = await person()

    const res = await accept('not-a-real-token', invitee.id, invitee.email)

    expect(res.status).toBe(404)
  })

  it('given no bearer token, when accepting, then 401 and no membership', async () => {
    const ws = await workspace()
    const { token } = await invite(ws, newEmail())

    const res = await request(ctx.app).post('/invitations/accept').send({ token })

    expect(res.status).toBe(401)
    expect(await membershipsOf(ws.id)).toHaveLength(1)
  })
})

describe('remove a member', () => {
  it('given a pending invitation to a member, when an admin removes the member, then the invitation is cancelled', async () => {
    const ws = await workspace()
    const email = newEmail()
    // Mixed case on the account: invitations are stored in lower case.
    const member = await createAccount(ctx.db, { email: email.toUpperCase() })
    const { id } = await invite(ws, email, 'admin')
    const membershipId = await addMember(ctx.db, ws.id, member, 'user')

    const res = await request(ctx.app)
      .delete(`/workspaces/${ws.id}/members/${membershipId}`)
      .set('Authorization', bearer(ws.admin))

    expect(res.status).toBe(200)
    expect((await invitation(id))?.status).toBe('cancelled')
  })
})

describe('an inviter loses the admin role', () => {
  /** A second admin of the workspace, and a pending invitation they sent. */
  async function invitationFromSecondAdmin() {
    const ws = await workspace()
    const inviter = await createAccount(ctx.db)
    const inviterMembership = await addMember(ctx.db, ws.id, inviter, 'admin')
    const { id } = await invite({ admin: inviter, id: ws.id }, newEmail(), 'admin')
    return { ws, inviterMembership, id }
  }

  it('given a pending invitation from an admin, when that admin is removed, then the invitation is cancelled', async () => {
    const { ws, inviterMembership, id } = await invitationFromSecondAdmin()

    const res = await request(ctx.app)
      .delete(`/workspaces/${ws.id}/members/${inviterMembership}`)
      .set('Authorization', bearer(ws.admin))

    expect(res.status).toBe(200)
    expect((await invitation(id))?.status).toBe('cancelled')
  })

  it('given a pending invitation from an admin, when that admin is demoted to user, then the invitation is cancelled', async () => {
    const { ws, inviterMembership, id } = await invitationFromSecondAdmin()

    const res = await request(ctx.app)
      .put(`/workspaces/${ws.id}/members/${inviterMembership}/role`)
      .set('Authorization', bearer(ws.admin))
      .send({ role: 'user' })

    expect(res.status).toBe(200)
    expect((await invitation(id))?.status).toBe('cancelled')
  })
})

describe('workspace delete', () => {
  it('given a pending invitation, when the workspace is deleted, then the invitation is deleted', async () => {
    const ws = await workspace()
    await invite(ws, newEmail())

    const res = await request(ctx.app)
      .delete(`/workspaces/${ws.id}`)
      .set('Authorization', bearer(ws.admin))

    expect(res.status).toBe(200)
    expect(await invitationsOf(ws.id)).toEqual([])
  })
})
