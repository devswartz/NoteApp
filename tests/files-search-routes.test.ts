// The search for uses of a file, and the collection of kept files, by their routes (server/data/files/scan.ts):
//   old     as before scan.ts: every row read, page by page;
//   read    every row read, in batches limited by rows and bytes;
//   filter  the database returns only the rows that contain a candidate id.
// All three must give exactly the same answer on the same data. Made-up data only.
// Also here: the time limit (one budget for collection and search; on Postgres a single slow statement is ended by
// the database), and the waiting times of the "decide again" job after a search that ran out of time.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { runSync } from '../server/platform/db/dual.ts';

const PG = process.env.DB_DRIVER === 'postgres';
const SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_SEARCH_MS', 'PURGE_FILES_SEARCH'];
const HOUR = 3600_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let purge: typeof import('../server/data/files/purge.ts');
let scan: typeof import('../server/data/files/scan.ts');
let decide: typeof import('../server/data/files/decide.ts');
let collab: typeof import('../server/collab.ts');
let tuning: typeof import('../server/data/files/scan.ts').searchTuning;
let defaults: typeof import('../server/data/files/scan.ts').searchTuning;

before(async () => {
  for (const k of SETTINGS) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  scan = await import('../server/data/files/scan.ts');
  decide = await import('../server/data/files/decide.ts');
  collab = await import('../server/collab.ts');
  tuning = scan.searchTuning;
  defaults = { ...tuning };
});
after(() => app.close());
beforeEach(() => {
  for (const k of SETTINGS) delete process.env[k];
  Object.assign(tuning, defaults);
  Object.assign(scan.scanHooks, { where: null, before: null });
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
});

interface Place {
  ws: string;
  section: string;
}
async function place(u: TestUser, name: string): Promise<Place> {
  const ws = (await app.call('POST', '/workspaces', u.token, { name })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const section = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Section' })).data.id as string;
  return { ws, section };
}
const pageIn = async (u: TestUser, section: string, title = 'Page') => (await app.call('POST', `/sections/${section}/pages`, u.token, { title })).data.id as string;
function write(pageId: string, text: string) {
  collab.editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}
/** A page document as stored, with `text` in it. */
function docBytes(text: string, paragraphs = 3): Buffer {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment('default');
  for (let i = 0; i < paragraphs; i++) {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`Paragraph ${i}. Lorem ipsum dolor sit amet. ${i === 1 ? text : ''}`)]);
    frag.push([p]);
  }
  const out = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return out;
}
async function uploadTo(u: TestUser, ws: string, pageId: string): Promise<{ id: string; url: string }> {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${pageId}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  return (await r.json()) as { id: string; url: string };
}
/** A file kept earlier: no page, no workspace, the mark (how files get the mark is covered elsewhere). */
async function keptFile(u: TestUser): Promise<string> {
  const r = await fetch(`${app.origin}/api/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const { id } = (await r.json()) as { id: string };
  assert.match(id, /^[0-9a-f]{32}$/, 'a file id is 32 lower-case hex characters');
  db.prepare('UPDATE files SET detached_at = ? WHERE id = ? AND workspace_id IS NULL AND page_id IS NULL').run(new Date().toISOString(), id);
  return id;
}
const fileRow = (id: string) => db.prepare('SELECT * FROM files WHERE id = ?').get(id) as Record<string, unknown> | undefined;
const sorted = (v: Iterable<string>) => [...v].sort();

test('old, read and filter give the same answer on mixed data: search, collection for pages, collection for a workspace', { timeout: 300_000 }, async () => {
  const u = await app.signUp('Alice');
  const going = await place(u, 'Going'); // the workspace the collections are asked about
  const staying = await place(u, 'Staying');
  const now = new Date().toISOString();
  const setPage = db.prepare('UPDATE pages SET ydoc = ?, text = ?, title = ? WHERE id = ?');
  const version = db.prepare("INSERT INTO page_versions (id, page_id, ydoc, title, author_id, reason, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?, 'auto', ?, ?)");
  const newTask = async (ws: string, body: Record<string, unknown>) => {
    const r = await app.call('POST', `/workspaces/${ws}/tasks`, u.token, body);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.id as string;
  };

  // Plain pages on both sides, so that the rows naming a file are few among many.
  const goingPages: string[] = [];
  const stayingPages: string[] = [];
  for (let i = 0; i < 14; i++) {
    goingPages.push(await pageIn(u, going.section, `Going ${i}`));
    stayingPages.push(await pageIn(u, staying.section, `Staying ${i}`));
  }
  for (const [n, id] of [...goingPages, ...stayingPages].entries()) {
    setPage.run(docBytes(`nothing here ${n}`), `nothing here ${n}`, `Plain ${n}`, id);
    version.run(crypto.randomUUID(), id, docBytes(`older ${n}`), `Plain ${n}`, u.user.id, now, now);
  }

  // Kept files, each named in one kind of place (or nowhere).
  const kinds = [
    'going page document',
    'going page text',
    'going page version',
    'going task without a page',
    'going flow node',
    'staying page document',
    'staying page version',
    'staying task notes',
    'nowhere',
    'going page document, inside a longer hex run',
    'staying page text, in upper case',
    'going task on a page',
    'going page title',
    'staying page document, between zero bytes and backslashes',
    'going page version, twice',
  ] as const;
  type Kind = (typeof kinds)[number];
  const files: { id: string; kind: Kind }[] = [];
  for (let round = 0; round < 2; round++) for (const kind of kinds) files.push({ id: await keptFile(u), kind });
  const graph = await app.call('POST', `/workspaces/${going.ws}/flow/graphs`, u.token, { name: 'Graph', description: '' });
  assert.equal(graph.status, 200, JSON.stringify(graph.data));
  let g = 0;
  let s = 0;
  for (const f of files) {
    const gp = goingPages[g++ % goingPages.length];
    const sp = stayingPages[s++ % stayingPages.length];
    switch (f.kind) {
      case 'going page document':
        db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(docBytes(`see /api/files/${f.id}`), gp);
        break;
      case 'going page text':
        db.prepare('UPDATE pages SET text = ? WHERE id = ?').run(`see ${f.id} here`, gp);
        break;
      case 'going page version':
        version.run(crypto.randomUUID(), gp, docBytes(`was /api/files/${f.id}`), 'v', u.user.id, now, now);
        break;
      case 'going page version, twice':
        version.run(crypto.randomUUID(), gp, docBytes(`was ${f.id}`), 'v', u.user.id, now, now);
        version.run(crypto.randomUUID(), gp, docBytes(`and again ${f.id}`), 'v', u.user.id, now, now);
        break;
      case 'going task without a page':
        await newTask(going.ws, { title: 'task', description: `file ${f.id}` });
        break;
      case 'going task on a page':
        await newTask(going.ws, { title: `on page ${f.id}`, pageId: gp });
        break;
      case 'going flow node': {
        const b = await app.call('POST', `/flow/graphs/${graph.data.id}/batch`, u.token, { ops: [{ op: 'create_node', ref: '$n', node: { name: 'Service', type: 'service', description: `doc ${f.id}` } }] });
        assert.equal(b.status, 200, JSON.stringify(b.data));
        break;
      }
      case 'going page title':
        db.prepare('UPDATE pages SET title = ? WHERE id = ?').run(`Title ${f.id}`, gp);
        break;
      case 'staying page document':
        db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(docBytes(`see /api/files/${f.id}`), sp);
        break;
      case 'staying page version':
        version.run(crypto.randomUUID(), sp, docBytes(`was /api/files/${f.id}`), 'v', u.user.id, now, now);
        break;
      case 'staying task notes': {
        const id = await newTask(staying.ws, { title: 'task' });
        db.prepare('UPDATE tasks SET notes = ? WHERE id = ?').run(`notes ${f.id}`, id);
        break;
      }
      case 'nowhere':
        break;
      case 'going page document, inside a longer hex run':
        db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(docBytes(`run abc${f.id}def0 end`), gp);
        break;
      case 'staying page text, in upper case':
        db.prepare('UPDATE pages SET text = ? WHERE id = ?').run(`see ${f.id.toUpperCase()} here`, sp);
        break;
      case 'staying page document, between zero bytes and backslashes':
        db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(Buffer.concat([Buffer.from([0, 0, 255, 92, 92, 0, 39, 200]), Buffer.from(f.id), Buffer.from([92, 0, 255, 0])]), sp);
        break;
    }
  }
  // Rows without content, and large documents: 600 KB of bytes of every value with an id at the very end, and one
  // without any id.
  const empty = await pageIn(u, staying.section, 'Empty');
  db.prepare("UPDATE pages SET ydoc = NULL, text = '' WHERE id = ?").run(empty);
  const atEnd = await keptFile(u);
  const large = await pageIn(u, staying.section, 'Large');
  db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?').run(Buffer.concat([crypto.randomBytes(600_000), Buffer.from(atEnd)]), large);
  version.run(crypto.randomUUID(), large, crypto.randomBytes(300_000), 'v', u.user.id, now, now);
  // Flow history is gzipped: an id only there (the node is renamed afterwards, so only the history names it).
  const inHistory = await keptFile(u);
  const hist = await app.call('POST', `/flow/graphs/${graph.data.id}/batch`, u.token, { ops: [{ op: 'create_node', ref: '$h', node: { name: 'Old', type: 'service', description: `was ${inHistory}` } }] });
  assert.equal(hist.status, 200, JSON.stringify(hist.data));
  const node = db.prepare('SELECT id FROM flow_nodes WHERE graph_id = ? AND description LIKE ?').get(graph.data.id, `%${inHistory}%`) as { id: string };
  db.prepare("UPDATE flow_nodes SET description = 'renamed' WHERE id = ?").run(node.id);
  const packed = db.prepare('SELECT snapshot FROM flow_revisions WHERE graph_id = ? AND snapshot IS NOT NULL').all(graph.data.id) as { snapshot: Uint8Array }[];
  assert.ok(packed.some((r) => zlib.gunzipSync(r.snapshot).toString('latin1').includes(inHistory)), 'the id is in the gzipped history');

  const all = [...files.map((f) => f.id), atEnd, inHistory, crypto.randomUUID().replace(/-/g, ''), 'not-a-file-id'];
  const goingAll = (db.prepare('SELECT p.id FROM pages p WHERE p.section_id = ?').all(going.section) as { id: string }[]).map((r) => r.id);
  const answers = () => ({
    used: sorted(runSync(db, purge.filesStillUsed(all, new Set()))),
    usedFew: sorted(runSync(db, purge.filesStillUsed(all.slice(3, 7), new Set()))),
    fromPages: sorted(runSync(db, purge.purgeCandidates(goingAll, ''))),
    fromWorkspace: sorted(runSync(db, purge.namedByWorkspaces([going.ws]))),
  });

  tuning.route = 'old';
  const old = answers();
  // What the old search answers, said out loud, so that "the same" is not "the same nothing".
  const of = (...want: Kind[]) => sorted(files.filter((f) => want.includes(f.kind)).map((f) => f.id));
  const named: Kind[] = kinds.filter((k) => k !== 'nowhere' && k !== 'staying page text, in upper case');
  assert.deepEqual(old.used, sorted([...of(...named), atEnd, inHistory]), 'old search');
  assert.deepEqual(
    old.fromPages,
    of('going page document', 'going page text', 'going page version', 'going page version, twice', 'going page document, inside a longer hex run', 'going task on a page', 'going page title'),
    'old collection for the pages',
  );
  assert.deepEqual(old.fromWorkspace, sorted([...of('going task without a page', 'going task on a page', 'going flow node'), inHistory]), 'old collection for the workspace');

  // Every route, with the normal sizes and with tiny ones (every paging path: several key pages, several groups of
  // documents, a document larger than the byte limit travelling alone).
  const sizes: Partial<typeof tuning>[] = [{}, { docBytes: 2000, docRows: 3, filterDocRows: 2, keyRows: 5, textRows: 3 }];
  const blobFilters = PG ? (['escape', 'position', 'copy'] as const) : (['escape'] as const);
  const before = { statements: scan.scanHooks.statements };
  for (const size of sizes)
    for (const route of ['read', 'filter'] as const)
      for (const blobFilter of route === 'filter' ? blobFilters : (['escape'] as const)) {
        Object.assign(tuning, defaults, size, { route, blobFilter });
        assert.deepEqual(answers(), old, `route ${route}, ${blobFilter}, sizes ${JSON.stringify(size)}`);
      }
  // And what `auto` picks by itself on this database, at both sides of its threshold.
  for (const filterMaxIds of [1, 1000]) {
    Object.assign(tuning, defaults, { route: null, filterMaxIds });
    assert.deepEqual(answers(), old, `auto, filter up to ${filterMaxIds} ids`);
  }
  assert.ok(scan.scanHooks.statements > before.statements, 'the new routes ran');
});

test('the filter brings only rows that name a candidate to the server; the read route brings documents in groups limited by bytes', async () => {
  const u = await app.signUp('Bea');
  const w = await place(u, 'Many');
  const wanted = await keptFile(u);
  const pages: string[] = [];
  for (let i = 0; i < 12; i++) pages.push(await pageIn(u, w.section, `P ${i}`));
  for (const [n, id] of pages.entries()) db.prepare('UPDATE pages SET ydoc = ?, text = ? WHERE id = ?').run(docBytes(n === 7 ? `file ${wanted}` : `none ${n}`, 40), 'text', id);
  const run = (route: 'read' | 'filter') => {
    Object.assign(tuning, defaults, { route });
    Object.assign(scan.scanHooks, { statements: 0, rows: 0, bytes: 0 });
    const found = runSync(db, purge.purgeCandidates(pages, ''));
    assert.deepEqual(found, [wanted], route);
    return { rows: scan.scanHooks.rows, bytes: scan.scanHooks.bytes };
  };
  const read = run('read');
  const filter = run('filter');
  assert.ok(read.rows >= 12, `the read route brought every page (${read.rows} rows)`);
  assert.equal(filter.rows, 1, 'the filter brought the one page that names the file, and nothing after it was found');
  assert.ok(filter.bytes < read.bytes / 5, `document bytes: ${filter.bytes} with the filter, ${read.bytes} without`);

  // Bytes per group: with a limit of 10 KB and documents of about 3 KB, no group is larger than the limit.
  Object.assign(tuning, defaults, { route: 'read', docBytes: 10_000 });
  const sizesSeen: number[] = [];
  let last = 0;
  Object.assign(scan.scanHooks, { bytes: 0 });
  scan.scanHooks.before = () => {
    if (scan.scanHooks.bytes > last) sizesSeen.push(scan.scanHooks.bytes - last);
    last = scan.scanHooks.bytes;
  };
  runSync(db, purge.purgeCandidates(pages, ''));
  scan.scanHooks.before = null;
  assert.ok(sizesSeen.length >= 3, `the 12 documents travelled in several groups (${sizesSeen.join(', ')})`);
  assert.ok(sizesSeen.every((n) => n <= 10_000), `no group above the byte limit (${sizesSeen.join(', ')})`);
});

test('the collection and the search share one time budget: a collection that runs out of time keeps every file, the pages still go, and the job decides later', async () => {
  const u = await app.signUp('Cara');
  const w = await place(u, 'Slow');
  const page = await pageIn(u, w.section);
  const other = await pageIn(u, w.section, 'Stays');
  const attached = await uploadTo(u, w.ws, page);
  const onlyHere = await keptFile(u); // kept earlier, named only by the page that goes
  const alsoThere = await keptFile(u); // named by the page that stays too
  write(page, `${attached.url} ${onlyHere} ${alsoThere}`);
  write(other, `${alsoThere}`);
  assert.equal((await app.call('DELETE', `/pages/${page}`, u.token)).status, 200);

  // The time is up before the first statement of the collection.
  let waited = false;
  scan.scanHooks.before = () => {
    if (waited) return;
    waited = true;
    const end = Date.now() + 30;
    while (Date.now() < end);
  };
  process.env.PURGE_FILES_SEARCH_MS = '10';
  const r = await app.call('DELETE', `/trash/page/${page}`, u.token);
  delete process.env.PURGE_FILES_SEARCH_MS;
  scan.scanHooks.before = null;
  assert.equal(r.status, 200, `Delete forever succeeds: ${JSON.stringify(r.data)}`);
  assert.ok(waited, 'the collection ran');
  assert.equal(db.prepare('SELECT 1 AS x FROM pages WHERE id = ?').get(page), undefined, 'the page is gone');
  assert.ok(fileRow(attached.id), 'the attached file is kept: nothing was decided');
  assert.ok(fileRow(attached.id)?.decide_after, 'and waits for the job');
  assert.ok(fileRow(onlyHere), 'the kept file was not looked at: it stays for now');
  assert.ok(fileRow(onlyHere)?.decide_after, 'and is marked for the job: the page that named it is gone, no later deletion would collect it');
  assert.equal(fileRow(onlyHere)?.decide_why, 'trash', 'with the reason of this deletion');
  assert.ok(fileRow(alsoThere)?.decide_after, 'so is the other kept file the collection did not reach');

  const d = await decide.decideFilesAgain(new Date(Date.now() + HOUR));
  assert.equal(d.searchFailed, false, JSON.stringify(d));
  assert.equal(fileRow(attached.id), undefined, 'the job removed the attached file: nothing names it');
  assert.equal(fileRow(onlyHere), undefined, 'and the kept file that only the deleted page named');
  assert.ok(fileRow(alsoThere), 'a kept file that is still named stays');
});

test('kept files a collection did not reach are marked with the reason of its deletion; a 60-day mark never replaces another; without a reason nothing is written', async () => {
  const u = await app.signUp('Cleo');
  const w = await place(u, 'Reasons');
  const page = await pageIn(u, w.section);
  const a = await keptFile(u);
  const b = await keptFile(u);
  write(page, `${a} ${b}`);
  const clear = () => db.prepare('UPDATE files SET decide_after = NULL, decide_why = NULL WHERE detached_at IS NOT NULL').run();
  const late = () => {
    const budget = scan.newBudget(60_000);
    budget.deadline = Date.now() - 1;
    return budget;
  };
  const why = (id: string) => fileRow(id)?.decide_why ?? null;
  for (const route of ['read', 'filter'] as const) {
    Object.assign(tuning, defaults, { route });
    clear();
    assert.deepEqual(runSync(db, purge.purgeCandidates([page], '', late())), [], `${route}: nothing was found in no time`);
    assert.deepEqual([why(a), why(b)], [null, null], `${route}: no reason given, nothing written`);

    db.prepare("UPDATE files SET decide_after = ?, decide_why = 'trash' WHERE id = ?").run('2020-01-01T00:00:00.000Z', a);
    runSync(db, purge.purgeCandidates([page], '', late(), 'expiry'));
    assert.deepEqual([why(a), why(b)], ['trash', 'expiry'], `${route}: the 60-day removal marks what is unmarked only`);
    assert.equal(fileRow(a)?.decide_after, '2020-01-01T00:00:00.000Z', `${route}: and leaves the older mark's time`);

    clear();
    assert.deepEqual(runSync(db, purge.namedByWorkspaces([w.ws], late(), 'deletion')), [], `${route}: workspace collection, nothing found`);
    assert.deepEqual([why(a), why(b)], ['deletion', 'deletion'], `${route}: a workspace deletion marks them as its own`);
  }
  // A collection that finishes marks nothing: what it found is the caller's to decide.
  clear();
  assert.deepEqual(sorted(runSync(db, purge.purgeCandidates([page], '', scan.newBudget(60_000), 'trash'))), sorted([a, b]));
  assert.deepEqual([why(a), why(b)], [null, null], 'in time: no mark from the collection');
  db.prepare('DELETE FROM files WHERE id IN (?, ?)').run(a, b);
});

test('a search that runs out of time reports it, and the job then waits longer: 1 h, 2 h, 4 h, 8 h, 16 h, at most 24 h', async () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 50].map((n) => decide.nextDecideDelayMs(n) / HOUR), [1, 1, 2, 4, 8, 16, 24, 24, 24]);

  // A waiting file and a search that cannot finish in its time.
  const u = await app.signUp('Dora');
  const w = await place(u, 'Wait');
  const page = await pageIn(u, w.section);
  const f = await uploadTo(u, w.ws, page);
  write(page, f.url);
  assert.equal((await app.call('DELETE', `/pages/${page}`, u.token)).status, 200);
  purge.searchHooks.beforeTable = () => {
    throw new Error('test: a table could not be read');
  };
  assert.equal((await app.call('DELETE', `/trash/page/${page}`, u.token)).status, 200);
  purge.searchHooks.beforeTable = null;
  assert.ok(fileRow(f.id)?.decide_after, 'waiting');

  scan.scanHooks.before = () => {
    const end = Date.now() + 15;
    while (Date.now() < end);
  };
  process.env.PURGE_FILES_SEARCH_MS = '10';
  const slow = await decide.decideFilesAgain(new Date(Date.now() + HOUR));
  delete process.env.PURGE_FILES_SEARCH_MS;
  scan.scanHooks.before = null;
  assert.equal(slow.searchFailed, true, JSON.stringify(slow));
  assert.equal(slow.timedOut, true, 'the failure is a timeout');
  assert.ok(fileRow(f.id)?.decide_after, 'still waiting: nothing was decided');

  // Another failure is not a timeout: no longer wait.
  purge.searchHooks.beforeTable = () => {
    throw new Error('test: a table could not be read');
  };
  const broken = await decide.decideFilesAgain(new Date(Date.now() + HOUR));
  purge.searchHooks.beforeTable = null;
  assert.equal(broken.searchFailed, true);
  assert.equal(broken.timedOut, false);

  // The schedule: the first run only after a delay, then by the number of timeouts in a row; a good run resets it.
  const results = [slow, slow, slow, { ...slow, searchFailed: false, timedOut: false }, slow];
  const asked: number[] = [];
  let runs = 0;
  let stop = () => {};
  await new Promise<void>((done) => {
    stop = decide.startFileDecisions({
      firstDelayMs: 20,
      run: async () => results[runs++],
      delay: (timeouts) => {
        asked.push(timeouts);
        if (asked.length === results.length) done();
        return 1;
      },
    });
    assert.equal(runs, 0, 'nothing runs at the call itself');
  });
  stop();
  assert.deepEqual(asked, [1, 2, 3, 0, 1]);
  const ran = runs;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(runs, ran, 'stopped');

  const good = await decide.decideFilesAgain(new Date(Date.now() + HOUR));
  assert.equal(good.searchFailed, false);
  assert.equal(fileRow(f.id), undefined, 'decided in the end');
});

test('a deletion whose search for uses takes long says so in the log, with the time; a quick one does not', async () => {
  const u = await app.signUp('Fenna');
  const w = await place(u, 'Long hold');
  const quick = await pageIn(u, w.section);
  const slow = await pageIn(u, w.section, 'Slow');
  const a = await uploadTo(u, w.ws, quick);
  const b = await uploadTo(u, w.ws, slow);
  write(quick, a.url);
  write(slow, b.url);
  for (const p of [quick, slow]) assert.equal((await app.call('DELETE', `/pages/${p}`, u.token)).status, 200);

  // The limits are set here, so the test does not depend on how fast the machine is.
  const before = scan.searchTuning.slowMs;
  scan.scanHooks.slow = 0;
  scan.searchTuning.slowMs = 600_000;
  try {
    assert.equal((await app.call('DELETE', `/trash/page/${quick}`, u.token)).status, 200);
  } finally {
    scan.searchTuning.slowMs = before;
  }
  assert.equal(scan.scanHooks.slow, 0, 'no warning below the limit');

  scan.searchTuning.slowMs = 20;
  let waited = false;
  scan.scanHooks.before = () => {
    if (waited) return;
    waited = true;
    const end = Date.now() + 40;
    while (Date.now() < end);
  };
  try {
    assert.equal((await app.call('DELETE', `/trash/page/${slow}`, u.token)).status, 200);
  } finally {
    scan.searchTuning.slowMs = before;
    scan.scanHooks.before = null;
  }
  assert.ok(waited, 'the search ran');
  assert.ok(scan.scanHooks.slow >= 1, 'the long hold was logged');
  assert.equal(fileRow(b.id), undefined, 'and the file was decided as usual');
});

test('Postgres: a single statement that takes longer than the time left is ended by the database; the files are kept and the connection has its own timeout back', { skip: !PG && 'needs Postgres: statement_timeout (runs in the Postgres CI job)' }, async () => {
  const timeoutNow = () => String((db.prepare("SELECT setting FROM pg_settings WHERE name = 'statement_timeout'").get() as { setting: string }).setting);
  const base = timeoutNow();
  const u = await app.signUp('Edda');
  const w = await place(u, 'Slow statement');
  const page = await pageIn(u, w.section);
  const other = await pageIn(u, w.section, 'Stays');
  const f = await uploadTo(u, w.ws, page);
  write(page, f.url);
  write(other, f.url);

  // Every row of `pages` takes half a second to read: one statement, far longer than the budget.
  scan.scanHooks.where = (table) => (table === 'pages' ? 'pg_sleep(0.5) IS NOT NULL' : null);
  for (const route of ['filter', 'read'] as const) {
    Object.assign(tuning, defaults, { route });
    const t = performance.now();
    let err: unknown;
    try {
      runSync(db, purge.filesStillUsed([f.id], new Set(), scan.newBudget(400)));
    } catch (e) {
      err = e;
    }
    assert.ok(err, `${route}: the search does not answer`);
    assert.equal((err as { pgCode?: string }).pgCode, '57014', `${route}: ended by the database (${String(err)})`);
    assert.equal(scan.isTimeout(err), true);
    console.log(`COST statement-timeout ${JSON.stringify({ route, budgetMs: 400, endedAfterMs: Math.round(performance.now() - t) })}`);
    assert.equal(timeoutNow(), base, `${route}: the connection's own statement timeout is back`);
  }

  // The same through the app: Delete forever answers, the page goes, the file is kept and waits for the job.
  Object.assign(tuning, defaults);
  assert.equal((await app.call('DELETE', `/pages/${page}`, u.token)).status, 200);
  process.env.PURGE_FILES_SEARCH_MS = '400';
  const r = await app.call('DELETE', `/trash/page/${page}`, u.token);
  delete process.env.PURGE_FILES_SEARCH_MS;
  scan.scanHooks.where = null;
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(db.prepare('SELECT 1 AS x FROM pages WHERE id = ?').get(page), undefined, 'the page is gone');
  assert.ok(fileRow(f.id)?.decide_after, 'the file is kept and waits');
  assert.equal(timeoutNow(), base, 'the statement timeout is back after the deletion too');

  // Without the slow statement the search works again on the same connection, and a statement may again take
  // longer than the small budget did.
  assert.deepEqual(sorted(runSync(db, purge.filesStillUsed([f.id], new Set()))), [f.id]);
  db.prepare('SELECT pg_sleep(0.6)').get();
  const d = await decide.decideFilesAgain(new Date(Date.now() + HOUR));
  assert.equal(d.searchFailed, false, JSON.stringify(d));
  assert.ok(fileRow(f.id), 'still named by the page that stays');
});
