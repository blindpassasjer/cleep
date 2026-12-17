import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { attachments } from '../db/tables.js';
import { storage } from '../storage/index.js';

export const ATTACHMENT_MAX_SIZE_BYTES = 100 * 1024 * 1024; // covers a short video/audio recording

/** The upload cap: 100MB, or less where ATTACHMENT_MAX_MB says so (Cloudflare without R2 uses 25). */
export function attachmentMaxSizeBytes(): number {
  const mb = Number(process.env.ATTACHMENT_MAX_MB);
  return Number.isFinite(mb) && mb > 0 ? Math.min(mb * 1024 * 1024, ATTACHMENT_MAX_SIZE_BYTES) : ATTACHMENT_MAX_SIZE_BYTES;
}

type AttachmentRow = typeof attachments.$inferSelect;
export type AttachmentKind = 'image' | 'video' | 'audio';

export function kindFromMime(rawMimeType: string): AttachmentKind | null {
  // Normalize first: the import path passes through whatever the zip's JSON says, so
  // "IMAGE/SVG+XML" or "image/svg+xml;charset=utf-8" must not slip past the exact-match check below.
  const mimeType = rawMimeType.split(';')[0].trim().toLowerCase();
  // SVG is excluded even though it's an image/* type -- it can embed <script>, and attachment
  // files are served back with Content-Disposition: inline, so accepting it would let a script
  // execute in the app's origin whenever the file URL is opened directly.
  if (mimeType === 'image/svg+xml') return null;
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return null;
}

/**
 * Attachment uploads are the raw file as the request body (no multipart), so the server can stream
 * it straight into storage without buffering -- the only way a 100MB video fits a Cloudflare
 * Worker's 128MB of memory. The file's name and (for recorded audio) waveform travel in headers:
 *
 *   Content-Type:      the file's MIME type
 *   Content-Length:    required, at most attachmentMaxSizeBytes()
 *   X-Filename:        encodeURIComponent(original name)
 *   X-Waveform-Peaks:  optional JSON array of 0..1 numbers
 */
export interface RawUploadMeta {
  mimeType: string;
  kind: AttachmentKind;
  originalName: string;
  sizeBytes: number;
  waveformPeaks: number[] | null;
}

export type RawUploadCheck = { ok: true; meta: RawUploadMeta } | { ok: false; status: number; error: string };

/** Validates an upload's headers before any of its body is read. Shared by the Node and Worker paths. */
export function checkRawUpload(headers: {
  contentType?: string | null;
  contentLength?: string | null;
  filename?: string | null;
  waveformPeaks?: string | null;
}): RawUploadCheck {
  const mimeType = (headers.contentType ?? '').split(';')[0].trim().toLowerCase();
  const kind = kindFromMime(mimeType);
  if (!kind) return { ok: false, status: 400, error: 'Only image, video, and audio files are accepted.' };

  const rawLength = headers.contentLength ?? '';
  const sizeBytes = /^\d+$/.test(rawLength) ? Number(rawLength) : NaN;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, status: 411, error: 'No file provided.' };
  }
  const maxBytes = attachmentMaxSizeBytes();
  if (sizeBytes > maxBytes) {
    return { ok: false, status: 413, error: `File is too large. Maximum size is ${Math.round(maxBytes / (1024 * 1024))}MB.` };
  }

  let originalName = 'file';
  if (headers.filename) {
    try {
      originalName = decodeURIComponent(headers.filename);
    } catch {
      originalName = headers.filename;
    }
  }
  originalName = originalName.replace(/[\r\n]/g, '').trim().slice(0, 255) || 'file';

  return {
    ok: true,
    meta: {
      mimeType,
      kind,
      originalName,
      sizeBytes,
      waveformPeaks: kind === 'audio' ? parseWaveformPeaks(headers.waveformPeaks ?? undefined) : null,
    },
  };
}

export function sanitizeFilenameForPath(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file';
}

const MAX_WAVEFORM_SAMPLES = 200;

/** Parses the optional multipart "waveformPeaks" field (a JSON array of 0..1 numbers) the client sends for recorded audio. */
export function parseWaveformPeaks(value: unknown): number[] | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    const peaks = parsed.slice(0, MAX_WAVEFORM_SAMPLES).filter((n) => typeof n === 'number' && Number.isFinite(n));
    return peaks.length > 0 ? peaks.map((n) => Math.max(0, Math.min(1, n))) : null;
  } catch {
    return null;
  }
}

export function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk) => chunks.push(chunk as Buffer));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

export function sanitizeFilenameForHeader(name: string): string {
  return name.replace(/[\r\n"]/g, '').trim() || 'attachment';
}

export function attachmentToApi(row: AttachmentRow) {
  return {
    id: row.id,
    noteId: row.noteId,
    kind: row.kind,
    name: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    waveformPeaks: row.waveformPeaks ?? null,
    url: `/api/attachments/${row.id}/file`,
    createdAt: row.createdAt.toISOString(),
  };
}

// D1 (the Cloudflare database) allows at most 100 bound parameters per query, so any list of ids
// that goes into an IN (...) is sent in chunks of this size.
export const ID_CHUNK_SIZE = 90;

export function chunk<T>(items: T[], size = ID_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Deletes the stored files for every attachment on the given notes. Call this BEFORE deleting
 * the notes themselves — the `attachments` table row cascades away with its note automatically,
 * but that's a DB-only cascade; nothing removes the actual file from storage unless we do it here
 * first, which would otherwise leave orphaned files behind on every permanent delete (direct or
 * via the trash auto-purge job).
 */
export async function deleteAttachmentFilesForNotes(noteIds: string[]): Promise<void> {
  for (const ids of chunk(noteIds)) {
    const rows = await db.select({ storageKey: attachments.storageKey }).from(attachments).where(inArray(attachments.noteId, ids));
    await storage.deleteMany(rows.map((row) => row.storageKey));
  }
}

/** Same as deleteAttachmentFilesForNotes, for every attachment a user owns (account deletion). */
export async function deleteAttachmentFilesForUser(userId: string): Promise<void> {
  const rows = await db.select({ storageKey: attachments.storageKey }).from(attachments).where(eq(attachments.userId, userId));
  await storage.deleteMany(rows.map((row) => row.storageKey));
}
