import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { mockApi as MockApi } from './mockClient';

// The demo (GitHub Pages) build runs entirely on this localStorage-backed mock, so it has to keep
// behaving like the real API. The module reads storage on import, so each test gets a fresh copy.
let api: typeof MockApi;

beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  ({ mockApi: api } = await import('./mockClient'));
});

const text = (html: string) => [{ id: 'b1', type: 'text' as const, html }];

describe('mockApi', () => {
  it('starts logged in with seeded notes and labels', async () => {
    expect((await api.me()).user?.username).toBe('Demo');
    expect((await api.listNotes({ kind: 'notes' })).notes.length).toBeGreaterThan(0);
    expect((await api.listLabels()).labels.length).toBeGreaterThan(0);
  });

  it('persists changes to localStorage across a reload', async () => {
    const { note } = await api.createNote('Persist me', text('x'), 'blue');
    vi.resetModules();
    const { mockApi: reloaded } = await import('./mockClient');
    const { notes } = await reloaded.listNotes({ kind: 'notes' });
    expect(notes.find((n) => n.id === note.id)?.title).toBe('Persist me');
  });

  it('routes notes into the notes, archive, trash and recordings views', async () => {
    const ids = (r: { notes: { id: string }[] }) => r.notes.map((n) => n.id);
    const { note: a } = await api.createNote('A', text('a'), 'default');
    const { note: b } = await api.createNote('B', text('b'), 'default');
    const { note: rec } = await api.createNote('Rec', [], 'default', { isRecording: true });

    await api.updateNote(a.id, { archived: true });
    await api.trashNote(b.id);

    const notes = ids(await api.listNotes({ kind: 'notes' }));
    expect(notes).not.toContain(a.id);
    expect(notes).not.toContain(b.id);
    expect(notes).not.toContain(rec.id);
    expect(ids(await api.listNotes({ kind: 'archive' }))).toContain(a.id);
    expect(ids(await api.listNotes({ kind: 'trash' }))).toContain(b.id);
    expect(ids(await api.listNotes({ kind: 'recordings' }))).toEqual([rec.id]);

    await api.restoreNote(b.id);
    expect(ids(await api.listNotes({ kind: 'notes' }))).toContain(b.id);
    await api.deleteNote(b.id);
    expect(ids(await api.listNotes({ kind: 'trash' }))).not.toContain(b.id);
    expect(ids(await api.listNotes({ kind: 'notes' }))).not.toContain(b.id);
  });

  it('sorts pinned notes first and paginates', async () => {
    const { note } = await api.createNote('Old', text('o'), 'default');
    await api.updateNote(note.id, { pinned: true, position: 0 });
    const all = (await api.listNotes({ kind: 'notes' })).notes;
    const firstUnpinned = all.findIndex((n) => !n.pinned);
    expect(all.slice(firstUnpinned).every((n) => !n.pinned)).toBe(true);
    expect(all.slice(0, firstUnpinned).map((n) => n.id)).toContain(note.id);

    const page = (await api.listNotes({ kind: 'notes' }, { limit: 2, offset: 1 })).notes;
    expect(page.map((n) => n.id)).toEqual(all.slice(1, 3).map((n) => n.id));
  });

  it('filters by label with any/all matching', async () => {
    const { label: l1 } = await api.createLabel('Alpha');
    const { label: l2 } = await api.createLabel('Beta');
    const { note: both } = await api.createNote('both', text('x'), 'default');
    const { note: one } = await api.createNote('one', text('y'), 'default');
    await api.attachLabel(both.id, l1!.id);
    await api.attachLabel(both.id, l2!.id);
    await api.attachLabel(one.id, l1!.id);

    const view = (match: 'any' | 'all') => ({ kind: 'label' as const, ids: [l1!.id, l2!.id], names: [], match });
    expect((await api.listNotes(view('any'))).notes.map((n) => n.id).sort()).toEqual([both.id, one.id].sort());
    expect((await api.listNotes(view('all'))).notes.map((n) => n.id)).toEqual([both.id]);

    await api.deleteLabel(l2!.id);
    expect((await api.listNotes(view('all'))).notes).toEqual([]);
  });

  it('rejects duplicate label names case-insensitively', async () => {
    await api.createLabel('Groceries');
    expect(await api.createLabel('groceries')).toEqual({ label: null, error: 'A label with that name already exists.' });
  });

  it('locks a note, hides its blocks, and unlocks only with the right password', async () => {
    const { note } = await api.createNote('Secret', text('hidden'), 'default');
    expect(() => api.lockNote(note.id, 'abc')).toThrow('at least 4 characters');

    const locked = (await api.lockNote(note.id, 'hunter2')).note;
    expect(locked.locked).toBe(true);
    expect(locked.blocks).toEqual([]);
    expect(() => api.lockNote(note.id, 'hunter2')).toThrow('already locked');

    expect(() => api.unlockNote(note.id, 'wrong')).toThrow('Incorrect password.');
    expect((await api.unlockNote(note.id, 'hunter2')).blocks).toEqual(text('hidden'));
    // Unlocking is read-only: the note stays locked until the lock is removed.
    expect((await api.listNotes({ kind: 'notes' })).notes.find((n) => n.id === note.id)?.locked).toBe(true);

    const restored = (await api.removeNoteLock(note.id, 'hunter2')).note;
    expect(restored.locked).toBe(false);
    expect(restored.blocks).toEqual(text('hidden'));
  });

  it('gives canned link previews and rejects invalid URLs', async () => {
    expect((await api.linkPreview('https://www.github.com/x')).preview).toMatchObject({
      title: 'GitHub',
      siteName: 'github.com',
    });
    expect((await api.linkPreview('not a url')).preview).toBeNull();
  });
});
