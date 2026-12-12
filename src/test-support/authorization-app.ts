import { randomUUID } from 'node:crypto'
import express, { type Application } from 'express'
import { vi } from 'vitest'

// ---------------------------------------------------------------------------
// Database-free setup for the signup tests (src/handlers/auth/auth.handlers.test.ts).
//
// The REAL route wiring and middleware run with Supabase and the accounts insert faked. /signup
// and /login are public, so no query reaches the database. Tests that need rows use
// src/test-support/real-app.ts instead.
// ---------------------------------------------------------------------------

vi.mock('@/handlers/accounts/accounts.methods.ts', () => ({
  createDbAccount: vi.fn(async () => randomUUID()),
}))

vi.mock('@/services/supabase.ts', () => ({
  supabase: {
    auth: {
      signUp: vi.fn(async ({ email }: { email: string }) => ({
        data: { user: { id: randomUUID(), email } },
        error: null,
      })),
    },
  },
  getSupabaseAdmin: vi.fn(),
}))

// Importing the routes reaches the db module, which connects at import time.
vi.mock('@/services/db/drizzle.ts', () => ({ db: {} }))

// Build the app under test using the REAL route + middleware wiring.
export async function buildApp(): Promise<Application> {
  vi.resetModules()
  const { routes } = await import('@/routes/index.ts')
  const { errorHandler } = await import('@/middleware/errorHandler.ts')

  const app = express()
  app.use(express.json())
  routes(app)
  app.use(errorHandler)
  return app
}
