import { markAsAccountStatusCheck } from '@/helpers/permissions.ts'
import { requireAccountId } from '@/helpers/request.ts'
import { AccountStatus, accounts } from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { eq } from 'drizzle-orm'
import type { NextFunction, Request, Response } from 'express'
import { HttpErrors } from '../helpers/Http.ts'

/**
 * Refuse an account that is not active. Every route that needs sign-in runs it, after
 * isAuthenticated and before isAuthorized; the startup guard checks it is there.
 */
export const checkAccountStatus = markAsAccountStatusCheck(
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const accountId = requireAccountId(req)

    // A database fault is left to reach errorHandler, which reports it and sends the generic 500.
    const [account] = await db
      .select({ status: accounts.status })
      .from(accounts)
      .where(eq(accounts.uuid, accountId))
      .limit(1)

    // errorHandler logs every refusal once, at warn.
    if (!account) {
      throw HttpErrors.Unauthorized('Account not found')
    }

    if (account.status !== AccountStatus.ACTIVE) {
      throw HttpErrors.Forbidden(`Account is ${account.status}`)
    }

    return next()
  }
)
