import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Stands in for dotenv so a test can decide what a `.env` file would have set, and so a real
// `.env` on a developer machine cannot change the result.
const dotenvConfig = vi.hoisted(() => vi.fn())
vi.mock('dotenv', () => ({ default: { config: dotenvConfig } }))

// `config.ts` reads `process.env` and runs validation at module load time (`export const config
// = parseConfig()`), so each test needs a fresh module instance loaded after its env vars are in
// place. The logger is mocked so we can assert on the *content* of what gets reported for a
// failed field, without depending on stdout.

const REQUIRED_PROD_ENV = {
  NODE_ENV: 'production',
  POSTGRES_PASSWORD: 'super-secret',
  SUPABASE_URL: 'https://my-project.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
}

vi.mock('@/helpers/logger.ts', () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
  },
}))

describe('parseConfig', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    process.env = { ...originalEnv }
    delete process.env.DATABASE_URL
    vi.clearAllMocks()
    dotenvConfig.mockReset()
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('reports a malformed SUPABASE_URL as a field-named Zod error, not a thrown TypeError', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { SUPABASE_URL: 'not-a-valid-url' })

    const { logger } = await import('@/helpers/logger.ts')
    vi.resetModules()

    // The bug this guards against: `new URL()` throwing inside a `.refine()` propagates out of
    // `safeParse` entirely, so `parseConfig` would throw a bare `TypeError: Invalid URL` instead
    // of its own "Configuration validation failed" error.
    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')

    expect(logger.error).toHaveBeenCalled()
    const calls = (logger.error as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    // Zod's own .url() message legitimately says "Invalid URL" here — that's fine, it's a
    // field-named issue reported through the normal safeParse error path. What we're guarding
    // against is a *thrown, uncaught* TypeError bypassing that path entirely (see the
    // `rejects.toThrow` assertion above, which would fail with a bare TypeError otherwise).
    expect(calls.some((msg) => msg.includes('supabaseUrl'))).toBe(true)
  })

  it('surfaces the intended message for a MISSING required production var (not a generic type error)', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV)
    delete process.env.POSTGRES_PASSWORD
    delete process.env.DATABASE_URL

    const { logger } = await import('@/helpers/logger.ts')
    vi.resetModules()

    await import('./config.ts').catch(() => undefined)

    const calls = (logger.error as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(
      calls.some((msg) =>
        msg.includes('POSTGRES_PASSWORD is required in production, unless DATABASE_URL is set')
      )
    ).toBe(true)
  })

  // A managed database often gives one connection string and no separate password.
  it('given production with DATABASE_URL and no POSTGRES_PASSWORD, when the config loads, then it starts with the URL', async () => {
    const url = 'postgresql://app:secret@db.example.com:5432/app?sslmode=verify-full'
    Object.assign(process.env, REQUIRED_PROD_ENV, { DATABASE_URL: url })
    delete process.env.POSTGRES_PASSWORD
    vi.resetModules()

    expect((await import('./config.ts')).config.databaseUrl).toBe(url)
  })

  it('surfaces the intended message for an EMPTY required production var', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { POSTGRES_PASSWORD: '' })

    const { logger } = await import('@/helpers/logger.ts')
    vi.resetModules()

    await import('./config.ts').catch(() => undefined)

    const calls = (logger.error as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(calls.some((msg) => msg.includes('POSTGRES_PASSWORD is required in production'))).toBe(
      true
    )
  })

  // Without sslmode, pg connects in plain text.
  it('given production and a DATABASE_URL without sslmode, when the config loads, then startup fails and the log does not show the URL', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, {
      DATABASE_URL: 'postgresql://app:url-secret@db.example.com:5432/app',
    })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
    const errors = await loggedErrors()
    expect(errors.some((msg) => msg.includes('DATABASE_URL must set sslmode'))).toBe(true)
    expect(errors.join('\n')).not.toContain('url-secret')
  })

  it('given production and a DATABASE_URL with sslmode=disable, when the config loads, then it starts', async () => {
    const url = 'postgresql://app:secret@db.internal:5432/app?sslmode=disable'
    Object.assign(process.env, REQUIRED_PROD_ENV, { DATABASE_URL: url })
    vi.resetModules()

    expect((await import('./config.ts')).config.databaseUrl).toBe(url)
  })

  it('given production and a DATABASE_URL without sslmode, when drizzle-kit loads its config, then it refuses to migrate', async () => {
    Object.assign(process.env, {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://app:secret@db.example.com:5432/app',
    })
    vi.resetModules()

    await expect(import('../drizzle.config.ts')).rejects.toThrow('DATABASE_URL must set sslmode')
  })

  it('allows a non-supabase.co host in production when ALLOW_CUSTOM_SUPABASE_HOST=true', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, {
      SUPABASE_URL: 'https://supabase.example.com',
      ALLOW_CUSTOM_SUPABASE_HOST: 'true',
    })

    vi.resetModules()
    const { config } = await import('./config.ts')
    expect(config.supabaseUrl).toBe('https://supabase.example.com')
  })

  it('rejects a non-supabase.co host in production without the escape hatch', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, {
      SUPABASE_URL: 'https://supabase.example.com',
    })
    delete process.env.ALLOW_CUSTOM_SUPABASE_HOST

    const { logger } = await import('@/helpers/logger.ts')
    vi.resetModules()

    await import('./config.ts').catch(() => undefined)

    const calls = (logger.error as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
    expect(calls.some((msg) => msg.includes('supabaseUrl'))).toBe(true)
  })

  const loggedErrors = async () => {
    const { logger } = await import('@/helpers/logger.ts')
    return (logger.error as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))
  }

  it('fails startup when LOG_SQL is on in production, because query parameters hold personal data', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { LOG_SQL: 'true' })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
    expect((await loggedErrors()).some((msg) => msg.includes('logSql'))).toBe(true)
  })

  it('fails startup when .env sets NODE_ENV=production and LOG_SQL=true after the stage was read', async () => {
    delete process.env.NODE_ENV
    delete process.env.LOG_SQL
    Object.assign(process.env, { SUPABASE_PUBLISHABLE_KEY: 'key' })
    dotenvConfig.mockImplementation(() => {
      process.env.NODE_ENV = 'production'
      process.env.LOG_SQL = 'true'
    })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
    expect((await loggedErrors()).some((msg) => msg.includes('logSql'))).toBe(true)
  })

  // An unset NODE_ENV used to mean development: Swagger on, debug logs, LOG_SQL allowed.
  it('given NODE_ENV is not set in the shell or in .env, when the config loads, then startup fails', async () => {
    delete process.env.NODE_ENV
    Object.assign(process.env, { SUPABASE_PUBLISHABLE_KEY: 'key' })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('NODE_ENV must be one of')
  })

  it('given .env sets NODE_ENV=production and no POSTGRES_PASSWORD, when the config loads, then the production rule fails startup', async () => {
    delete process.env.NODE_ENV
    delete process.env.POSTGRES_PASSWORD
    Object.assign(process.env, {
      SUPABASE_URL: 'https://my-project.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'key',
    })
    dotenvConfig.mockImplementation(() => {
      process.env.NODE_ENV = 'production'
    })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
    expect(
      (await loggedErrors()).some((msg) => msg.includes('POSTGRES_PASSWORD is required'))
    ).toBe(true)
  })

  it('given production and no LOG_LEVEL, when the config loads, then the log level is info', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV)
    delete process.env.LOG_LEVEL
    vi.resetModules()

    await import('./config.ts')
    const { logger } = await import('@/helpers/logger.ts')

    expect(logger.level).toBe('info')
  })

  it('given .env sets LOG_LEVEL, when the config loads, then the logger uses that level', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV)
    delete process.env.LOG_LEVEL
    dotenvConfig.mockImplementation(() => {
      process.env.LOG_LEVEL = 'warn'
    })
    vi.resetModules()

    await import('./config.ts')
    const { logger } = await import('@/helpers/logger.ts')

    expect(logger.level).toBe('warn')
  })

  it('given no TRUST_PROXY, when the config loads, then no proxy is trusted', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV)
    delete process.env.TRUST_PROXY
    vi.resetModules()

    expect((await import('./config.ts')).config.trustProxy).toBe(0)
  })

  // `true` would trust any X-Forwarded-For a client sends, so only a hop count is accepted.
  it('given TRUST_PROXY=true, when the config loads, then startup fails', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { TRUST_PROXY: 'true' })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
    expect((await loggedErrors()).some((msg) => msg.includes('trustProxy'))).toBe(true)
  })

  it('given TRUST_PROXY=10, when the config loads, then 10 proxies are trusted', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { TRUST_PROXY: '10' })
    vi.resetModules()

    expect((await import('./config.ts')).config.trustProxy).toBe(10)
  })

  it('given TRUST_PROXY=11, when the config loads, then startup fails', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { TRUST_PROXY: '11' })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
    expect((await loggedErrors()).some((msg) => msg.includes('at most 10'))).toBe(true)
  })

  it.each([
    { label: 'empty, as `LOG_SQL=` leaves it', value: '', expected: false },
    { label: 'true', value: 'true', expected: true },
  ])('outside production, LOG_SQL $label gives logSql=$expected', async ({ value, expected }) => {
    Object.assign(process.env, { NODE_ENV: 'development', SUPABASE_PUBLISHABLE_KEY: 'key' })
    process.env.LOG_SQL = value
    vi.resetModules()

    expect((await import('./config.ts')).config.logSql).toBe(expected)
  })

  it.each(['development', 'test'])(
    'given NODE_ENV=%s and no CORS_ORIGINS, when the config loads, then the local origins are allowed',
    async (stage) => {
      Object.assign(process.env, { NODE_ENV: stage, SUPABASE_PUBLISHABLE_KEY: 'key' })
      delete process.env.CORS_ORIGINS
      vi.resetModules()

      expect((await import('./config.ts')).config.corsOrigins).toEqual([
        'http://localhost:3000',
        'http://localhost:4000',
      ])
    }
  )

  it('given production and no CORS_ORIGINS, when the config loads, then no browser origin is allowed', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV)
    delete process.env.CORS_ORIGINS
    vi.resetModules()

    expect((await import('./config.ts')).config.corsOrigins).toEqual([])
  })

  it('given a CORS_ORIGINS list with spaces and a trailing comma, when the config loads, then it holds each origin', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, {
      CORS_ORIGINS: 'https://app.example.com, http://localhost:5173,',
    })
    vi.resetModules()

    expect((await import('./config.ts')).config.corsOrigins).toEqual([
      'https://app.example.com',
      'http://localhost:5173',
    ])
  })

  it.each([
    'app.example.com',
    'https://app.example.com/',
    'https://app.example.com/path',
    'https://app.example.com:443',
    'ftp://app.example.com',
    '*',
    'https://*.example.com',
    'http://*:3000',
    'https://App.example.com',
  ])(
    'given CORS_ORIGINS has the entry %s, when the config loads, then startup fails naming it',
    async (entry) => {
      Object.assign(process.env, REQUIRED_PROD_ENV, {
        CORS_ORIGINS: `https://ok.example.com,${entry}`,
      })
      vi.resetModules()

      await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
      expect(
        (await loggedErrors()).some((msg) => msg.includes(`CORS_ORIGINS entry "${entry}"`))
      ).toBe(true)
    }
  )

  it('given no rate limit settings, when the config loads, then the limit is 100 in 15 minutes', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV)
    delete process.env.RATE_LIMIT_MAX
    delete process.env.RATE_LIMIT_WINDOW_MINUTES
    vi.resetModules()

    const { config } = await import('./config.ts')

    expect([config.rateLimitMax, config.rateLimitWindowMinutes]).toEqual([100, 15])
  })

  it.each([
    ['RATE_LIMIT_MAX', '0'],
    ['RATE_LIMIT_MAX', '100001'],
    ['RATE_LIMIT_MAX', '1.5'],
    ['RATE_LIMIT_MAX', 'lots'],
    ['RATE_LIMIT_WINDOW_MINUTES', '0'],
    ['RATE_LIMIT_WINDOW_MINUTES', '1441'],
  ])('given %s=%s, when the config loads, then startup fails', async (name, value) => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { [name]: value })
    vi.resetModules()

    await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
  })

  it('given no SENTRY_SAMPLE_RATE, when the config loads, then Sentry samples 10% of requests', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV)
    delete process.env.SENTRY_SAMPLE_RATE
    vi.resetModules()

    expect((await import('./config.ts')).config.sentrySampleRate).toBe(0.1)
  })

  it.each(['1.5', '-0.1', 'lots'])(
    'given SENTRY_SAMPLE_RATE=%s, when the config loads, then startup fails naming the field',
    async (value) => {
      Object.assign(process.env, REQUIRED_PROD_ENV, { SENTRY_SAMPLE_RATE: value })
      vi.resetModules()

      await expect(import('./config.ts')).rejects.toThrow('Configuration validation failed')
      expect((await loggedErrors()).some((msg) => msg.includes('sentrySampleRate'))).toBe(true)
    }
  )

  it.each([
    ['development', 'FEATURE_FLAG_SENTRY_DEVELOPMENT'],
    ['production', 'FEATURE_FLAG_SENTRY_PRODUCTION'],
  ])('given %s with %s=true, when the config loads, then Sentry is on', async (stage, flag) => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { NODE_ENV: stage, [flag]: 'true' })
    vi.resetModules()

    expect((await import('./config.ts')).config.sentryEnabled).toBe(true)
  })

  it.each([undefined, '', 'false', 'TRUE', '1'])(
    'given the Sentry flag is %s, when the config loads, then Sentry is off',
    async (value) => {
      Object.assign(process.env, REQUIRED_PROD_ENV)
      delete process.env.FEATURE_FLAG_SENTRY_PRODUCTION
      if (value !== undefined) process.env.FEATURE_FLAG_SENTRY_PRODUCTION = value
      vi.resetModules()

      expect((await import('./config.ts')).config.sentryEnabled).toBe(false)
    }
  )

  it('given only the development Sentry flag, when the config loads in production, then Sentry is off', async () => {
    Object.assign(process.env, REQUIRED_PROD_ENV, { FEATURE_FLAG_SENTRY_DEVELOPMENT: 'true' })
    delete process.env.FEATURE_FLAG_SENTRY_PRODUCTION
    vi.resetModules()

    expect((await import('./config.ts')).config.sentryEnabled).toBe(false)
  })

  it('given SENTRY_DSN, when the config loads, then Sentry gets that DSN', async () => {
    const dsn = 'https://key@o0.ingest.sentry.io/1'
    Object.assign(process.env, REQUIRED_PROD_ENV, { SENTRY_DSN: dsn })
    vi.resetModules()

    expect((await import('./config.ts')).config.sentryDsn).toBe(dsn)
  })
})
