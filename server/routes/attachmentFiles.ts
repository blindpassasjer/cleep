import { Router } from 'express';
import { requireAuth } from '../middleware/session.js';
import { storage } from '../storage/index.js';
import { attachmentFileHeaders, servableAttachment } from '../lib/attachmentAccess.js';
import { parseRangeHeader } from '../lib/range.js';

export const attachmentFilesRouter = Router();
attachmentFilesRouter.use(requireAuth);

attachmentFilesRouter.get('/:id/file', async (req, res) => {
  try {
    const found = await servableAttachment(req.userId!, req.params.id);
    if (!('row' in found)) {
      res.status(found.status).json({ error: found.error });
      return;
    }
    const { row } = found;

    // The DB row's size is the file's size (AES-GCM keeps the length, and the tag is stored
    // separately), so the range can be resolved before touching storage.
    const size = row.sizeBytes;
    const range = size > 0 ? parseRangeHeader(req.headers.range, size) : null;

    for (const [name, value] of attachmentFileHeaders(row)) res.setHeader(name, value);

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
