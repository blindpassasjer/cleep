// Applies the D1 migrations (server/db/migrations-sqlite) from inside the Worker, the first time an
// isolate handles a request. That way a deploy is only `wrangler deploy` -- the Workers Builds
// token Cloudflare creates for a GitHub-connected Worker can't run `wrangler d1 migrations apply`
// (it has no D1 permission). Progress is kept in the same `d1_migrations` table Wrangler uses, so
// `npm run cf:migrate` and this agree about what has been applied.
import init0000 from '../db/migrations-sqlite/0000_init.sql';

/** Every migration, in order. test/cloudflare/d1Migrations.test.ts checks this against the folder. */
export const MIGRATIONS: { name: string; sql: string }[] = [{ name: '0000_init.sql', sql: init0000 }];
