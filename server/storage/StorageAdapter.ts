import type { Readable } from 'node:stream';

/** An inclusive byte range, as in an HTTP `Range: bytes=start-end` header. */
export interface ByteRange {
  start: number;
  end: number;
}

export interface StoredFile {
  stream: Readable;
  /** Total size of the stored object, regardless of any range requested. */
  sizeBytes: number;
  /** The bytes `stream` actually carries, when a range was requested. */
  range?: ByteRange;
}

/**
 * Where attachment bytes live. Node uses the local filesystem (ATTACHMENTS_DIR); the Cloudflare
 * Worker uses an R2 bucket. Both stream, so a 100MB video never has to sit in memory.
 */
export interface StorageAdapter {
  save(key: string, data: Uint8Array | Readable): Promise<void>;
  read(key: string, range?: { start: number; end?: number }): Promise<StoredFile | null>;
  delete(key: string): Promise<void>;
  /** Deletes several keys; missing keys are ignored. */
  deleteMany(keys: string[]): Promise<void>;
}
