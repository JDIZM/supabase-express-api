import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accounts, auditLogs, workspaceMemberships, workspaces } from '@/schema.ts'
import {
  addMember,
  bearer,
  createAccount,
  createWorkspace,
  startApp,
} from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>
let superAdmin: string

beforeAll(async () => {
  ctx = await startApp()
  superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
  // Three workspaces with three members each: nine memberships, enough to page through.
  for (let i = 0; i < 3; i++) {
    const workspaceId = await createWorkspace(ctx.db, await createAccount(ctx.db))
    await addMember(ctx.db, workspaceId, await createAccount(ctx.db), 'user')
    await addMember(ctx.db, workspaceId, await createAccount(ctx.db), 'user')
  }
})

afterAll(async () => {
  await ctx?.stop()
})

const list = (path: string) => request(ctx.app).get(path).set('Authorization', bearer(superAdmin))

const LISTS = ['/admin/accounts', '/admin/workspaces', '/admin/memberships', '/admin/audit-logs']

// The admin limiter counts failed requests, 20 per 15 minutes. Keep the 400 cases here under that.
describe('admin list query values', () => {
  it.each(LISTS)('given limit=-1, when listing %s, then 400', async (path) => {
    expect((await list(`${path}?limit=-1`)).status).toBe(400)
  })

  it.each(LISTS)('given page=-1, when listing %s, then 400', async (path) => {
    expect((await list(`${path}?page=-1`)).status).toBe(400)
  })

  it('given limit=101, when listing accounts, then 400', async () => {
    expect((await list('/admin/accounts?limit=101')).status).toBe(400)
  })

  it('given a workspaceId that is not a uuid, when listing memberships, then 400', async () => {
    expect((await list('/admin/memberships?workspaceId=abc')).status).toBe(400)
  })

  it('given an accountId that is not a uuid, when listing memberships, then 400', async () => {
    expect((await list('/admin/memberships?accountId=abc')).status).toBe(400)
  })

  it('given days=999999999, when asking for audit log stats, then 400', async () => {
    expect((await list('/admin/audit-logs/stats?days=999999999')).status).toBe(400)
  })

  it('given days=0, when asking for audit log stats, then 400', async () => {
    expect((await list('/admin/audit-logs/stats?days=0')).status).toBe(400)
  })

  it('given days=7, when asking for audit log stats, then 200 and the period is 7 days', async () => {
    const res = await list('/admin/audit-logs/stats?days=7')

    expect(res.status).toBe(200)
    expect(res.body.data.period).toBe('7 days')
  })

  it('given an audit row, when asking for audit log stats, then every count is a number', async () => {
    await ctx.db.insert(auditLogs).values({
      action: 'test',
      entityType: 'test',
      entityId: randomUUID(),
      actorId: superAdmin,
      actorEmail: 'a@example.com',
    })

    const { actionStats, entityTypeStats, topActors, dailyActivity } = (
      await list('/admin/audit-logs/stats')
    ).body.data

    for (const rows of [actionStats, entityTypeStats, topActors, dailyActivity]) {
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) expect(row.count).toBeTypeOf('number')
    }
  })
})

describe('admin list totals', () => {
  it.each([
    { path: '/admin/accounts', key: 'accounts', table: accounts },
    { path: '/admin/workspaces', key: 'workspaces', table: workspaces },
    { path: '/admin/memberships', key: 'memberships', table: workspaceMemberships },
  ])(
    'given rows, when listing $path with limit=2, then total is the number of rows',
    async ({ path, key, table }) => {
      const res = await list(`${path}?limit=2`)

      expect(res.status).toBe(200)
      expect(res.body.data[key]).toHaveLength(2)
      expect(res.body.data.pagination.total).toBe(await ctx.db.$count(table))
    }
  )

  it.each([
    { path: '/admin/accounts', table: accounts },
    { path: '/admin/workspaces', table: workspaces },
    { path: '/admin/memberships', table: workspaceMemberships },
  ])(
    'given rows, when listing $path with limit=2, then pages hold every row and none is empty',
    async ({ path, table }) => {
      const total = await ctx.db.$count(table)

      const { pages } = (await list(`${path}?limit=2`)).body.data.pagination

      // 3 workspaces and 9 memberships do not divide by 2, so rounding down would lose the last row.
      expect(pages * 2).toBeGreaterThanOrEqual(total)
      expect((pages - 1) * 2).toBeLessThan(total)
    }
  )

  it('given workspaces with members, when listing workspaces, then memberCount is the number of members', async () => {
    const res = await list('/admin/workspaces')

    for (const row of res.body.data.workspaces) expect(row.memberCount).toBe(3)
  })

  it('given audit rows, when listing audit logs, then total is a number', async () => {
    await ctx.db.insert(auditLogs).values({
      action: 'test',
      entityType: 'test',
      entityId: randomUUID(),
      actorId: superAdmin,
      actorEmail: 'a@example.com',
    })

    const res = await list('/admin/audit-logs')

    expect(res.body.data.pagination.total).toBe(await ctx.db.$count(auditLogs))
  })

  it('given an action filter, when listing audit logs, then total counts only the matching rows', async () => {
    const action = `test-${randomUUID()}`
    await ctx.db.insert(auditLogs).values({
      action,
      entityType: 'test',
      entityId: randomUUID(),
      actorId: superAdmin,
      actorEmail: 'a@example.com',
    })

    const res = await list(`/admin/audit-logs?action=${action}`)

    expect(res.body.data.auditLogs).toHaveLength(1)
    expect(res.body.data.pagination.total).toBe(1)
  })

  it.each([
    { path: '/admin/accounts', key: 'accounts', table: accounts },
    { path: '/admin/workspaces', key: 'workspaces', table: workspaces },
    { path: '/admin/memberships', key: 'memberships', table: workspaceMemberships },
  ])(
    'given a page past the end, when listing $path, then no rows and the real total',
    async ({ path, key, table }) => {
      const res = await list(`${path}?page=99`)

      expect(res.status).toBe(200)
      expect(res.body.data[key]).toEqual([])
      expect(res.body.data.pagination.total).toBeGreaterThan(0)
      expect(res.body.data.pagination.total).toBe(await ctx.db.$count(table))
    }
  )

  it('given limit=5 in the query, when listing accounts, then the reply says limit 5 as a number', async () => {
    const res = await list('/admin/accounts?limit=5&page=2')

    expect(res.body.data.pagination).toMatchObject({ page: 2, limit: 5 })
  })

  it('given a workspace filter, when listing memberships, then only its members and their count', async () => {
    const [{ uuid: workspaceId } = { uuid: '' }] = await ctx.db.select().from(workspaces).limit(1)

    const res = await list(`/admin/memberships?workspaceId=${workspaceId}`)

    expect(res.body.data.pagination.total).toBe(3)
    expect(
      res.body.data.memberships.every(
        (row: { membership: { workspaceId: string } }) => row.membership.workspaceId === workspaceId
      )
    ).toBe(true)
  })
})

describe('admin memberships order', () => {
  it('given nine memberships, when paging one at a time, then every row appears once, in order', async () => {
    const seen: string[] = []

    for (let page = 1; page <= 9; page++) {
      const res = await list(`/admin/memberships?limit=1&page=${page}`)
      seen.push(res.body.data.memberships[0].membership.uuid)
    }

    expect(new Set(seen).size).toBe(9)
    expect(seen).toEqual([...seen].sort())
  })
})
