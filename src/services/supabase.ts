import { config } from '../config.ts'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * A new client for each sign-in, signup or refresh. A client keeps the session it receives in
 * memory, even with persistSession off, and concurrent refreshes on one client share one result,
 * so a shared client could hand one user's session to another.
 */
export const createAuthClient = (): SupabaseClient =>
  createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })

/**
 * Shared client for getClaims only: it takes the token as an argument and stores no session.
 * Uses publishable key - RLS applies but we only use auth endpoints
 */
export const supabase = createAuthClient()

/**
 * Supabase admin client for auth.admin.* operations
 * Uses secret key - bypasses RLS (for admin operations only)
 */
let supabaseAdmin: SupabaseClient | null = null

export function getSupabaseAdmin(): SupabaseClient {
  if (!supabaseAdmin) {
    if (!config.supabaseSecretKey) {
      throw new Error('SUPABASE_SECRET_KEY is required for admin client')
    }
    supabaseAdmin = createClient(config.supabaseUrl, config.supabaseSecretKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    })
  }
  return supabaseAdmin
}
