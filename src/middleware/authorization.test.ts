import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import express, { type NextFunction, type Request, type Response } from 'express'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { profiles, workspaceMemberships, workspaces } from '@/schema.ts'
import {
  addMember,
  bearer,
  createAccount,
  createWorkspace,
  REJECTED_TOKEN,
  startApp,
} from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

async function workspaceRow(workspaceId: string) {
  const [row] = await ctx.db.select().from(workspaces).where(eq(workspaces.uuid, workspaceId))
  return row
}

async function profilesOf(workspaceId: string) {
  return ctx.db.select().from(profiles).where(eq(profiles.workspaceId, workspaceId))
}

describe('authentication', () => {
  it('given a token that fails verification, when calling an authenticated route, then 401', async () => {
    const res = await request(ctx.app).get('/me').set('Authorization', bearer(REJECTED_TOKEN))

    expect(res.status).toBe(401)
  })
})

describe('workspace routes', () => {
  it('given an account, when creating a workspace, then the caller is its admin and has a profile', async () => {
    const account = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .post('/workspaces')
      .set('Authorization', bearer(account))
      .send({ name: 'Created' })

    expect(res.status).toBe(200)
    const workspaceId = res.body.data.workspace.uuid
    const memberships = await ctx.db
      .select()
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId))
    expect(memberships.map((m) => [m.accountId, m.role])).toEqual([[account, 'admin']])
    expect((await profilesOf(workspaceId)).map((p) => p.accountId)).toEqual([account])
  })

  // The handlers do not check the workspace id format; they rely on this refusal.
  it('given a member of A, when the workspace id in the path is not a UUID, then 403 without the SQL text', async () => {
    const adminA = await createAccount(ctx.db)
    await createWorkspace(ctx.db, adminA)

    const res = await request(ctx.app)
      .delete('/workspaces/not-a-uuid')
      .set('Authorization', bearer(adminA))

    expect(res.status).toBe(403)
    expect(res.text).not.toContain('Failed query')
  })

  it('given a member of A, when reading workspace B, then 403', async () => {
    const workspaceA = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const userA = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceA, userA, 'user')
    const workspaceB = await createWorkspace(ctx.db, await createAccount(ctx.db))

    const res = await request(ctx.app)
      .get(`/workspaces/${workspaceB}`)
      .set('Authorization', bearer(userA))

    expect(res.status).toBe(403)
  })

  it('given an admin of A, when deleting workspace B, then 403 and B still exists', async () => {
    const adminA = await createAccount(ctx.db)
    await createWorkspace(ctx.db, adminA)
    const workspaceB = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const before = await workspaceRow(workspaceB)

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceB}`)
      .set('Authorization', bearer(adminA))

    expect(res.status).toBe(403)
    expect(await workspaceRow(workspaceB)).toEqual(before)
  })

  it('given an admin of A, when renaming their profile in workspace B, then 403 and B profiles do not change', async () => {
    const adminA = await createAccount(ctx.db)
    await createWorkspace(ctx.db, adminA)
    const workspaceB = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const before = await profilesOf(workspaceB)

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceB}/profile`)
      .set('Authorization', bearer(adminA))
      .send({ name: 'Intruder' })

    expect(res.status).toBe(403)
    expect(await profilesOf(workspaceB)).toEqual(before)
  })

  it('given a user of A, when deleting A, then 403 and A still exists', async () => {
    const workspaceA = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const userA = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceA, userA, 'user')

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceA}`)
      .set('Authorization', bearer(userA))

    expect(res.status).toBe(403)
    expect(await workspaceRow(workspaceA)).toBeDefined()
  })

  it('given a user of A, when renaming A, then 403 and the name does not change', async () => {
    const workspaceA = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const userA = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceA, userA, 'user')

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceA}`)
      .set('Authorization', bearer(userA))
      .send({ name: 'New name' })

    expect(res.status).toBe(403)
    expect((await workspaceRow(workspaceA))?.name).toBe('Test Workspace')
  })

  // The rename handler is a stub that changes nothing, so this only proves authorization passes.
  it('given an admin of A, when renaming A, then the request passes authorization', async () => {
    const adminA = await createAccount(ctx.db)
    const workspaceA = await createWorkspace(ctx.db, adminA)

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceA}`)
      .set('Authorization', bearer(adminA))
      .send({ name: 'New name' })

    expect(res.status).toBe(200)
  })

  it('given an admin of A, when deleting A, then A is gone', async () => {
    const adminA = await createAccount(ctx.db)
    const workspaceA = await createWorkspace(ctx.db, adminA)

    const res = await request(ctx.app)
      .delete(`/workspaces/${workspaceA}`)
      .set('Authorization', bearer(adminA))

    expect(res.status).toBe(200)
    expect(await workspaceRow(workspaceA)).toBeUndefined()
  })

  it('given a user of A, when renaming their own profile in A, then the name changes', async () => {
    const workspaceA = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const userA = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceA, userA, 'user')

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceA}/profile`)
      .set('Authorization', bearer(userA))
      .send({ name: 'Renamed' })

    expect(res.status).toBe(200)
    const own = (await profilesOf(workspaceA)).find((p) => p.accountId === userA)
    expect(own?.name).toBe('Renamed')
  })

  it('given a member of A, when x-workspace-id is sent twice, then 400', async () => {
    const adminA = await createAccount(ctx.db)
    const workspaceA = await createWorkspace(ctx.db, adminA)

    // Node joins a repeated header into one comma-separated value before Express sees it.
    const res = await request(ctx.app)
      .get(`/workspaces/${workspaceA}`)
      .set('Authorization', bearer(adminA))
      .set('x-workspace-id', `${workspaceA}, ${randomUUID()}`)

    expect(res.status).toBe(400)
  })
})

describe('account routes', () => {
  it('given an account, when reading its own account by id, then 200', async () => {
    const account = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .get(`/accounts/${account}`)
      .set('Authorization', bearer(account))

    expect(res.status).toBe(200)
    expect(res.body.data.uuid).toBe(account)
  })

  it('given an account, when reading another account by id, then 403', async () => {
    const account = await createAccount(ctx.db)
    const other = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .get(`/accounts/${other}`)
      .set('Authorization', bearer(account))

    expect(res.status).toBe(403)
  })
})

describe('routes outside the permissions map', () => {
  it('given a route registered without a permissions entry, when called with a token, then 403', async () => {
    const { isAuthenticated } = await import('@/middleware/isAuthenticated.ts')
    const { isAuthorized } = await import('@/middleware/isAuthorized.ts')
    const app = express()
    app.get('/__unregistered-test-route', isAuthenticated, isAuthorized, (_req, res) => {
      res.status(200).send('should not be reachable')
    })
    app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(500).send(err.message)
    })

    const res = await request(app)
      .get('/__unregistered-test-route')
      .set('Authorization', bearer(await createAccount(ctx.db)))

    expect(res.status).toBe(403)
  })

  it.each([
    { path: '/login', body: { email: 'a@example.com', password: 'password123!' } },
    {
      path: '/signup',
      body: { email: 'a@example.com', password: 'password123!', fullName: 'A' },
    },
  ])(
    'given no token, when calling $path, then the request reaches the handler',
    async ({ path, body }) => {
      const res = await request(ctx.app).post(path).send(body)

      // The auth middleware answers 403 without a token; the handler answers 401 because the
      // stubbed Supabase call fails.
      expect(res.status).toBe(401)
    }
  )
})
