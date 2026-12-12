import { HttpErrors } from '@/helpers/Http.ts'
import { logger } from '@/helpers/index.ts'
import {
  accounts,
  workspaceInsertSchema,
  workspaces,
  type WorkspaceInsertType,
  type WorkspaceSelectType,
} from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { type DbTransaction } from '@/types/database.ts'
import { eq } from 'drizzle-orm'

export const createDbWorkspace = async (
  workspace: WorkspaceInsertType,
  tx?: DbTransaction
): Promise<WorkspaceSelectType> => {
  const { name, accountId, description } = workspace

  const validationResult = workspaceInsertSchema.safeParse({ name, accountId, description })
  if (!validationResult.success) {
    throw new Error(`Workspace validation failed: ${validationResult.error.message}`)
  }

  const database = tx || db
  const [result] = await database
    .insert(workspaces)
    .values({ name, accountId, description })
    .returning()

  if (!result) {
    throw new Error('Unable to create workspace')
  }

  logger.info({ msg: `Created workspace ${name} for ${accountId}` })

  return result
}

/**
 * Only the owner (the account in workspaces.account_id) or a super admin passes. Admin role alone
 * is not enough. Call it inside the transaction that holds the workspace lock.
 */
export async function assertActsAsOwner(
  tx: DbTransaction,
  ownerId: string | undefined,
  accountId: string | undefined
): Promise<void> {
  if (accountId && accountId === ownerId) return

  if (accountId) {
    const [account] = await tx
      .select({ isSuperAdmin: accounts.isSuperAdmin })
      .from(accounts)
      .where(eq(accounts.uuid, accountId))

    if (account?.isSuperAdmin) return
  }

  throw HttpErrors.Forbidden('Only the workspace owner or a super admin can do this')
}
