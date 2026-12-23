import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { paginate } from '@/helpers/pagination.ts'
import { violatedUniqueConstraint } from '@/helpers/pgErrors.ts'
import { logger } from '@/helpers/logger.ts'
import { asyncHandler, getSingleParam, requireAccountId } from '@/helpers/request.ts'
import type {
  AccountCreateSchema,
  AccountStatusUpdateSchema,
  AdminMembershipQuerySchema,
  AdminPaginationQuerySchema,
  AdminRoleUpdateSchema,
} from '@/request-schemas.ts'
import { accounts, workspaceMemberships, workspaces } from '@/schema.ts'
import { AUDIT_ACTIONS, ENTITY_TYPES, createAuditLog } from '@/services/auditLog.ts'
import { db } from '@/services/db/drizzle.ts'
import { getSupabaseAdmin } from '@/services/supabase.ts'
import { isAuthRetryableFetchError } from '@supabase/supabase-js'
import type { DbTransaction } from '@/types/database.ts'
import { and, eq, or, sql } from 'drizzle-orm'
import type { Request, Response } from 'express'
import type { z } from 'zod'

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
  const query = req.query as unknown as z.infer<typeof AdminPaginationQuerySchema>

  const { rows, pagination } = await paginate(
    query,
    (limit, offset) =>
      db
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
        .offset(offset),
    db.$count(accounts)
  )

  const response = apiResponse.success(
    HttpStatusCode.OK,
    { accounts: rows, pagination },
    'Accounts retrieved successfully'
  )

  res.status(response.code).send(response)
})

/**
 * POST /admin/accounts
 * Invite a person (SuperAdmin only). Supabase creates their auth user and emails them a link to
 * set a password; the account row takes that user's id, so they can sign in once they accept.
 */
export const createAccountForUser = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { email, fullName, phone, isSuperAdmin } = req.body as z.infer<typeof AccountCreateSchema>
    const accountId = requireAccountId(req)
    const normalisedEmail = email.toLowerCase()

    const { data, error } = await getSupabaseAdmin().auth.admin.inviteUserByEmail(normalisedEmail)

    if (error || !data?.user) {
      if (error?.code === 'email_exists' || error?.code === 'user_already_exists') {
        throw HttpErrors.Conflict('An account with this email already exists')
      }
      if (error && isAuthRetryableFetchError(error)) {
        // Sent here, not thrown: errorHandler reports a thrown 5xx to Sentry.
        const response = apiResponse.error(HttpErrors.ServiceUnavailable())
        res.status(response.code).send(response)
        return
      }
      throw new Error('Unable to invite the user with Supabase', { cause: error })
    }

    const invitedUserId = data.user.id

    const newAccount = await db
      .transaction(async (tx) => {
        const [account] = await tx
          .insert(accounts)
          .values({
            uuid: invitedUserId,
            email: normalisedEmail,
            fullName,
            phone,
            isSuperAdmin: isSuperAdmin || false,
          })
          .returning()

        if (!account) {
          throw new Error('Failed to create account')
        }

        await createAuditLog(tx, req, {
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
        })

        return account
      })
      .catch(async (err) => {
        // No account row means the invited user could never sign in: delete it, so a retry starts
        // clean. If the delete fails too, the user stays and a retry answers 409.
        try {
          const { error: deleteError } =
            await getSupabaseAdmin().auth.admin.deleteUser(invitedUserId)
          if (deleteError) throw deleteError
        } catch (cleanupError) {
          logger.error(
            { err: cleanupError, userId: invitedUserId },
            'Unable to delete the invited Supabase user after a failed account insert'
          )
        }
        // 23505 on the email index: an accounts row (from a seed, say) already has this email. The
        // index decides, so two identical requests at once cannot both pass. Any other error stays
        // a 500.
        if (violatedUniqueConstraint(err) === 'accounts_email_lower_unique') {
          throw HttpErrors.Conflict('An account with this email already exists')
        }
        throw err
      })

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
    const accountId = requireAccountId(req)

    const { isSuperAdmin } = req.body as z.infer<typeof AdminRoleUpdateSchema>

    // Get current account to track the change (outside transaction)
    const [currentAccount] = await db
      .select({ isSuperAdmin: accounts.isSuperAdmin })
      .from(accounts)
      .where(eq(accounts.uuid, targetAccountId))
      .limit(1)

    if (!currentAccount) {
      throw HttpErrors.NotFound('Account')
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
      await createAuditLog(tx, req, {
        action: AUDIT_ACTIONS.ACCOUNT_ROLE_UPDATED,
        entityType: ENTITY_TYPES.ACCOUNT,
        entityId: targetAccountId,
        actorId: accountId,
        targetId: targetAccountId,
        details: {
          oldRole: currentAccount.isSuperAdmin ? 'SuperAdmin' : 'User',
          newRole: isSuperAdmin ? 'SuperAdmin' : 'User',
        },
      })

      return account
    })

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
    const accountId = requireAccountId(req)

    const { status } = req.body as z.infer<typeof AccountStatusUpdateSchema>

    // Get current account to track the change (outside transaction)
    const [currentAccount] = await db
      .select({ status: accounts.status })
      .from(accounts)
      .where(eq(accounts.uuid, targetAccountId))
      .limit(1)

    if (!currentAccount) {
      throw HttpErrors.NotFound('Account')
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
      await createAuditLog(tx, req, {
        action: AUDIT_ACTIONS.ACCOUNT_STATUS_UPDATED,
        entityType: ENTITY_TYPES.ACCOUNT,
        entityId: targetAccountId,
        actorId: accountId,
        targetId: targetAccountId,
        details: { oldStatus: currentAccount.status, newStatus: status },
      })

      return account
    })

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
    const query = req.query as unknown as z.infer<typeof AdminPaginationQuerySchema>

    // Get paginated workspaces with owner info and member counts
    const { rows, pagination } = await paginate(
      query,
      (limit, offset) =>
        db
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
          .offset(offset),
      db.$count(workspaces)
    )

    const response = apiResponse.success(
      HttpStatusCode.OK,
      { workspaces: rows, pagination },
      'Workspaces retrieved successfully'
    )

    res.status(response.code).send(response)
  }
)

/**
 * GET /admin/memberships
 * List all memberships with filtering (SuperAdmin only)
 */
export const listAllMemberships = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const query = req.query as unknown as z.infer<typeof AdminMembershipQuerySchema>
    const { workspaceId, accountId } = query

    const where = and(
      workspaceId ? eq(workspaceMemberships.workspaceId, workspaceId) : undefined,
      accountId ? eq(workspaceMemberships.accountId, accountId) : undefined
    )

    const { rows, pagination } = await paginate(
      query,
      (limit, offset) =>
        db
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
          .offset(offset),
      db.$count(workspaceMemberships, where)
    )

    const response = apiResponse.success(
      HttpStatusCode.OK,
      { memberships: rows, pagination },
      'Memberships retrieved successfully'
    )

    res.status(response.code).send(response)
  }
)
