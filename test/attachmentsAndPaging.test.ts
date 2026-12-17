import { describe, it, expect } from 'vitest';
import { createUserAndLogin } from './helpers.js';
import { db } from '../server/db/client.js';
import { notes, noteLabels } from '../server/db/tables.js';
import { chunk } from '../server/lib/attachments.js';

type Agent = Awaited<ReturnType<typeof createUserAndLogin>>['agent'];

async function createNote(agent: Agent, title: string): Promise<string> {
  const res = await agent.post('/api/notes').send({ title, blocks: [], color: 'default' });
  expect(res.status).toBe(201);
  return res.body.note.id as string;
}

function upload(agent: Agent, noteId: string, body: Buffer, headers: Record<string, string> = {}) {
  let req = agent
    .post(`/api/notes/${noteId}/attachments`)
    .set('Content-Type', headers['Content-Type'] ?? 'image/png')
    .set('X-Filename', headers['X-Filename'] ?? encodeURIComponent('photo of me.png'));
  if (headers['X-Waveform-Peaks']) req = req.set('X-Waveform-Peaks', headers['X-Waveform-Peaks']);
  return req.send(body);
}

describe('raw-body attachment upload', () => {
  it('stores the body, keeps the decoded filename and serves it back', async () => {
    const { agent } = await createUserAndLogin();
    const noteId = await createNote(agent, 'with photo');
    const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));

    const res = await upload(agent, noteId, bytes);
    expect(res.status).toBe(201);
    expect(res.body.attachment).toMatchObject({ kind: 'image', name: 'photo of me.png', mimeType: 'image/png', sizeBytes: 1000 });

    const file = await agent.get(res.body.attachment.url).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers['accept-ranges']).toBe('bytes');
    expect(Buffer.compare(file.body as Buffer, bytes)).toBe(0);
  });

  it('keeps waveform peaks for audio and ignores them for other kinds', async () => {
    const { agent } = await createUserAndLogin();
    const noteId = await createNote(agent, 'recording');
    const res = await upload(agent, noteId, Buffer.from('fake-webm'), {
      'Content-Type': 'audio/webm',
      'X-Filename': 'rec.webm',
      'X-Waveform-Peaks': JSON.stringify([0.1, 2, -1, 'x']),
    });
    expect(res.status).toBe(201);
    expect(res.body.attachment.waveformPeaks).toEqual([0.1, 1, 0]);
  });

  it('rejects types other than image/video/audio, and SVG', async () => {
    const { agent } = await createUserAndLogin();
    const noteId = await createNote(agent, 'n');
    expect((await upload(agent, noteId, Buffer.from('x'), { 'Content-Type': 'application/pdf' })).status).toBe(400);
    expect((await upload(agent, noteId, Buffer.from('<svg/>'), { 'Content-Type': 'image/svg+xml' })).status).toBe(400);
  });

  it("won't upload to someone else's note", async () => {
    const alice = await createUserAndLogin();
    const bob = await createUserAndLogin();
    const noteId = await createNote(alice.agent, 'mine');
    expect((await upload(bob.agent, noteId, Buffer.from('x'))).status).toBe(404);
  });
});

describe('attachment byte ranges', () => {
  it('answers Range requests with 206 and the requested slice', async () => {
    const { agent } = await createUserAndLogin();
    const noteId = await createNote(agent, 'video');
    const bytes = Buffer.from('0123456789abcdefghij');
    const { body } = await upload(agent, noteId, bytes, { 'Content-Type': 'video/mp4', 'X-Filename': 'v.mp4' });
    const url = body.attachment.url as string;

    const mid = await agent.get(url).set('Range', 'bytes=5-9').buffer(true);
    expect(mid.status).toBe(206);
    expect(mid.headers['content-range']).toBe('bytes 5-9/20');
    expect((mid.body as Buffer).toString()).toBe('56789');

    const suffix = await agent.get(url).set('Range', 'bytes=-3').buffer(true);
    expect(suffix.status).toBe(206);
    expect((suffix.body as Buffer).toString()).toBe('hij');

    const open = await agent.get(url).set('Range', 'bytes=18-').buffer(true);
    expect((open.body as Buffer).toString()).toBe('ij');

    const past = await agent.get(url).set('Range', 'bytes=50-60');
    expect(past.status).toBe(416);
    expect(past.headers['content-range']).toBe('bytes */20');
  });
});

describe('large libraries', () => {
  it('lists, pages and label-filters more than 100 notes (D1 allows 100 query parameters)', async () => {
    const { user, agent } = await createUserAndLogin();
    const work = (await agent.post('/api/labels').send({ name: 'Work' })).body.label.id as string;
    const urgent = (await agent.post('/api/labels').send({ name: 'Urgent' })).body.label.id as string;

    const base = Date.now();
    const rows = Array.from({ length: 150 }, (_, i) => ({
      id: crypto.randomUUID(),
      userId: user.id,
      title: `note ${i}`,
      position: base + i,
    }));
    // Inserted in small chunks: one multi-row insert would bind far more than D1's 100 parameters.
    for (const part of chunk(rows, 4)) await db.insert(notes).values(part);
    // Every note is Work; every third is also Urgent.
    const links = [
      ...rows.map((r) => ({ noteId: r.id, labelId: work })),
      ...rows.filter((_, i) => i % 3 === 0).map((r) => ({ noteId: r.id, labelId: urgent })),
    ];
    for (const part of chunk(links, 45)) await db.insert(noteLabels).values(part);
    const withFile = rows[149].id;
    await upload(agent, withFile, Buffer.from('img'));

    const all = await agent.get('/api/notes');
    expect(all.status).toBe(200);
    expect(all.body.notes).toHaveLength(150);
    const byId = new Map(all.body.notes.map((n: { id: string }) => [n.id, n]));
    expect((byId.get(rows[0].id) as { labelIds: string[] }).labelIds).toHaveLength(2);
    expect((byId.get(rows[1].id) as { labelIds: string[] }).labelIds).toEqual([work]);
    expect((byId.get(withFile) as { attachments: unknown[] }).attachments).toHaveLength(1);

    const first = await agent.get('/api/notes?limit=40');
    const rest = await agent.get('/api/notes?offset=40');
    expect(first.body.notes).toHaveLength(40);
    expect(rest.body.notes).toHaveLength(110);
    const ids = [...first.body.notes, ...rest.body.notes].map((n: { id: string }) => n.id);
    expect(new Set(ids).size).toBe(150);
    // Labels come back for every paged note, not just the first page.
    expect(rest.body.notes.every((n: { labelIds: string[] }) => n.labelIds.includes(work))).toBe(true);

    const any = await agent.get(`/api/notes?label=${work}&label=${urgent}&labelMatch=any`);
    expect(any.body.notes).toHaveLength(150);
    const both = await agent.get(`/api/notes?label=${work}&label=${urgent}&labelMatch=all`);
    expect(both.body.notes).toHaveLength(50);
  });
});
