import * as Sentry from '@sentry/node'
import { nodeProfilingIntegration } from '@sentry/profiling-node'
import { config } from '@/config.ts'
import { isSentryEnabled } from '@/features.ts'

if (isSentryEnabled) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    integrations: [nodeProfilingIntegration()],
    tracesSampleRate: config.sentrySampleRate,
    // Decided once per process start, not per request. With the 'trace' lifecycle the profiler
    // runs only while a traced request is open, so tracesSampleRate controls it.
    profileSessionSampleRate: 1.0,
    profileLifecycle: 'trace',
    environment: config.env,
  })
}
