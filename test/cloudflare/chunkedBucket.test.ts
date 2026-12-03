import { describe, expect, it } from 'vitest';
import { createChunkedBucket, type ChunkStore } from '../../server/cloudflare/chunkedBucket.js';

function memoryStore(): ChunkStore & { chunks: Map<string, Uint8Array>; files: Map<string, number> } {
  const chunks = new Map<string, Uint8Array>();
  const files = new Map<string, number>();
  return {
    chunks,
    files,
    async putChunk(key, index, data) {
      if (index === 0) for (const k of [...chunks.keys()]) if (k.startsWith(`${key}#`)) chunks.delete(k);
      chunks.set(`${key}#${index}`, data.slice());
    },
    async commit(key, size) {
      files.set(key, size);
    },
    async getChunk(key, index) {
      return chunks.get(`${key}#${index}`) ?? null;
    },
    async size(key) {
      return files.get(key) ?? null;
    },
    async delete(keys) {
      for (const key of keys) {
        files.delete(key);
        for (const k of [...chunks.keys()]) if (k.startsWith(`${key}#`)) chunks.delete(k);
      }
    },
  };
}

function streamOf(parts: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });
}

async function text(body: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(body).text();
}

const bytes = (s: string) => new TextEncoder().encode(s);

describe('chunked attachment storage (Cloudflare without R2)', () => {
  it('splits a stream into fixed chunks and reads back whole files and ranges', async () => {
    const store = memoryStore();
    const bucket = createChunkedBucket(() => store, 4);
    await bucket.put('u1/n/f', streamOf([bytes('0123456'), bytes('89'), bytes('abcdefghij')]));
    expect(store.files.get('u1/n/f')).toBe(19);
    expect([...store.chunks.keys()]).toHaveLength(5);

    const whole = await bucket.get('u1/n/f');
    expect(whole?.size).toBe(19);
    expect(await text(whole!.body)).toBe('012345689abcdefghij');

    const mid = await bucket.get('u1/n/f', { range: { offset: 3, length: 9 } });
    expect(await text(mid!.body)).toBe('345689abc');
    const tail = await bucket.get('u1/n/f', { range: { offset: 15 } });
    expect(await text(tail!.body)).toBe('ghij');
  });

  it('replaces a file on re-save and deletes all its chunks', async () => {
    const store = memoryStore();
    const bucket = createChunkedBucket(() => store, 4);
    await bucket.put('k', bytes('aaaaaaaaaa'));
    await bucket.put('k', bytes('bb'));
    expect(await text((await bucket.get('k'))!.body)).toBe('bb');
    expect(store.chunks.size).toBe(1);
    await bucket.delete(['k']);
    expect(await bucket.get('k')).toBeNull();
    expect(store.chunks.size).toBe(0);
  });

  it('leaves nothing behind when the upload stream fails', async () => {
    const store = memoryStore();
    const bucket = createChunkedBucket(() => store, 4);
    const failing = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes('12345678'));
        c.error(new Error('client went away'));
      },
    });
    await expect(bucket.put('k', failing)).rejects.toThrow('client went away');
    expect(await bucket.get('k')).toBeNull();
    expect(store.chunks.size).toBe(0);
  });

  it('routes each key to the store its first path segment names', async () => {
    const stores = new Map<string, ReturnType<typeof memoryStore>>();
    const bucket = createChunkedBucket((key) => {
      const owner = key.split('/')[0];
      if (!stores.has(owner)) stores.set(owner, memoryStore());
      return stores.get(owner)!;
    });
    await bucket.put('alice/n/1', bytes('a'));
    await bucket.put('bob/n/2', bytes('b'));
    expect(stores.get('alice')!.files.has('alice/n/1')).toBe(true);
    expect(stores.get('bob')!.files.has('alice/n/1')).toBe(false);
  });
});
