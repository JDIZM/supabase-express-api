import { auditLogs, accounts } from '@/schema.ts'
import { logger } from '@/helpers/index.ts'
import { eq } from 'drizzle-orm'
import type { Request } from 'express'
import { type Transaction } from '@/types/database.ts'

export interface AuditLogData {
  action: string
  entityType: string
  entityId: string
  actorId: string
  targetId?: string
  details?: Record<string, unknown>
  workspaceId?: string
}

/**
 * Create an audit log entry, in the transaction of the change being logged. A failed insert
 * throws, so the change rolls back with it.
 */
export async function createAuditLog(
  tx: Transaction,
  req: Request,
  data: AuditLogData
): Promise<void> {
  // req.ip follows TRUST_PROXY; a forwarding header read directly is whatever the client sent.
  const ipAddress = req.ip
  const userAgent = req.headers['user-agent'] || undefined

  // The lookups use the transaction too: a separate connection cannot see its rows.
  const [actor] = await tx
    .select({ email: accounts.email })
    .from(accounts)
    .where(eq(accounts.uuid, data.actorId))
    .limit(1)

  let targetEmail: string | undefined
  if (data.targetId) {
    const [target] = await tx
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.uuid, data.targetId))
      .limit(1)
    targetEmail = target?.email
  }

  // Create audit log entry
  await tx.insert(auditLogs).values({
    action: data.action,
    entityType: data.entityType,
    entityId: data.entityId,
    actorId: data.actorId,
    actorEmail: actor?.email || 'unknown',
    targetId: data.targetId,
    targetEmail,
    details: data.details,
    ipAddress,
    userAgent,
    workspaceId: data.workspaceId,
  })

  logger.info({
    msg: 'Audit log created',
    action: data.action,
    entityType: data.entityType,
    entityId: data.entityId,
    actorId: data.actorId,
    targetId: data.targetId,
    workspaceId: data.workspaceId,
  })
}

/**
 * Predefined audit actions for consistency
 */
export const AUDIT_ACTIONS = {
  // Account actions (super admin)
  ACCOUNT_CREATED: 'account_created',
  ACCOUNT_STATUS_UPDATED: 'account_status_updated',
  ACCOUNT_ROLE_UPDATED: 'account_role_updated',

  // Workspace actions
  WORKSPACE_CREATED: 'workspace_created',
  WORKSPACE_DELETED: 'workspace_deleted',
  WORKSPACE_OWNER_TRANSFERRED: 'workspace_owner_transferred',

  // Membership actions
  MEMBER_ADDED: 'member_added',
  MEMBER_REMOVED: 'member_removed',
  MEMBER_ROLE_UPDATED: 'member_role_updated',

  // Invitation actions
  INVITATION_CREATED: 'invitation_created',
  INVITATION_CANCELLED: 'invitation_cancelled',
} as const

/**
 * Entity types for audit logs
 */
export const ENTITY_TYPES = {
  ACCOUNT: 'account',
  WORKSPACE: 'workspace',
  MEMBERSHIP: 'membership',
  INVITATION: 'invitation',
} as const
