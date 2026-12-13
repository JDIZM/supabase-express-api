import type { Application } from 'express'
import { isAuthenticated } from '@/middleware/isAuthenticated.ts'
import { isAuthorized } from '@/middleware/isAuthorized.ts'
import { checkAccountStatus } from '@/middleware/checkAccountStatus.ts'
import { permissions } from '@/helpers/index.ts'
import { refreshSession, signInWithPassword, signUp } from '@/handlers/auth/auth.handlers.ts'
import {
  loginRateLimit,
  refreshRateLimit,
  sessionRateLimit,
  signupRateLimit,
} from '@/middleware/rateLimiter.ts'
import {
  createWorkspace,
  fetchWorkspace,
  fetchWorkspacesByAccountId,
  updateWorkspaceProfile,
  deleteWorkspace,
} from '@/handlers/workspaces/workspaces.handlers.ts'
import {
  getWorkspaceMembers,
  updateMemberRole,
  removeMember,
} from '@/handlers/memberships/memberships.handlers.ts'
import {
  acceptInvitation,
  cancelInvitation,
  createInvitation,
  listInvitations,
} from '@/handlers/invitations/invitations.handlers.ts'
import { getCurrentUser } from '@/handlers/me/me.handlers.ts'

const { API_ROUTES } = permissions

export function routes(app: Application): void {
  // Authentication routes with stricter rate limiting (no account status check - users need to login to get status updated)
  app.post(
    API_ROUTES.login,
    sessionRateLimit,
    loginRateLimit,
    isAuthenticated,
    isAuthorized,
    signInWithPassword
  )
  app.post(
    API_ROUTES.refresh,
    sessionRateLimit,
    refreshRateLimit,
    isAuthenticated,
    isAuthorized,
    refreshSession
  )
  app.post(API_ROUTES.signUp, signupRateLimit, isAuthenticated, isAuthorized, signUp)

  // User profile route - critical to check status here
  app.get(API_ROUTES.me, isAuthenticated, checkAccountStatus, isAuthorized, getCurrentUser)

  // Profile endpoints removed - access profiles through workspace context (/me, /workspaces/:id, /workspaces/:id/members)

  // Workspace management routes - all require active account status
  app.get(
    API_ROUTES.workspaces,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    fetchWorkspacesByAccountId
  )
  app.post(
    API_ROUTES.workspaces,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    createWorkspace
  )

  app.get(
    API_ROUTES.workspaceById,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    fetchWorkspace
  )
  app.patch(
    API_ROUTES.workspaceProfile,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    updateWorkspaceProfile
  )
  app.delete(
    API_ROUTES.workspaceById,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    deleteWorkspace
  )

  // Member management routes - all require active account status
  app.get(
    API_ROUTES.workspaceMembers,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    getWorkspaceMembers
  )
  app.post(
    API_ROUTES.workspaceMembers,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    createInvitation
  )
  app.put(
    API_ROUTES.workspaceMemberRole,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    updateMemberRole
  )
  app.delete(
    API_ROUTES.workspaceMemberRemove,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    removeMember
  )

  // Invitations
  app.get(
    API_ROUTES.workspaceInvitations,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    listInvitations
  )
  app.delete(
    API_ROUTES.workspaceInvitationById,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    cancelInvitation
  )
  app.post(
    API_ROUTES.invitationAccept,
    isAuthenticated,
    checkAccountStatus,
    isAuthorized,
    acceptInvitation
  )
}
