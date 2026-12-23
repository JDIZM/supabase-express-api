import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'
import {
  accountSelectSchema,
  workspaceSelectSchema,
  profileSelectSchema,
  workspaceMembershipSelectSchema,
  auditLogSelectSchema,
  workspaceInvitationSelectSchema,
} from '@/schema.ts'

// Extend Zod with OpenAPI functionality
extendZodWithOpenApi(z)

// Reuse drizzle-zod schemas as the foundation for OpenAPI schemas
// This eliminates duplication and ensures consistency with database schema
// We need to wrap them with z.object() to get the .openapi() method

// A reply is JSON, so a timestamp arrives as an ISO string. drizzle-zod expects a Date.
const timestamp = z.iso.datetime().nullable()

export const AccountSchema = z
  .object(accountSelectSchema.shape)
  .extend({ createdAt: timestamp })
  .openapi('Account')

export const WorkspaceSchema = z
  .object(workspaceSelectSchema.shape)
  .extend({ createdAt: timestamp })
  .openapi('Workspace')

export const ProfileSchema = z
  .object(profileSelectSchema.shape)
  .extend({ createdAt: timestamp })
  .openapi('Profile')

export const MembershipSchema = z
  .object(workspaceMembershipSelectSchema.shape)
  .openapi('Membership')

// What an admin sees: the token hash and internal ids stay out.
export const InvitationSchema = z
  .object(workspaceInvitationSelectSchema.shape)
  .omit({ tokenHash: true, workspaceId: true, createdBy: true })
  .extend({ createdAt: timestamp, expiresAt: z.iso.datetime() })
  .openapi('Invitation')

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
    error: z.string().describe('Error code, such as NOT_FOUND'),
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

export const AuditLogSchema = z
  .object(auditLogSelectSchema.shape)
  .extend({ createdAt: timestamp })
  .openapi('AuditLog')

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

// Request headers. Bodies, params and queries are in src/request-schemas.ts.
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

// Common response data schemas
export const AccountResponseDataSchema = z
  .object({
    account: AccountSchema,
  })
  .openapi('AccountResponseData')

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

// The handlers select a few columns of a member's rows, not whole rows
const MemberProfileSchema = ProfileSchema.pick({ uuid: true, name: true, createdAt: true })
const MemberMembershipSchema = MembershipSchema.pick({ uuid: true, role: true })

// Complex composite schemas
export const WorkspaceMemberSchema = z
  .object({
    account: SimpleAccountSchema,
    profile: MemberProfileSchema,
    membership: MemberMembershipSchema,
  })
  .openapi('WorkspaceMember')

export const UserWorkspaceInfoSchema = z
  .object({
    workspace: WorkspaceSchema.omit({ accountId: true }).extend({
      ownerId: z.uuid().describe('Account id of the workspace owner'),
    }),
    profile: MemberProfileSchema,
    membership: MemberMembershipSchema,
  })
  .openapi('UserWorkspaceInfo')

// GET /workspaces/{id}: the workspace row with its members beside it
export const WorkspaceWithMembersDataSchema = WorkspaceSchema.extend({
  members: z.array(
    z.object({
      account: SimpleAccountSchema,
      profile: MemberProfileSchema.nullable().describe('Null when the member has no profile'),
      membership: MemberMembershipSchema,
    })
  ),
  memberCount: z.number().describe('Total number of workspace members'),
}).openapi('WorkspaceWithMembersData')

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
      z.object({
        workspace: WorkspaceSchema,
        owner: SimpleAccountSchema,
        memberCount: z.number().describe('Number of workspace members'),
      })
    ),
    pagination: PaginationSchema,
  })
  .openapi('WorkspacesWithPaginationData')

// Audit log response schemas
export const AuditLogWithDetailsSchema = z
  .object({
    auditLog: AuditLogSchema.omit({
      actorId: true,
      actorEmail: true,
      targetId: true,
      targetEmail: true,
    }),
    actor: SimpleAccountSchema.nullable(),
    // Joined with raw SQL, so a missing row is an object of nulls, not null.
    target: z.object({
      uuid: z.uuid().nullable(),
      email: z.string().nullable(),
      fullName: z.string().nullable(),
    }),
    workspace: z.object({ uuid: z.uuid().nullable(), name: z.string().nullable() }),
  })
  .openapi('AuditLogWithDetails')

export const AuditLogsWithPaginationDataSchema = z
  .object({
    auditLogs: z.array(AuditLogWithDetailsSchema),
    pagination: PaginationSchema,
    // The filters the request set. One it did not set is left out.
    filters: z.object({
      action: z.string().optional(),
      entityType: z.string().optional(),
      actorId: z.uuid().optional(),
      entityId: z.uuid().optional(),
      workspaceId: z.uuid().optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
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

// GET /health sends this bare, outside the success envelope.
export const HealthSchema = z
  .object({
    uptime: z.number().describe('Seconds the process has been up'),
    message: z.string(),
    date: z.iso.datetime(),
  })
  .openapi('Health')
