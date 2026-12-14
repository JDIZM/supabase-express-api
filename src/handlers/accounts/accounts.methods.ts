import { logger } from '@/helpers/index.ts'
import { accountInsertSchema, accounts, type AccountInsertType } from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { type DbTransaction } from '@/types/database.ts'

export async function createDbAccount(
  account: AccountInsertType,
  tx?: DbTransaction
): Promise<string> {
  const validationResult = accountInsertSchema.safeParse(account)
  if (!validationResult.success) {
    throw new Error(`Account validation failed: ${validationResult.error.message}`)
  }

  const database = tx || db
  const response = await database
    .insert(accounts)
    .values({ ...account, email: account.email.toLowerCase() })
    .returning()

  const result = response[0]

  if (!result) {
    throw new Error('Unable to create account')
  }

  logger.info(`Created account with UUID: ${result.uuid}`)

  return result.uuid
}
