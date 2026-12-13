import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// The REAL Supabase client against a fake Supabase Auth server, so the client's own session
// handling runs. Importing the routes reaches the db module, which connects at import time.
vi.mock('@/services/db/drizzle.ts', () => ({ db: {} }))

// Refreshes "token-<name>" into a session for user "<name>". The first answer is slow, so a second
// refresh starts while the first is still waiting.
let calls = 0
const fakeAuthServer = async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).includes('/token?grant_type=refresh_token')) {
    throw new Error(`Unexpected request in this test: ${String(url)}`)
  }
  const { refresh_token } = JSON.parse(String(init?.body)) as { refresh_token: string }
  const name = refresh_token.replace('token-', '')
  if (calls++ === 0) await new Promise((resolve) => setTimeout(resolve, 50))
  const user = { id: name, email: `${name}@example.com`, aud: 'authenticated' }
  const body = {
    access_token: `access-${name}`,
    refresh_token: `rotated-${name}`,
    expires_in: 3600,
    token_type: 'bearer',
    user,
  }
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

beforeAll(() => {
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'test-key')
  vi.stubGlobal('fetch', fakeAuthServer)
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('given two users refresh at the same moment, when both replies arrive, then each user gets their own session', async () => {
  const { routes } = await import('@/routes/index.ts')
  const app = express()
  app.use(express.json())
  routes(app)

  const [alice, bob] = await Promise.all([
    request(app).post('/refresh').send({ refreshToken: 'token-alice' }),
    request(app).post('/refresh').send({ refreshToken: 'token-bob' }),
  ])

  expect([alice.body.data?.user.id, bob.body.data?.user.id]).toEqual(['alice', 'bob'])
})
