import * as pg from './schema.js';
import * as sqlite from './schema.sqlite.js';

// The table objects the app queries through. They are `let` exports (live bindings), so when the
// Cloudflare entry calls switchToSqliteTables() before handling anything, every module that imported
// them sees the SQLite tables from then on. Types stay the Postgres ones: both schemas produce the
// same row shapes, and the query builder only needs the right table objects at runtime.

export let users = pg.users;
export let appSettings = pg.appSettings;
export let sessions = pg.sessions;
export let notes = pg.notes;
export let labels = pg.labels;
export let noteLabels = pg.noteLabels;
export let linkPreviews = pg.linkPreviews;
export let attachments = pg.attachments;

type Pg = typeof pg;

export function switchToSqliteTables(): void {
  users = sqlite.users as unknown as Pg['users'];
  appSettings = sqlite.appSettings as unknown as Pg['appSettings'];
  sessions = sqlite.sessions as unknown as Pg['sessions'];
  notes = sqlite.notes as unknown as Pg['notes'];
  labels = sqlite.labels as unknown as Pg['labels'];
  noteLabels = sqlite.noteLabels as unknown as Pg['noteLabels'];
  linkPreviews = sqlite.linkPreviews as unknown as Pg['linkPreviews'];
  attachments = sqlite.attachments as unknown as Pg['attachments'];
}
