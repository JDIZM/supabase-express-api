import { MemberRoleUpdateSchema } from '@/docs/openapi-schemas.ts'
import { assertActsAsOwner, lockWorkspace } from '@/handlers/workspaces/workspaces.methods.ts'
import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { apiResponse } from '@/helpers/response.ts'
import { asyncHandler, getSingleParam } from '@/helpers/request.ts'
import {
  accounts,
  profiles,
  uuidSchema,
  workspaceInvitations,
  workspaceMemberships,
} from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import type { DbTransaction } from '@/types/database.ts'
import { and, eq, or } from 'drizzle-orm'
import type { Request, Response } from 'express'
import { isValidRole } from './memberships.methods.ts'

/**
 * Lock the workspace row, then read the membership in that workspace. Membership changes in one
 * workspace then run one at a time, so two requests cannot both pass the last-admin check.
 * When `guardOwner` is set (a demotion or a removal), a change to the owner's membership needs
 * the owner or a super admin. Promoting the owner back to admin is open to any admin.
 */
async function lockMembership(
  tx: DbTransaction,
  workspaceId: string,
  memberId: string,
  callerId: string | undefined,
  guardOwner: boolean
) {
  const workspace = await lockWorkspace(tx, workspaceId)

  const [membership] = await tx
    .select()
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.uuid, memberId),
        eq(workspaceMemberships.workspaceId, workspaceId)
      )
    )

  if (!membership) {
    throw HttpErrors.NotFound('Membership')
  }

  if (guardOwner && membership.accountId === workspace.accountId) {
    await assertActsAsOwner(tx, workspace.accountId, callerId)
  }

  return membership
}

async function assertNotLastAdmin(tx: DbTransaction, workspaceId: string): Promise<void> {
  const admins = await tx.$count(
    workspaceMemberships,
    and(eq(workspaceMemberships.workspaceId, workspaceId), eq(workspaceMemberships.role, 'admin'))
  )

  if (admins <= 1) {
    throw HttpErrors.BadRequest('Cannot remove the last admin from the workspace')
  }
}

/**
 * GET /workspaces/:id/members
 * Get all members of a workspace
 * Requires: User or Admin role in the workspace
 */
export const getWorkspaceMembers = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    // req.workspaceId is set by isAuthorized on this (workspace-scoped) route, and is guaranteed
    // to agree with req.params.id by the time a handler runs.
    const workspaceId = req.workspaceId

    if (!workspaceId) {
      const response = apiResponse.error(HttpErrors.MissingParameter('Workspace ID'))
      res.status(response.code).send(response)
      return
    }

    // Get all members with their roles and account info
    const members = await db
      .select({
        membership: {
          uuid: workspaceMemberships.uuid,
          role: workspaceMemberships.role,
        },
        profile: {
          uuid: profiles.uuid,
          name: profiles.name,
          createdAt: profiles.createdAt,
        },
        account: {
          uuid: accounts.uuid,
          fullName: accounts.fullName,
          email: accounts.email,
        },
      })
      .from(workspaceMemberships)
      .innerJoin(accounts, eq(workspaceMemberships.accountId, accounts.uuid))
      .innerJoin(
        profiles,
        and(
          eq(workspaceMemberships.accountId, profiles.accountId),
          eq(workspaceMemberships.workspaceId, profiles.workspaceId)
        )
      )
      .where(eq(workspaceMemberships.workspaceId, workspaceId))

    const response = apiResponse.success(
      HttpStatusCode.OK,
      {
        members,
        memberCount: members.length,
      },
      'Workspace members retrieved successfully'
    )

    res.status(response.code).send(response)
  }
)

/**
 * PUT /workspaces/:id/members/:memberId/role
 * Update a member's role in the workspace
 * Requires: Admin role in the workspace; demoting the owner also needs the owner or a super admin
 * Body: { role: "admin" | "user" }
 */
export const updateMemberRole = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  // See getWorkspaceMembers above: req.workspaceId is the resolved, isAuthorized-verified id.
  const workspaceId = req.workspaceId
  const memberId = getSingleParam(req.params.memberId)

  const validation = MemberRoleUpdateSchema.safeParse(req.body)
  if (!validation.success) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed(`Invalid request data: ${validation.error.message}`)
    )
    res.status(response.code).send(response)
    return
  }

  const { role } = validation.data

  if (!workspaceId || !memberId) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed('Workspace ID and Member ID are required')
    )
    res.status(response.code).send(response)
    return
  }

  const memberValidation = uuidSchema.safeParse(memberId)
  if (!memberValidation.success) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed(`Invalid member ID: ${memberValidation.error.message}`)
    )
    res.status(response.code).send(response)
    return
  }

  if (!role || !isValidRole(role)) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed("Invalid role. Must be 'admin' or 'user'")
    )
    res.status(response.code).send(response)
    return
  }

  const updatedMembership = await db.transaction(async (tx) => {
    const membership = await lockMembership(
      tx,
      workspaceId,
      memberId,
      req.accountId,
      role === 'user'
    )

    if (membership.role === 'admin' && role === 'user') {
      await assertNotLastAdmin(tx, workspaceId)

      // An admin's pending invitations end with their admin role.
      await tx
        .update(workspaceInvitations)
        .set({ status: 'cancelled' })
        .where(
          and(
            eq(workspaceInvitations.workspaceId, workspaceId),
            eq(workspaceInvitations.createdBy, membership.accountId),
            eq(workspaceInvitations.status, 'pending')
          )
        )
    }

    const [updated] = await tx
      .update(workspaceMemberships)
      .set({ role })
      .where(eq(workspaceMemberships.uuid, memberId))
      .returning()

    return updated
  })

  const response = apiResponse.success(
    HttpStatusCode.OK,
    { membership: updatedMembership },
    `Updated member role to ${role}`
  )

  res.status(response.code).send(response)
})

/**
 * DELETE /workspaces/:id/members/:memberId
 * Remove a member from the workspace
 * Requires: Admin role in the workspace; removing the owner also needs the owner or a super admin
 */
export const removeMember = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  // See getWorkspaceMembers above: req.workspaceId is the resolved, isAuthorized-verified id.
  const workspaceId = req.workspaceId
  const memberId = getSingleParam(req.params.memberId)

  if (!workspaceId || !memberId) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed('Workspace ID and Member ID are required')
    )
    res.status(response.code).send(response)
    return
  }

  const memberValidation = uuidSchema.safeParse(memberId)
  if (!memberValidation.success) {
    const response = apiResponse.error(
      HttpErrors.ValidationFailed(`Invalid member ID: ${memberValidation.error.message}`)
    )
    res.status(response.code).send(response)
    return
  }

  await db.transaction(async (tx) => {
    const membershipToRemove = await lockMembership(tx, workspaceId, memberId, req.accountId, true)

    if (membershipToRemove.role === 'admin') {
      await assertNotLastAdmin(tx, workspaceId)
    }

    // Remove profile
    await tx
      .delete(profiles)
      .where(
        and(
          eq(profiles.accountId, membershipToRemove.accountId),
          eq(profiles.workspaceId, workspaceId)
        )
      )

    // Remove membership
    await tx.delete(workspaceMemberships).where(eq(workspaceMemberships.uuid, memberId))

    // Cancel the pending invitations to the removed person, which would let them straight back
    // in, and the ones they sent, which end with their access.
    const [removed] = await tx
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.uuid, membershipToRemove.accountId))

    await tx
      .update(workspaceInvitations)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(workspaceInvitations.workspaceId, workspaceId),
          eq(workspaceInvitations.status, 'pending'),
          or(
            eq(workspaceInvitations.createdBy, membershipToRemove.accountId),
            removed ? eq(workspaceInvitations.email, removed.email.toLowerCase()) : undefined
          )
        )
      )
  })

  const response = apiResponse.success(
    HttpStatusCode.OK,
    { removedMemberId: memberId },
    'Member removed from workspace'
  )

  res.status(response.code).send(response)
})
