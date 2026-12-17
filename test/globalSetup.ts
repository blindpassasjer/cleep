import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { TEST_DATABASE_URL } from './env.js';

const migrationsFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/db/migrations');

export async function setup() {
  if (process.env.TEST_DB === 'd1') return; // each test file builds its own in-memory D1 (test/cloudflare/d1.ts)
  const pool = new Pool({ connectionString: TEST_DATABASE_URL });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}
