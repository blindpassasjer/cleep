import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { attachments, notes } from '../db/tables.js';
import { sanitizeFilenameForHeader, sanitizeFilenameForPath, type RawUploadMeta } from './attachments.js';

// The checks and bookkeeping around attachment bytes, shared by the Express routes (Node) and the
// Cloudflare Worker's own upload/download handlers, which move the bytes without going through
// Express so that no JavaScript runs per chunk of a large file.

type AttachmentRow = typeof attachments.$inferSelect;
export type Refusal = { status: number; error: string };

/** Why `userId` may not add an attachment to `noteId` right now, or null if they may. */
export async function uploadRefusal(userId: string, noteId: string): Promise<Refusal | null> {
  const [note] = await db
    .select({ locked: notes.locked })
    .from(notes)
    .where(and(eq(notes.id, noteId), eq(notes.userId, userId)))
    .limit(1);
  if (!note) return { status: 404, error: 'Note not found.' };
  if (note.locked) return { status: 403, error: 'Unlock this note before adding attachments.' };
  return null;
}

export function newAttachmentKey(userId: string, noteId: string, meta: RawUploadMeta): { id: string; storageKey: string } {
  const id = crypto.randomUUID();
  return { id, storageKey: `${userId}/${noteId}/${id}-${sanitizeFilenameForPath(meta.originalName)}` };
}

export async function insertAttachment(
  userId: string,
  noteId: string,
  meta: RawUploadMeta,
  key: { id: string; storageKey: string },
): Promise<AttachmentRow> {
  const [row] = await db
    .insert(attachments)
    .values({
      id: key.id,
      noteId,
      userId,
      kind: meta.kind,
      originalName: meta.originalName,
      storageKey: key.storageKey,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      waveformPeaks: meta.waveformPeaks,
    })
    .returning();
  return row;
}

/** The attachment `userId` may download, or why not. */
export async function servableAttachment(userId: string, attachmentId: string): Promise<{ row: AttachmentRow } | Refusal> {
  const [row] = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.userId, userId)))
    .limit(1);
  if (!row) return { status: 404, error: 'Attachment not found.' };
  // The stored file is AES-GCM ciphertext while the parent note is locked -- it's served only
  // through POST /api/notes/:id/unlock-attachment/:attachmentId, which requires the password.
  const [parent] = await db.select({ locked: notes.locked }).from(notes).where(eq(notes.id, row.noteId)).limit(1);
  if (parent?.locked) return { status: 403, error: 'This note is locked.' };
  return { row };
}

/** Headers every attachment download carries, ranged or not. */
export function attachmentFileHeaders(row: AttachmentRow): [string, string][] {
  return [
    ['Content-Type', row.mimeType],
    ['Content-Disposition', `inline; filename="${sanitizeFilenameForHeader(row.originalName)}"`],
    ['Cache-Control', 'private, max-age=31536000, immutable'],
    ['Accept-Ranges', 'bytes'],
  ];
}
