/**
 * The name of the unique constraint or index that a failed query broke (Postgres code 23505), or
 * undefined for any other error. Drizzle puts the Postgres error in `cause`.
 */
export function violatedUniqueConstraint(err: unknown): string | undefined {
  const cause = (err as { cause?: { code?: string; constraint?: string } } | undefined)?.cause
  return cause?.code === '23505' ? cause.constraint : undefined
}

/** Postgres refused text it cannot store, such as a NUL byte (code 22021): the caller sent it. */
export function isInvalidText(err: unknown): boolean {
  return (err as { cause?: { code?: string } } | undefined)?.cause?.code === '22021'
}
