import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

// The Worker imports each D1 migration explicitly (server/cloudflare/d1Migrations.ts); a migration
// generated with `npm run db:generate:sqlite` but not added there would never run in production.
describe('D1 migrations the Worker applies', () => {
  it('lists every file in server/db/migrations-sqlite, in order', () => {
    const onDisk = fs
      .readdirSync(new URL('../../server/db/migrations-sqlite', import.meta.url))
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const source = fs.readFileSync(new URL('../../server/cloudflare/d1Migrations.ts', import.meta.url), 'utf8');
    const imported = [...source.matchAll(/from '\.\.\/db\/migrations-sqlite\/([^']+\.sql)'/g)].map((m) => m[1]);
    const listed = [...source.matchAll(/name: '([^']+\.sql)'/g)].map((m) => m[1]);
    expect(imported).toEqual(onDisk);
    expect(listed).toEqual(onDisk);
  });
});
