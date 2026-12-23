import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import express from 'express'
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

  it('given no Authorization header, when calling an authenticated route, then a JSON 401 in the usual envelope', async () => {
    const res = await request(ctx.app).get('/me')

    expect(res.status).toBe(401)
    expect(res.type).toBe('application/json')
    expect(res.body).toMatchObject({ code: 401, error: 'UNAUTHORIZED' })
  })
})

describe('workspace routes', () => {
  it('given an account, when creating a workspace, then 201 and the caller is its admin with a profile', async () => {
    const account = await createAccount(ctx.db)

    const res = await request(ctx.app)
      .post('/workspaces')
      .set('Authorization', bearer(account))
      .send({ name: 'Created' })

    // 201, like the other create routes: a client can tell a new workspace from a read.
    expect(res.status).toBe(201)
    expect(res.body.code).toBe(201)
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

  it('given a user of A, when sending PATCH to A, then no route answers and the name does not change', async () => {
    const workspaceA = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const userA = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceA, userA, 'user')

    const res = await request(ctx.app)
      .patch(`/workspaces/${workspaceA}`)
      .set('Authorization', bearer(userA))
      .send({ name: 'New name' })

    expect(res.status).toBe(404)
    expect((await workspaceRow(workspaceA))?.name).toBe('Test Workspace')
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

describe('routes outside the permissions map', () => {
  it('given a route registered without a permissions entry, when called with a token, then 403', async () => {
    const { isAuthenticated } = await import('@/middleware/isAuthenticated.ts')
    const { isAuthorized } = await import('@/middleware/isAuthorized.ts')
    const { errorHandler } = await import('@/middleware/errorHandler.ts')
    const app = express()
    app.get('/__unregistered-test-route', isAuthenticated, isAuthorized, (_req, res) => {
      res.status(200).send('should not be reachable')
    })
    app.use(errorHandler)

    const res = await request(app)
      .get('/__unregistered-test-route')
      .set('Authorization', bearer(await createAccount(ctx.db)))

    expect(res.status).toBe(403)
  })

  it.each([
    {
      path: '/login',
      body: { email: 'a@example.com', password: 'password123!' },
      message: 'Unable to sign in',
    },
    {
      path: '/signup',
      body: { email: 'a@example.com', password: 'password123!', fullName: 'A' },
      message: 'Unable to sign up',
    },
  ])(
    'given no token, when calling $path, then the request reaches the handler',
    async ({ path, body, message }) => {
      const res = await request(ctx.app).post(path).send(body)

      // The middleware also answers 401 without a token, so only the handler's own message (the
      // stubbed Supabase call fails) shows that the request got through.
      expect(res.body).toEqual({ code: 401, error: 'UNAUTHORIZED', message })
    }
  )
})
