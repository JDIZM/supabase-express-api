import { z } from 'zod'

/** The `page` and `limit` query values of a list route. `limit` is 1 to 100. */
export const pageQuery = (defaultLimit: number) =>
  z.object({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().positive().max(100).default(defaultLimit),
  })
