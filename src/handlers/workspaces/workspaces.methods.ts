import { HttpErrors } from '@/helpers/Http.ts'
import { logger } from '@/helpers/index.ts'
import {
  accounts,
  workspaceMemberships,
  workspaces,
  type WorkspaceInsertType,
  type WorkspaceSelectType,
} from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { type DbTransaction } from '@/types/database.ts'
import { and, eq } from 'drizzle-orm'

export const createDbWorkspace = async (
  workspace: WorkspaceInsertType,
  tx?: DbTransaction
): Promise<WorkspaceSelectType> => {
  const { name, accountId, description } = workspace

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
 * Lock the workspace row for the rest of the transaction. Every change to who is in a workspace
 * takes this lock first, so the changes run one at a time and a workspace delete cannot interleave
 * with them (a row added during a delete would outlive the workspace). One order, so no deadlock.
 * Returns the owner's account id and the workspace name.
 */
export async function lockWorkspace(
  tx: DbTransaction,
  workspaceId: string
): Promise<{ accountId: string; name: string }> {
  const [workspace] = await tx
    .select({ accountId: workspaces.accountId, name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.uuid, workspaceId))
    .for('update')

  if (!workspace) {
    throw HttpErrors.NotFound('Workspace')
  }

  return workspace
}

/**
 * Only the owner (the account in workspaces.account_id) or a super admin who is an admin of the
 * workspace passes. Admin role alone is not enough. Call it inside the transaction that holds the
 * workspace lock: isAuthorized read the role before the lock, and it can change while we wait.
 */
export async function assertActsAsOwner(
  tx: DbTransaction,
  workspaceId: string,
  ownerId: string | undefined,
  accountId: string | undefined
): Promise<void> {
  if (accountId && accountId === ownerId) return

  if (accountId) {
    const [account] = await tx
      .select({ isSuperAdmin: accounts.isSuperAdmin })
      .from(accounts)
      .innerJoin(
        workspaceMemberships,
        and(
          eq(workspaceMemberships.accountId, accounts.uuid),
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.role, 'admin')
        )
      )
      .where(eq(accounts.uuid, accountId))

    if (account?.isSuperAdmin) return
  }

  throw HttpErrors.Forbidden('Only the workspace owner or a super admin can do this')
}
