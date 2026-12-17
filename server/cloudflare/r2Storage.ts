import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { StorageAdapter } from '../storage/StorageAdapter.js';

// Just the parts of the R2 binding this adapter uses, so the server's TypeScript config doesn't need
// the full Workers type library (which clashes with @types/node).
export interface R2ObjectBodyLike {
  size: number;
  range?: { offset?: number; length?: number; suffix?: number };
  body: ReadableStream<Uint8Array>;
}
export interface R2BucketLike {
  put(key: string, value: Uint8Array | ArrayBuffer | ReadableStream | string, options?: unknown): Promise<unknown>;
  get(key: string, options?: { range?: { offset: number; length?: number } }): Promise<R2ObjectBodyLike | null>;
  delete(keys: string | string[]): Promise<void>;
}

/** R2's delete takes at most 1,000 keys per call. */
const R2_DELETE_BATCH = 1000;

/**
 * Attachment storage in an R2 bucket. Uploads normally skip this adapter's `save` entirely (the
 * Worker streams the request body straight into R2, see server/cloudflare/attachmentHandlers.ts);
 * `save` with a Node stream only happens for re-encrypting a note's files on lock/unlock, which
 * already holds the bytes in memory.
 */
export function createR2StorageAdapter(bucket: R2BucketLike): StorageAdapter {
  return {
    async save(key, data) {
      if (data instanceof Uint8Array) {
        await bucket.put(key, data);
        return;
      }
      // R2 needs to know a stream's length up front; a Node stream doesn't say, so collect it.
      const chunks: Uint8Array[] = [];
      for await (const chunk of data) chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
      await bucket.put(key, Buffer.concat(chunks));
    },

    async read(key, range) {
      const object = await bucket.get(
        key,
        range ? { range: { offset: range.start, ...(range.end !== undefined ? { length: range.end - range.start + 1 } : {}) } } : undefined,
      );
      if (!object) return null;
      const stream = Readable.fromWeb(object.body as unknown as WebReadableStream<Uint8Array>);
      if (!range) return { stream, sizeBytes: object.size };
      const end = range.end !== undefined ? Math.min(range.end, object.size - 1) : object.size - 1;
      return { stream, sizeBytes: object.size, range: { start: range.start, end } };
    },

    async delete(key) {
      await bucket.delete(key);
    },

    async deleteMany(keys) {
      for (let i = 0; i < keys.length; i += R2_DELETE_BATCH) {
        await bucket.delete(keys.slice(i, i + R2_DELETE_BATCH));
      }
    },
  };
}
