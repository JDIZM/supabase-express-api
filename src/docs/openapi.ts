import { config } from '@/config.ts'
import pkg from '../../package.json' with { type: 'json' }
import { OpenAPIRegistry, OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'
import {
  AccountCreateSchema,
  AccountResponseDataSchema,
  AccountSchema,
  AccountStatusUpdateSchema,
  // Standardized response patterns
  AccountsWithPaginationDataSchema,
  AdminMembershipQuerySchema,
  // Query schemas
  AdminPaginationQuerySchema,
  AdminRoleUpdateSchema,
  AuditLogQuerySchema,
  AuditLogStatsQuerySchema,
  AuditLogStatsSchema,
  AuditLogWithDetailsSchema,
  AuditLogsWithPaginationDataSchema,
  AuthTokenDataSchema,
  CreateWorkspaceDataSchema,
  ErrorResponseSchema,
  HealthSchema,
  // Request schemas
  LoginRequestSchema,
  RefreshRequestSchema,
  InvitationAcceptSchema,
  InvitationCreateSchema,
  InvitationSchema,
  MemberRoleUpdateSchema,
  MembershipResponseDataSchema,
  MembershipSchema,
  MembershipWithDetailsSchema,
  MembershipsWithPaginationDataSchema,
  PaginationSchema,
  ProfileResponseDataSchema,
  ProfileSchema,
  ProfileUpdateSchema,
  SignupRequestSchema,
  // Simple reference schemas
  SimpleAccountSchema,
  SimpleWorkspaceSchema,
  SuccessResponseSchema,
  UserProfileDataSchema,
  UserWorkspaceInfoSchema,
  // Parameter schemas
  UuidParamOnlySchema,
  UuidParamsWithMemberSchema,
  WorkspaceCreateSchema,
  WorkspaceHeaderSchema,
  // Complex composite schemas
  WorkspaceMemberSchema,
  WorkspaceMembersDataSchema,
  WorkspaceOwnerUpdateSchema,
  WorkspaceSchema,
  WorkspaceWithMembersDataSchema,
  WorkspacesWithPaginationDataSchema,
} from './openapi-schemas.ts'

// Exported so the drift test can read the schema each route registers.
export const registry = new OpenAPIRegistry()

// Register all schemas
registry.register('Account', AccountSchema)
registry.register('AccountCreate', AccountCreateSchema)
registry.register('Workspace', WorkspaceSchema)
registry.register('WorkspaceCreate', WorkspaceCreateSchema)
registry.register('Profile', ProfileSchema)
registry.register('ProfileUpdate', ProfileUpdateSchema)
registry.register('Membership', MembershipSchema)
registry.register('InvitationCreate', InvitationCreateSchema)
registry.register('InvitationAccept', InvitationAcceptSchema)
registry.register('Invitation', InvitationSchema)
registry.register('SuccessResponse', SuccessResponseSchema)
registry.register('ErrorResponse', ErrorResponseSchema)
registry.register('Pagination', PaginationSchema)
registry.register('AuditLogStats', AuditLogStatsSchema)
registry.register('Health', HealthSchema)

// Register parameter schemas
registry.register('UuidParamOnly', UuidParamOnlySchema)
registry.register('WorkspaceHeader', WorkspaceHeaderSchema)
registry.register('UuidParamsWithMember', UuidParamsWithMemberSchema)

// Register request schemas
registry.register('LoginRequest', LoginRequestSchema)
registry.register('RefreshRequest', RefreshRequestSchema)
registry.register('SignupRequest', SignupRequestSchema)
registry.register('MemberRoleUpdate', MemberRoleUpdateSchema)
registry.register('WorkspaceOwnerUpdate', WorkspaceOwnerUpdateSchema)
registry.register('AdminRoleUpdate', AdminRoleUpdateSchema)
registry.register('AccountStatusUpdate', AccountStatusUpdateSchema)

// Register response data schemas
registry.register('AccountResponseData', AccountResponseDataSchema)
registry.register('ProfileResponseData', ProfileResponseDataSchema)
registry.register('MembershipResponseData', MembershipResponseDataSchema)
registry.register('AuthTokenData', AuthTokenDataSchema)

// Register complex composite schemas
registry.register('WorkspaceMember', WorkspaceMemberSchema)
registry.register('UserWorkspaceInfo', UserWorkspaceInfoSchema)
registry.register('WorkspaceWithMembersData', WorkspaceWithMembersDataSchema)
registry.register('WorkspaceMembersData', WorkspaceMembersDataSchema)
registry.register('CreateWorkspaceData', CreateWorkspaceDataSchema)
registry.register('UserProfileData', UserProfileDataSchema)

// Register query schemas
registry.register('AdminPaginationQuery', AdminPaginationQuerySchema)
registry.register('AdminMembershipQuery', AdminMembershipQuerySchema)
registry.register('AuditLogQuery', AuditLogQuerySchema)
registry.register('AuditLogStatsQuery', AuditLogStatsQuerySchema)

// Register simple reference schemas
registry.register('SimpleAccount', SimpleAccountSchema)
registry.register('SimpleWorkspace', SimpleWorkspaceSchema)

// Register standardized response patterns
registry.register('AccountsWithPaginationData', AccountsWithPaginationDataSchema)
registry.register('WorkspacesWithPaginationData', WorkspacesWithPaginationDataSchema)
registry.register('AuditLogWithDetails', AuditLogWithDetailsSchema)
registry.register('AuditLogsWithPaginationData', AuditLogsWithPaginationDataSchema)
registry.register('MembershipWithDetails', MembershipWithDetailsSchema)
registry.register('MembershipsWithPaginationData', MembershipsWithPaginationDataSchema)

// Security scheme for JWT Bearer token
registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
})

const json = (schema: z.ZodType) => ({ 'application/json': { schema } })
const failure = (description: string) => ({ description, content: json(ErrorResponseSchema) })
const success = (description: string, data: z.ZodType) => ({
  description,
  content: json(SuccessResponseSchema.extend({ data })),
})

// The errors that come from the middleware, so most routes can return them. Described once here,
// and each route lists the ones it can return: src/docs/openapi.test.ts checks that it does.
const sharedError = (name: string, description: string) =>
  registry.registerComponent('responses', name, {
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
  })

sharedError(
  'BadRequest',
  'The body, path parameters or query failed validation, or x-workspace-id differs from the ' +
    'workspace id in the path. The reply never echoes the input.'
)
sharedError('Unauthorized', 'No token, an invalid or expired token, or no account for the token')
sharedError(
  'Forbidden',
  'The account is not active, the caller is not a member of the workspace with the role the ' +
    'route needs, or (admin routes) the caller is not a SuperAdmin'
)
sharedError('TooManyRequests', 'The rate limit for this route was exceeded. Try again later')

const ref = (name: string) => ({ $ref: `#/components/responses/${name}` })
const badRequest = { 400: ref('BadRequest') }
const tooManyRequests = { 429: ref('TooManyRequests') }
const signedIn = { 401: ref('Unauthorized'), 403: ref('Forbidden'), ...tooManyRequests }

const secured = [{ bearerAuth: [] }]
const workspaceRequest = { params: UuidParamOnlySchema, headers: WorkspaceHeaderSchema }
const memberRequest = { params: UuidParamsWithMemberSchema, headers: WorkspaceHeaderSchema }
const unavailable = failure('Supabase could not be reached. Try again later')

// Health
registry.registerPath({
  method: 'get',
  path: '/health',
  summary: 'Health check',
  description: 'Public. The reply is not wrapped in the usual code, message and data envelope.',
  tags: ['Health'],
  responses: {
    200: { description: 'The server is up', content: json(HealthSchema) },
    ...tooManyRequests,
  },
})

// Authentication routes
registry.registerPath({
  method: 'post',
  path: '/login',
  summary: 'User login',
  description: 'Authenticate user with email and password',
  tags: ['Authentication'],
  request: { body: { content: json(LoginRequestSchema) } },
  responses: {
    200: success('Login successful', AuthTokenDataSchema),
    ...badRequest,
    401: failure('Invalid credentials'),
    ...tooManyRequests,
    503: unavailable,
  },
})

registry.registerPath({
  method: 'post',
  path: '/refresh',
  summary: 'Refresh a session',
  description:
    'Swap a refresh token for a new access token and refresh token. The reply has the same shape ' +
    'as login. Supabase rotates refresh tokens, so keep the new one.',
  tags: ['Authentication'],
  request: { body: { content: json(RefreshRequestSchema) } },
  responses: {
    200: success('Session refreshed', AuthTokenDataSchema),
    ...badRequest,
    401: failure('The refresh token was not accepted'),
    ...tooManyRequests,
    503: unavailable,
  },
})

registry.registerPath({
  method: 'post',
  path: '/signup',
  summary: 'User registration',
  description:
    'Start a signup. The reply is the same for a new and a registered email, so it does not say ' +
    'whether an account was created.',
  tags: ['Authentication'],
  request: { body: { content: json(SignupRequestSchema) } },
  responses: {
    200: success(
      'Signup received. A registered email gets the same reply as a new one.',
      z.string().describe('Always "Signup received"')
    ),
    ...badRequest,
    401: failure('Unable to sign up'),
    ...tooManyRequests,
    500: failure('The account could not be created'),
  },
})

// User and workspaces
registry.registerPath({
  method: 'get',
  path: '/me',
  summary: 'Get current user profile',
  description: "Returns the current user's account information and all workspaces they belong to",
  security: secured,
  tags: ['User'],
  responses: {
    200: success('Current user profile retrieved successfully', UserProfileDataSchema),
    ...signedIn,
  },
})

registry.registerPath({
  method: 'get',
  path: '/workspaces',
  summary: 'List user workspaces',
  description:
    'Get all workspaces that the current user is a member of. A user with none gets 200 and an empty list.',
  security: secured,
  tags: ['Workspaces'],
  responses: {
    200: success('List of user workspaces', z.array(WorkspaceSchema)),
    ...signedIn,
  },
})

registry.registerPath({
  method: 'post',
  path: '/workspaces',
  summary: 'Create new workspace',
  description: 'Create a new workspace for the current user, who becomes its owner and an admin',
  security: secured,
  tags: ['Workspaces'],
  request: { body: { content: json(WorkspaceCreateSchema) } },
  responses: {
    200: success('Workspace created successfully', CreateWorkspaceDataSchema),
    ...badRequest,
    ...signedIn,
  },
})

registry.registerPath({
  method: 'get',
  path: '/workspaces/{id}',
  summary: 'Get workspace details',
  description:
    'Get the workspace row with all its members beside it. A member without a profile has a null profile.',
  security: secured,
  tags: ['Workspaces'],
  request: workspaceRequest,
  responses: {
    200: success('Workspace details retrieved successfully', WorkspaceWithMembersDataSchema),
    ...badRequest,
    ...signedIn,
    404: failure('Workspace not found'),
  },
})

registry.registerPath({
  method: 'put',
  path: '/workspaces/{id}/owner',
  summary: 'Transfer workspace ownership',
  description:
    'Make another admin the owner of the workspace, at once (there is no accept step). The caller must be an admin of the workspace and also the owner or a super admin; any other admin gets 403. The new owner must be an active account with an admin membership in this workspace; any other account id gets the same 400. Naming the current owner changes nothing (200) while their account is active; a suspended owner gets the same 400. Afterwards the old owner is a normal admin, who can be demoted or removed, and the new owner cannot be.',
  security: secured,
  tags: ['Workspaces'],
  request: { ...workspaceRequest, body: { content: json(WorkspaceOwnerUpdateSchema) } },
  responses: {
    200: success('Ownership transferred. The reply is the workspace row', WorkspaceSchema),
    ...badRequest,
    ...signedIn,
  },
})

registry.registerPath({
  method: 'delete',
  path: '/workspaces/{id}',
  summary: 'Delete workspace',
  description:
    'Delete a workspace and all its data. The caller must be an admin of the workspace and also the workspace owner or a super admin; any other admin gets 403. A super admin who is not an admin of the workspace gets 403.',
  security: secured,
  tags: ['Workspaces'],
  request: workspaceRequest,
  responses: {
    200: success(
      'Workspace deleted successfully',
      z.object({
        deletedWorkspaceId: z.uuid(),
        workspaceName: z.string(),
      })
    ),
    ...badRequest,
    ...signedIn,
    404: failure('Workspace not found'),
  },
})

registry.registerPath({
  method: 'patch',
  path: '/workspaces/{id}/profile',
  summary: 'Update workspace profile',
  description:
    "Update the current user's profile name within a workspace. Users can only update their own profile.",
  security: secured,
  tags: ['Workspaces'],
  request: { ...workspaceRequest, body: { content: json(ProfileUpdateSchema) } },
  responses: {
    200: success('Profile updated successfully', ProfileResponseDataSchema),
    ...badRequest,
    ...signedIn,
    404: failure('Profile not found in workspace'),
  },
})

// Members and invitations
registry.registerPath({
  method: 'get',
  path: '/workspaces/{id}/members',
  summary: 'List workspace members',
  description: 'Get all members of a specific workspace',
  security: secured,
  tags: ['Members'],
  request: workspaceRequest,
  responses: {
    200: success('List of workspace members', WorkspaceMembersDataSchema),
    ...badRequest,
    ...signedIn,
  },
})

registry.registerPath({
  method: 'post',
  path: '/workspaces/{id}/members',
  summary: 'Invite a person to the workspace',
  description:
    'Creates a pending invitation and no membership. The person joins when they accept it, ' +
    'signed in with the invited email. The token is returned once; the project sends it to the person.',
  security: secured,
  tags: ['Members'],
  request: { ...workspaceRequest, body: { content: json(InvitationCreateSchema) } },
  responses: {
    201: success(
      'Invitation created',
      z.object({ invitation: InvitationSchema, token: z.string() })
    ),
    ...badRequest,
    ...signedIn,
    409: failure('A pending invitation already exists for this email, or it belongs to a member'),
  },
})

registry.registerPath({
  method: 'put',
  path: '/workspaces/{id}/members/{memberId}/role',
  summary: 'Update member role',
  description:
    "Update a workspace member's role (Admin only). The workspace owner cannot be demoted, by anyone: that request gets 403. An owner who is not an admin can be promoted. Demoting the last admin gets 400.",
  security: secured,
  tags: ['Members'],
  request: { ...memberRequest, body: { content: json(MemberRoleUpdateSchema) } },
  responses: {
    200: success('Member role updated successfully', MembershipResponseDataSchema),
    ...badRequest,
    ...signedIn,
    404: failure('No membership with this id in this workspace'),
  },
})

registry.registerPath({
  method: 'delete',
  path: '/workspaces/{id}/members/{memberId}',
  summary: 'Remove workspace member',
  description:
    'Remove a member from the workspace (Admin only). The workspace owner cannot be removed, by anyone: that request gets 403. Removing the last admin gets 400.',
  security: secured,
  tags: ['Members'],
  request: memberRequest,
  responses: {
    200: success('Member removed successfully', z.object({ removedMemberId: z.uuid() })),
    ...badRequest,
    ...signedIn,
    404: failure('No membership with this id in this workspace'),
  },
})

registry.registerPath({
  method: 'get',
  path: '/workspaces/{id}/invitations',
  summary: 'List pending invitations',
  description: 'The pending invitations of the workspace that have not expired (Admin only)',
  security: secured,
  tags: ['Members'],
  request: workspaceRequest,
  responses: {
    200: success('Pending invitations', z.object({ invitations: z.array(InvitationSchema) })),
    ...badRequest,
    ...signedIn,
  },
})

registry.registerPath({
  method: 'delete',
  path: '/workspaces/{id}/invitations/{invitationId}',
  summary: 'Cancel an invitation',
  description: 'Cancel a pending invitation of the workspace (Admin only)',
  security: secured,
  tags: ['Members'],
  request: {
    params: z.object({ id: z.uuid(), invitationId: z.uuid() }),
    headers: WorkspaceHeaderSchema,
  },
  responses: {
    200: success('Invitation cancelled', z.object({ invitation: InvitationSchema })),
    ...badRequest,
    ...signedIn,
    404: failure('No pending invitation with this id in this workspace'),
  },
})

registry.registerPath({
  method: 'post',
  path: '/invitations/accept',
  summary: 'Accept an invitation',
  description:
    'Any signed-in user. The email in the verified token must match the invitation. ' +
    'Creates the membership and the profile.',
  security: secured,
  tags: ['Members'],
  request: { body: { content: json(InvitationAcceptSchema) } },
  responses: {
    200: success(
      'Invitation accepted',
      z.object({ membership: MembershipSchema, profile: ProfileSchema })
    ),
    400: failure(
      'Invalid request, or the invitation has expired, is no longer pending, or its inviter is no longer an active admin'
    ),
    401: failure('Not signed in, or no account for the signed-in user'),
    403: failure('The invitation is for a different email, or the account is not active'),
    ...tooManyRequests,
    404: failure('No invitation with this token'),
    409: failure('Already a member of the workspace'),
  },
})

// Admin routes (SuperAdmin only)
const superAdminOnly = { 403: failure('Forbidden - SuperAdmin access required') }

registry.registerPath({
  method: 'get',
  path: '/admin/accounts',
  summary: 'List all accounts (SuperAdmin only)',
  description: 'Get a paginated list of all accounts in the system',
  security: secured,
  tags: ['Admin'],
  request: { query: AdminPaginationQuerySchema },
  responses: {
    200: success('List of accounts with pagination', AccountsWithPaginationDataSchema),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
  },
})

registry.registerPath({
  method: 'post',
  path: '/admin/accounts',
  summary: 'Create account for user (SuperAdmin only)',
  description: 'Create a new account for an existing user',
  security: secured,
  tags: ['Admin'],
  request: { body: { content: json(AccountCreateSchema) } },
  responses: {
    201: success('Account created successfully', AccountResponseDataSchema),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
    409: failure('An account with this email already exists'),
  },
})

registry.registerPath({
  method: 'put',
  path: '/admin/accounts/{id}/role',
  summary: 'Update account SuperAdmin status',
  description:
    "Promote or demote an account's SuperAdmin status (SuperAdmin only). Demoting the last active SuperAdmin gets 400.",
  security: secured,
  tags: ['Admin'],
  request: {
    params: UuidParamOnlySchema,
    body: { content: json(AdminRoleUpdateSchema) },
  },
  responses: {
    200: success('Account role updated successfully', AccountResponseDataSchema),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
    404: failure('Account not found'),
  },
})

registry.registerPath({
  method: 'put',
  path: '/admin/accounts/{id}/status',
  summary: 'Update account status',
  description:
    'Activate, deactivate, or suspend an account (SuperAdmin only). Deactivating or suspending the last active SuperAdmin gets 400.',
  security: secured,
  tags: ['Admin'],
  request: {
    params: UuidParamOnlySchema,
    body: { content: json(AccountStatusUpdateSchema) },
  },
  responses: {
    200: success('Account status updated successfully', AccountResponseDataSchema),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
    404: failure('Account not found'),
  },
})

registry.registerPath({
  method: 'get',
  path: '/admin/workspaces',
  summary: 'List all workspaces (SuperAdmin only)',
  description: 'Get a paginated list of all workspaces in the system',
  security: secured,
  tags: ['Admin'],
  request: { query: AdminPaginationQuerySchema },
  responses: {
    200: success('List of workspaces with pagination', WorkspacesWithPaginationDataSchema),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
  },
})

registry.registerPath({
  method: 'get',
  path: '/admin/memberships',
  summary: 'List all memberships',
  description: 'Get all workspace memberships with optional filtering (SuperAdmin only)',
  security: secured,
  tags: ['Admin'],
  request: { query: AdminMembershipQuerySchema },
  responses: {
    200: success('List of memberships with pagination', MembershipsWithPaginationDataSchema),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
  },
})

registry.registerPath({
  method: 'get',
  path: '/admin/audit-logs',
  summary: 'List audit logs',
  description: 'Get audit logs with filtering and pagination (SuperAdmin only)',
  security: secured,
  tags: ['Admin'],
  request: { query: AuditLogQuerySchema },
  responses: {
    200: success(
      'List of audit logs with pagination and filters',
      AuditLogsWithPaginationDataSchema
    ),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
  },
})

registry.registerPath({
  method: 'get',
  path: '/admin/audit-logs/stats',
  summary: 'Get audit log statistics',
  description: 'Get audit log statistics and analytics (SuperAdmin only)',
  security: secured,
  tags: ['Admin'],
  request: { query: AuditLogStatsQuerySchema },
  responses: {
    200: success('Audit log statistics', AuditLogStatsSchema),
    ...badRequest,
    ...signedIn,
    ...superAdminOnly,
  },
})

export function generateOpenAPIDocument(): ReturnType<OpenApiGeneratorV3['generateDocument']> {
  const generator = new OpenApiGeneratorV3(registry.definitions)

  return generator.generateDocument({
    openapi: '3.0.0',
    info: {
      version: pkg.version,
      title: 'Supabase Express API',
      description: `A multi-tenant workspace API with role-based access control.
      
## Authorization Pattern

This API authorizes workspace operations against the workspace id in the URL path:

- **JWT Bearer Token**: Include in Authorization header for authentication. A missing or invalid
  token gets a JSON 401.
- **x-workspace-id Header**: Optional for workspace-scoped endpoints. The path id is
  authoritative; if this header is present, it must match the path id exactly or the request
  is rejected with 400. Provided for endpoints without a workspace id in the URL (eg. future
  endpoints), and as an explicit assertion of intended workspace context.

### Why Headers?
- Supports endpoints without workspace ID in URL
- Explicit workspace context for security
- Extensible for additional context headers

### Profile Data Access
Individual profile endpoints have been removed. Access profiles through workspace context:
- GET /me - Your profiles across all workspaces
- GET /workspaces/{id} - Workspace with all member profiles
- GET /workspaces/{id}/members - Dedicated member listing
- PATCH /workspaces/{id}/profile - Update your own profile in workspace`,
      contact: {
        name: 'API Support',
        email: 'support@example.com',
      },
    },
    servers: [
      {
        url: config.appUrl,
        description: config.env === 'production' ? 'Production server' : 'Development server',
      },
    ],
    tags: [
      { name: 'Authentication', description: 'User authentication endpoints' },
      { name: 'User', description: 'User profile operations' },
      { name: 'Workspaces', description: 'Workspace management' },
      { name: 'Members', description: 'Workspace member management' },
      { name: 'Admin', description: 'SuperAdmin operations' },
      { name: 'Health', description: 'Liveness check' },
    ],
  })
}
