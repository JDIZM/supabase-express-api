import * as Sentry from '@sentry/node'
import { nodeProfilingIntegration } from '@sentry/profiling-node'
import { config } from '@/config.ts'
import { isSentryEnabled } from '@/features.ts'

if (isSentryEnabled) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    integrations: [nodeProfilingIntegration()],
    tracesSampleRate: config.sentrySampleRate,
    // Decided once per process start, not per request. With the 'trace' lifecycle, profiles
    // follow the traced requests, so tracesSampleRate already sets the share.
    profileSessionSampleRate: 1.0,
    profileLifecycle: 'trace',
    environment: config.env,
  })
}
