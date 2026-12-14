import * as Sentry from '@sentry/node'
import { nodeProfilingIntegration } from '@sentry/profiling-node'
import { config } from '@/config.ts'
import { isSentryEnabled } from '@/features.ts'

if (isSentryEnabled) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    integrations: [nodeProfilingIntegration()],
    tracesSampleRate: config.sentrySampleRate,
    profileSessionSampleRate: config.sentrySampleRate,
    profileLifecycle: 'trace',
    environment: config.env,
  })
}
