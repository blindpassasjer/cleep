import { DurableObject } from 'cloudflare:workers';
import type { ChunkStore } from './chunkedBucket.js';

// A SQLite-backed Durable Object holding attachment bytes as chunks (see chunkedBucket.ts). The
// Worker uses one per user, so each stays far below the 10 GB per-object limit; together they
// share the free plan's 5 GB of Durable Object storage. Called over RPC.

interface SqlStorage {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

export class FileStore extends DurableObject implements ChunkStore {
  private readonly sql: SqlStorage;

  constructor(ctx: { storage: { sql: SqlStorage } }, env: unknown) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS files (key TEXT PRIMARY KEY, size INTEGER NOT NULL, chunks INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks (key TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (key, idx))`);
  }

  async putChunk(key: string, index: number, data: Uint8Array): Promise<void> {
    if (index === 0) {
      // A re-save (locking/unlocking a note rewrites its files) starts from a clean slate.
      this.sql.exec('DELETE FROM chunks WHERE key = ?', key);
      this.sql.exec('DELETE FROM files WHERE key = ?', key);
    }
    this.sql.exec('INSERT OR REPLACE INTO chunks (key, idx, data) VALUES (?, ?, ?)', key, index, data);
  }

  async commit(key: string, size: number, chunkCount: number): Promise<void> {
    if (chunkCount === 0) this.sql.exec('DELETE FROM chunks WHERE key = ?', key);
    this.sql.exec('INSERT OR REPLACE INTO files (key, size, chunks) VALUES (?, ?, ?)', key, size, chunkCount);
  }

  async getChunk(key: string, index: number): Promise<Uint8Array | null> {
    const [row] = this.sql.exec('SELECT data FROM chunks WHERE key = ? AND idx = ?', key, index).toArray();
    return row ? new Uint8Array(row.data as ArrayBuffer) : null;
  }

  async size(key: string): Promise<number | null> {
    const [row] = this.sql.exec('SELECT size FROM files WHERE key = ?', key).toArray();
    return row ? Number(row.size) : null;
  }

  async delete(keys: string[]): Promise<void> {
    for (const key of keys) {
      this.sql.exec('DELETE FROM chunks WHERE key = ?', key);
      this.sql.exec('DELETE FROM files WHERE key = ?', key);
    }
  }
}
