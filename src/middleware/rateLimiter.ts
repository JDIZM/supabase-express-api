import { config } from '@/config.ts'
import { logger } from '@/helpers/logger.ts'
import { apiResponse } from '@/helpers/response.ts'
import type { Options, RateLimitRequestHandler } from 'express-rate-limit'
import { rateLimit } from 'express-rate-limit'
import { HttpErrors } from '../helpers/Http.ts'

export const createRateLimiter = (options: {
  windowMs: number
  max: number
  message: string
  skipSuccessfulRequests?: boolean
  requestWasSuccessful?: Options['requestWasSuccessful']
}): RateLimitRequestHandler => {
  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    message: options.message,
    skipSuccessfulRequests: options.skipSuccessfulRequests || false,
    ...(options.requestWasSuccessful && { requestWasSuccessful: options.requestWasSuccessful }),
    handler: (req, res) => {
      logger.warn(
        {
          ip: req.ip,
          userAgent: req.get('User-Agent'),
          path: req.path,
          method: req.method,
        },
        'Rate limit exceeded'
      )

      logger.debug({ options }, 'Rate limit request details')
      const response = apiResponse.error(HttpErrors.TooManyRequests(options.message))

      res.status(response.code).json(response)
    },
  })
}

// Standard rate limit for regular API operations
export const standardRateLimit = createRateLimiter({
  windowMs: config.rateLimitWindowMinutes * 60 * 1000,
  max: config.rateLimitMax,
  message: 'Too many requests from this IP, please try again later.',
})

// Stricter rate limit for admin operations
export const adminRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // 20 requests per 15 minutes for admin operations
  message: 'Too many admin requests from this IP, please try again later.',
  skipSuccessfulRequests: true,
})

// Very strict rate limits for authentication, one counter per route. Login and refresh count only
// failed requests: people behind one office address sign in and refresh all day.
const authWindow = { windowMs: 15 * 60 * 1000, max: 5 } // 5 requests per 15 minutes

// A 5xx is not the caller's failure: an outage must not lock people out once it is over.
const failuresOnly = {
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req: unknown, res: { statusCode: number }) =>
    res.statusCode < 400 || res.statusCode >= 500,
}

export const loginRateLimit = createRateLimiter({
  ...authWindow,
  message: 'Too many failed sign-in attempts, please try again later.',
  ...failuresOnly,
})

export const refreshRateLimit = createRateLimiter({
  ...authWindow,
  message: 'Too many failed refresh attempts, please try again later.',
  ...failuresOnly,
})

// Counts every login and refresh, successful or not, on one counter: each one is a Supabase call
// from this server's address, so one client repeating valid logins could get the server refused.
export const sessionRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60, // 60 logins and refreshes per 15 minutes
  message: 'Too many sign-in and refresh requests, please try again later.',
})

export const signupRateLimit = createRateLimiter({
  ...authWindow,
  message: 'Too many authentication attempts, please try again later.',
})
