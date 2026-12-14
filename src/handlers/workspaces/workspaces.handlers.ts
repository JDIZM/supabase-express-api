import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { asyncHandler } from '@/helpers/request.ts'
import {
  accounts,
  profileInsertSchema,
  profiles,
  workspaceInsertSchema,
  workspaceInvitations,
  workspaceMemberships,
  workspaces,
} from '@/schema.ts'
import { AUDIT_ACTIONS, ENTITY_TYPES, createAuditLog } from '@/services/auditLog.ts'
import { db } from '@/services/db/drizzle.ts'
import { and, eq } from 'drizzle-orm'
import type { Request, Response } from 'express'
import { z } from 'zod'
import { createMembership } from '../memberships/memberships.methods.ts'
import { createDbProfile } from '../profiles/profiles.methods.ts'
import { assertActsAsOwner, createDbWorkspace, lockWorkspace } from './workspaces.methods.ts'

// Request schemas, used by validateRequest in src/routes/index.ts.
export const createWorkspaceBody = workspaceInsertSchema
  .pick({ name: true, description: true })
  .extend({ profileName: z.string().optional() })
export const updateProfileBody = profileInsertSchema.pick({ name: true })

/**
 * Creates a new workspace for the current account and
 * creates a workspace membership for the account with an admin role.
 */
export const createWorkspace = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { name, description, profileName } = req.body
  const { accountId } = req

  if (!accountId) {
    const response = apiResponse.error(HttpErrors.MissingParameter('Account ID'))
    res.status(response.code).send(response)
    return
  }

  // Get account info first (outside transaction)
  const [account] = await db.select().from(accounts).where(eq(accounts.uuid, accountId)).execute()

  if (!account) {
    const response = apiResponse.error(HttpErrors.NotFound('Account'))
    res.status(response.code).send(response)
    return
  }

  // Create workspace, membership, and profile in a transaction
  const result = await db.transaction(async (tx) => {
    const workspace = await createDbWorkspace({ name, accountId, description }, tx)
    const membership = await createMembership(workspace.uuid, accountId, 'admin', tx)
    const profile = await createDbProfile(
      {
        name: profileName || account.fullName || 'Workspace Owner',
        accountId,
        workspaceId: workspace.uuid,
      },
      tx
    )

    await createAuditLog(
      {
        action: AUDIT_ACTIONS.WORKSPACE_CREATED,
        entityType: ENTITY_TYPES.WORKSPACE,
        entityId: workspace.uuid,
        actorId: accountId,
        workspaceId: workspace.uuid,
        details: { name: workspace.name },
      },
      req,
      undefined,
      tx
    )

    return { workspace, membership, profile }
  })

  const response = apiResponse.success(
    HttpStatusCode.OK,
    {
      workspace: result.workspace,
      profile: result.profile,
      membership: result.membership,
    },
    'Created workspace'
  )
  res.status(response.code).send(response)
})

export const fetchWorkspace = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  // req.workspaceId is set by isAuthorized on this (workspace-scoped) route, and is guaranteed to
  // agree with req.params.id by the time a handler runs (a disagreeing header was already
  // rejected with 400) — read it here so the handler and the authorization check always agree on
  // which workspace is in play.
  const workspaceId = req.workspaceId

  if (!workspaceId) {
    const response = apiResponse.error(HttpErrors.MissingParameter('Workspace ID'))
    res.status(response.code).send(response)
    return
  }

  const equals = eq(workspaces.uuid, workspaceId)

  // Get workspace with members using efficient relational query
  const relations = await db.query.workspaces.findFirst({
    where: equals,
    with: {
      memberships: {
        with: {
          account: {
            columns: {
              uuid: true,
              fullName: true,
              email: true,
            },
          },
        },
      },
      profiles: {
        columns: {
          uuid: true,
          name: true,
          createdAt: true,
          accountId: true,
        },
      },
    },
  })

  if (!relations) {
    const response = apiResponse.error(HttpErrors.NotFound('Workspace'))
    res.status(response.code).send(response)
    return
  }

  // Combine membership and profile data for complete member information
  const members = relations.memberships.map((membership) => {
    const profile = relations.profiles.find((p) => p.accountId === membership.accountId)
    return {
      membership: {
        uuid: membership.uuid,
        role: membership.role,
      },
      profile: profile
        ? {
            uuid: profile.uuid,
            name: profile.name,
            createdAt: profile.createdAt,
          }
        : null,
      account: membership.account,
    }
  })

  const workspaceWithMembers = {
    uuid: relations.uuid,
    name: relations.name,
    description: relations.description,
    createdAt: relations.createdAt,
    accountId: relations.accountId,
    members,
    memberCount: members.length,
  }

  const response = apiResponse.success(HttpStatusCode.OK, workspaceWithMembers, 'Fetched workspace')

  res.status(response.code).send(response)
})

export const fetchWorkspacesByAccountId = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { accountId } = req

    if (!accountId) {
      const response = apiResponse.error(HttpErrors.MissingParameter('Account ID'))
      res.status(response.code).send(response)
      return
    }

    // The workspaces the caller belongs to, whoever created them.
    const result = await db
      .select({ workspace: workspaces })
      .from(workspaceMemberships)
      .innerJoin(workspaces, eq(workspaces.uuid, workspaceMemberships.workspaceId))
      .where(eq(workspaceMemberships.accountId, accountId))
      .then((rows) => rows.map((row) => row.workspace))

    const response = apiResponse.success(
      HttpStatusCode.OK,
      result,
      `Fetched workspaces: ${result.length}`
    )

    res.status(response.code).send(response)
  }
)

/**
 * PATCH /workspaces/:id/profile
 * Update current user's profile in the workspace
 * Requires: User role in the workspace (can only update own profile)
 * Security: Users can ONLY update their own profile, verified by accountId match
 */
export const updateWorkspaceProfile = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    // See fetchWorkspace above: req.workspaceId is the resolved, isAuthorized-verified id.
    const workspaceId = req.workspaceId
    const { accountId } = req
    const { name } = req.body

    if (!workspaceId) {
      const response = apiResponse.error(HttpErrors.MissingParameter('Workspace ID'))
      res.status(response.code).send(response)
      return
    }

    if (!accountId) {
      const response = apiResponse.error(HttpErrors.Unauthorized('Account ID is required'))
      res.status(response.code).send(response)
      return
    }

    const validatedName = name.trim()

    // Security check: Find the user's OWN profile in this workspace
    // This ensures users can only update their own profile, not others
    const [existingProfile] = await db
      .select()
      .from(profiles)
      .where(and(eq(profiles.accountId, accountId), eq(profiles.workspaceId, workspaceId)))
      .limit(1)

    if (!existingProfile) {
      const response = apiResponse.error(
        HttpErrors.NotFound('Your profile was not found in this workspace')
      )
      res.status(response.code).send(response)
      return
    }

    // Update the profile - only the user's own profile can be updated
    const [updatedProfile] = await db
      .update(profiles)
      .set({ name: validatedName })
      .where(and(eq(profiles.uuid, existingProfile.uuid), eq(profiles.accountId, accountId)))
      .returning()

    if (!updatedProfile) {
      const response = apiResponse.error(HttpErrors.DatabaseError('Failed to update profile'))
      res.status(response.code).send(response)
      return
    }

    const response = apiResponse.success(
      HttpStatusCode.OK,
      { profile: updatedProfile },
      'Profile updated successfully'
    )

    res.status(response.code).send(response)
  }
)

/**
 * DELETE /workspaces/:id
 * Delete a workspace (owner or super admin only)
 * Requires: Admin role in the workspace, and being the owner or a super admin
 */
export const deleteWorkspace = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  // See fetchWorkspace above: req.workspaceId is the resolved, isAuthorized-verified id.
  const workspaceId = req.workspaceId

  if (!workspaceId) {
    const response = apiResponse.error(HttpErrors.MissingParameter('Workspace ID'))
    res.status(response.code).send(response)
    return
  }

  // Get workspace info
  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.uuid, workspaceId))
    .limit(1)

  if (!workspace) {
    const response = apiResponse.error(HttpErrors.NotFound('Workspace'))
    res.status(response.code).send(response)
    return
  }

  // Delete workspace and all related data in transaction
  await db.transaction(async (tx) => {
    const locked = await lockWorkspace(tx, workspaceId)

    await assertActsAsOwner(tx, workspaceId, locked.accountId, req.accountId)

    // Delete all profiles in the workspace
    await tx.delete(profiles).where(eq(profiles.workspaceId, workspaceId))

    // Delete all memberships
    await tx.delete(workspaceMemberships).where(eq(workspaceMemberships.workspaceId, workspaceId))

    await tx.delete(workspaceInvitations).where(eq(workspaceInvitations.workspaceId, workspaceId))

    // Delete the workspace
    await tx.delete(workspaces).where(eq(workspaces.uuid, workspaceId))

    // The row keeps the workspace id after the workspace is gone: audit_logs has no foreign key.
    await createAuditLog(
      {
        action: AUDIT_ACTIONS.WORKSPACE_DELETED,
        entityType: ENTITY_TYPES.WORKSPACE,
        entityId: workspaceId,
        actorId: req.accountId!,
        workspaceId,
        details: { name: workspace.name },
      },
      req,
      undefined,
      tx
    )
  })

  const response = apiResponse.success(
    HttpStatusCode.OK,
    { deletedWorkspaceId: workspaceId, workspaceName: workspace.name },
    `Workspace "${workspace.name}" deleted successfully`
  )

  res.status(response.code).send(response)
})

/**
 * PUT /workspaces/:id/owner
 * Hand the workspace to another admin, at once (there is no accept step).
 * Requires: Admin role in the workspace, and being the owner or a super admin.
 * The new owner must be an active account with an admin membership in this workspace. Every other
 * account id gets the same 400, so the reply does not say whether an account exists.
 * Naming the current owner changes nothing (200, while the owner's account is active).
 */
export const transferWorkspaceOwner = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    // See fetchWorkspace above: req.workspaceId is the resolved, isAuthorized-verified id.
    const workspaceId = req.workspaceId
    const { accountId: newOwnerId } = req.body as { accountId: string }

    if (!workspaceId) {
      const response = apiResponse.error(HttpErrors.MissingParameter('Workspace ID'))
      res.status(response.code).send(response)
      return
    }

    const workspace = await db.transaction(async (tx) => {
      const locked = await lockWorkspace(tx, workspaceId)

      await assertActsAsOwner(tx, workspaceId, locked.accountId, req.accountId)

      const [target] = await tx
        .select({ accountId: workspaceMemberships.accountId })
        .from(workspaceMemberships)
        .innerJoin(accounts, eq(accounts.uuid, workspaceMemberships.accountId))
        .where(
          and(
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.accountId, newOwnerId),
            eq(workspaceMemberships.role, 'admin'),
            eq(accounts.status, 'active')
          )
        )

      if (!target) {
        throw HttpErrors.BadRequest('The new owner must be an active admin of this workspace')
      }

      const [updated] = await tx
        .update(workspaces)
        .set({ accountId: newOwnerId })
        .where(eq(workspaces.uuid, workspaceId))
        .returning()

      if (locked.accountId !== newOwnerId) {
        await createAuditLog(
          {
            action: AUDIT_ACTIONS.WORKSPACE_OWNER_TRANSFERRED,
            entityType: ENTITY_TYPES.WORKSPACE,
            entityId: workspaceId,
            actorId: req.accountId!,
            targetId: newOwnerId,
            workspaceId,
            details: { previousOwnerId: locked.accountId },
          },
          req,
          undefined,
          tx
        )
      }

      return updated
    })

    const response = apiResponse.success(HttpStatusCode.OK, workspace, 'Workspace owner changed')

    res.status(response.code).send(response)
  }
)
