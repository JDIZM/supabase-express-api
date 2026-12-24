import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'
import {
  accounts,
  profileInsertSchema,
  workspaceInsertSchema,
  workspaceMemberships,
} from '@/schema.ts'

// Every request body, params and query, used by validateRequest, the handlers and the OpenAPI spec.
// The spec imports this file, so it must not import a handler or the database.
extendZodWithOpenApi(z)

export const uuidSchema = z.uuid()

// Postgres text cannot hold a NUL. Refused here: at signup, a failed insert would show that the
// email is new, because a registered email never reaches the insert.
const noNul = (value: string) => !value.includes('\0')

// A name of only spaces would show as blank, so it is trimmed and must still have a character.
// Account names use it too: a profile with no name of its own takes the account's.
const nameSchema = z.string().trim().min(1).refine(noNul)

// Authentication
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
    fullName: nameSchema.describe('User full name'),
    phone: z.string().max(256).refine(noNul).optional().describe('User phone number'),
  })
  .openapi('SignupRequest')

// Bodies
export const WorkspaceCreateSchema = z
  .object(workspaceInsertSchema.shape)
  .pick({ name: true, description: true })
  .extend({
    name: nameSchema.describe('Workspace name'),
    // Blank or only spaces falls back to the account's name.
    profileName: z
      .string()
      .trim()
      .optional()
      .describe("Name of the creator's profile. Defaults to the account's full name"),
  })
  .openapi('WorkspaceCreate')

export const WorkspaceOwnerUpdateSchema = z
  .object({
    accountId: uuidSchema.describe('The account of an active admin of this workspace'),
  })
  .openapi('WorkspaceOwnerUpdate')

export const ProfileUpdateSchema = z
  .object(profileInsertSchema.shape)
  .pick({ name: true })
  .extend({ name: nameSchema.describe('Profile name') })
  .openapi('ProfileUpdate')

export const MemberRoleUpdateSchema = z
  .object({
    role: z.enum(workspaceMemberships.role.enumValues).describe('New role for the member'),
  })
  .openapi('MemberRoleUpdate')

export const InvitationCreateSchema = z
  .object({
    email: z.email().describe('Email of the person to invite'),
    role: z
      .enum(workspaceMemberships.role.enumValues)
      .describe('Role in the workspace once they accept'),
  })
  .openapi('InvitationCreate')

export const InvitationAcceptSchema = z
  .object({
    token: z.string().min(1).describe('The token returned when the invitation was created'),
  })
  .openapi('InvitationAccept')

export const AccountCreateSchema = z
  .object({
    email: z.email().describe('Email of the new account'),
    fullName: nameSchema.describe('Full name'),
    phone: z.string().max(256).optional().describe('Phone number'),
    isSuperAdmin: z.boolean().optional().describe('Create a SuperAdmin. Defaults to false'),
  })
  .openapi('AccountCreate')

export const AdminRoleUpdateSchema = z
  .object({
    isSuperAdmin: z.boolean().describe('Whether the account should be a SuperAdmin'),
  })
  .openapi('AdminRoleUpdate')

export const AccountStatusUpdateSchema = z
  .object({
    status: z.enum(accounts.status.enumValues).describe('New account status'),
  })
  .openapi('AccountStatusUpdate')

// Path parameters
export const UuidParamOnlySchema = z
  .object({
    id: uuidSchema.describe('UUID identifier'),
  })
  .openapi('UuidParamOnly')

export const UuidParamsWithMemberSchema = z
  .object({
    id: uuidSchema.describe('Workspace ID'),
    memberId: uuidSchema.describe('Member ID'),
  })
  .openapi('UuidParamsWithMember')

export const InvitationParamsSchema = z.object({ id: uuidSchema, invitationId: uuidSchema })

// Queries
/** The `page` and `limit` query values of a list route. `limit` is 1 to 100. */
const pageQuery = (defaultLimit: number) =>
  z.object({
    page: z.coerce.number().int().positive().default(1).describe('Page number for pagination'),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(defaultLimit)
      .describe('Number of items per page'),
  })

export const AdminPaginationQuerySchema = pageQuery(20).openapi('AdminPaginationQuery')

export const AdminMembershipQuerySchema = pageQuery(20)
  .extend({
    workspaceId: uuidSchema.optional().describe('Filter by workspace ID'),
    accountId: uuidSchema.optional().describe('Filter by account ID'),
  })
  .openapi('AdminMembershipQuery')

export const AuditLogQuerySchema = pageQuery(50)
  .extend({
    action: z.string().optional().describe('Filter by action type'),
    entityType: z.string().optional().describe('Filter by entity type'),
    actorId: uuidSchema.optional().describe('Filter by actor ID'),
    entityId: uuidSchema.optional().describe('Filter by entity ID'),
    workspaceId: uuidSchema.optional().describe('Filter by workspace ID'),
    startDate: z.iso.datetime().optional().describe('Filter by start date (ISO 8601)'),
    endDate: z.iso.datetime().optional().describe('Filter by end date (ISO 8601)'),
  })
  .openapi('AuditLogQuery')

export const AuditLogStatsQuerySchema = z
  .object({
    days: z.coerce.number().int().min(1).max(365).default(30).describe('Number of days to analyze'),
  })
  .openapi('AuditLogStatsQuery')
