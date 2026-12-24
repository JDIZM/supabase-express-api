import { isAuthError, isAuthRetryableFetchError } from '@supabase/supabase-js'

/**
 * Supabase could not be reached (or answered 5xx), or it refused this server for too many requests.
 * Neither says anything about the caller's password or token: errorHandler answers 503, "try again".
 */
export const isSupabaseUnavailable = (error: unknown): boolean =>
  isAuthRetryableFetchError(error) || (isAuthError(error) && error.status === 429)
