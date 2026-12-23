import { logger } from '@/helpers/index.ts'
import { accounts, workspaceMemberships, type WorkspaceMembershipSelectType } from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { type DbTransaction } from '@/types/database.ts'
import { and, eq } from 'drizzle-orm'

export async function createMembership(
  workspaceId: string,
  accountId: string,
  role: 'admin' | 'user',
  tx?: DbTransaction
): Promise<WorkspaceMembershipSelectType> {
  logger.debug(
    `Creating membership for account: ${accountId} in workspace: ${workspaceId} as role: ${role}`
  )

  const database = tx || db
  const [membership] = await database
    .insert(workspaceMemberships)
    .values({
      role,
      workspaceId,
      accountId,
    })
    .returning()

  if (!membership) {
    throw new Error('Unable to create membership')
  }

  logger.debug({
    msg: `Created membership for account: ${accountId} in workspace: ${workspaceId} as role: ${role}`,
  })

  return membership
}

/**
 * Check if the account is a member of the workspace.
 */
export async function checkMembership(
  accountId: string,
  workspaceId: string
): Promise<[boolean, string]> {
  logger.debug(`Checking membership for account: ${accountId} in workspace: ${workspaceId}`)

  if (!accountId || !workspaceId) {
    return [false, '']
  }

  const [result] = await db
    .select()
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.workspaceId, workspaceId)
      )
    )
    .execute()

  const isMember = (result?.accountId === accountId && result?.workspaceId === workspaceId) || false

  logger.debug(
    `Checked membership for ${accountId} in ${workspaceId}. User is [${isMember}, ${result?.role ?? ''}]`
  )

  return [isMember, result?.role ?? '']
}

/** Whether the account is active and holds an admin membership in this workspace. */
export async function isActiveAdmin(
  tx: DbTransaction,
  workspaceId: string,
  accountId: string
): Promise<boolean> {
  const [admin] = await tx
    .select({ uuid: workspaceMemberships.uuid })
    .from(workspaceMemberships)
    .innerJoin(accounts, eq(accounts.uuid, workspaceMemberships.accountId))
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.role, 'admin'),
        eq(accounts.status, 'active')
      )
    )

  return Boolean(admin)
}
