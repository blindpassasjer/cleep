import { describe, it, expect } from 'vitest';
import { createUserAndLogin } from './helpers.js';
import { isKeepNoteJson, parseKeepNote } from '../src/lib/keepTakeout.js';

describe('export data', () => {
  it("describes the user's notes, labels and attachments (and nothing of anyone else's)", async () => {
    const { agent } = await createUserAndLogin();
    const other = await createUserAndLogin();
    await other.agent.post('/api/notes').send({ title: 'Not mine', blocks: [], color: 'default' });

    const label = (await agent.post('/api/labels').send({ name: 'Home' })).body.label;
    const note = (await agent.post('/api/notes').send({ title: 'Keep me', content: 'body', color: 'red' })).body.note;
    await agent.put(`/api/notes/${note.id}/labels/${label.id}`);
    await agent
      .post(`/api/notes/${note.id}/attachments`)
      .set('Content-Type', 'image/jpeg')
      .set('X-Filename', 'café.jpg')
      .send(Buffer.from('jpeg-bytes'));

    const res = await agent.get('/api/export/data');
    expect(res.status).toBe(200);
    expect(res.body.manifest).toMatchObject({ format: 1, app: 'cleep' });
    expect(res.body.labels).toEqual([{ id: label.id, name: 'Home', color: 'default' }]);
    expect(res.body.notes).toHaveLength(1);
    const exported = res.body.notes[0];
    expect(exported).toMatchObject({ title: 'Keep me', color: 'red', labelIds: [label.id] });
    expect(exported.attachments).toHaveLength(1);
    expect(exported.attachments[0].path).toMatch(new RegExp(`^attachments/${note.id}/[0-9a-f-]+-caf_\\.jpg$`));

    const file = await agent.get(exported.attachments[0].url).buffer(true);
    expect((file.body as Buffer).toString()).toBe('jpeg-bytes');
  });
});

describe('import notes', () => {
  it('creates notes and labels in one request and returns their ids in order', async () => {
    const { agent } = await createUserAndLogin();
    await agent.post('/api/labels').send({ name: 'Errands' });

    const res = await agent.post('/api/import/notes').send({
      notes: [
        {
          title: 'Shopping',
          items: [
            { text: 'Milk', checked: false },
            { text: 'Bread', checked: true },
          ],
          color: 'blue',
          pinned: true,
          createdAt: '2023-11-14T22:13:20.000Z',
          labels: ['errands', 'New one'],
        },
        { title: 'Plain', content: 'hello', color: 'not-a-color', archived: true },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.noteIds).toHaveLength(2);

    const active = (await agent.get('/api/notes')).body.notes;
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ id: res.body.noteIds[0], title: 'Shopping', isChecklist: true, pinned: true, color: 'blue' });
    expect(active[0].items.map((i: { text: string }) => i.text)).toEqual(['Milk', 'Bread']);
    expect(active[0].createdAt).toBe('2023-11-14T22:13:20.000Z');
    expect(active[0].labelIds).toHaveLength(2);

    const archived = (await agent.get('/api/notes?view=archive')).body.notes;
    expect(archived[0]).toMatchObject({ id: res.body.noteIds[1], title: 'Plain', color: 'default' });

    // The existing "Errands" label was reused (case-insensitively), not duplicated.
    const labels = (await agent.get('/api/labels')).body.labels.map((l: { name: string }) => l.name).sort();
    expect(labels).toEqual(['Errands', 'New one']);
  });

  it('rejects empty and oversized batches', async () => {
    const { agent } = await createUserAndLogin();
    expect((await agent.post('/api/import/notes').send({ notes: [] })).status).toBe(400);
    const many = Array.from({ length: 26 }, (_, i) => ({ title: `n${i}` }));
    expect((await agent.post('/api/import/notes').send({ notes: many })).status).toBe(400);
  });
});

describe('Google Takeout parsing', () => {
  it('recognises Keep note files', () => {
    expect(isKeepNoteJson('Takeout/Keep/Shopping.json')).toBe(true);
    expect(isKeepNoteJson('Takeout/Keep/photo.jpg')).toBe(false);
    expect(isKeepNoteJson('Takeout/Drive/thing.json')).toBe(false);
  });

  it('maps a checklist note with labels, colour, timestamps and attachments', () => {
    const result = parseKeepNote(
      'Takeout/Keep/note1.json',
      JSON.stringify({
        title: 'Shopping',
        listContent: [{ text: 'Milk', isChecked: false }, { text: 'Bread', isChecked: true }, { isChecked: true }],
        color: 'DARKBLUE',
        isPinned: true,
        labels: [{ name: 'Errands' }, { name: '  ' }],
        attachments: [{ filePath: 'IMG_1.jpg', mimetype: 'image/jpeg' }, { filePath: 'voice.3gp' }],
        userEditedTimestampUsec: 1_700_000_000_000_000,
      }),
    );
    expect(result.kind).toBe('note');
    if (result.kind !== 'note') return;
    expect(result.parsed.note).toMatchObject({
      title: 'Shopping',
      content: '',
      items: [
        { text: 'Milk', checked: false },
        { text: 'Bread', checked: true },
      ],
      color: 'blue',
      pinned: true,
      archived: false,
      createdAt: '2023-11-14T22:13:20.000Z',
      updatedAt: '2023-11-14T22:13:20.000Z',
      labels: ['Errands'],
    });
    expect(result.parsed.attachments).toEqual([
      { fileName: 'IMG_1.jpg', mimeType: 'image/jpeg' },
      { fileName: 'voice.3gp', mimeType: 'audio/3gpp' },
    ]);
  });

  it('skips trashed notes and reports unparseable ones', () => {
    expect(parseKeepNote('Takeout/Keep/a.json', JSON.stringify({ title: 'x', isTrashed: true })).kind).toBe('trashed');
    expect(parseKeepNote('Takeout/Keep/b.json', '{nope')).toEqual({ kind: 'error', message: 'Could not parse b.json' });
  });
});
