import { logger } from '@/helpers/index.ts'
import { isSupabaseUnavailable } from '@/helpers/supabaseErrors.ts'
import { supabase } from '@/services/supabase.ts'

/**
 * Verify JWT token using Supabase getClaims()
 *
 * This method automatically adapts based on your Supabase key system:
 * - With asymmetric keys: Verifies locally using Web Crypto API (fast, secure)
 * - With symmetric keys: Makes network call to Auth server (slower, but safe)
 *
 * null means the token was not accepted. Throws when Supabase is unavailable, so nobody is told to
 * sign in again for that.
 */
export const verifyToken = async (
  token: string
): Promise<{
  sub: string
  email?: string
} | null> => {
  try {
    const { data, error } = await supabase.auth.getClaims(token)

    if (isSupabaseUnavailable(error)) throw error

    if (error || !data) {
      logger.warn({ err: error }, 'Token verification failed via getClaims()')
      return null
    }

    const sub = data.claims.sub as string

    if (!sub) {
      logger.warn("Token missing 'sub' claim")
      return null
    }

    return { sub, email: data.claims.email }
  } catch (err) {
    if (isSupabaseUnavailable(err)) throw err
    logger.error({ err }, 'Token validation failed')
    return null
  }
}
