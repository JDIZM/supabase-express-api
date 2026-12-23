import dotenv from 'dotenv'
import { z } from 'zod'
import { logger } from '@/helpers/logger.ts'

const SUPABASE_URL_PLACEHOLDERS = new Set([
  'https://example.supabase.co',
  'https://your-project.supabase.co',
  'https://project.supabase.co',
  'https://xxxx.supabase.co',
])

export const stages = ['development', 'production', 'test'] as const

export type Stage = (typeof stages)[number]

export const getStage = (env: string): Stage => {
  if (!stages.includes(env as Stage)) {
    throw new Error(`NODE_ENV must be one of ${stages.join(', ')}, got: "${env}"`)
  }
  return env as Stage
}

// Load .env before reading any variable, so NODE_ENV set only in .env still turns on the
// production rules. dotenv never overrides a variable that is already set. `quiet` keeps its
// banner out of the JSON log stream, which it now reaches in production too.
dotenv.config({ quiet: true })

// No default: an unset NODE_ENV would otherwise mean development, with Swagger on.
export const STAGE = getStage(process.env.NODE_ENV ?? '')

// Missing env vars arrive as `undefined`, which fails z.string()'s base type check before
// .min(1, message) ever runs, so the custom "required" message never surfaces. Preprocessing
// undefined/null to "" lets the empty-string case (and therefore the message) be reached for
// both an absent var and an explicitly empty one.
const requiredProdString = (message: string) =>
  z.preprocess((val) => val ?? '', z.string().min(1, message))

const prodSafeString = (message: string) =>
  STAGE === 'production'
    ? requiredProdString(message)
    : z.string().min(1, message).optional().default('placeholder')

// Browsers send an origin in one exact form, and CORS compares strings, so only that form is
// accepted: no path, no trailing slash, lower-case host, no default port.
const isOrigin = (value: string) =>
  /^https?:/.test(value) &&
  !value.includes('*') &&
  URL.canParse(value) &&
  new URL(value).origin === value

const boundedInt = (name: string, max: number) =>
  z.coerce
    .number()
    .int(`${name} must be a whole number`)
    .min(1, `${name} must be at least 1`)
    .max(max, `${name} must be at most ${max}`)

const configSchema = z.object({
  env: z.enum(stages),
  port: z.coerce.number().int().positive().default(4000),
  appUrl: z.string().min(1),
  // When set, the pool uses it and ignores POSTGRES_*. In production it must say how to use TLS,
  // as drizzle.config.ts requires too: without sslmode, pg connects in plain text.
  databaseUrl: z
    .string()
    .optional()
    .refine((url) => !url || STAGE !== 'production' || /[?&]sslmode=/.test(url), {
      message:
        'DATABASE_URL must set sslmode in production, eg. ?sslmode=verify-full (sslmode=disable turns TLS off)',
    }),
  db_host: z.string().min(1).default('localhost'),
  db_port: z.coerce.number().int().positive().default(5432),
  db_user: z.string().min(1).default('postgres'),
  // Passwords and URLs must be supplied in production; dev/test get safe defaults.
  db_password: process.env.DATABASE_URL
    ? z.string().optional()
    : prodSafeString('POSTGRES_PASSWORD is required in production, unless DATABASE_URL is set'),
  db_name: z.string().min(1).default('postgres'),
  // Self-hosted Supabase / a CNAME'd project URL won't match *.supabase.(co|in) — opt out of the
  // host allowlist explicitly via ALLOW_CUSTOM_SUPABASE_HOST=true rather than being locked out.
  supabaseUrl: z
    .string()
    .url()
    .superRefine((url, ctx) => {
      if (STAGE !== 'production') return

      if (SUPABASE_URL_PLACEHOLDERS.has(url)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'SUPABASE_URL must be set to a real project URL in production (placeholder detected)',
        })
        return
      }

      if (process.env.ALLOW_CUSTOM_SUPABASE_HOST === 'true') return

      // Malformed URLs already fail the .url() check above, but that check runs independently
      // of this refinement in Zod 4 — guard `new URL()` so a bad value can't throw out of
      // safeParse with a bare, field-less TypeError.
      let hostname: string
      try {
        hostname = new URL(url).hostname
      } catch {
        // .url() already reported this; don't double-report.
        return
      }

      if (!/\.supabase\.(co|in)$/.test(hostname)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'SUPABASE_URL must point to a *.supabase.co or *.supabase.in host in production ' +
            "(set ALLOW_CUSTOM_SUPABASE_HOST=true for self-hosted/CNAME'd Supabase projects)",
        })
      }
    }),
  supabasePublishableKey: requiredProdString(
    'SUPABASE_PUBLISHABLE_KEY is required. Get it from `supabase status` or your Supabase dashboard.'
  ),
  supabaseSecretKey: z.string().optional(),
  // Query parameters hold personal data, so SQL logging is development-only.
  logSql: z
    .stringbool()
    .default(false)
    .refine((on) => !on || STAGE !== 'production', {
      message:
        'LOG_SQL is only allowed when NODE_ENV is development or test: query parameters contain personal data',
    }),
  logLevel: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default(STAGE === 'production' ? 'info' : 'debug'),
  // Proxy hops in front of the app (eg. 1 behind one load balancer). Without it the rate limiter
  // sees every client as the proxy's address. A hop count, not `true`: `true` trusts any
  // X-Forwarded-For a client sends, so a client could pick its own rate-limit key.
  trustProxy: z
    .string()
    .regex(/^\d+$/, 'TRUST_PROXY must be a number of proxies, for example 1')
    .transform(Number)
    .refine((hops) => hops <= 10, 'TRUST_PROXY must be at most 10 proxies')
    .default(0),
  // Sentry starts only when FEATURE_FLAG_SENTRY_<NODE_ENV> is exactly "true".
  sentryEnabled: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
  sentryDsn: z.string().optional(),
  // Share of requests that Sentry traces (and so profiles). 1 costs money at any real load.
  sentrySampleRate: z.coerce
    .number()
    .min(0, 'SENTRY_SAMPLE_RATE must be between 0 and 1')
    .max(1, 'SENTRY_SAMPLE_RATE must be between 0 and 1')
    .default(0.1),
  // Browser origins that may call the API. Production allows none unless this is set.
  corsOrigins: z
    .string()
    .default(STAGE === 'production' ? '' : 'http://localhost:3000,http://localhost:4000')
    .transform((list) =>
      list
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
    )
    .superRefine((entries, ctx) => {
      for (const entry of entries.filter((value) => !isOrigin(value))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `CORS_ORIGINS entry "${entry}" is not an origin, for example https://app.example.com (lower case, no wildcard, path, trailing slash or default port)`,
        })
      }
    }),
  // The standard rate limit. The auth and admin limits are fixed in rateLimiter.ts.
  rateLimitMax: boundedInt('RATE_LIMIT_MAX', 100_000).default(100),
  rateLimitWindowMinutes: boundedInt('RATE_LIMIT_WINDOW_MINUTES', 1440).default(15),
})

export const parseConfig = () => {
  const rawConfig = {
    env: STAGE,
    port: process.env.PORT,
    appUrl: process.env.APP_URL || `http://localhost:${process.env.PORT || 4000}`,
    databaseUrl: process.env.DATABASE_URL || undefined,
    db_host: process.env.POSTGRES_HOST,
    db_port: process.env.POSTGRES_PORT,
    db_user: process.env.POSTGRES_USER,
    db_password: process.env.POSTGRES_PASSWORD,
    db_name: process.env.POSTGRES_DB,
    supabaseUrl: process.env.SUPABASE_URL || 'https://example.supabase.co',
    supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
    supabaseSecretKey: process.env.SUPABASE_SECRET_KEY,
    logSql: process.env.LOG_SQL || undefined,
    logLevel: process.env.LOG_LEVEL || undefined,
    trustProxy: process.env.TRUST_PROXY || undefined,
    sentryEnabled: process.env[`FEATURE_FLAG_SENTRY_${STAGE.toUpperCase()}`],
    sentryDsn: process.env.SENTRY_DSN,
    sentrySampleRate: process.env.SENTRY_SAMPLE_RATE || undefined,
    corsOrigins: process.env.CORS_ORIGINS || undefined,
    rateLimitMax: process.env.RATE_LIMIT_MAX || undefined,
    rateLimitWindowMinutes: process.env.RATE_LIMIT_WINDOW_MINUTES || undefined,
  }

  const result = configSchema.safeParse(rawConfig)

  if (!result.success) {
    result.error.issues.forEach((issue) => {
      logger.error(`config: ${issue.path.join('.') || '<root>'}: ${issue.message}`)
    })
    throw new Error('Configuration validation failed. Check environment variables.')
  }

  logger.info(`running in env: ${STAGE}`)
  return result.data
}

export const config = parseConfig()
// The logger is created before .env loads, so its level is set here.
logger.level = config.logLevel
export type Config = typeof config
