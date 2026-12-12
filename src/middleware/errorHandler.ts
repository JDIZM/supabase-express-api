import * as Sentry from '@sentry/node'
import type { NextFunction, Request, Response } from 'express'
import { HttpError, HttpErrors } from '@/helpers/Http.ts'
import { logger } from '@/helpers/logger.ts'
import { apiResponse } from '@/helpers/response.ts'

// Global error handling middleware.
export const errorHandler = (
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  let httpError: HttpError
  if (err instanceof HttpError) {
    httpError = err
  } else if ((err as { type?: string }).type === 'entity.parse.failed') {
    // express.json() could not parse the body.
    httpError = HttpErrors.BadRequest('Malformed request body')
  } else {
    // Any other error text (a failed query with its parameters) stays in the log and Sentry.
    logger.error({ err }, 'Unhandled error')
    httpError = HttpErrors.InternalError()
  }

  // A 4xx is an expected outcome, not a fault to report.
  if (httpError.code >= 500) {
    Sentry.captureException(err)
  }

  const response = apiResponse.error(httpError)

  res.status(response.code).send(response)
}
