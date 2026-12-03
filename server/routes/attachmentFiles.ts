import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { attachments, notes } from '../db/schema.js';
import { requireAuth } from '../middleware/session.js';
import { storage } from '../storage/index.js';
import { sanitizeFilenameForHeader } from '../lib/attachments.js';
import { parseRangeHeader } from '../lib/range.js';

export const attachmentFilesRouter = Router();
attachmentFilesRouter.use(requireAuth);

attachmentFilesRouter.get('/:id/file', async (req, res) => {
  try {
    const rows = await db
      .select()
      .from(attachments)
      .where(and(eq(attachments.id, req.params.id), eq(attachments.userId, req.userId!)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }

    // The file on disk is AES-GCM ciphertext while the parent note is locked -- serve it only
    // through POST /api/notes/:id/unlock-attachment/:attachmentId, which requires the password.
    const [parentNote] = await db.select({ locked: notes.locked }).from(notes).where(eq(notes.id, row.noteId)).limit(1);
    if (parentNote?.locked) {
      res.status(403).json({ error: 'This note is locked.' });
      return;
    }

    // The DB row's size is the file's size (AES-GCM keeps the length, and the tag is stored
    // separately), so the range can be resolved before touching storage.
    const size = row.sizeBytes;
    const range = size > 0 ? parseRangeHeader(req.headers.range, size) : null;

    res.setHeader('Content-Type', row.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeFilenameForHeader(row.originalName)}"`);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('Accept-Ranges', 'bytes');

    if (range === 'unsatisfiable') {
      res.setHeader('Content-Range', `bytes */${size}`);
      res.status(416).end();
      return;
    }

    // Byte ranges let the browser seek inside a video/audio attachment without downloading it all.
    const file = await storage.read(row.storageKey, range ?? undefined);
    if (!file) {
      res.status(404).json({ error: 'Attachment file not found.' });
      return;
    }
    if (file.range) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${file.range.start}-${file.range.end}/${file.sizeBytes}`);
      res.setHeader('Content-Length', String(file.range.end - file.range.start + 1));
    } else {
      res.setHeader('Content-Length', String(file.sizeBytes));
    }
    file.stream.on('error', (err) => {
      console.error('Serve attachment stream failed:', err);
      res.destroy(err);
    });
    file.stream.pipe(res);
  } catch (err) {
    console.error('Serve attachment failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});
