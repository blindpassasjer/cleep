import type { R2BucketLike, R2ObjectBodyLike } from './r2Storage.js';

// Attachment storage without R2 (which needs a card on the account): files are cut into chunks
// and kept as rows in a SQLite-backed Durable Object (server/cloudflare/fileStore.ts). This file
// presents that store through the same small bucket interface the R2 code uses, so the storage
// adapter and the native upload/download handlers work unchanged on either backend.

/** Stays well under the 2 MB row limit of Durable Object SQLite. */
export const CHUNK_SIZE = 1024 * 1024;

/** What the chunk store (the Durable Object, or a fake in tests) answers. */
export interface ChunkStore {
  putChunk(key: string, index: number, data: Uint8Array): Promise<void>;
  /** Marks a file complete once every chunk is in; until then it doesn't exist for readers. */
  commit(key: string, size: number, chunkCount: number): Promise<void>;
  getChunk(key: string, index: number): Promise<Uint8Array | null>;
  size(key: string): Promise<number | null>;
  delete(keys: string[]): Promise<void>;
}

/** Picks the store that owns a key (one Durable Object per user: keys start with the user id). */
export type ChunkStoreFor = (key: string) => ChunkStore;

async function* rechunk(stream: ReadableStream<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
  let buffer = new Uint8Array(size);
  let filled = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    let offset = 0;
    while (offset < value.length) {
      const take = Math.min(size - filled, value.length - offset);
      buffer.set(value.subarray(offset, offset + take), filled);
      filled += take;
      offset += take;
      if (filled === size) {
        yield buffer;
        buffer = new Uint8Array(size);
        filled = 0;
      }
    }
  }
  if (filled > 0) yield buffer.subarray(0, filled);
}

function toStream(value: Uint8Array | ArrayBuffer | ReadableStream | string): ReadableStream<Uint8Array> {
  if (value instanceof ReadableStream) return value as ReadableStream<Uint8Array>;
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value instanceof Uint8Array ? value : new Uint8Array(value);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export function createChunkedBucket(storeFor: ChunkStoreFor, chunkSize = CHUNK_SIZE): R2BucketLike {
  return {
    async put(key, value) {
      const store = storeFor(key);
      let index = 0;
      let size = 0;
      try {
        for await (const piece of rechunk(toStream(value), chunkSize)) {
          await store.putChunk(key, index++, piece);
          size += piece.length;
        }
      } catch (err) {
        await store.delete([key]).catch(() => {});
        throw err;
      }
      await store.commit(key, size, index);
      return { key, size };
    },

    async get(key, options) {
      const store = storeFor(key);
      const total = await store.size(key);
      if (total === null) return null;
      const start = options?.range?.offset ?? 0;
      const end = Math.min(total, options?.range?.length !== undefined ? start + options.range.length : total); // exclusive
      let position = start;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (position >= end) {
            controller.close();
            return;
          }
          const index = Math.floor(position / chunkSize);
          const chunk = await store.getChunk(key, index);
          if (!chunk) {
            controller.error(new Error(`Missing chunk ${index} of ${key}`));
            return;
          }
          const from = position - index * chunkSize;
          const to = Math.min(chunk.length, end - index * chunkSize);
          controller.enqueue(chunk.subarray(from, to));
          position = index * chunkSize + to;
        },
      });
      const object: R2ObjectBodyLike = { size: total, body };
      return object;
    },

    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const byStore = new Map<ChunkStore, string[]>();
      for (const key of list) {
        const store = storeFor(key);
        byStore.set(store, [...(byStore.get(store) ?? []), key]);
      }
      for (const [store, storeKeys] of byStore) await store.delete(storeKeys);
    },
  };
}
