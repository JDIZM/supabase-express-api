import { createHash, randomBytes } from 'node:crypto'
import { InvitationAcceptSchema, InvitationCreateSchema } from '@/docs/openapi-schemas.ts'
import { createMembership } from '@/handlers/memberships/memberships.methods.ts'
import { createDbProfile } from '@/handlers/profiles/profiles.methods.ts'
import { lockWorkspace } from '@/handlers/workspaces/workspaces.methods.ts'
import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { asyncHandler, getSingleParam } from '@/helpers/request.ts'
import { apiResponse } from '@/helpers/response.ts'
import { accounts, uuidSchema, workspaceInvitations, workspaceMemberships } from '@/schema.ts'
import { AUDIT_ACTIONS, ENTITY_TYPES, createAuditLog } from '@/services/auditLog.ts'
import { db } from '@/services/db/drizzle.ts'
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm'
import type { Request, Response } from 'express'
import { z } from 'zod'

// Request schema, used by validateRequest in src/routes/index.ts.
export const invitationParams = z.object({ id: uuidSchema, invitationId: uuidSchema })

const INVITATION_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000

// Only the hash is stored, so a copy of the table cannot be used to accept an invitation.
const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

// What an admin sees of an invitation. The token hash stays in the database.
const invitationColumns = {
  uuid: workspaceInvitations.uuid,
  email: workspaceInvitations.email,
  role: workspaceInvitations.role,
  status: workspaceInvitations.status,
  createdAt: workspaceInvitations.createdAt,
  expiresAt: workspaceInvitations.expiresAt,
}

/**
 * POST /workspaces/:id/members
 * Invite a person by email. Creates a pending invitation, never a membership.
 * Requires: Admin role in the workspace
 * Body: { email: string, role: "admin" | "user" }
 */
export const createInvitation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  // req.workspaceId is the id isAuthorized resolved and checked.
  const { workspaceId, accountId } = req

  const body = req.body as z.infer<typeof InvitationCreateSchema>

  if (!workspaceId || !accountId) {
    throw HttpErrors.MissingParameter('Workspace ID')
  }

  const email = body.email.toLowerCase()
  const token = randomBytes(32).toString('base64url')

  // The answer never depends on whether the email has an account: this handler does not look.
  const invitation = await db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId)

    // A member needs no invitation, and one left pending would let them back in after removal.
    // The admin can already list members' emails, so this answer reveals nothing new.
    const [member] = await tx
      .select({ uuid: workspaceMemberships.uuid })
      .from(workspaceMemberships)
      .innerJoin(accounts, eq(workspaceMemberships.accountId, accounts.uuid))
      .where(
        and(
          eq(workspaceMemberships.workspaceId, workspaceId),
          sql`lower(${accounts.email}) = ${email}`
        )
      )

    if (member) {
      throw HttpErrors.Conflict('This email belongs to a member of the workspace')
    }

    // A pending invitation past its expiry must not block a new one.
    await tx
      .update(workspaceInvitations)
      .set({ status: 'expired' })
      .where(
        and(
          eq(workspaceInvitations.workspaceId, workspaceId),
          eq(workspaceInvitations.email, email),
          eq(workspaceInvitations.status, 'pending'),
          lte(workspaceInvitations.expiresAt, new Date())
        )
      )

    // The partial unique index allows one pending invitation per email in a workspace.
    const [created] = await tx
      .insert(workspaceInvitations)
      .values({
        workspaceId,
        email,
        role: body.role,
        tokenHash: hashToken(token),
        createdBy: accountId,
        expiresAt: new Date(Date.now() + INVITATION_LIFETIME_MS),
      })
      .onConflictDoNothing()
      .returning(invitationColumns)

    if (created) {
      await createAuditLog(
        {
          action: AUDIT_ACTIONS.INVITATION_CREATED,
          entityType: ENTITY_TYPES.INVITATION,
          entityId: created.uuid,
          actorId: accountId,
          workspaceId,
          details: { email: created.email, role: created.role },
        },
        req,
        undefined,
        tx
      )
    }

    return created
  })

  if (!invitation) {
    throw HttpErrors.Conflict('A pending invitation already exists for this email')
  }

  // The token is returned once, here. The project sends it to the person (see README).
  const response = apiResponse.success(
    HttpStatusCode.CREATED,
    { invitation, token },
    'Invitation created'
  )

  res.status(response.code).send(response)
})

/**
 * GET /workspaces/:id/invitations
 * List the pending invitations of the workspace that have not expired.
 * Requires: Admin role in the workspace
 */
export const listInvitations = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { workspaceId } = req

  if (!workspaceId) {
    throw HttpErrors.MissingParameter('Workspace ID')
  }

  const invitations = await db
    .select(invitationColumns)
    .from(workspaceInvitations)
    .where(
      and(
        eq(workspaceInvitations.workspaceId, workspaceId),
        eq(workspaceInvitations.status, 'pending'),
        gt(workspaceInvitations.expiresAt, new Date())
      )
    )
    .orderBy(asc(workspaceInvitations.createdAt))

  const response = apiResponse.success(HttpStatusCode.OK, { invitations }, 'Pending invitations')

  res.status(response.code).send(response)
})

/**
 * DELETE /workspaces/:id/invitations/:invitationId
 * Cancel a pending invitation of the workspace.
 * Requires: Admin role in the workspace
 */
export const cancelInvitation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { workspaceId, accountId } = req
  const invitationId = getSingleParam(req.params.invitationId)

  if (!workspaceId || !accountId) {
    throw HttpErrors.MissingParameter('Workspace ID')
  }

  const cancelled = await db.transaction(async (tx) => {
    // The workspace id in the filter is what stops an admin of one workspace cancelling another's.
    const [row] = await tx
      .update(workspaceInvitations)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(workspaceInvitations.uuid, invitationId),
          eq(workspaceInvitations.workspaceId, workspaceId),
          eq(workspaceInvitations.status, 'pending')
        )
      )
      .returning(invitationColumns)

    if (!row) {
      throw HttpErrors.NotFound('Invitation')
    }

    await createAuditLog(
      {
        action: AUDIT_ACTIONS.INVITATION_CANCELLED,
        entityType: ENTITY_TYPES.INVITATION,
        entityId: row.uuid,
        actorId: accountId,
        workspaceId,
        details: { email: row.email, role: row.role },
      },
      req,
      undefined,
      tx
    )

    return row
  })

  const response = apiResponse.success(
    HttpStatusCode.OK,
    { invitation: cancelled },
    'Invitation cancelled'
  )

  res.status(response.code).send(response)
})

/**
 * POST /invitations/accept
 * Accept an invitation. The signed-in user's email (from the verified token) must match it.
 * Requires: a signed-in user. No workspace role: the token finds the invitation.
 * Body: { token: string }
 */
export const acceptInvitation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { accountId, email } = req

  const { token } = req.body as z.infer<typeof InvitationAcceptSchema>

  if (!accountId) {
    throw HttpErrors.Unauthorized('Authentication required')
  }

  const result = await db.transaction(async (tx) => {
    const [found] = await tx
      .select({ uuid: workspaceInvitations.uuid, workspaceId: workspaceInvitations.workspaceId })
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.tokenHash, hashToken(token)))

    if (!found) {
      throw HttpErrors.NotFound('Invitation')
    }

    // Workspace first, then the invitation: the same order as a workspace delete, so no deadlock.
    await lockWorkspace(tx, found.workspaceId)

    // Read again under a row lock: a second accept or a cancel may have committed meanwhile.
    const [invitation] = await tx
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.uuid, found.uuid))
      .for('update')

    if (!invitation) {
      throw HttpErrors.NotFound('Invitation')
    }

    // Checked before the status, so a person who is not the invitee learns nothing more.
    if (!email || invitation.email !== email.toLowerCase()) {
      throw HttpErrors.Forbidden('This invitation is for a different email')
    }

    if (invitation.status !== 'pending' || invitation.expiresAt <= new Date()) {
      throw HttpErrors.BadRequest('This invitation has expired or is no longer pending')
    }

    // An invitation works only while its inviter is an active admin here. Removal and demotion
    // also cancel the inviter's invitations; this check is the backstop, and covers suspension.
    const [inviter] = await tx
      .select({ uuid: workspaceMemberships.uuid })
      .from(workspaceMemberships)
      .innerJoin(accounts, eq(workspaceMemberships.accountId, accounts.uuid))
      .where(
        and(
          eq(workspaceMemberships.accountId, invitation.createdBy),
          eq(workspaceMemberships.workspaceId, invitation.workspaceId),
          eq(workspaceMemberships.role, 'admin'),
          eq(accounts.status, 'active')
        )
      )

    if (!inviter) {
      throw HttpErrors.BadRequest('This invitation has expired or is no longer pending')
    }

    const [existing] = await tx
      .select({ uuid: workspaceMemberships.uuid })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.accountId, accountId),
          eq(workspaceMemberships.workspaceId, invitation.workspaceId)
        )
      )

    if (existing) {
      throw HttpErrors.Conflict('You are already a member of this workspace')
    }

    const [account] = await tx
      .select({ fullName: accounts.fullName })
      .from(accounts)
      .where(eq(accounts.uuid, accountId))

    const membership = await createMembership(
      invitation.workspaceId,
      accountId,
      invitation.role,
      tx
    )
    const profile = await createDbProfile(
      { name: account?.fullName || 'New Member', accountId, workspaceId: invitation.workspaceId },
      tx
    )

    await tx
      .update(workspaceInvitations)
      .set({ status: 'accepted' })
      .where(eq(workspaceInvitations.uuid, invitation.uuid))

    await createAuditLog(
      {
        action: AUDIT_ACTIONS.MEMBER_ADDED,
        entityType: ENTITY_TYPES.MEMBERSHIP,
        entityId: membership.uuid!,
        actorId: accountId,
        targetId: accountId,
        workspaceId: invitation.workspaceId,
        details: {
          role: invitation.role,
          invitedBy: invitation.createdBy,
          invitationId: invitation.uuid,
        },
      },
      req,
      undefined,
      tx
    )

    return { membership, profile }
  })

  const response = apiResponse.success(HttpStatusCode.OK, result, 'Invitation accepted')

  res.status(response.code).send(response)
})
