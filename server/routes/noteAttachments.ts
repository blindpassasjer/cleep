import { Router } from 'express';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { attachments, notes } from '../db/schema.js';
import { requireAuth } from '../middleware/session.js';
import { uploadRateLimit } from '../middleware/rateLimit.js';
import { storage } from '../storage/index.js';
import { Transform } from 'node:stream';
import { attachmentToApi, checkRawUpload, sanitizeFilenameForPath } from '../lib/attachments.js';

export const noteAttachmentsRouter = Router({ mergeParams: true });
noteAttachmentsRouter.use(requireAuth);

async function assertOwnsNote(userId: string, noteId: string): Promise<boolean> {
  const rows = await db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.id, noteId), eq(notes.userId, userId)))
    .limit(1);
  return rows.length > 0;
}

async function isLocked(noteId: string): Promise<boolean> {
  const rows = await db.select({ locked: notes.locked }).from(notes).where(eq(notes.id, noteId)).limit(1);
  return rows[0]?.locked ?? false;
}

noteAttachmentsRouter.get('/', async (req, res) => {
  try {
    const noteId = (req.params as { noteId: string }).noteId;
    if (!(await assertOwnsNote(req.userId!, noteId))) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    if (await isLocked(noteId)) {
      res.json({ attachments: [] });
      return;
    }
    const rows = await db.select().from(attachments).where(eq(attachments.noteId, noteId)).orderBy(asc(attachments.createdAt));
    res.json({ attachments: rows.map(attachmentToApi) });
  } catch (err) {
    console.error('List attachments failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

noteAttachmentsRouter.post('/', uploadRateLimit, async (req, res) => {
  try {
    const noteId = (req.params as { noteId: string }).noteId;
    const check = checkRawUpload({
      contentType: req.headers['content-type'],
      contentLength: req.headers['content-length'],
      filename: req.header('x-filename'),
      waveformPeaks: req.header('x-waveform-peaks'),
    });
    if (!check.ok) {
      req.resume();
      res.status(check.status).json({ error: check.error });
      return;
    }
    if (!(await assertOwnsNote(req.userId!, noteId))) {
      req.resume();
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    if (await isLocked(noteId)) {
      req.resume();
      res.status(403).json({ error: 'Unlock this note before adding attachments.' });
      return;
    }
    const { meta } = check;

    const id = crypto.randomUUID();
    const storageKey = `${req.userId}/${noteId}/${id}-${sanitizeFilenameForPath(meta.originalName)}`;

    // Content-Length was checked above, but the body is counted too: a client that lies about it
    // must not be able to write more than the limit (or a short file under a full-size row).
    let received = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        if (received > meta.sizeBytes) cb(new Error('UPLOAD_TOO_LONG'));
        else cb(null, chunk);
      },
    });
    try {
      await storage.save(storageKey, req.pipe(counter));
    } catch (err) {
      await storage.delete(storageKey).catch(() => {});
      throw err;
    }
    if (received !== meta.sizeBytes) {
      await storage.delete(storageKey);
      res.status(400).json({ error: 'Upload was incomplete. Please try again.' });
      return;
    }

    const [row] = await db
      .insert(attachments)
      .values({
        id,
        noteId,
        userId: req.userId!,
        kind: meta.kind,
        originalName: meta.originalName,
        storageKey,
        mimeType: meta.mimeType,
        sizeBytes: meta.sizeBytes,
        waveformPeaks: meta.waveformPeaks,
      })
      .returning();

    res.status(201).json({ attachment: attachmentToApi(row) });
  } catch (err) {
    console.error('Upload attachment failed:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

noteAttachmentsRouter.delete('/:attachmentId', async (req, res) => {
  try {
    const noteId = (req.params as { noteId: string; attachmentId: string }).noteId;
    if (!(await assertOwnsNote(req.userId!, noteId))) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    const [row] = await db
      .delete(attachments)
      .where(and(eq(attachments.id, req.params.attachmentId), eq(attachments.noteId, noteId)))
      .returning();

    if (!row) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }
    await storage.delete(row.storageKey);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete attachment failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});
