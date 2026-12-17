import { unzip, zip, strToU8, type Unzipped, type Zippable } from 'fflate';
import { api } from '../api/client';
import { basename, isKeepNoteJson, parseKeepNote, type ImportNote, type ParsedKeepNote } from './keepTakeout';

// Export and Google Keep import run here in the browser rather than on the server: zipping or
// unzipping a whole library in one request doesn't fit a Cloudflare Worker's CPU budget, and the
// browser already has the bytes (import) or can fetch them one by one (export).

export type Progress = (done: number, total: number) => void;

/** Notes per import request -- matches the server's MAX_IMPORT_BATCH. */
const IMPORT_BATCH = 25;

function unzipAsync(data: Uint8Array, filter: (name: string) => boolean): Promise<Unzipped> {
  return new Promise((resolve, reject) => {
    unzip(data, { filter: (file) => filter(file.name) }, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

function zipAsync(files: Zippable): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(files, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Downloads every note, label and attachment as a .zip (manifest.json, notes.json, labels.json,
 * attachments/<noteId>/<id>-<name>) -- the same layout the server-side export used to produce.
 */
export async function exportAllData(onProgress?: Progress): Promise<void> {
  const data = await api.exportData();
  const json = (value: unknown): [Uint8Array, { level: 6 }] => [strToU8(JSON.stringify(value, null, 2)), { level: 6 }];
  const files: Zippable = {
    'manifest.json': json(data.manifest),
    'notes.json': json(data.notes),
    'labels.json': json(data.labels),
  };

  const all = data.notes.flatMap((n) => n.attachments);
  let done = 0;
  onProgress?.(done, all.length);
  for (const attachment of all) {
    const res = await fetch(attachment.url, { credentials: 'same-origin' });
    if (res.ok) {
      // Photos/videos/audio are already compressed -- store them as-is.
      files[attachment.path] = [new Uint8Array(await res.arrayBuffer()), { level: 0 }];
    }
    onProgress?.(++done, all.length);
  }

  const bytes = await zipAsync(files);
  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlob(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), `cleep-export-${stamp}.zip`);
}

export interface ImportResult {
  imported: number;
  skippedTrashed: number;
  errors: string[];
}

function isAcceptedMedia(mimeType: string): boolean {
  return mimeType !== 'image/svg+xml' && /^(image|video|audio)\//.test(mimeType);
}

/** Imports a Google Takeout .zip: notes in batches, then each note's media through the upload endpoint. */
export async function importGoogleKeep(file: File, onProgress?: Progress): Promise<ImportResult> {
  const archive = new Uint8Array(await file.arrayBuffer());

  // First pass: decompress only the note JSON, but remember where every media file lives.
  const mediaPathByName = new Map<string, string>();
  let jsonFiles: Unzipped;
  try {
    jsonFiles = await unzipAsync(archive, (name) => {
      if (isKeepNoteJson(name)) return true;
      if (!name.endsWith('/')) mediaPathByName.set(basename(name), name);
      return false;
    });
  } catch {
    throw new Error('That does not look like a valid .zip file.');
  }

  const paths = Object.keys(jsonFiles);
  if (paths.length === 0) {
    throw new Error('No Google Keep notes found in that archive (expected Takeout/Keep/*.json).');
  }

  const errors: string[] = [];
  let skippedTrashed = 0;
  const parsed: ParsedKeepNote[] = [];
  const decoder = new TextDecoder();
  for (const path of paths) {
    const result = parseKeepNote(path, decoder.decode(jsonFiles[path]));
    if (result.kind === 'note') parsed.push(result.parsed);
    else if (result.kind === 'trashed') skippedTrashed++;
    else errors.push(result.message);
  }

  const totalSteps = parsed.length + parsed.reduce((sum, p) => sum + p.attachments.length, 0);
  let done = 0;
  onProgress?.(done, totalSteps);
  let imported = 0;

  for (let i = 0; i < parsed.length; i += IMPORT_BATCH) {
    const batch = parsed.slice(i, i + IMPORT_BATCH);
    let noteIds: string[];
    try {
      ({ noteIds } = await api.importNotes(batch.map((p) => p.note as ImportNote)));
    } catch (err) {
      errors.push(`Failed to import ${batch.length} note${batch.length === 1 ? '' : 's'}: ${err instanceof Error ? err.message : 'unknown error'}`);
      done += batch.length + batch.reduce((sum, p) => sum + p.attachments.length, 0);
      onProgress?.(done, totalSteps);
      continue;
    }
    imported += noteIds.length;
    done += batch.length;
    onProgress?.(done, totalSteps);

    // Media for this batch: decompress just these files, then upload them one at a time.
    const wanted = new Set(batch.flatMap((p) => p.attachments.map((a) => mediaPathByName.get(a.fileName)).filter((p): p is string => !!p)));
    const media = wanted.size ? await unzipAsync(archive, (name) => wanted.has(name)) : {};

    for (let j = 0; j < batch.length; j++) {
      for (const att of batch[j].attachments) {
        const path = mediaPathByName.get(att.fileName);
        const bytes = path ? media[path] : undefined;
        if (!bytes) {
          errors.push(`Missing attachment "${att.fileName}" for note "${batch[j].displayName}"`);
        } else if (!isAcceptedMedia(att.mimeType)) {
          errors.push(`Unsupported attachment type "${att.mimeType}" for note "${batch[j].displayName}"`);
        } else {
          try {
            await api.uploadAttachment(noteIds[j], new Blob([bytes as Uint8Array<ArrayBuffer>], { type: att.mimeType }), att.fileName);
          } catch (err) {
            errors.push(`Could not upload "${att.fileName}": ${err instanceof Error ? err.message : 'unknown error'}`);
          }
        }
        onProgress?.(++done, totalSteps);
      }
    }
  }

  return { imported, skippedTrashed, errors: errors.slice(0, 50) };
}
