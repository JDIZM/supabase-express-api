import { logger } from '@/helpers/index.ts'
import { requireAccountId } from '@/helpers/request.ts'
import { AccountStatus, accounts } from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { eq } from 'drizzle-orm'
import type { NextFunction, Request, Response } from 'express'
import { HttpErrors } from '../helpers/Http.ts'

/**
 * Middleware to check account status - only use on critical operations
 * This middleware should be applied AFTER isAuthenticated middleware
 */
export const checkAccountStatus = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  const accountId = requireAccountId(req)

  // A database fault is left to reach errorHandler, which reports it and sends the generic 500.
  const [account] = await db
    .select({ status: accounts.status })
    .from(accounts)
    .where(eq(accounts.uuid, accountId))
    .limit(1)

  if (!account) {
    logger.error({ msg: `Account not found for accountId: ${accountId}` })
    throw HttpErrors.Unauthorized('Account not found')
  }

  if (account.status !== AccountStatus.ACTIVE) {
    logger.warn({ msg: `Access denied for ${account.status} account: ${accountId}` })
    throw HttpErrors.Forbidden(`Account is ${account.status}`)
  }

  return next()
}
