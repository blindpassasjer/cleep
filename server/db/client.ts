import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;

let instance: Db | null = null;

function createNodeDb(): Db {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is required.');
  }
  return drizzle(new Pool({ connectionString }), { schema });
}

/**
 * Swaps in a different database (the Cloudflare Worker entry installs its D1 client here before
 * handling any request). Node never calls this -- it gets a Postgres pool on first use.
 */
export function setDb(next: Db): void {
  instance = next;
}

/**
 * The app's database handle. A proxy so importing this module has no side effects: the Postgres
 * pool is only created on first use, and only if nothing called setDb() first -- which keeps the
 * `pg` connection setup (and its DATABASE_URL requirement) out of the Worker's startup path.
 */
export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    if (!instance) instance = createNodeDb();
    const value = Reflect.get(instance, prop, instance);
    return typeof value === 'function' ? value.bind(instance) : value;
  },
});
