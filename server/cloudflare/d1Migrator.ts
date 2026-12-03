// Applies D1 migrations from inside the Worker; see d1Migrations.ts for why. Kept free of the .sql
// imports so tests can run it with migrations read from disk.

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all<T>(): Promise<{ results: T[] }>;
}
export interface D1Like {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown>;
}

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

function statements(sql: string): string[] {
  return sql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function appliedNames(db: D1Like): Promise<Set<string>> {
  const { results } = await db.prepare('SELECT name FROM d1_migrations').all<{ name: string }>();
  return new Set(results.map((r) => r.name));
}

/** Applies whatever hasn't been applied yet. Each migration runs as one atomic batch. */
export async function applyD1Migrations(db: D1Like, migrations: { name: string; sql: string }[]): Promise<string[]> {
  await db.batch([db.prepare(CREATE_TABLE)]);
  let applied = await appliedNames(db);
  const ran: string[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    try {
      await db.batch([
        ...statements(migration.sql).map((s) => db.prepare(s)),
        db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(migration.name),
      ]);
      ran.push(migration.name);
    } catch (err) {
      // Another isolate may have applied it at the same moment; that's fine. Anything else isn't.
      applied = await appliedNames(db);
      if (!applied.has(migration.name)) throw err;
    }
  }
  return ran;
}
