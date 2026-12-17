import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { StorageAdapter } from './StorageAdapter.js';

/** Resolves a storage key to an absolute path, rejecting any attempt to escape root. */
function resolveKeyPath(root: string, key: string): string {
  const resolved = path.resolve(root, key);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new Error(`Invalid storage key: ${key}`);
  }
  return resolved;
}

/**
 * Filesystem-backed StorageAdapter, rooted at ATTACHMENTS_DIR. Keys are
 * "<userId>/<noteId>/<attachmentId>-<name>" so the bind-mounted host directory reads as plain,
 * browsable folders per user and note rather than an opaque blob store.
 */
export function createLocalStorageAdapter(root = process.env.ATTACHMENTS_DIR): StorageAdapter {
  if (!root) {
    throw new Error('ATTACHMENTS_DIR environment variable is required.');
  }
  const ROOT = root;

  return {
    async save(key, data) {
      const filePath = resolveKeyPath(ROOT, key);
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      if (data instanceof Uint8Array) {
        await fsp.writeFile(filePath, data);
        return;
      }
      // Stream to a temp file first so a dropped upload never leaves a truncated file under the
      // real key (and never clobbers an existing one).
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}.part`;
      try {
        await pipeline(data as Readable, fs.createWriteStream(tmpPath));
        await fsp.rename(tmpPath, filePath);
      } catch (err) {
        await fsp.rm(tmpPath, { force: true });
        throw err;
      }
    },

    async read(key, range) {
      const filePath = resolveKeyPath(ROOT, key);
      let stat: fs.Stats;
      try {
        stat = await fsp.stat(filePath);
      } catch {
        return null;
      }
      if (range) {
        const end = Math.min(range.end ?? stat.size - 1, stat.size - 1);
        return {
          stream: fs.createReadStream(filePath, { start: range.start, end }),
          sizeBytes: stat.size,
          range: { start: range.start, end },
        };
      }
      return { stream: fs.createReadStream(filePath), sizeBytes: stat.size };
    },

    async delete(key) {
      const filePath = resolveKeyPath(ROOT, key);
      try {
        await fsp.unlink(filePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    },

    async deleteMany(keys) {
      for (const key of keys) await this.delete(key);
    },
  };
}

