import { config } from './config.ts'
import { HttpErrors } from './helpers/Http.ts'
import { logger } from './helpers/index.ts'

export const corsOptions = {
  origin: function (
    origin: string | undefined,
    callback: (a: null | Error, b?: boolean) => void
  ): void {
    // Allows an undefined origin. eg GET requests from the browser or curl requests.
    const isOriginAllowed = origin ? config.corsOrigins.includes(origin) : true
    logger.debug(`cors Origin: ${origin}`)

    if (isOriginAllowed) {
      callback(null, true)
    } else {
      callback(HttpErrors.Forbidden('Origin not allowed'))
    }
  },
}
