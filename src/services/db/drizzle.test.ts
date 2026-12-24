import { afterEach, expect, it, vi } from 'vitest'

// The app's pool against the test Postgres. Each test loads the db module fresh after setting the
// environment, because the pool is created when the module loads.

const host = process.env.POSTGRES_HOST || 'localhost'
const port = process.env.POSTGRES_PORT || '5432'
const user = process.env.POSTGRES_USER || 'postgres'
const password = process.env.POSTGRES_PASSWORD || 'postgres'

async function loadDb(env: Record<string, string>) {
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'test-key')
  vi.stubEnv('POSTGRES_HOST', host)
  vi.stubEnv('POSTGRES_PORT', port)
  vi.stubEnv('POSTGRES_USER', user)
  vi.stubEnv('POSTGRES_PASSWORD', password)
  vi.stubEnv('DATABASE_URL', '')
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  vi.resetModules()
  return (await import('@/services/db/drizzle.ts')).db
}

// The module exits the process when its startup query fails, which can happen after a test ends.
// The tests read the failure instead.
vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)

let end: (() => Promise<void>) | undefined

afterEach(async () => {
  await end?.()
  end = undefined
  vi.unstubAllEnvs()
})

it('given DATABASE_URL and POSTGRES_DB name different databases, when the app queries, then it uses the DATABASE_URL database', async () => {
  const db = await loadDb({
    DATABASE_URL: `postgresql://${user}:${password}@${host}:${port}/postgres`,
    POSTGRES_DB: 'template1',
  })
  end = () => db.$client.end()

  const { rows } = await db.$client.query('select current_database() as name')

  expect(rows[0].name).toBe('postgres')
  expect(db.$client.options.connectionTimeoutMillis).toBe(10_000)
})

// ssl: true is TLS with the certificate checked. The test Postgres has no TLS, so the connection is
// refused.
it('given production and the POSTGRES_* settings, when the app connects, then it requires TLS with certificate checks', async () => {
  const db = await loadDb({
    NODE_ENV: 'production',
    SUPABASE_URL: 'https://test-project.supabase.co',
    POSTGRES_DB: 'postgres',
  })
  end = () => db.$client.end()

  expect(db.$client.options.ssl).toBe(true)
  expect(db.$client.options.connectionTimeoutMillis).toBe(10_000)
  await expect(db.$client.query('select 1')).rejects.toThrow(/does not support SSL/)
})
