import * as Sentry from '@sentry/node'
import { nodeProfilingIntegration } from '@sentry/profiling-node'
import { config } from '@/config.ts'
import { logger } from '@/helpers/index.ts'

logger.info(`FEATURE FLAG - Sentry is enabled: ${config.sentryEnabled}`)

if (config.sentryEnabled) {
  Sentry.init({
    dsn: config.sentryDsn,
    // errorHandler reports 5xx itself. Sentry's own Express capture reads `status`, which HttpError
    // does not set, so it would report every thrown 4xx when the app starts with its import hook.
    integrations: [
      nodeProfilingIntegration(),
      Sentry.expressIntegration({ shouldHandleError: false }),
    ],
    tracesSampleRate: config.sentrySampleRate,
    // Decided once per process start, not per request. With the 'trace' lifecycle the profiler
    // runs only while a traced request is open, so tracesSampleRate controls it.
    profileSessionSampleRate: 1.0,
    profileLifecycle: 'trace',
    environment: config.env,
  })
}
