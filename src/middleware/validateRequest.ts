import { HttpErrors } from '@/helpers/Http.ts'
import { markAsValidator } from '@/helpers/permissions.ts'
import type { RequestHandler } from 'express'
import type { ZodType } from 'zod'

/**
 * Check the request body, params and query against Zod schemas. A failure is a 400 with a fixed
 * message, so the reply never echoes the schema or the input. On success the parsed value (unknown
 * keys removed, strings turned into numbers where the schema says so) replaces the original.
 * Put it after isAuthorized: the caller must pass authorization before a 400 says what a route
 * takes. Startup fails for a route that puts it first (see findRoutesMissingPermissions).
 */
export const validateRequest = (schemas: {
  body?: ZodType
  params?: ZodType
  query?: ZodType
}): RequestHandler =>
  markAsValidator((req, _res, next) => {
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part]
      if (!schema) continue

      const result = schema.safeParse(req[part])
      if (!result.success) return next(HttpErrors.ValidationFailed(`Invalid request ${part}`))

      // Express 5 defines req.query as a getter with no setter, so `req.query = x` throws.
      // Define the value on the request itself instead. The same call works for body and params.
      Object.defineProperty(req, part, {
        value: result.data,
        writable: true,
        configurable: true,
        enumerable: true,
      })
    }

    next()
  })
