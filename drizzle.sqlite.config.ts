import { defineConfig } from 'drizzle-kit';

// Migrations for the Cloudflare (D1) deployment. Generate with `npm run db:generate:sqlite`;
// wrangler applies them (`wrangler d1 migrations apply`), reading server/db/migrations-sqlite.
export default defineConfig({
  schema: './server/db/schema.sqlite.ts',
  out: './server/db/migrations-sqlite',
  dialect: 'sqlite',
});
