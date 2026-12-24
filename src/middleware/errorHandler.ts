import * as Sentry from '@sentry/node'
import type { NextFunction, Request, Response } from 'express'
import { ErrorCode, HttpError, HttpErrors, type HttpStatusCode } from '@/helpers/Http.ts'
import { logger } from '@/helpers/logger.ts'
import { isInvalidText } from '@/helpers/pgErrors.ts'
import { isSupabaseUnavailable } from '@/helpers/supabaseErrors.ts'

// Global error handling middleware.
export const errorHandler = (
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  // The body parsers mark a client mistake (malformed JSON, a body too large, an unknown
  // encoding, too many fields) as safe to expose, with a 4xx status. The router gives a path it
  // cannot decode a URIError with status 400. Any other error's status is not trusted.
  const { status, expose } = err as { status?: number; expose?: boolean }
  const isClientMistake = expose === true || err instanceof URIError

  let httpError: HttpError
  if (err instanceof HttpError) {
    httpError = err
  } else if (isSupabaseUnavailable(err)) {
    httpError = HttpErrors.ServiceUnavailable()
  } else if (isInvalidText(err)) {
    httpError = HttpErrors.ValidationFailed('Invalid request')
  } else if (isClientMistake && status !== undefined && status >= 400 && status < 500) {
    httpError = new HttpError(status as HttpStatusCode, 'Invalid request', ErrorCode.INVALID_INPUT)
  } else {
    // Any other error text (a failed query with its parameters) stays in the log and Sentry.
    httpError = HttpErrors.InternalError()
  }

  if (httpError.code >= 500) {
    // pino-http logs this error once, with the request id, when the response ends.
    res.err = err
    // A 503 is Supabase down or busy, not a fault here: logged at warn (app.ts), not reported.
    if (httpError.code !== 503) Sentry.captureException(err)
    res.status(httpError.code).send(httpError.toResponse())
    return
  }

  // A 4xx is an expected outcome, not a fault to report. One warn per refusal, with who and where,
  // so a refused or suspended account can be found at LOG_LEVEL=warn.
  const reply = httpError.toResponse()
  logger.warn({
    ...reply,
    requestId: req.id,
    accountId: req.accountId,
    method: req.method,
    path: req.path,
  })
  res.status(reply.code).send(reply)
}
