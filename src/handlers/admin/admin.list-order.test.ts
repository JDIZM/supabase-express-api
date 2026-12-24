import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { accounts, auditLogs, workspaces } from '@/schema.ts'
import { bearer, createAccount, startApp } from '@/test-support/real-app.ts'

// Rows made in one transaction share one created_at. Without a second sort key, Postgres may order
// them differently on each page, so paging skips some rows and repeats others.

let ctx: Awaited<ReturnType<typeof startApp>>
let superAdmin: string

const createdAt = new Date('2020-01-01T00:00:00Z')
const rows = Array.from({ length: 20 }, (_, i) => i)

beforeAll(async () => {
  ctx = await startApp()
  superAdmin = await createAccount(ctx.db, { isSuperAdmin: true })
  await ctx.db
    .update(accounts)
    .set({ createdAt: new Date('2019-01-01T00:00:00Z') })
    .where(eq(accounts.uuid, superAdmin))
  await ctx.db
    .insert(accounts)
    .values(rows.map(() => ({ fullName: 'Same', email: `${randomUUID()}@x.test`, createdAt })))
  await ctx.db
    .insert(workspaces)
    .values(rows.map(() => ({ name: 'Same', accountId: superAdmin, createdAt })))
  await ctx.db.insert(auditLogs).values(
    rows.map(() => ({
      action: 'test',
      entityType: 'test',
      entityId: randomUUID(),
      actorId: superAdmin,
      actorEmail: 'a@example.com',
      createdAt,
    }))
  )
})

afterAll(async () => {
  await ctx?.stop()
})

it.each([
  { path: '/admin/accounts', id: (data: any) => data.accounts[0].uuid, total: 21 },
  { path: '/admin/workspaces', id: (data: any) => data.workspaces[0].workspace.uuid, total: 20 },
  { path: '/admin/audit-logs', id: (data: any) => data.auditLogs[0].auditLog.uuid, total: 20 },
])(
  'given rows with the same created_at, when paging $path one at a time, then every row appears once, by id',
  async ({ path, id, total }) => {
    const seen: string[] = []

    for (let page = 1; page <= total; page++) {
      const res = await request(ctx.app)
        .get(`${path}?limit=1&page=${page}`)
        .set('Authorization', bearer(superAdmin))
      seen.push(id(res.body.data))
    }

    expect(new Set(seen).size).toBe(total)
    // The super admin's account is older than the rest, so it sorts first.
    const tied = path === '/admin/accounts' ? seen.slice(1) : seen
    expect(tied).toEqual([...tied].sort())
  }
)
