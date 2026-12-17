// Import from Evernote (.enex), end to end: create a job, upload the files in chunks, read the imported notebook,
// pages, tasks and files back from the database. Also: bad and hostile files, one import at a time, cancel, idle upload.
import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { pageFragments } from '../shared/pageDoc.ts';

const SAMPLE = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'evernote', 'sample.enex'));

let app: TestApp;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ev: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let enex: any;
let defaults: Record<string, number>;
let enexDefaults: Record<string, number>;

before(async () => {
  app = await startTestApp();
  ev = await import('../server/evernote.ts');
  enex = await import('../server/enex.ts');
  defaults = { ...ev.limits };
  enexDefaults = { ...enex.enexLimits };
});
after(async () => {
  ev.resetEvernote();
  await app.close();
});
beforeEach(async () => {
  ev.resetEvernote();
  Object.assign(ev.limits, defaults);
  Object.assign(enex.enexLimits, enexDefaults);
  (await import('../server/ratelimit.ts')).resetRateLimits();
});

const db = async () => (await import('../server/db.ts')).db;

function upload(who: TestUser, id: string, n: number, offset: number, body: Buffer | string, last = false) {
  return fetch(`${app.origin}/api/import/evernote/jobs/${id}/files/${n}?offset=${offset}${last ? '&last=1' : ''}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${who.token}`, 'content-type': 'application/octet-stream' },
    body: typeof body === 'string' ? body : new Uint8Array(body),
  });
}

async function start(who: TestUser, files: { name: string; size: number }[]) {
  return app.call('POST', '/import/evernote', who.token, { workspaceId: who.wsId, files });
}

async function waitForJob(who: TestUser, id: string) {
  for (let i = 0; i < 400; i++) {
    const r = await app.call('GET', `/import/evernote/jobs/${id}`, who.token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    if (r.data.status !== 'running') return r.data;
    await new Promise((res) => setTimeout(res, 25));
  }
  assert.fail('the import did not finish');
}

/** Import whole files (one chunk each) and wait for the job. */
async function importFiles(who: TestUser, files: { name: string; data: string | Buffer }[]) {
  const s = await start(who, files.map((f) => ({ name: f.name, size: Buffer.byteLength(f.data) })));
  assert.equal(s.status, 202, JSON.stringify(s.data));
  for (const [n, f] of files.entries()) {
    const r = await upload(who, s.data.id, n, 0, f.data, true);
    assert.equal(r.status, 200, await r.text());
  }
  return waitForJob(who, s.data.id);
}

const ydocOf = (p: Record<string, unknown>) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, new Uint8Array(p.ydoc as Buffer));
  return d;
};
const docOf = (p: Record<string, unknown>) => pageFragments(ydocOf(p)).map((f) => f.toString()).join('');
const notebookNames = async (who: TestUser) => ((await db()).prepare('SELECT name FROM notebooks WHERE workspace_id = ? ORDER BY position').all(who.wsId) as { name: string }[]).map((n) => n.name);

test('a sample export: notebook named after the file, notes → pages with their dates, to-dos → tasks, images + attachments → files', async () => {
  const me = await app.signUp('EnexMe');
  const other = await app.signUp('EnexOther');
  const s = await start(me, [{ name: 'sample.enex', size: SAMPLE.length }]);
  assert.equal(s.status, 202, JSON.stringify(s.data));
  const id = s.data.id;
  assert.equal(s.data.kind, 'evernote');
  assert.equal(s.data.status, 'running');

  // Someone else can't see, feed or cancel it.
  assert.equal((await app.call('GET', `/import/evernote/jobs/${id}`, other.token)).status, 404);
  assert.equal((await upload(other, id, 0, 0, SAMPLE)).status, 404);
  assert.equal((await app.call('POST', `/import/evernote/jobs/${id}/cancel`, other.token)).status, 404);

  // Two chunks; a chunk at the wrong offset is refused, the same chunk again (a retry) is accepted and ignored.
  const half = Math.floor(SAMPLE.length / 2);
  assert.equal((await upload(me, id, 0, 10, SAMPLE.subarray(10, half))).status, 409);
  assert.equal((await upload(me, id, 1, 0, SAMPLE)).status, 404, 'no such file');
  let r = await upload(me, id, 0, 0, SAMPLE.subarray(0, half));
  assert.equal(r.status, 200, await r.text());
  r = await upload(me, id, 0, 0, SAMPLE.subarray(0, half));
  assert.equal(r.status, 200, 'a retried chunk');
  assert.equal((await r.json()).files[0].received, half);
  assert.equal((await upload(me, id, 0, half, Buffer.concat([SAMPLE.subarray(half), Buffer.from('xx')]), true)).status, 413, 'more than the size given');
  r = await upload(me, id, 0, half, SAMPLE.subarray(half), true);
  assert.equal(r.status, 200, await r.text());

  const job = await waitForJob(me, id);
  assert.equal(job.status, 'done', JSON.stringify(job));
  assert.equal(job.incomplete, false);
  assert.deepEqual(job.notebooks, { total: 1, done: 1 });
  assert.deepEqual(job.pages, { total: 2, done: 2 });
  assert.equal(job.images, 1);
  assert.equal(job.attachments, 1);
  assert.equal(job.tasks, 2);
  assert.deepEqual(job.bytes, { total: SAMPLE.length, uploaded: SAMPLE.length, processed: SAMPLE.length });
  assert.deepEqual(job.warnings, []);
  assert.equal((await upload(me, id, 0, SAMPLE.length, 'x', true)).status, 409, 'the job has ended');

  // One private notebook "sample" with one section "Notes"; the pages in the export's order, with its dates.
  const d = await db();
  const [nb] = d.prepare("SELECT * FROM notebooks WHERE workspace_id = ? AND name = 'sample'").all(me.wsId) as Record<string, string>[];
  assert.ok(nb, JSON.stringify(await notebookNames(me)));
  assert.equal(nb.visibility, 'private');
  assert.equal(nb.created_by, me.user.id);
  assert.deepEqual(job.imported, [{ id: nb.id, name: 'sample' }]);
  const sections = d.prepare('SELECT * FROM sections WHERE notebook_id = ?').all(nb.id) as Record<string, string>[];
  assert.deepEqual(sections.map((x) => x.name), ['Notes']);
  const pages = d.prepare('SELECT * FROM pages WHERE section_id = ? ORDER BY position').all(sections[0].id) as Record<string, unknown>[];
  assert.deepEqual(pages.map((p) => [p.title, p.created_at, p.updated_at]), [
    ['Weekly sync', '2023-10-05T14:30:00.000Z', '2023-10-06T09:00:00.000Z'],
    ['Escaped content', '2022-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'],
  ]);
  const [weekly, escaped] = pages;

  // Content: tags line first, headings, marks, link, lists, table, rule, code block, encrypted placeholder.
  const xml = docOf(weekly);
  assert.match(xml, /<paragraph>Tags: work, meetings<\/paragraph>/);
  assert.match(xml, /<heading level="1">Plan (&amp;|&) goals<\/heading>/);
  assert.match(xml, /<bold>/);
  assert.match(xml, /<italic>/);
  assert.match(xml, /<underline>/);
  assert.match(xml, /<strike>/);
  assert.match(xml, /<link [^>]*href="https:\/\/example.com\/x"/);
  assert.match(xml, /<bulletList><listItem><paragraph>first/i);
  assert.match(xml, /<orderedList[^>]*><listItem><paragraph>one/i);
  assert.match(xml, /<table><tableRow><tableHeader[^>]*><paragraph>Name<\/paragraph>/i);
  assert.match(xml, /<horizontalRule/i);
  assert.match(xml, /<codeBlock[^>]*>let x = 1;\nlet y = 2;<\/codeBlock>/i);
  assert.match(xml, /\[Encrypted Evernote content not imported\]/);
  assert.doesNotMatch(xml, /<script|alert|javascript:|evernote-res:|onenote-res:|onenote-todo:/i);
  assert.match(xml, /bad link/, 'an unsafe link loses the link, the text stays');
  assert.match(String(weekly.text), /Plan & goals/, 'indexed for search');
  assert.match(docOf(escaped), /A plain note with (&lt;|<)escaped(&gt;|>) text\./);

  // To-dos → real tasks (done kept), linked by taskRef.
  const tasks = d.prepare('SELECT * FROM tasks WHERE page_id = ? ORDER BY title').all(weekly.id) as Record<string, string>[];
  assert.deepEqual(tasks.map((t) => [t.title, t.status]), [['Book the room', 'done'], ['Send the minutes', 'open']]);
  for (const t of tasks) assert.match(xml, new RegExp(`<taskRef taskId="${t.id}">`, 'i'));

  // <en-media> image → a picture, a PDF → an attachment card; stored under fresh ids.
  const files = d.prepare('SELECT * FROM files WHERE page_id = ? ORDER BY ext').all(weekly.id) as Record<string, string | number>[];
  assert.deepEqual(files.map((f) => [f.ext, f.mime]), [['.pdf', 'application/pdf'], ['.png', 'image/png']]);
  assert.equal(files[0].name, 'Q4 plan.pdf');
  const { storedPath } = await import('./helpers/storage.ts');
  for (const f of files) assert.ok(fs.existsSync(await storedPath(String(f.id))));
  assert.match(xml, new RegExp(`<image [^>]*src="/uploads/${files[1].id}.png"`, 'i'));
  assert.match(xml, new RegExp(`<fileAttachment [^>]*name="Q4 plan.pdf"[^>]*url="/uploads/${files[0].id}.pdf"`, 'i'));
});

test('several files: an oversized note is skipped and named, an XXE file is refused, a cut-off file keeps its notes', async () => {
  const me = await app.signUp('EnexMany');
  enex.enexLimits.maxContentChars = 2000;
  const note = (title: string, body: string) => `<note><title>${title}</title><content><![CDATA[<en-note>${body}</en-note>]]></content></note>`;
  const job = await importFiles(me, [
    { name: 'Big notes.enex', data: `<?xml version="1.0"?><en-export>${note('Huge', 'x'.repeat(5000))}${note('Small', '<div>fine</div>')}</en-export>` },
    { name: 'xxe.enex', data: `<?xml version="1.0"?><!DOCTYPE en-export [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><en-export>${note('&xxe;', '&xxe;')}</en-export>` },
    { name: 'cut.ENEX', data: `<en-export>${note('Kept', '<div>kept</div>')}<note><title>Lost` },
    { name: 'empty.enex', data: '<en-export></en-export>' },
  ]);
  assert.equal(job.status, 'done', JSON.stringify(job));
  assert.equal(job.incomplete, true);
  assert.deepEqual(job.notebooks, { total: 4, done: 4 });
  const w = job.warnings.join('\n');
  assert.match(w, /“Huge” in “Big notes” couldn't be imported \(its text is larger than/);
  assert.match(w, /“xxe\.enex” was not imported: it declares XML entities or a DTD/);
  assert.match(w, /“cut\.ENEX” isn't a complete Evernote export .*first 1 notes were imported/);
  assert.match(w, /“empty\.enex” has no notes/);
  assert.deepEqual(job.imported.map((n: { name: string }) => n.name), ['Big notes', 'cut (incomplete)']);
  const d = await db();
  for (const n of job.imported) assert.equal((d.prepare('SELECT name FROM notebooks WHERE id = ?').get(n.id) as { name: string }).name, n.name);
  assert.ok(!(await notebookNames(me)).some((n) => /xxe/.test(n)), 'no notebook from the refused file');
  const titles = d.prepare('SELECT p.title FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ? AND n.name IN (?, ?) ORDER BY p.title').all(me.wsId, 'Big notes', 'cut (incomplete)') as { title: string }[];
  assert.deepEqual(titles.map((t) => t.title), ['Kept', 'Small']);
  assert.doesNotMatch(JSON.stringify(d.prepare('SELECT text FROM pages').all()), /root:x:0/);
});

test('bad requests: no files, not .enex, too many, too large, not a member, a viewer, signed out', async () => {
  const me = await app.signUp('EnexBad');
  assert.equal((await start(me, [])).status, 400);
  assert.equal((await start(me, [{ name: 'notes.zip', size: 10 }])).status, 400);
  assert.equal((await start(me, [{ name: 'a.enex', size: 0 }])).status, 400);
  assert.equal((await app.call('POST', '/import/evernote', me.token, { files: [{ name: 'a.enex', size: 1 }] })).status, 400, 'no workspace');
  ev.limits.maxFiles = 2;
  assert.equal((await start(me, [1, 2, 3].map((i) => ({ name: `${i}.enex`, size: 1 })))).status, 400);
  ev.limits.maxUploadBytes = 100;
  assert.equal((await start(me, [{ name: 'a.enex', size: 101 }])).status, 413);
  const stranger = await app.signUp('EnexStranger');
  const body = { workspaceId: me.wsId, files: [{ name: 'a.enex', size: 1 }] };
  assert.equal((await app.call('POST', '/import/evernote', stranger.token, body)).status, 404);
  await app.call('POST', `/workspaces/${me.wsId}/members`, me.token, { email: stranger.user.email, role: 'viewer' });
  assert.equal((await app.call('POST', '/import/evernote', stranger.token, body)).status, 403, 'a viewer');
  assert.equal((await app.call('POST', '/import/evernote', undefined, body)).status, 401);
  // Refused requests never took an import slot or the hourly budget (3 an hour): a real one still starts.
  const ok = await start(me, [{ name: 'a.enex', size: 1 }]);
  assert.equal(ok.status, 202);
  assert.equal((await app.call('POST', `/import/evernote/jobs/${ok.data.id}/cancel`, me.token)).status, 200);
  await waitForJob(me, ok.data.id);
});

test('one Evernote import at a time; cancel keeps what arrived and frees the slot', async () => {
  const me = await app.signUp('EnexCancel');
  const other = await app.signUp('EnexWaiting');
  const s = await start(me, [{ name: 'a.enex', size: SAMPLE.length }, { name: 'b.enex', size: 100 }]);
  assert.equal(s.status, 202);
  const busy = await start(other, [{ name: 'c.enex', size: 10 }]);
  assert.equal(busy.status, 429);
  assert.ok(busy.data.error);
  assert.equal((await upload(me, s.data.id, 0, 0, SAMPLE, true)).status, 200);
  // Wait until file a is in, then cancel before b arrives.
  for (let i = 0; i < 400 && !(await app.call('GET', `/import/evernote/jobs/${s.data.id}`, me.token)).data.files[0].done; i++) await new Promise((res) => setTimeout(res, 25));
  const c = await app.call('POST', `/import/evernote/jobs/${s.data.id}/cancel`, me.token);
  assert.equal(c.status, 200);
  const job = await waitForJob(me, s.data.id);
  assert.equal(job.status, 'cancelled');
  assert.equal(job.pages.done, 2);
  assert.ok(job.warnings.some((w: string) => /“b\.enex” didn't finish uploading/.test(w)), JSON.stringify(job.warnings));
  assert.equal((await upload(me, s.data.id, 1, 0, 'x'.repeat(100), true)).status, 409);
  assert.ok((await notebookNames(me)).includes('a'), 'a finished file stays as it is');
  // The job shows "cancelled" before its cleanup ends and frees the slot: wait for its queued work (finish) first.
  await ev.settledEvernote(s.data.id);
  (await import('../server/ratelimit.ts')).resetRateLimits(); // the per-user budget; the server-wide slot was freed by the job
  assert.equal((await start(other, [{ name: 'c.enex', size: 10 }])).status, 202);
});

test('an upload that stops ends the import with what it has', async () => {
  const me = await app.signUp('EnexIdle');
  ev.limits.uploadIdleMs = 100;
  const s = await start(me, [{ name: 'slow.enex', size: SAMPLE.length }]);
  assert.equal((await upload(me, s.data.id, 0, 0, SAMPLE.subarray(0, 100))).status, 200);
  const job = await waitForJob(me, s.data.id);
  assert.equal(job.status, 'partial');
  assert.equal(job.error, 'The upload stopped before all files arrived');
  assert.ok(job.warnings.some((w: string) => /“slow\.enex” didn't finish uploading/.test(w)));
  assert.deepEqual(job.imported, []);
});
