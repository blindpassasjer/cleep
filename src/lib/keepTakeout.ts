// Turns the notes in a Google Takeout archive (Takeout/Keep/*.json) into the shape the import
// endpoint takes. Pure functions over already-unzipped files, so it runs in the browser and in tests.

export interface ImportNote {
  title: string;
  content: string;
  items: { text: string; checked: boolean }[];
  color: string;
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  labels: string[];
}

export interface KeepAttachmentRef {
  /** Basename of the media file inside the archive. */
  fileName: string;
  mimeType: string;
}

export interface ParsedKeepNote {
  note: ImportNote;
  attachments: KeepAttachmentRef[];
  /** Used in warnings. */
  displayName: string;
}

interface KeepNoteJson {
  title?: string;
  textContent?: string;
  listContent?: { text?: string; isChecked?: boolean }[];
  color?: string;
  isArchived?: boolean;
  isTrashed?: boolean;
  isPinned?: boolean;
  labels?: { name?: string }[];
  attachments?: { filePath?: string; mimetype?: string }[];
  userEditedTimestampUsec?: number;
  createdTimestampUsec?: number;
}

// Google Keep's color enum -> Cleep's note colors.
const KEEP_COLOR_MAP: Record<string, string> = {
  DEFAULT: 'default',
  RED: 'red',
  ORANGE: 'orange',
  YELLOW: 'yellow',
  GREEN: 'green',
  TEAL: 'teal',
  BLUE: 'blue',
  DARKBLUE: 'blue',
  CERULEAN: 'blue',
  PURPLE: 'purple',
  PINK: 'pink',
  BROWN: 'brown',
  GRAY: 'gray',
};

const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  '3gp': 'audio/3gpp',
  amr: 'audio/amr',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
};

export function basename(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

export function guessMime(filePath: string): string {
  const ext = filePath.toLowerCase().split('.').pop() ?? '';
  return EXT_MIME[ext] ?? 'application/octet-stream';
}

/** True for the note JSON files of a Takeout archive (everything else is media or other products). */
export function isKeepNoteJson(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.json') && /(^|\/)keep\//.test(lower);
}

function usecToIso(usec: unknown): string | null {
  if (typeof usec !== 'number' || !Number.isFinite(usec) || usec <= 0) return null;
  const d = new Date(usec / 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export type ParseResult = { kind: 'note'; parsed: ParsedKeepNote } | { kind: 'trashed' } | { kind: 'error'; message: string };

export function parseKeepNote(path: string, text: string): ParseResult {
  let json: KeepNoteJson;
  try {
    json = JSON.parse(text) as KeepNoteJson;
  } catch {
    return { kind: 'error', message: `Could not parse ${basename(path)}` };
  }
  if (typeof json !== 'object' || json === null) return { kind: 'error', message: `Could not parse ${basename(path)}` };
  if (json.isTrashed) return { kind: 'trashed' };

  const isChecklist = Array.isArray(json.listContent) && json.listContent.length > 0;
  const items = isChecklist
    ? json.listContent!.filter((it) => typeof it?.text === 'string').map((it) => ({ text: String(it.text), checked: Boolean(it.isChecked) }))
    : [];
  const edited = usecToIso(json.userEditedTimestampUsec);
  const created = usecToIso(json.createdTimestampUsec) ?? edited ?? new Date().toISOString();
  const title = typeof json.title === 'string' ? json.title : '';

  const attachments: KeepAttachmentRef[] = [];
  for (const att of json.attachments ?? []) {
    const filePath = typeof att?.filePath === 'string' ? att.filePath : '';
    if (!filePath) continue;
    const mimeType = (typeof att.mimetype === 'string' && att.mimetype ? att.mimetype : guessMime(filePath)).split(';')[0].trim().toLowerCase();
    attachments.push({ fileName: basename(filePath), mimeType });
  }

  return {
    kind: 'note',
    parsed: {
      displayName: title || basename(path),
      attachments,
      note: {
        title,
        content: isChecklist ? '' : typeof json.textContent === 'string' ? json.textContent : '',
        items,
        color: KEEP_COLOR_MAP[String(json.color ?? 'DEFAULT').toUpperCase()] ?? 'default',
        pinned: Boolean(json.isPinned),
        archived: Boolean(json.isArchived),
        createdAt: created,
        updatedAt: edited ?? created,
        labels: (json.labels ?? []).map((l) => l?.name).filter((n): n is string => typeof n === 'string' && n.trim().length > 0),
      },
    },
  };
}
