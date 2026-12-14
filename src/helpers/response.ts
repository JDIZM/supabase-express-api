import { type ErrorCode, HttpError, HttpStatusCode } from './Http.ts'
import { logger } from './logger.ts'

interface ErrorResponse {
  code: HttpStatusCode | number
  error: ErrorCode
  message: string
}

interface SuccessResponse<T> {
  code: HttpStatusCode | number
  data: T
  message: string
}

/**
 * API response helper with error and success methods
 *
 * @example success response
 * const response = apiResponse.success(200, { data: "data" }, "Success");
 *
 * @example error response with HttpError
 * const response = apiResponse.error(HttpErrors.NotFound('User'));
 */
export const apiResponse = {
  /**
   * Create an error response from an HttpError. Only an HttpError is accepted, so the text of any
   * other error can never reach a reply.
   * Uses warn for 4xx (client errors), error for 5xx (server errors)
   */
  error: (error: HttpError): ErrorResponse => {
    const logLevel = error.code >= 500 ? 'error' : 'warn'
    logger[logLevel]({ code: error.code, error: error.error, message: error.message })
    return error.toResponse()
  },

  /**
   * Create success response
   */
  success: <T>(code: HttpStatusCode | number, data: T, message = 'Success'): SuccessResponse<T> => {
    logger.debug({ code, msg: message })
    return {
      code,
      data,
      message,
    }
  },
} as const
