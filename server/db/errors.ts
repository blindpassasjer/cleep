const PG_UNIQUE_VIOLATION = '23505';

/**
 * True for a unique-constraint violation from either database: Postgres reports SQLSTATE 23505,
 * SQLite/D1 a "UNIQUE constraint failed" message. drizzle can surface the driver error directly
 * or wrapped under `.cause`, so the whole chain is checked.
 */
export function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: string }).code === PG_UNIQUE_VIOLATION) return true;
    const message = (e as { message?: unknown }).message;
    if (typeof message === 'string' && message.includes('UNIQUE constraint failed')) return true;
  }
  return false;
}
