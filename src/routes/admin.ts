import type { Application } from 'express'
import { isAuthenticated } from '@/middleware/isAuthenticated.ts'
import { isAuthorized } from '@/middleware/isAuthorized.ts'
import { adminRateLimit } from '@/middleware/rateLimiter.ts'
import { checkAccountStatus } from '@/middleware/checkAccountStatus.ts'
import { validateRequest } from '@/middleware/validateRequest.ts'
import { AccountCreateSchema } from '@/docs/openapi-schemas.ts'
import {
  accountParams,
  accountRoleBody,
  accountStatusBody,
  accountsQuery,
  membershipsQuery,
  workspacesQuery,
  listAllAccounts,
  createAccountForUser,
  updateAccountRole,
  updateAccountStatus,
  listAllWorkspaces,
  listAllMemberships,
} from '@/handlers/admin/admin.handlers.ts'
import {
  auditLogStatsQuerySchema,
  auditLogsQuerySchema,
  getAuditLogs,
  getAuditLogStats,
} from '@/handlers/admin/auditLogs.handlers.ts'

export function adminRoutes(app: Application): void {
  // All admin routes require authentication, account status check, and SuperAdmin role
  // Apply stricter rate limiting for admin operations

  // Account management
  app.get(
    '/admin/accounts',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: accountsQuery }),
    listAllAccounts
  )
  app.post(
    '/admin/accounts',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ body: AccountCreateSchema }),
    createAccountForUser
  )
  app.put(
    '/admin/accounts/:id/role',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ params: accountParams, body: accountRoleBody }),
    updateAccountRole
  )
  app.put(
    '/admin/accounts/:id/status',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ params: accountParams, body: accountStatusBody }),
    updateAccountStatus
  )

  // Workspace monitoring (read-only)
  app.get(
    '/admin/workspaces',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: workspacesQuery }),
    listAllWorkspaces
  )

  // Membership management
  app.get(
    '/admin/memberships',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: membershipsQuery }),
    listAllMemberships
  )

  // Audit log management
  app.get(
    '/admin/audit-logs',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: auditLogsQuerySchema }),
    getAuditLogs
  )
  app.get(
    '/admin/audit-logs/stats',
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: auditLogStatsQuerySchema }),
    getAuditLogStats
  )
}
