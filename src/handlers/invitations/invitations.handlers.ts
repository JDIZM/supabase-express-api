import { createHash, randomBytes } from 'node:crypto'
import { InvitationAcceptSchema, InvitationCreateSchema } from '@/docs/openapi-schemas.ts'
import { createMembership } from '@/handlers/memberships/memberships.methods.ts'
import { createDbProfile } from '@/handlers/profiles/profiles.methods.ts'
import { HttpErrors, HttpStatusCode } from '@/helpers/Http.ts'
import { asyncHandler, getSingleParam } from '@/helpers/request.ts'
import { apiResponse } from '@/helpers/response.ts'
import {
  accounts,
  uuidSchema,
  workspaceInvitations,
  workspaceMemberships,
  workspaces,
} from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import type { DbTransaction } from '@/types/database.ts'
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm'
import type { Request, Response } from 'express'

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
 * Lock the workspace row, as role change, removal and workspace delete do, so a write here and a
 * workspace delete run one after the other. Without it, a row added during a delete outlives the
 * workspace.
 */
async function lockWorkspace(tx: DbTransaction, workspaceId: string): Promise<void> {
  const [workspace] = await tx
    .select({ uuid: workspaces.uuid })
    .from(workspaces)
    .where(eq(workspaces.uuid, workspaceId))
    .for('update')

  if (!workspace) {
    throw HttpErrors.NotFound('Workspace')
  }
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

  const validation = InvitationCreateSchema.safeParse(req.body)
  if (!validation.success) {
    throw HttpErrors.ValidationFailed(`Invalid request data: ${validation.error.message}`)
  }

  if (!workspaceId || !accountId) {
    throw HttpErrors.MissingParameter('Workspace ID')
  }

  const email = validation.data.email.toLowerCase()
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
        role: validation.data.role,
        tokenHash: hashToken(token),
        createdBy: accountId,
        expiresAt: new Date(Date.now() + INVITATION_LIFETIME_MS),
      })
      .onConflictDoNothing()
      .returning(invitationColumns)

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
  const { workspaceId } = req
  const invitationId = getSingleParam(req.params.invitationId)

  if (!workspaceId) {
    throw HttpErrors.MissingParameter('Workspace ID')
  }

  if (!uuidSchema.safeParse(invitationId).success) {
    throw HttpErrors.ValidationFailed('Invalid invitation ID')
  }

  // The workspace id in the filter is what stops an admin of one workspace cancelling another's.
  const [cancelled] = await db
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

  if (!cancelled) {
    throw HttpErrors.NotFound('Invitation')
  }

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

  const validation = InvitationAcceptSchema.safeParse(req.body)
  if (!validation.success) {
    throw HttpErrors.ValidationFailed(`Invalid request data: ${validation.error.message}`)
  }

  if (!accountId) {
    throw HttpErrors.Unauthorized('Authentication required')
  }

  const result = await db.transaction(async (tx) => {
    const [found] = await tx
      .select({ uuid: workspaceInvitations.uuid, workspaceId: workspaceInvitations.workspaceId })
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.tokenHash, hashToken(validation.data.token)))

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

    // An invitation lives only as long as its inviter is an admin here. Removing or demoting an
    // admin then also ends the invitations they made, for example to a second address of theirs.
    const [inviter] = await tx
      .select({ uuid: workspaceMemberships.uuid })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.accountId, invitation.createdBy),
          eq(workspaceMemberships.workspaceId, invitation.workspaceId),
          eq(workspaceMemberships.role, 'admin')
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

    return { membership, profile }
  })

  const response = apiResponse.success(HttpStatusCode.OK, result, 'Invitation accepted')

  res.status(response.code).send(response)
})
