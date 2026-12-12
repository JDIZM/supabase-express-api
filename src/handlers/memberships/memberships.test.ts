import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { profiles, workspaceMemberships } from '@/schema.ts'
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

/** Workspace A with its admin, and workspace B with an admin and a user. */
async function twoWorkspaces() {
  const adminAEmail = `${randomUUID()}@example.com`
  const adminA = await createAccount(ctx.db, { email: adminAEmail })
  const workspaceA = await createWorkspace(ctx.db, adminA)
  const adminB = await createAccount(ctx.db)
  const workspaceB = await createWorkspace(ctx.db, adminB)
  const memberB = await addMember(ctx.db, workspaceB, await createAccount(ctx.db), 'user')
  return { adminA, adminAEmail, workspaceA, workspaceB, memberB }
}

/** Every membership and profile row of a workspace, to compare before and after a request. */
async function rowsOf(workspaceId: string) {
  return {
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

type Fixture = Awaited<ReturnType<typeof twoWorkspaces>>

// Each member endpoint, called by the admin of A against workspace B.
const memberEndpointsOnB = [
  {
    name: 'GET members',
    send: (f: Fixture) => request(ctx.app).get(`/workspaces/${f.workspaceB}/members`),
  },
  {
    name: 'POST members (add self)',
    send: (f: Fixture) =>
      request(ctx.app)
        .post(`/workspaces/${f.workspaceB}/members`)
        .send({ email: f.adminAEmail, role: 'admin' }),
  },
  {
    name: 'PUT member role',
    send: (f: Fixture) =>
      request(ctx.app)
        .put(`/workspaces/${f.workspaceB}/members/${f.memberB}/role`)
        .send({ role: 'admin' }),
  },
  {
    name: 'DELETE member',
    send: (f: Fixture) =>
      request(ctx.app).delete(`/workspaces/${f.workspaceB}/members/${f.memberB}`),
  },
]

describe('member endpoints: the owner request succeeds', () => {
  it('given an admin of A, when listing A members, then only A members are returned', async () => {
    const f = await twoWorkspaces()

    const res = await request(ctx.app)
      .get(`/workspaces/${f.workspaceA}/members`)
      .set('Authorization', bearer(f.adminA))

    expect(res.status).toBe(200)
    expect(res.body.data.members.map((m: { account: { uuid: string } }) => m.account.uuid)).toEqual(
      [f.adminA]
    )
  })

  it('given an admin of A, when adding an existing account by email, then it becomes a member', async () => {
    const f = await twoWorkspaces()
    const email = `${randomUUID()}@example.com`
    const newcomer = await createAccount(ctx.db, { email })

    const res = await request(ctx.app)
      .post(`/workspaces/${f.workspaceA}/members`)
      .set('Authorization', bearer(f.adminA))
      .send({ email, role: 'user' })

    expect(res.status).toBe(201)
    const { memberships } = await rowsOf(f.workspaceA)
    expect(memberships.find((m) => m.accountId === newcomer)?.role).toBe('user')
  })

  it('given an admin of A, when promoting a user of A, then the role changes', async () => {
    const f = await twoWorkspaces()
    const userA = await addMember(ctx.db, f.workspaceA, await createAccount(ctx.db), 'user')

    const res = await request(ctx.app)
      .put(`/workspaces/${f.workspaceA}/members/${userA}/role`)
      .set('Authorization', bearer(f.adminA))
      .send({ role: 'admin' })

    expect(res.status).toBe(200)
    expect(await roleOf(userA)).toBe('admin')
  })

  it('given an admin of A, when removing a user of A, then the membership and profile are gone', async () => {
    const f = await twoWorkspaces()
    const userA = await addMember(ctx.db, f.workspaceA, await createAccount(ctx.db), 'user')

    const res = await request(ctx.app)
      .delete(`/workspaces/${f.workspaceA}/members/${userA}`)
      .set('Authorization', bearer(f.adminA))

    expect(res.status).toBe(200)
    const rows = await rowsOf(f.workspaceA)
    expect(rows.memberships.map((m) => m.accountId)).toEqual([f.adminA])
    expect(rows.profiles.map((p) => p.accountId)).toEqual([f.adminA])
  })

  it('given an account in A and B, when an admin of A removes it from A, then its rows in B do not change', async () => {
    const f = await twoWorkspaces()
    const both = await createAccount(ctx.db)
    const inA = await addMember(ctx.db, f.workspaceA, both, 'user')
    await addMember(ctx.db, f.workspaceB, both, 'user')
    const before = await rowsOf(f.workspaceB)

    const res = await request(ctx.app)
      .delete(`/workspaces/${f.workspaceA}/members/${inA}`)
      .set('Authorization', bearer(f.adminA))

    expect(res.status).toBe(200)
    expect(await rowsOf(f.workspaceB)).toEqual(before)
  })
})

describe('member endpoints: a member of A who names workspace B', () => {
  it.each(memberEndpointsOnB)(
    'given an admin of A, when calling $name on B, then 403 and the rows of B do not change',
    async ({ send }) => {
      const f = await twoWorkspaces()
      const before = await rowsOf(f.workspaceB)

      const res = await send(f).set('Authorization', bearer(f.adminA))

      expect(res.status).toBe(403)
      expect(res.body.data).toBeUndefined()
      expect(await rowsOf(f.workspaceB)).toEqual(before)
    }
  )

  it.each(memberEndpointsOnB)(
    'given an admin of A, when calling $name on B with header A, then 400 and the rows of B do not change',
    async ({ send }) => {
      const f = await twoWorkspaces()
      const before = await rowsOf(f.workspaceB)

      const res = await send(f)
        .set('Authorization', bearer(f.adminA))
        .set('x-workspace-id', f.workspaceA)

      expect(res.status).toBe(400)
      expect(await rowsOf(f.workspaceB)).toEqual(before)
    }
  )
})

describe('member endpoints: a row id from B under workspace A', () => {
  it('given an admin of A, when changing the role of a B membership through A, then 404 and the row does not change', async () => {
    const f = await twoWorkspaces()
    const before = await rowsOf(f.workspaceB)

    const res = await request(ctx.app)
      .put(`/workspaces/${f.workspaceA}/members/${f.memberB}/role`)
      .set('Authorization', bearer(f.adminA))
      .send({ role: 'admin' })

    expect(res.status).toBe(404)
    expect(await rowsOf(f.workspaceB)).toEqual(before)
  })

  it('given an admin of A, when removing a B membership through A, then 404 and the row does not change', async () => {
    const f = await twoWorkspaces()
    const before = await rowsOf(f.workspaceB)

    const res = await request(ctx.app)
      .delete(`/workspaces/${f.workspaceA}/members/${f.memberB}`)
      .set('Authorization', bearer(f.adminA))

    expect(res.status).toBe(404)
    expect(await rowsOf(f.workspaceB)).toEqual(before)
  })
})

describe('percent-encoded workspace path', () => {
  const encodeAll = (id: string) =>
    [...id].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')

  it('given an admin of A, when B is percent-encoded in the path, then 403 and the rows of B do not change', async () => {
    const f = await twoWorkspaces()
    const before = await rowsOf(f.workspaceB)

    const res = await request(ctx.app)
      .post(`/workspaces/${encodeAll(f.workspaceB)}/members`)
      .set('Authorization', bearer(f.adminA))
      .send({ email: f.adminAEmail, role: 'admin' })

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceB)).toEqual(before)
  })

  it('given an admin of A, when A is percent-encoded in the path, then the route still answers 200', async () => {
    const f = await twoWorkspaces()

    const res = await request(ctx.app)
      .get(`/workspaces/${encodeAll(f.workspaceA)}/members`)
      .set('Authorization', bearer(f.adminA))

    expect(res.status).toBe(200)
  })
})

describe('add member by email', () => {
  it('given a user (not admin) of A, when adding a member, then 403 and no membership is created', async () => {
    const f = await twoWorkspaces()
    const userA = await createAccount(ctx.db)
    await addMember(ctx.db, f.workspaceA, userA, 'user')
    const email = `${randomUUID()}@example.com`
    await createAccount(ctx.db, { email })
    const before = await rowsOf(f.workspaceA)

    const res = await request(ctx.app)
      .post(`/workspaces/${f.workspaceA}/members`)
      .set('Authorization', bearer(userA))
      .send({ email, role: 'admin' })

    expect(res.status).toBe(403)
    expect(await rowsOf(f.workspaceA)).toEqual(before)
  })
})

describe('last admin', () => {
  it('given the only admin, when demoting themself, then 400 and they stay admin', async () => {
    const adminA = await createAccount(ctx.db)
    const workspaceA = await createWorkspace(ctx.db, adminA)
    const membershipId = (await rowsOf(workspaceA)).memberships[0]!.uuid

    const res = await request(ctx.app)
      .put(`/workspaces/${workspaceA}/members/${membershipId}/role`)
      .set('Authorization', bearer(adminA))
      .send({ role: 'user' })

    expect(res.status).toBe(400)
    expect(await roleOf(membershipId)).toBe('admin')
  })

  it('given two admins, when each demotes the other at the same time, then one admin remains', async () => {
    const first = await createAccount(ctx.db)
    const workspaceA = await createWorkspace(ctx.db, first)
    const second = await createAccount(ctx.db)
    const secondMembership = await addMember(ctx.db, workspaceA, second, 'admin')
    const [firstMembership] = (await rowsOf(workspaceA)).memberships.filter(
      (m) => m.accountId === first
    )
    const demote = (caller: string, membershipId: string) =>
      request(ctx.app)
        .put(`/workspaces/${workspaceA}/members/${membershipId}/role`)
        .set('Authorization', bearer(caller))
        .send({ role: 'user' })

    await Promise.all([demote(first, secondMembership), demote(second, firstMembership!.uuid)])

    const { memberships } = await rowsOf(workspaceA)
    expect(memberships.filter((m) => m.role === 'admin')).toHaveLength(1)
  })

  it('given two admins, when each removes the other at the same time, then one admin remains', async () => {
    const first = await createAccount(ctx.db)
    const workspaceA = await createWorkspace(ctx.db, first)
    const second = await createAccount(ctx.db)
    const secondMembership = await addMember(ctx.db, workspaceA, second, 'admin')
    const [firstMembership] = (await rowsOf(workspaceA)).memberships.filter(
      (m) => m.accountId === first
    )
    const remove = (caller: string, membershipId: string) =>
      request(ctx.app)
        .delete(`/workspaces/${workspaceA}/members/${membershipId}`)
        .set('Authorization', bearer(caller))

    await Promise.all([remove(first, secondMembership), remove(second, firstMembership!.uuid)])

    const { memberships } = await rowsOf(workspaceA)
    expect(memberships.filter((m) => m.role === 'admin')).toHaveLength(1)
  })
})

describe('workspace delete at the same time as a member change', () => {
  it.each([
    {
      name: 'a role change',
      change: (workspaceId: string, membershipId: string) =>
        request(ctx.app)
          .put(`/workspaces/${workspaceId}/members/${membershipId}/role`)
          .send({ role: 'admin' }),
    },
    {
      name: 'a removal',
      change: (workspaceId: string, membershipId: string) =>
        request(ctx.app).delete(`/workspaces/${workspaceId}/members/${membershipId}`),
    },
  ])(
    'given $name and a delete of the same workspace at once, then neither request fails with 500',
    async ({ change }) => {
      // Five rounds: with the locks taken in opposite orders, most rounds deadlock.
      for (let round = 0; round < 5; round++) {
        const admin = await createAccount(ctx.db)
        const workspaceId = await createWorkspace(ctx.db, admin)
        const membershipId = await addMember(
          ctx.db,
          workspaceId,
          await createAccount(ctx.db),
          'user'
        )

        const responses = await Promise.all([
          request(ctx.app).delete(`/workspaces/${workspaceId}`).set('Authorization', bearer(admin)),
          change(workspaceId, membershipId).set('Authorization', bearer(admin)),
        ])

        expect(responses.map((res) => res.status)).not.toContain(500)
      }
    }
  )
})
