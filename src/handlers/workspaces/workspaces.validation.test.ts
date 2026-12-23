import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { profiles, workspaceInvitations, workspaceMemberships, workspaces } from '@/schema.ts'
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

const workspacesOf = (accountId: string) =>
  ctx.db.select().from(workspaces).where(eq(workspaces.accountId, accountId))

describe('POST /workspaces', () => {
  it.each([
    { name: 'no body', send: undefined },
    { name: 'an empty object', send: {} },
    { name: 'a name that is not a string', send: { name: 5 } },
    { name: 'a profile name that is not a string', send: { name: 'Team', profileName: 5 } },
    // A blank workspace name shows as nothing in every list.
    { name: 'a name of only spaces', send: { name: '   ' } },
  ])(
    'given $name, when creating a workspace, then 400 and nothing is created',
    async ({ send }) => {
      const account = await createAccount(ctx.db)

      const res = await request(ctx.app)
        .post('/workspaces')
        .set('Authorization', bearer(account))
        .send(send)

      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ code: 400, error: 'VALIDATION_FAILED' })
      expect(await workspacesOf(account)).toHaveLength(0)
    }
  )

  it('given the error reply, when the body is wrong, then it names no field and echoes no input', async () => {
    const account = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .post('/workspaces')
      .set('Authorization', bearer(account))
      .send({ name: 5, secretLookingValue: 'do-not-echo' })

    expect(res.text).not.toMatch(/name|do-not-echo|secretLookingValue/)
  })

  it('given a profile name of only spaces, when creating a workspace, then the profile takes the account name', async () => {
    const account = await createAccount(ctx.db)

    await request(ctx.app)
      .post('/workspaces')
      .set('Authorization', bearer(account))
      .send({ name: 'Team', profileName: '   ' })

    const [profile] = await ctx.db.select().from(profiles).where(eq(profiles.accountId, account))
    expect(profile?.name).toBe('Test User')
  })
})

describe('PATCH /workspaces/:id/profile', () => {
  it('given a body without a name, when updating the profile, then 400 and the profile is unchanged', async () => {
    const account = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, account)

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceId}/profile`)
      .set('Authorization', bearer(account))
      .send({})

    expect(res.status).toBe(400)
    const [profile] = await ctx.db.select().from(profiles).where(eq(profiles.accountId, account))
    expect(profile?.name).toBe('Test Profile')
  })

  it('given a name of only spaces, when updating the profile, then 400 and the profile is unchanged', async () => {
    const account = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, account)

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceId}/profile`)
      .set('Authorization', bearer(account))
      .send({ name: '   ' })

    expect(res.status).toBe(400)
    const [profile] = await ctx.db.select().from(profiles).where(eq(profiles.accountId, account))
    expect(profile?.name).toBe('Test Profile')
  })

  it('given a member with no profile, when updating the profile, then 404 saying the profile was not found', async () => {
    const owner = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, owner)
    const member = await createAccount(ctx.db)
    await ctx.db
      .insert(workspaceMemberships)
      .values({ workspaceId, accountId: member, role: 'user' })

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceId}/profile`)
      .set('Authorization', bearer(member))
      .send({ name: 'Renamed' })

    expect(res.status).toBe(404)
    expect(res.body.message).toBe('Profile not found')
  })
})

describe('member routes', () => {
  async function adminWithMember() {
    const admin = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, admin)
    const member = await createAccount(ctx.db)
    const membershipId = await addMember(ctx.db, workspaceId, member, 'user')
    return { admin, workspaceId, membershipId }
  }

  const roleOf = async (membershipId: string) =>
    (
      await ctx.db
        .select()
        .from(workspaceMemberships)
        .where(eq(workspaceMemberships.uuid, membershipId))
    )[0]?.role

  it('given a role that does not exist, when an admin changes a role, then 400 and the role is unchanged', async () => {
    const { admin, workspaceId, membershipId } = await adminWithMember()

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceId}/members/${membershipId}/role`)
      .set('Authorization', bearer(admin))
      .send({ role: 'owner' })

    expect(res.status).toBe(400)
    expect(await roleOf(membershipId)).toBe('user')
  })

  it('given a member id that is not a uuid, when an admin changes a role, then 400', async () => {
    const { admin, workspaceId } = await adminWithMember()

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceId}/members/abc/role`)
      .set('Authorization', bearer(admin))
      .send({ role: 'admin' })

    expect(res.status).toBe(400)
  })

  it('given a member id that is not a uuid, when an admin removes a member, then 400 and the members stay', async () => {
    const { admin, workspaceId } = await adminWithMember()

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceId}/members/abc`)
      .set('Authorization', bearer(admin))

    expect(res.status).toBe(400)
    const members = await ctx.db
      .select()
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId))
    expect(members).toHaveLength(2)
  })

  it('given a caller who is not a member, when they send a bad body, then 403 and not 400', async () => {
    const { workspaceId, membershipId } = await adminWithMember()
    const outsider = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceId}/members/${membershipId}/role`)
      .set('Authorization', bearer(outsider))
      .send({ role: 'owner' })

    expect(res.status).toBe(403)
  })
})

describe('invitation routes', () => {
  const invitationsOf = (workspaceId: string) =>
    ctx.db
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.workspaceId, workspaceId))

  it('given an email that is not an email, when an admin invites, then 400 and no invitation', async () => {
    const admin = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, admin)

    const res = await request(ctx.app)
      .post(`/workspaces/${workspaceId}/members`)
      .set('Authorization', bearer(admin))
      .send({ email: 'not-an-email', role: 'user' })

    expect(res.status).toBe(400)
    expect(await invitationsOf(workspaceId)).toHaveLength(0)
  })

  it('given an invitation id that is not a uuid, when an admin cancels, then 400', async () => {
    const admin = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, admin)

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceId}/invitations/abc`)
      .set('Authorization', bearer(admin))

    expect(res.status).toBe(400)
  })

  it('given no token, when accepting an invitation, then 400', async () => {
    const account = await createAccount(ctx.db, { email: `${randomUUID()}@example.com` })

    const res = await request(ctx.app)
      .post('/invitations/accept')
      .set('Authorization', bearer(account))
      .send({})

    expect(res.status).toBe(400)
  })

  it('given a non-admin member, when they send a bad body, then 403 and not 400', async () => {
    const workspaceId = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const member = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceId, member, 'user')

    const res = await request(ctx.app)
      .post(`/workspaces/${workspaceId}/members`)
      .set('Authorization', bearer(member))
      .send({ email: 'not-an-email' })

    expect(res.status).toBe(403)
  })
})
