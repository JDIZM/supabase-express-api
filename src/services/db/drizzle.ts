import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { config } from '../../config.ts'
import { logger } from '@/helpers/index.ts'
import * as schema from '../../schema.ts'

// A pool, not one shared client: a transaction must hold its own connection. TLS as in
// drizzle.config.ts: DATABASE_URL sets its own (sslmode); POSTGRES_* uses TLS with certificate
// checks in production. Elsewhere ssl stays unset, so pg still reads PGSSLMODE.
// Without connectionTimeoutMillis, a request waits for ever when no connection comes free.
const pool = new pg.Pool(
  config.databaseUrl
    ? { connectionString: config.databaseUrl, connectionTimeoutMillis: 10_000 }
    : {
        host: config.db_host,
        port: config.db_port,
        user: config.db_user,
        password: config.db_password,
        database: config.db_name,
        ssl: config.env === 'production' || undefined,
        connectionTimeoutMillis: 10_000,
      }
)

// Without a listener, an error on an idle connection (a database restart) ends the process.
pool.on('error', (err) => logger.error({ err }, 'idle database connection error'))

pool
  .query('select 1')
  .then(() => {
    logger.info('connected to database')
  })
  .catch((err) => {
    logger.error({ err }, 'database connection error')
    process.exit(1)
  })

export const db = drizzle(pool, {
  schema,
  logger: config.logSql
    ? { logQuery: (query, params) => logger.debug({ sql: query, params }, 'sql') }
    : false,
})
