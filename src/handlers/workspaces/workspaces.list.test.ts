import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

const listFor = async (accountId: string) =>
  request(ctx.app).get('/workspaces').set('Authorization', bearer(accountId))

const idsIn = (res: request.Response): string[] =>
  (res.body.data as { uuid: string }[] | undefined)?.map((w) => w.uuid) ?? []

describe('GET /workspaces', () => {
  it('given an account with no workspaces, when it lists workspaces, then 200 and an empty list', async () => {
    const res = await listFor(await createAccount(ctx.db))

    expect(res.status).toBe(200)
    expect(res.body.data).toEqual([])
  })

  it('given a person who joined by invitation, when they list workspaces, then it is in the list', async () => {
    const workspaceId = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const member = await createAccount(ctx.db)
    await addMember(ctx.db, workspaceId, member, 'user')

    const res = await listFor(member)

    expect(idsIn(res)).toEqual([workspaceId])
  })

  it('given the creator, when they list workspaces, then it is in the list', async () => {
    const creator = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, creator)

    const res = await listFor(creator)

    expect(idsIn(res)).toEqual([workspaceId])
  })

  it('given a person who is not a member, when they list workspaces, then it is not in the list', async () => {
    const workspaceId = await createWorkspace(ctx.db, await createAccount(ctx.db))
    const outsider = await createAccount(ctx.db)
    const ownWorkspaceId = await createWorkspace(ctx.db, outsider)

    const res = await listFor(outsider)

    expect(workspaceId).not.toBe(ownWorkspaceId)
    expect(idsIn(res)).toEqual([ownWorkspaceId])
  })

  it('given a member an admin removed, when they list workspaces, then it is not in the list', async () => {
    const admin = await createAccount(ctx.db)
    const workspaceId = await createWorkspace(ctx.db, admin)
    const member = await createAccount(ctx.db)
    const membershipId = await addMember(ctx.db, workspaceId, member, 'user')
    const ownWorkspaceId = await createWorkspace(ctx.db, member)
    await request(ctx.app)
      .delete(`/workspaces/${workspaceId}/members/${membershipId}`)
      .set('Authorization', bearer(admin))
      .expect(200)

    const res = await listFor(member)

    expect(idsIn(res)).toEqual([ownWorkspaceId])
  })
})
