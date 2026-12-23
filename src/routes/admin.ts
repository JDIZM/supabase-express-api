import type { Application } from 'express'
import { isAuthenticated } from '@/middleware/isAuthenticated.ts'
import { isAuthorized } from '@/middleware/isAuthorized.ts'
import { adminRateLimit } from '@/middleware/rateLimiter.ts'
import { checkAccountStatus } from '@/middleware/checkAccountStatus.ts'
import { validateRequest } from '@/middleware/validateRequest.ts'
import {
  AccountCreateSchema,
  AccountStatusUpdateSchema,
  AdminMembershipQuerySchema,
  AdminPaginationQuerySchema,
  AdminRoleUpdateSchema,
  AuditLogQuerySchema,
  AuditLogStatsQuerySchema,
  UuidParamOnlySchema,
} from '@/request-schemas.ts'
import { permissions } from '@/helpers/index.ts'
import {
  listAllAccounts,
  createAccountForUser,
  updateAccountRole,
  updateAccountStatus,
  listAllWorkspaces,
  listAllMemberships,
} from '@/handlers/admin/admin.handlers.ts'
import { getAuditLogs, getAuditLogStats } from '@/handlers/admin/auditLogs.handlers.ts'

const { API_ROUTES } = permissions

export function adminRoutes(app: Application): void {
  // All admin routes require authentication, account status check, and SuperAdmin role
  // Apply stricter rate limiting for admin operations

  // Account management
  app.get(
    API_ROUTES.adminAccounts,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: AdminPaginationQuerySchema }),
    listAllAccounts
  )
  app.post(
    API_ROUTES.adminAccounts,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ body: AccountCreateSchema }),
    createAccountForUser
  )
  app.put(
    API_ROUTES.adminAccountRole,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ params: UuidParamOnlySchema, body: AdminRoleUpdateSchema }),
    updateAccountRole
  )
  app.put(
    API_ROUTES.adminAccountStatus,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ params: UuidParamOnlySchema, body: AccountStatusUpdateSchema }),
    updateAccountStatus
  )

  // Workspace monitoring (read-only)
  app.get(
    API_ROUTES.adminWorkspaces,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: AdminPaginationQuerySchema }),
    listAllWorkspaces
  )

  // Membership management
  app.get(
    API_ROUTES.adminMemberships,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: AdminMembershipQuerySchema }),
    listAllMemberships
  )

  // Audit log management
  app.get(
    API_ROUTES.adminAuditLogs,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: AuditLogQuerySchema }),
    getAuditLogs
  )
  app.get(
    API_ROUTES.adminAuditLogStats,
    adminRateLimit,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    validateRequest({ query: AuditLogStatsQuerySchema }),
    getAuditLogStats
  )
}
