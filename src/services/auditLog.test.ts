import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { Request } from 'express'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accounts, auditLogs } from '@/schema.ts'
import { createAccount, startApp } from '@/test-support/real-app.ts'

let ctx: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  ctx = await startApp()
})

afterAll(async () => {
  await ctx?.stop()
})

// An entity id that is not a UUID makes the insert fail in Postgres, as a real fault would.
const failingEntry = (actorId: string) => ({
  action: 'account_created',
  entityType: 'account',
  entityId: 'not-a-uuid',
  actorId,
})

const noRequest = { headers: {} } as Request

describe('createAuditLog failure', () => {
  it('given the insert fails inside a transaction, when it runs, then the error reaches the caller and the transaction rolls back', async () => {
    const { createAuditLog } = await import('@/services/auditLog.ts')
    const actor = await createAccount(ctx.db)
    const email = `${randomUUID()}@example.com`

    const run = ctx.db.transaction(async (tx) => {
      await tx.insert(accounts).values({ fullName: 'Rolled back', email })
      await createAuditLog(tx, noRequest, failingEntry(actor))
    })

    await expect(run).rejects.toThrow()
    const rows = await ctx.db.select().from(accounts).where(eq(accounts.email, email))
    expect(rows).toEqual([])
  })

  it('given a valid entry inside a transaction, when it runs, then the row is stored', async () => {
    const { createAuditLog } = await import('@/services/auditLog.ts')
    const actor = await createAccount(ctx.db)

    await ctx.db.transaction((tx) =>
      createAuditLog(tx, noRequest, { ...failingEntry(actor), entityId: randomUUID() })
    )

    const rows = await ctx.db.select().from(auditLogs).where(eq(auditLogs.actorId, actor))
    expect(rows).toHaveLength(1)
  })
})
