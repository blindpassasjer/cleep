import { Router } from 'express';
import { asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { runBatch } from '../db/batch.js';
import { notes, noteLabels, labels, attachments } from '../db/tables.js';
import type { ChecklistItem } from '../db/schema.js';
import { requireAuth } from '../middleware/session.js';
import { uploadRateLimit } from '../middleware/rateLimit.js';
import { attachmentToApi, chunk, sanitizeFilenameForPath } from '../lib/attachments.js';
import { VALID_COLORS } from '../lib/colors.js';
import { blocksFromLegacy, effectiveBlocks } from '../lib/blocks.js';

// Export and Google Keep import are assembled in the browser (src/lib/dataTransfer.ts): zipping or
// unzipping a whole library inside one request is far beyond a Cloudflare Worker's CPU budget, and
// holding a 200MB Takeout archive in server memory was never great on Docker either. The server's
// part is two plain JSON endpoints: one describing everything to export, one creating notes in
// small batches. Attachment bytes move through the normal attachment endpoints.

export const dataTransferRouter = Router();
dataTransferRouter.use(requireAuth);

// ---------------------------------------------------------------------------
// Export -- GET /api/export/data
// ---------------------------------------------------------------------------

dataTransferRouter.get('/export/data', uploadRateLimit, async (req, res) => {
  try {
    const userId = req.userId!;
    const [noteRows, labelRows, noteLabelRows, attachmentRows] = await Promise.all([
      db.select().from(notes).where(eq(notes.userId, userId)).orderBy(asc(notes.createdAt)),
      db.select().from(labels).where(eq(labels.userId, userId)).orderBy(asc(labels.name)),
      db
        .select()
        .from(noteLabels)
        .where(inArray(noteLabels.noteId, db.select({ id: notes.id }).from(notes).where(eq(notes.userId, userId)))),
      db.select().from(attachments).where(eq(attachments.userId, userId)).orderBy(asc(attachments.createdAt)),
    ]);

    const labelsByNote = new Map<string, string[]>();
    for (const lr of noteLabelRows) {
      const list = labelsByNote.get(lr.noteId) ?? [];
      list.push(lr.labelId);
      labelsByNote.set(lr.noteId, list);
    }
    const attachmentsByNote = new Map<string, typeof attachmentRows>();
    for (const ar of attachmentRows) {
      const list = attachmentsByNote.get(ar.noteId) ?? [];
      list.push(ar);
      attachmentsByNote.set(ar.noteId, list);
    }

    const exportNotes = noteRows.map((n) => ({
      id: n.id,
      title: n.title,
      content: n.content,
      isChecklist: n.isChecklist,
      items: n.items,
      blocks: effectiveBlocks(n),
      color: n.color,
      pinned: n.pinned,
      archived: n.archived,
      isRecording: n.isRecording,
      trashedAt: n.trashedAt ? n.trashedAt.toISOString() : null,
      createdAt: n.createdAt.toISOString(),
      updatedAt: n.updatedAt.toISOString(),
      labelIds: labelsByNote.get(n.id) ?? [],
      locked: n.locked,
      // A locked note's attachment bytes are ciphertext -- exporting them under their original
      // filename would produce a silently-corrupt file, so skip them entirely rather than ship
      // something misleading. The note itself is still exported (title, locked flag, labels).
      attachments: n.locked
        ? []
        : (attachmentsByNote.get(n.id) ?? []).map((a) => ({
            id: a.id,
            kind: a.kind,
            originalName: a.originalName,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            // Where the file goes inside the zip, and where the browser downloads it from.
            path: `attachments/${a.noteId}/${a.id}-${sanitizeFilenameForPath(a.originalName)}`,
            url: attachmentToApi(a).url,
          })),
    }));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      manifest: { format: 1, app: 'cleep', exportedAt: new Date().toISOString() },
      notes: exportNotes,
      labels: labelRows.map((l) => ({ id: l.id, name: l.name, color: l.color })),
    });
  } catch (err) {
    console.error('Export failed:', err);
    res.status(500).json({ error: 'Export failed. Please try again.' });
  }
});

// ---------------------------------------------------------------------------
// Import -- POST /api/import/notes
// ---------------------------------------------------------------------------

/** Notes per request. Small enough that one batch stays well inside D1's per-request limits. */
export const MAX_IMPORT_BATCH = 25;
const MAX_LABELS_PER_NOTE = 20;
const MAX_ITEMS = 300;
/** Label rows per insert: 4 columns each stays under D1's 100 bound parameters. */
const LABEL_INSERT_CHUNK = 24;

interface ImportNoteInput {
  title?: unknown;
  content?: unknown;
  items?: unknown;
  color?: unknown;
  pinned?: unknown;
  archived?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  labels?: unknown;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseItems(value: unknown): ChecklistItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_ITEMS)
    .filter((it): it is { text: unknown; checked?: unknown } => typeof it === 'object' && it !== null && typeof it.text === 'string')
    .map((it) => ({ id: crypto.randomUUID(), text: String(it.text).slice(0, 500), checked: Boolean(it.checked) }));
}

/**
 * Creates up to MAX_IMPORT_BATCH notes (and any labels they name, matched case-insensitively
 * against the user's existing ones). Answers with the new note ids in input order -- the browser
 * then uploads each note's attachments to the matching id.
 */
dataTransferRouter.post('/import/notes', uploadRateLimit, async (req, res) => {
  try {
    const userId = req.userId!;
    const input = (req.body ?? {}) as { notes?: unknown };
    if (!Array.isArray(input.notes) || input.notes.length === 0) {
      res.status(400).json({ error: 'No notes provided.' });
      return;
    }
    if (input.notes.length > MAX_IMPORT_BATCH) {
      res.status(400).json({ error: `At most ${MAX_IMPORT_BATCH} notes per request.` });
      return;
    }
    const batch = input.notes as ImportNoteInput[];

    // Resolve every label name used in this batch to an id, creating the missing ones.
    const existing = await db.select().from(labels).where(eq(labels.userId, userId));
    const labelIdByName = new Map(existing.map((l) => [l.name.toLowerCase(), l.id]));
    const wantedNames = new Map<string, string>();
    for (const note of batch) {
      if (!Array.isArray(note?.labels)) continue;
      for (const raw of note.labels.slice(0, MAX_LABELS_PER_NOTE)) {
        if (typeof raw !== 'string') continue;
        const name = raw.trim().slice(0, 50);
        if (name && !labelIdByName.has(name.toLowerCase())) wantedNames.set(name.toLowerCase(), name);
      }
    }
    if (wantedNames.size > 0) {
      // One batch however many labels are new (a Worker gets 50 queries per request), and
      // onConflictDoNothing covers a label created concurrently, e.g. by a second import tab.
      const rows = [...wantedNames.values()].map((name) => ({ id: crypto.randomUUID(), userId, name, color: 'default' }));
      await runBatch(chunk(rows, LABEL_INSERT_CHUNK).map((part) => db.insert(labels).values(part).onConflictDoNothing()));
      const now = await db.select({ id: labels.id, name: labels.name }).from(labels).where(eq(labels.userId, userId));
      for (const l of now) labelIdByName.set(l.name.toLowerCase(), l.id);
    }

    const noteIds: string[] = [];
    const queries: PromiseLike<unknown>[] = [];
    for (const note of batch) {
      const items = parseItems(note?.items);
      const isChecklist = items.length > 0;
      const content = isChecklist ? '' : typeof note?.content === 'string' ? note.content.slice(0, 20000) : '';
      const updated = parseDate(note?.updatedAt);
      const created = parseDate(note?.createdAt) ?? updated ?? new Date();
      const color = typeof note?.color === 'string' && VALID_COLORS.has(note.color) ? note.color : 'default';

      const noteId = crypto.randomUUID();
      noteIds.push(noteId);
      queries.push(
        db.insert(notes).values({
          id: noteId,
          userId,
          title: typeof note?.title === 'string' ? note.title.slice(0, 300) : '',
          content,
          isChecklist,
          items,
          blocks: blocksFromLegacy({ content, items, isChecklist }),
          color,
          pinned: Boolean(note?.pinned),
          archived: Boolean(note?.archived),
          position: created.getTime(),
          createdAt: created,
          updatedAt: updated ?? created,
        }),
      );

      const labelIds = new Set<string>();
      if (Array.isArray(note?.labels)) {
        for (const raw of note.labels.slice(0, MAX_LABELS_PER_NOTE)) {
          const id = typeof raw === 'string' ? labelIdByName.get(raw.trim().slice(0, 50).toLowerCase()) : undefined;
          if (id) labelIds.add(id);
        }
      }
      if (labelIds.size > 0) {
        queries.push(db.insert(noteLabels).values([...labelIds].map((labelId) => ({ noteId, labelId }))));
      }
    }
    await runBatch(queries);

    res.status(201).json({ noteIds });
  } catch (err) {
    console.error('Import notes failed:', err);
    res.status(500).json({ error: 'Import failed. Please try again.' });
  }
});
