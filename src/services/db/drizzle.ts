import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { config } from '../../config.ts'
import { logger } from '@/helpers/index.ts'
import * as schema from '../../schema.ts'

// A pool, not one shared client: a transaction must hold its own connection.
const pool = new pg.Pool({
  host: config.db_host,
  port: config.db_port,
  user: config.db_user,
  password: config.db_password,
  database: config.db_name,
})

// Without a listener, an error on an idle connection (a database restart) ends the process.
pool.on('error', (err) => logger.error({ err }, 'idle database connection error'))

pool
  .query('select 1')
  .then(() => {
    logger.info('connected to database')
  })
  .catch((err) => {
    logger.error({ msg: 'database connection error', error: err })
    process.exit(1)
  })

export const db = drizzle(pool, {
  schema,
  logger: config.logSql
    ? { logQuery: (query, params) => logger.debug({ sql: query, params }, 'sql') }
    : false,
})
