import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';
import type { ChecklistItem, NoteBlock } from './schema.js';

// The Cloudflare (D1) twin of schema.ts. Same tables, columns and TypeScript property names; only
// the column types differ (SQLite has no boolean/timestamp/jsonb). Each column is declared so the
// value drizzle hands back has the same JS type as the Postgres one -- booleans, Dates and parsed
// JSON -- which is what lets the route code run unchanged on either database.
//
// Keep this file in step with schema.ts. Migrations: `npm run db:generate:sqlite`.

const now = () => new Date();

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    emailLower: text('email_lower').notNull(),
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').notNull().default('user'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
  },
  (table) => ({
    emailLowerIdx: uniqueIndex('users_email_lower_idx').on(table.emailLower),
  }),
);

export const appSettings = sqliteTable('app_settings', {
  id: text('id').primaryKey(),
  registrationOpen: integer('registration_open', { mode: 'boolean' }).notNull().default(false),
});

export const sessions = sqliteTable(
  'sessions',
  {
    token: text('token').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => ({
    userIdx: index('sessions_user_id_idx').on(table.userId),
  }),
);

export const notes = sqliteTable(
  'notes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default(''),
    content: text('content').notNull().default(''),
    isChecklist: integer('is_checklist', { mode: 'boolean' }).notNull().default(false),
    items: text('items', { mode: 'json' }).$type<ChecklistItem[]>().notNull().default([]),
    blocks: text('blocks', { mode: 'json' }).$type<NoteBlock[]>().notNull().default([]),
    color: text('color').notNull().default('default'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    isRecording: integer('is_recording', { mode: 'boolean' }).notNull().default(false),
    trashedAt: integer('trashed_at', { mode: 'timestamp_ms' }),
    position: integer('position', { mode: 'number' }).notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    locked: integer('locked', { mode: 'boolean' }).notNull().default(false),
    lockSalt: text('lock_salt'),
    lockVerifier: text('lock_verifier'),
    lockIv: text('lock_iv'),
    lockAuthTag: text('lock_auth_tag'),
    encryptedBlocks: text('encrypted_blocks'),
  },
  (table) => ({
    userIdx: index('notes_user_id_idx').on(table.userId),
  }),
);

export const labels = sqliteTable(
  'labels',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull().default('default'),
  },
  (table) => ({
    userNameIdx: uniqueIndex('labels_user_name_idx').on(table.userId, table.name),
  }),
);

export const noteLabels = sqliteTable(
  'note_labels',
  {
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    labelId: text('label_id')
      .notNull()
      .references(() => labels.id, { onDelete: 'cascade' }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.noteId, table.labelId] }),
    labelIdx: index('note_labels_label_id_idx').on(table.labelId),
  }),
);

export const linkPreviews = sqliteTable('link_previews', {
  url: text('url').primaryKey(),
  title: text('title'),
  imageUrl: text('image_url'),
  siteName: text('site_name'),
  faviconUrl: text('favicon_url'),
  status: text('status').notNull().default('ok'),
  fetchedAt: integer('fetched_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
});

export const attachments = sqliteTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    originalName: text('original_name').notNull(),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes', { mode: 'number' }).notNull(),
    waveformPeaks: text('waveform_peaks', { mode: 'json' }).$type<number[] | null>(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(now),
    encIv: text('enc_iv'),
    encAuthTag: text('enc_auth_tag'),
  },
  (table) => ({
    noteIdx: index('attachments_note_id_idx').on(table.noteId),
    userIdx: index('attachments_user_id_idx').on(table.userId),
  }),
);
