import { app } from './app.ts'
import { config } from './config.ts'
import { logger } from './helpers/index.ts'
import { db } from './services/db/drizzle.ts'

export const server = app.listen(config.port, () => {
  logger.info(`[server]: Server is running on port: ${config.port}`)
})

// Graceful shutdown
process.once('SIGTERM', () => {
  logger.debug('SIGTERM signal received: closing HTTP server')
  server.close(() => {
    logger.debug('HTTP server closed')
    // Open database connections keep the process alive after the server closes.
    void db.$client.end()
  })
})
