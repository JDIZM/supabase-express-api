import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { pageQuery } from '@/helpers/pagination.ts'
import { asyncHandler, getSingleParam } from '@/helpers/request.ts'
import { accounts, uuidSchema, workspaceMemberships, workspaces } from '@/schema.ts'
import { AUDIT_ACTIONS, ENTITY_TYPES, auditHelpers, createAuditLog } from '@/services/auditLog.ts'
import { db } from '@/services/db/drizzle.ts'
import type { DbTransaction } from '@/types/database.ts'
import { and, eq, or, sql } from 'drizzle-orm'
import type { Request, Response } from 'express'
import { z } from 'zod'
// Removed workspace control imports - SuperAdmins monitor only

// Request schemas, used by validateRequest in src/routes/admin.ts.
export const accountsQuery = pageQuery(20)
export const workspacesQuery = pageQuery(20)
export const membershipsQuery = pageQuery(20).extend({
  workspaceId: uuidSchema.optional(),
  accountId: uuidSchema.optional(),
})
export const createAccountBody = z.object({
  email: z.email(),
  fullName: z.string().min(1),
  phone: z.string().max(256).optional(),
  isSuperAdmin: z.boolean().optional(),
})
export const accountParams = z.object({ id: uuidSchema })
export const accountRoleBody = z.object({ isSuperAdmin: z.boolean() })
export const accountStatusBody = z.object({ status: z.enum(accounts.status.enumValues) })

/**
 * Refuse a change that would leave no active super admin. Call it inside the transaction, before
 * the update, when the change makes the target stop being an active super admin.
 * The target and every active super admin row are locked in one order (by uuid), so two changes at
 * once run one at a time, cannot both see the other super admin still standing, and cannot deadlock.
 */
async function assertNotLastSuperAdmin(tx: DbTransaction, targetAccountId: string): Promise<void> {
  const locked = await tx
    .select({ uuid: accounts.uuid, isSuperAdmin: accounts.isSuperAdmin, status: accounts.status })
    .from(accounts)
    .where(
      or(
        and(eq(accounts.isSuperAdmin, true), eq(accounts.status, 'active')),
        eq(accounts.uuid, targetAccountId)
      )
    )
    .orderBy(accounts.uuid)
    .for('update')

  const active = locked.filter((row) => row.isSuperAdmin && row.status === 'active')

  if (active.length === 1 && active[0]?.uuid === targetAccountId) {
    throw HttpErrors.BadRequest('Cannot remove the last active super admin')
  }
}

/**
 * GET /admin/accounts
 * List all accounts with pagination (SuperAdmin only)
 */
export const listAllAccounts = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { page, limit } = req.query as unknown as z.infer<typeof accountsQuery>
  const offset = (page - 1) * limit

  const accountsList = await db
    .select({
      uuid: accounts.uuid,
      fullName: accounts.fullName,
      email: accounts.email,
      phone: accounts.phone,
      isSuperAdmin: accounts.isSuperAdmin,
      status: accounts.status,
      createdAt: accounts.createdAt,
    })
    .from(accounts)
    .orderBy(accounts.createdAt)
    .limit(limit)
    .offset(offset)

  // Counted apart from the page, so a page past the end still reports the real total.
  const [{ count } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(accounts)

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
            email: email.toLowerCase(),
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
        // 23505 on the email index: the email is taken, in any case. The index decides, so two
        // identical requests at once cannot both pass a check that comes first. Any other 23505
        // stays a 500.
        if (
          err?.cause?.code === '23505' &&
          err.cause.constraint === 'accounts_email_lower_unique'
        ) {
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

    if (!accountId) {
      const response = apiResponse.error(HttpErrors.Unauthorized())
      res.status(response.code).send(response)
      return
    }

    const { isSuperAdmin } = req.body as z.infer<typeof accountRoleBody>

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
      if (!isSuperAdmin) await assertNotLastSuperAdmin(tx, targetAccountId)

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

    if (!accountId) {
      const response = apiResponse.error(HttpErrors.Unauthorized())
      res.status(response.code).send(response)
      return
    }

    const { status } = req.body as z.infer<typeof accountStatusBody>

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
      if (status !== 'active') await assertNotLastSuperAdmin(tx, targetAccountId)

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
    const { page, limit } = req.query as unknown as z.infer<typeof workspacesQuery>
    const offset = (page - 1) * limit

    // Get paginated workspaces with owner info and member counts
    const workspacesList = await db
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
        SELECT COUNT(*)::int
        FROM workspace_memberships
        WHERE workspace_memberships.workspace_id = ${workspaces.uuid}
      )`,
      })
      .from(workspaces)
      .innerJoin(accounts, eq(workspaces.accountId, accounts.uuid))
      .orderBy(workspaces.createdAt)
      .limit(limit)
      .offset(offset)

    // Counted apart from the page, so a page past the end still reports the real total.
    const [{ count } = { count: 0 }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(workspaces)
      .innerJoin(accounts, eq(workspaces.accountId, accounts.uuid))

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
    const { page, limit, workspaceId, accountId } = req.query as unknown as z.infer<
      typeof membershipsQuery
    >
    const offset = (page - 1) * limit

    const where = and(
      workspaceId ? eq(workspaceMemberships.workspaceId, workspaceId) : undefined,
      accountId ? eq(workspaceMemberships.accountId, accountId) : undefined
    )

    // The same joins as the count below, so the total matches the rows a page can show.
    const membershipsList = await db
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
      .where(where)
      .orderBy(workspaceMemberships.uuid)
      .limit(limit)
      .offset(offset)

    const [{ count } = { count: 0 }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(workspaceMemberships)
      .innerJoin(workspaces, eq(workspaceMemberships.workspaceId, workspaces.uuid))
      .innerJoin(accounts, eq(workspaceMemberships.accountId, accounts.uuid))
      .where(where)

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
