import { logger } from '@/helpers/index.ts'
import { profileInsertSchema, profiles, type ProfileSelectType } from '@/schema.ts'
import { db } from '@/services/db/drizzle.ts'
import { type DbTransaction } from '@/types/database.ts'
import { type InferInsertModel } from 'drizzle-orm'

export async function createDbProfile(
  profile: InferInsertModel<typeof profiles>,
  tx?: DbTransaction
): Promise<ProfileSelectType> {
  logger.info({ msg: `Creating profile for workspace id: ${profile.workspaceId}` })

  const validationResult = profileInsertSchema.safeParse(profile)
  if (!validationResult.success) {
    throw new Error(`Profile validation failed: ${validationResult.error.message}`)
  }

  const database = tx || db
  const [result] = await database.insert(profiles).values(profile).returning()

  if (!result) {
    throw new Error('Unable to create profile')
  }

  logger.info({
    msg: `Created profile for workspace id: ${profile.workspaceId} with profileName: ${profile.name}`,
  })

  return result
}
