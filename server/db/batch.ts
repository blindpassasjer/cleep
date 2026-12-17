import { db } from './client.js';

/**
 * Runs several prepared drizzle queries. On D1 they go out as one `batch()` call -- one round trip,
 * applied atomically, and counted as a single query against the Workers free plan's 50 queries per
 * request. Postgres (node-postgres has no batch API) runs them one after another.
 */
export async function runBatch(queries: PromiseLike<unknown>[]): Promise<void> {
  if (queries.length === 0) return;
  const batch = (db as unknown as { batch?: (queries: PromiseLike<unknown>[]) => Promise<unknown> }).batch;
  if (typeof batch === 'function') {
    await batch(queries);
    return;
  }
  for (const query of queries) await query;
}
