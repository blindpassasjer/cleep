import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/d1';
import { setDb, type Db } from '../../server/db/client.js';
import { switchToSqliteTables } from '../../server/db/tables.js';
import { setStorage } from '../../server/storage/index.js';
import { createR2StorageAdapter, type R2BucketLike } from '../../server/cloudflare/r2Storage.js';
import { applyD1Migrations, type D1Like as MigratorD1 } from '../../server/cloudflare/d1Migrator.js';

// TEST_DB=d1: the same supertest suite, but the server talks to a local D1 database and R2 bucket
// (miniflare, through wrangler's getPlatformProxy) with the SQLite schema -- the Cloudflare data
// path, exercised from Node. Each test file gets a fresh in-memory database.

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '../../server/db/migrations-sqlite');

interface D1Like {
  prepare(sql: string): { run(): Promise<unknown> };
}

// Children first, so foreign keys never block a delete.
const TABLES = ['sessions', 'note_labels', 'attachments', 'notes', 'labels', 'link_previews', 'app_settings', 'users'];

export async function installD1(): Promise<{ reset: () => Promise<void>; dispose: () => Promise<void> }> {
  const { getPlatformProxy } = await import('wrangler');
  const proxy = await getPlatformProxy<{ DB: D1Like; ATTACHMENTS: R2BucketLike }>({
    configPath: path.join(here, 'wrangler.test.jsonc'),
    persist: false,
  });
  const { DB, ATTACHMENTS } = proxy.env;

  // The same migrator the Worker runs on its first request.
  const migrations = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: fs.readFileSync(path.join(migrationsDir, name), 'utf8') }));
  await applyD1Migrations(DB as unknown as MigratorD1, migrations);

  setDb(drizzle(DB as never) as unknown as Db);
  switchToSqliteTables();
  setStorage(createR2StorageAdapter(ATTACHMENTS));

  return {
    reset: async () => {
      for (const table of TABLES) await DB.prepare(`DELETE FROM ${table}`).run();
    },
    dispose: () => proxy.dispose(),
  };
}
