import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { asyncHandler, getSingleParam } from '@/helpers/request.ts'
import { accounts, workspaceMemberships, workspaces } from '@/schema.ts'
import { AUDIT_ACTIONS, ENTITY_TYPES, auditHelpers, createAuditLog } from '@/services/auditLog.ts'
import { db } from '@/services/db/drizzle.ts'
import { and, eq, sql } from 'drizzle-orm'
import type { Request, Response } from 'express'
// Removed workspace control imports - SuperAdmins monitor only

/**
 * GET /admin/accounts
 * List all accounts with pagination (SuperAdmin only)
 */
export const listAllAccounts = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const page = parseInt(req.query.page as string) || 1
  const limit = parseInt(req.query.limit as string) || 20
  const offset = (page - 1) * limit

  // Get paginated accounts with total count in single query
  const accountsWithCount = await db
    .select({
      uuid: accounts.uuid,
      fullName: accounts.fullName,
      email: accounts.email,
      phone: accounts.phone,
      isSuperAdmin: accounts.isSuperAdmin,
      status: accounts.status,
      createdAt: accounts.createdAt,
      totalCount: sql<number>`count(*) over()`,
    })
    .from(accounts)
    .orderBy(accounts.createdAt)
    .limit(limit)
    .offset(offset)

  const count = accountsWithCount[0]?.totalCount || 0
  // Clean data by removing totalCount from individual records
  const accountsList = accountsWithCount.map(({ totalCount: _, ...account }) => account)

  const response = apiResponse.success(
    HttpStatusCode.OK,
    {
      accounts: accountsList,
      pagination: {
        page,
        limit,
        total: count,
        pages: Math.ceil(count / limit),
      },
    },
    'Accounts retrieved successfully'
  )

  res.status(response.code).send(response)
})

/**
 * POST /admin/accounts
 * Create account for any user (SuperAdmin only)
 */
export const createAccountForUser = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { email, fullName, phone, isSuperAdmin } = req.body
    const { accountId } = req

    if (!accountId) {
      const response = apiResponse.error(HttpErrors.Unauthorized())
      res.status(response.code).send(response)
      return
    }

    // Create account and audit log in transaction
    const newAccount = await db
      .transaction(async (tx) => {
        const [account] = await tx
          .insert(accounts)
          .values({
            email,
            fullName,
            phone,
            isSuperAdmin: isSuperAdmin || false,
          })
          .returning()

        if (!account) {
          throw new Error('Failed to create account')
        }

        // Audit log the account creation
        await createAuditLog(
          {
            action: AUDIT_ACTIONS.ACCOUNT_CREATED,
            entityType: ENTITY_TYPES.ACCOUNT,
            entityId: account.uuid,
            actorId: accountId,
            targetId: account.uuid,
            details: {
              email: account.email,
              fullName: account.fullName,
              isSuperAdmin: account.isSuperAdmin,
              createdBy: 'admin',
            },
          },
          req,
          undefined,
          tx
        )

        return account
      })
      .catch((err) => {
        // 23505 on the email index: the email is taken. The index decides, so two identical
        // requests at once cannot both pass a check that comes first. Any other 23505 stays a 500.
        if (err?.cause?.code === '23505' && err.cause.constraint === 'accounts_email_unique') {
          throw HttpErrors.Conflict('An account with this email already exists')
        }
        throw err
      })

    if (!newAccount) {
      const response = apiResponse.error(HttpErrors.DatabaseError('Failed to create account'))
      res.status(response.code).send(response)
      return
    }

    const response = apiResponse.success(
      HttpStatusCode.CREATED,
      { account: newAccount },
      'Account created successfully'
    )

    res.status(response.code).send(response)
  }
)

/**
 * PUT /admin/accounts/:id/role
 * Promote/demote admin status (SuperAdmin only)
 */
export const updateAccountRole = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const targetAccountId = getSingleParam(req.params.id)
    const { accountId } = req

    if (!targetAccountId) {
      const response = apiResponse.error(HttpErrors.MissingParameter('Account ID'))
      res.status(response.code).send(response)
      return
    }

    if (!accountId) {
      const response = apiResponse.error(HttpErrors.Unauthorized())
      res.status(response.code).send(response)
      return
    }

    const { isSuperAdmin } = req.body

    if (typeof isSuperAdmin !== 'boolean') {
      const response = apiResponse.error(
        HttpErrors.ValidationFailed('isSuperAdmin must be a boolean value')
      )
      res.status(response.code).send(response)
      return
    }

    // Get current account to track the change (outside transaction)
    const [currentAccount] = await db
      .select({ isSuperAdmin: accounts.isSuperAdmin })
      .from(accounts)
      .where(eq(accounts.uuid, targetAccountId))
      .limit(1)

    if (!currentAccount) {
      const response = apiResponse.error(HttpErrors.NotFound('Account'))
      res.status(response.code).send(response)
      return
    }

    // Update account and audit log in transaction
    const updatedAccount = await db.transaction(async (tx) => {
      const [account] = await tx
        .update(accounts)
        .set({ isSuperAdmin })
        .where(eq(accounts.uuid, targetAccountId))
        .returning()

      if (!account) {
        throw new Error('Account not found')
      }

      // Audit log the role change
      await auditHelpers.roleChanged(
        accountId,
        targetAccountId,
        currentAccount.isSuperAdmin || false,
        isSuperAdmin,
        req,
        tx
      )

      return account
    })

    if (!updatedAccount) {
      const response = apiResponse.error(HttpErrors.NotFound('Account'))
      res.status(response.code).send(response)
      return
    }

    const response = apiResponse.success(
      HttpStatusCode.OK,
      { account: updatedAccount },
      `Account role updated to SuperAdmin: ${isSuperAdmin}`
    )

    res.status(response.code).send(response)
  }
)

/**
 * PUT /admin/accounts/:id/status
 * Update account status - activate/deactivate/suspend (SuperAdmin only)
 */
export const updateAccountStatus = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const targetAccountId = getSingleParam(req.params.id)
    const { accountId } = req

    if (!targetAccountId) {
      const response = apiResponse.error(HttpErrors.MissingParameter('Account ID'))
      res.status(response.code).send(response)
      return
    }

    if (!accountId) {
      const response = apiResponse.error(HttpErrors.Unauthorized())
      res.status(response.code).send(response)
      return
    }

    const { status } = req.body
    const validStatuses = ['active', 'inactive', 'suspended']

    if (!status || !validStatuses.includes(status)) {
      const response = apiResponse.error(
        HttpErrors.ValidationFailed(`Status must be one of: ${validStatuses.join(', ')}`)
      )
      res.status(response.code).send(response)
      return
    }

    // Get current account to track the change (outside transaction)
    const [currentAccount] = await db
      .select({ status: accounts.status })
      .from(accounts)
      .where(eq(accounts.uuid, targetAccountId))
      .limit(1)

    if (!currentAccount) {
      const response = apiResponse.error(HttpErrors.NotFound('Account'))
      res.status(response.code).send(response)
      return
    }

    // Update account status and audit log in transaction
    const updatedAccount = await db.transaction(async (tx) => {
      const [account] = await tx
        .update(accounts)
        .set({ status })
        .where(eq(accounts.uuid, targetAccountId))
        .returning()

      if (!account) {
        throw new Error('Account not found')
      }

      // Audit log the status change
      await auditHelpers.accountStatusChanged(
        accountId,
        targetAccountId,
        currentAccount.status,
        status,
        req,
        tx
      )

      return account
    })

    if (!updatedAccount) {
      const response = apiResponse.error(HttpErrors.NotFound('Account'))
      res.status(response.code).send(response)
      return
    }

    const response = apiResponse.success(
      HttpStatusCode.OK,
      { account: updatedAccount },
      `Account status updated to: ${status}`
    )

    res.status(response.code).send(response)
  }
)

/**
 * GET /admin/workspaces
 * List ALL workspaces across all accounts (SuperAdmin only)
 */
export const listAllWorkspaces = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const page = parseInt(req.query.page as string) || 1
    const limit = parseInt(req.query.limit as string) || 20
    const offset = (page - 1) * limit

    // Get paginated workspaces with owner info, member counts, and total count in single query
    const workspacesWithCount = await db
      .select({
        workspace: {
          uuid: workspaces.uuid,
          name: workspaces.name,
          description: workspaces.description,
          createdAt: workspaces.createdAt,
          accountId: workspaces.accountId,
        },
        owner: {
          uuid: accounts.uuid,
          fullName: accounts.fullName,
          email: accounts.email,
        },
        memberCount: sql<number>`(
        SELECT COUNT(*)
        FROM workspace_memberships
        WHERE workspace_memberships.workspace_id = ${workspaces.uuid}
      )`,
        totalCount: sql<number>`count(*) over()`,
      })
      .from(workspaces)
      .innerJoin(accounts, eq(workspaces.accountId, accounts.uuid))
      .orderBy(workspaces.createdAt)
      .limit(limit)
      .offset(offset)

    const count = workspacesWithCount[0]?.totalCount || 0
    // Clean data by removing totalCount from individual records
    const workspacesList = workspacesWithCount.map(({ totalCount: _, ...workspace }) => workspace)

    const response = apiResponse.success(
      HttpStatusCode.OK,
      {
        workspaces: workspacesList,
        pagination: {
          page,
          limit,
          total: count,
          pages: Math.ceil(count / limit),
        },
      },
      'Workspaces retrieved successfully'
    )

    res.status(response.code).send(response)
  }
)

// SuperAdmin workspace control handlers removed - users manage their own workspaces

/**
 * GET /admin/memberships
 * List all memberships with filtering (SuperAdmin only)
 */
export const listAllMemberships = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const page = parseInt(req.query.page as string) || 1
    const limit = parseInt(req.query.limit as string) || 20
    const offset = (page - 1) * limit
    const workspaceId = req.query.workspaceId as string
    const accountId = req.query.accountId as string

    // Build conditions for filtering
    const conditions = []
    if (workspaceId) {
      conditions.push(eq(workspaceMemberships.workspaceId, workspaceId))
    }
    if (accountId) {
      conditions.push(eq(workspaceMemberships.accountId, accountId))
    }

    // Build base query
    const baseQuery = db
      .select({
        membership: {
          uuid: workspaceMemberships.uuid,
          role: workspaceMemberships.role,
          workspaceId: workspaceMemberships.workspaceId,
          accountId: workspaceMemberships.accountId,
        },
        workspace: {
          uuid: workspaces.uuid,
          name: workspaces.name,
        },
        account: {
          uuid: accounts.uuid,
          fullName: accounts.fullName,
          email: accounts.email,
        },
      })
      .from(workspaceMemberships)
      .innerJoin(workspaces, eq(workspaceMemberships.workspaceId, workspaces.uuid))
      .innerJoin(accounts, eq(workspaceMemberships.accountId, accounts.uuid))

    // Apply filters if any exist
    const query =
      conditions.length > 0
        ? baseQuery.where(conditions.length === 1 ? conditions[0] : and(...conditions))
        : baseQuery

    const membershipsList = await query.limit(limit).offset(offset)

    // Get total count for pagination (using same filter conditions)
    const countQuery =
      conditions.length > 0
        ? db
            .select({ count: sql<number>`count(*)` })
            .from(workspaceMemberships)
            .where(conditions.length === 1 ? conditions[0] : and(...conditions))
        : db.select({ count: sql<number>`count(*)` }).from(workspaceMemberships)

    const [countResult] = await countQuery
    const count = countResult?.count || 0

    const response = apiResponse.success(
      HttpStatusCode.OK,
      {
        memberships: membershipsList,
        pagination: {
          page,
          limit,
          total: count,
          pages: Math.ceil(count / limit),
        },
      },
      'Memberships retrieved successfully'
    )

    res.status(response.code).send(response)
  }
)
