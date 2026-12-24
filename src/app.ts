import cors from 'cors'
import express from 'express'
import helmet from 'helmet'
import { randomUUID } from 'node:crypto'
import { pinoHttp } from 'pino-http'
import { config } from './config.ts'
import { corsOptions } from './cors.ts'
import { setupSwagger } from './docs/swagger.ts'
import { HttpErrors } from './helpers/Http.ts'
import { logger, permissions } from './helpers/index.ts'
import { assertAllRoutesHavePermissions } from './helpers/permissions.ts'
import { errorHandler } from './middleware/errorHandler.ts'
import { standardRateLimit } from './middleware/rateLimiter.ts'
import { adminRoutes } from './routes/admin.ts'
import { routes } from './routes/index.ts'

import './services/sentry.ts' // Initialize Sentry if enabled.

import type { Request, Response } from 'express'

export const app = express()

// false, not 0: express-rate-limit warns about an unexpected X-Forwarded-For only when it is false.
app.set('trust proxy', config.trustProxy || false)

app.use(
  helmet({
    contentSecurityPolicy: false,
    xDownloadOptions: false,
  })
)

app.use(
  pinoHttp({
    logger: logger,
    // Logs every request. A 5xx is logged here once, at error, with errorHandler's error.
    autoLogging: true,
    customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : 'info'),
    genReqId: (req) => req.headers['x-request-id'] || randomUUID(),
    customProps: (req: Request, _res) => ({
      accountId: req.accountId,
      // Set by isAuthorized: the workspace the request was checked against. On a route with no
      // workspace in the path, it is the x-workspace-id header, unchecked.
      workspaceId: req.workspaceId || undefined,
    }),
  })
)

// Apply CORS middleware to all routes before defining them. It also answers pre-flight requests.
// Before the body parsers, so their refusals carry the CORS headers too.
app.use(cors(corsOptions))

// parse application/x-www-form-urlencoded
app.use(express.urlencoded({ extended: true }))

// parse application/json
app.use(express.json())

// Before the rate limiter: health checks must not be refused or use up a caller's quota.
app.get('/health', (_req: Request, res: Response) => {
  const data = {
    uptime: process.uptime(),
    message: 'Ok',
    date: new Date(),
  }
  res.status(200).send(data)
})

// Apply standard rate limiting to every route below
app.use(standardRateLimit)

// Setup Swagger documentation
setupSwagger(app)

// Define routes
routes(app)
adminRoutes(app)

// Fail startup loudly if any registered route is wired through isAuthorized but has no matching
// permissions entry (eg. a method missing from the map, or a route registered with a literal
// string that drifted from API_ROUTES).
assertAllRoutesHavePermissions(app, permissions.permissions)

// An unknown route gets the JSON error envelope, not Express's HTML page.
app.use((_req, _res, next) => next(HttpErrors.NotFound('Route')))

// Use the global error handler after defining routes to make sure it's called last.
app.use(errorHandler)
