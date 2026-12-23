import type { db } from '@/services/db/drizzle.ts'

/** An open transaction, as db.transaction() passes it to its callback. */
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Database transaction type for use across all database methods
 * Can be either a transaction context or the main database instance
 */
export type DbTransaction = Transaction | typeof db
