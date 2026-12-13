import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'
import {
  accountSelectSchema,
  accountInsertSchema,
  workspaceSelectSchema,
  workspaceInsertSchema,
  profileSelectSchema,
  profileInsertSchema,
  workspaceMembershipSelectSchema,
  workspaceMembershipInsertSchema,
  auditLogSelectSchema,
  workspaceInvitationSelectSchema,
} from '@/schema.ts'

// Extend Zod with OpenAPI functionality
extendZodWithOpenApi(z)

// Reuse drizzle-zod schemas as the foundation for OpenAPI schemas
// This eliminates duplication and ensures consistency with database schema
// We need to wrap them with z.object() to get the .openapi() method

export const AccountSchema = z.object(accountSelectSchema.shape).openapi('Account')

// Account creation (omit server-controlled fields)
export const AccountCreateSchema = z
  .object(accountInsertSchema.shape)
  .omit({ uuid: true, createdAt: true, isSuperAdmin: true })
  .openapi('AccountCreate')

export const WorkspaceSchema = z.object(workspaceSelectSchema.shape).openapi('Workspace')

export const WorkspaceCreateSchema = z
  .object(workspaceInsertSchema.shape)
  .omit({ uuid: true, createdAt: true, accountId: true })
  .openapi('WorkspaceCreate')

export const ProfileSchema = z.object(profileSelectSchema.shape).openapi('Profile')

export const MembershipSchema = z
  .object(workspaceMembershipSelectSchema.shape)
  .openapi('Membership')

// Custom schemas for API operations (not direct DB operations)
// Use drizzle-zod as foundation but customize for API needs
export const InvitationCreateSchema = z
  .object({
    email: z.email().describe('Email of the person to invite'),
    role: z
      .object(workspaceMembershipInsertSchema.shape)
      .shape.role.describe('Role in the workspace once they accept'),
  })
  .openapi('InvitationCreate')

export const InvitationAcceptSchema = z
  .object({
    token: z.string().min(1).describe('The token returned when the invitation was created'),
  })
  .openapi('InvitationAccept')

// What an admin sees: the token hash and internal ids stay out.
export const InvitationSchema = z
  .object(workspaceInvitationSelectSchema.shape)
  .omit({ tokenHash: true, workspaceId: true, createdBy: true })
  .openapi('Invitation')

export const ProfileUpdateSchema = z
  .object(profileInsertSchema.shape)
  .pick({ name: true })
  .openapi('ProfileUpdate')

// Response schemas - matches actual gatewayResponse helper output
export const SuccessResponseSchema = z
  .object({
    code: z.number().describe('HTTP status code'),
    message: z.string().describe('Success message'),
    data: z.unknown().describe('Response data'),
  })
  .openapi('SuccessResponse')

export const ErrorResponseSchema = z
  .object({
    code: z.number().describe('HTTP status code'),
    message: z.string().describe('Error message'),
    error: z.string().describe('Error details'),
  })
  .openapi('ErrorResponse')

// TODO I think we need a filter model schema... maybe align with ag-grid? or create an adapter for ag-Grid.
export const PaginationSchema = z
  .object({
    page: z.number().int().positive(),
    limit: z.number().int().positive(),
    total: z.number().int().min(0),
    pages: z.number().int().min(0),
  })
  .openapi('Pagination')

export const AuditLogSchema = z.object(auditLogSelectSchema.shape).openapi('AuditLog')

// Parameter schemas
export const PaginationQuerySchema = z
  .object({
    page: z
      .number()
      .int()
      .positive()
      .default(1)
      .openapi({ description: 'Page number for pagination' }),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .openapi({ description: 'Number of items per page' }),
  })
  .openapi('PaginationQuery')

export const UuidParamSchema = z
  .object({
    id: z.uuid().openapi({ description: 'UUID identifier' }),
  })
  .openapi('UuidParam')

export const AuditLogStatsSchema = z
  .object({
    period: z.string(),
    startDate: z.iso.datetime(),
    endDate: z.iso.datetime(),
    actionStats: z.array(
      z.object({
        action: z.string(),
        count: z.number(),
      })
    ),
    entityTypeStats: z.array(
      z.object({
        entityType: z.string(),
        count: z.number(),
      })
    ),
    topActors: z.array(
      z.object({
        actorId: z.uuid(),
        actorEmail: z.string(),
        count: z.number(),
      })
    ),
    dailyActivity: z.array(
      z.object({
        date: z.string(),
        count: z.number(),
      })
    ),
  })
  .openapi('AuditLogStats')

// Common parameter schemas
export const UuidParamOnlySchema = z
  .object({
    id: z.uuid().describe('UUID identifier'),
  })
  .openapi('UuidParamOnly')

export const WorkspaceHeaderSchema = z
  .object({
    'x-workspace-id': z
      .uuid()
      .optional()
      .describe(
        'Optional workspace ID for context. The path workspace id is authoritative; if this header is present it must match the path id exactly or the request is rejected.'
      ),
  })
  .openapi('WorkspaceHeader')

export const UuidParamsWithMemberSchema = z
  .object({
    id: z.uuid().describe('Workspace ID'),
    memberId: z.uuid().describe('Member ID'),
  })
  .openapi('UuidParamsWithMember')

// Authentication request schemas
export const LoginRequestSchema = z
  .object({
    email: z.email().describe('User email address'),
    password: z.string().min(6).describe('User password'),
  })
  .openapi('LoginRequest')

export const RefreshRequestSchema = z
  .object({
    refreshToken: z.string().min(1).describe('The refresh token from login or the last refresh'),
  })
  .openapi('RefreshRequest')

export const SignupRequestSchema = z
  .object({
    email: z.email().describe('User email address'),
    password: z.string().min(6).describe('User password'),
    fullName: z.string().min(1).describe('User full name'),
    phone: z.string().max(256).optional().describe('User phone number'),
  })
  .openapi('SignupRequest')

// Role update schemas
export const MemberRoleUpdateSchema = z
  .object({
    role: z.enum(['admin', 'user']).describe('New role for the member'),
  })
  .openapi('MemberRoleUpdate')

export const WorkspaceOwnerUpdateSchema = z
  .object({
    accountId: z.uuid().describe('The account of an active admin of this workspace'),
  })
  .openapi('WorkspaceOwnerUpdate')

export const AdminRoleUpdateSchema = z
  .object({
    isSuperAdmin: z.boolean().describe('Whether the account should be a SuperAdmin'),
  })
  .openapi('AdminRoleUpdate')

export const AccountStatusUpdateSchema = z
  .object({
    status: z.enum(['active', 'inactive', 'suspended']).describe('New account status'),
  })
  .openapi('AccountStatusUpdate')

// Common response data schemas
export const MessageResponseDataSchema = z
  .object({
    message: z.string().describe('Response message'),
  })
  .openapi('MessageResponseData')

export const AccountResponseDataSchema = z
  .object({
    account: AccountSchema,
  })
  .openapi('AccountResponseData')

export const WorkspaceResponseDataSchema = z
  .object({
    workspace: WorkspaceSchema,
  })
  .openapi('WorkspaceResponseData')

export const ProfileResponseDataSchema = z
  .object({
    profile: ProfileSchema,
  })
  .openapi('ProfileResponseData')

export const MembershipResponseDataSchema = z
  .object({
    membership: MembershipSchema,
  })
  .openapi('MembershipResponseData')

// Authentication response data schemas
export const AuthTokenDataSchema = z
  .object({
    accessToken: z.string().describe('JWT access token'),
    refreshToken: z.string(),
    expiresIn: z.number().describe('Seconds until the access token expires'),
    user: z.object({ id: z.uuid(), email: z.email().optional() }),
  })
  .openapi('AuthTokenData')

// Complex composite schemas
export const WorkspaceMemberSchema = z
  .object({
    account: AccountSchema,
    profile: ProfileSchema,
    membership: MembershipSchema,
  })
  .openapi('WorkspaceMember')

export const UserWorkspaceInfoSchema = z
  .object({
    workspace: WorkspaceSchema,
    profile: ProfileSchema,
    membership: MembershipSchema,
  })
  .openapi('UserWorkspaceInfo')

export const WorkspaceWithMembersDataSchema = z
  .object({
    workspace: WorkspaceSchema,
    members: z.array(WorkspaceMemberSchema),
    memberCount: z.number().describe('Total number of workspace members'),
  })
  .openapi('WorkspaceWithMembersData')

export const WorkspaceMembersDataSchema = z
  .object({
    members: z.array(WorkspaceMemberSchema),
    memberCount: z.number().describe('Total number of workspace members'),
  })
  .openapi('WorkspaceMembersData')

export const CreateWorkspaceDataSchema = z
  .object({
    workspace: WorkspaceSchema,
    profile: ProfileSchema,
    membership: MembershipSchema,
  })
  .openapi('CreateWorkspaceData')

export const UserProfileDataSchema = z
  .object({
    account: AccountSchema,
    workspaces: z.array(UserWorkspaceInfoSchema),
    workspaceCount: z.number().describe('Total number of user workspaces'),
  })
  .openapi('UserProfileData')

// Admin query filters
export const AdminPaginationQuerySchema = z
  .object({
    page: z.number().int().positive().default(1).describe('Page number for pagination'),
    limit: z.number().int().min(1).max(100).default(20).describe('Number of items per page'),
  })
  .openapi('AdminPaginationQuery')

export const AdminMembershipQuerySchema = z
  .object({
    page: z.number().int().positive().default(1).describe('Page number for pagination'),
    limit: z.number().int().min(1).max(100).default(20).describe('Number of items per page'),
    workspaceId: z.uuid().optional().describe('Filter by workspace ID'),
    accountId: z.uuid().optional().describe('Filter by account ID'),
  })
  .openapi('AdminMembershipQuery')

export const AuditLogQuerySchema = z
  .object({
    page: z.number().int().positive().default(1).describe('Page number for pagination'),
    limit: z.number().int().min(1).max(100).default(50).describe('Number of items per page'),
    action: z.string().optional().describe('Filter by action type'),
    entityType: z.string().optional().describe('Filter by entity type'),
    actorId: z.uuid().optional().describe('Filter by actor ID'),
    entityId: z.uuid().optional().describe('Filter by entity ID'),
    workspaceId: z.uuid().optional().describe('Filter by workspace ID'),
    startDate: z.string().optional().describe('Filter by start date (ISO 8601)'),
    endDate: z.string().optional().describe('Filter by end date (ISO 8601)'),
  })
  .openapi('AuditLogQuery')

export const AuditLogStatsQuerySchema = z
  .object({
    days: z.number().int().min(1).max(365).default(30).describe('Number of days to analyze'),
  })
  .openapi('AuditLogStatsQuery')

// Simplified reference schemas for admin endpoints
export const SimpleAccountSchema = z
  .object({
    uuid: z.uuid(),
    email: z.email(),
    fullName: z.string(),
  })
  .openapi('SimpleAccount')

export const SimpleWorkspaceSchema = z
  .object({
    uuid: z.uuid(),
    name: z.string(),
  })
  .openapi('SimpleWorkspace')

// Standardized success response patterns
export const AccountsWithPaginationDataSchema = z
  .object({
    accounts: z.array(AccountSchema),
    pagination: PaginationSchema,
  })
  .openapi('AccountsWithPaginationData')

export const WorkspacesWithPaginationDataSchema = z
  .object({
    workspaces: z.array(
      WorkspaceSchema.extend({
        memberCount: z.number().describe('Number of workspace members'),
      })
    ),
    pagination: PaginationSchema,
  })
  .openapi('WorkspacesWithPaginationData')

export const WorkspacesListDataSchema = z
  .object({
    data: z.array(WorkspaceSchema),
  })
  .openapi('WorkspacesListData')

// Audit log response schemas
export const AuditLogWithDetailsSchema = z
  .object({
    auditLog: AuditLogSchema,
    actor: SimpleAccountSchema.nullable(),
    target: SimpleAccountSchema.nullable(),
    workspace: SimpleWorkspaceSchema.nullable(),
  })
  .openapi('AuditLogWithDetails')

export const AuditLogsWithPaginationDataSchema = z
  .object({
    auditLogs: z.array(AuditLogWithDetailsSchema),
    pagination: PaginationSchema,
    filters: z.object({
      action: z.string().nullable(),
      entityType: z.string().nullable(),
      actorId: z.uuid().nullable(),
      entityId: z.uuid().nullable(),
      workspaceId: z.uuid().nullable(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
    }),
  })
  .openapi('AuditLogsWithPaginationData')

// Membership response schemas
export const MembershipWithDetailsSchema = z
  .object({
    membership: MembershipSchema,
    workspace: SimpleWorkspaceSchema,
    account: SimpleAccountSchema,
  })
  .openapi('MembershipWithDetails')

export const MembershipsWithPaginationDataSchema = z
  .object({
    memberships: z.array(MembershipWithDetailsSchema),
    pagination: PaginationSchema,
  })
  .openapi('MembershipsWithPaginationData')
