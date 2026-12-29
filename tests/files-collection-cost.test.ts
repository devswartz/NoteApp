// What deleting a large workspace costs since it also collects the kept files its pages, tasks, templates and flow
// graphs name (server/data/files/workspaceFiles.ts holdWorkspaceFiles), and what one run of the "decide again" job
// costs on a large database. Made-up data: COST_PAGES pages (5,000 unless set), each with a document and three
// versions, plus tasks. The numbers are printed as "COST ..." lines (read them in the test log, also in the Postgres
// CI job); the test fails only when a step takes longer than two minutes, so it is not a benchmark
// gate. The whole deletion runs in one transaction on the server's one connection: its time is the time every other
// request waits.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { runSync } from '../server/platform/db/dual.ts';

const PAGES = Number(process.env.COST_PAGES) || 5000;
const VERSIONS = 3;
const LIMIT_MS = 120_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let purge: typeof import('../server/data/files/purge.ts');
let decide: typeof import('../server/data/files/decide.ts');
let collab: typeof import('../server/collab.ts');

before(async () => {
  for (const k of ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_SEARCH_MS']) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  decide = await import('../server/data/files/decide.ts');
  collab = await import('../server/collab.ts');
});
after(() => app.close());

const count = (sql: string, ...params: unknown[]) => Number((db.prepare(sql).get(...params) as { n: number }).n);
const ms = (from: number) => Math.round(performance.now() - from);
const say = (what: string, fields: Record<string, unknown>) => console.log(`COST ${what} ${JSON.stringify({ driver: process.env.DB_DRIVER || 'sqlite', ...fields })}`);

/** A page document of about 2 KB of text in 12 paragraphs, as stored. */
function docBytes(n: number, link = ''): Buffer {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment('default');
  for (let i = 0; i < 12; i++) {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`Page ${n}, paragraph ${i}. ${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(3)}${i === 5 ? link : ''}`)]);
    frag.push([p]);
  }
  const out = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return out;
}

async function upload(u: TestUser, ws: string, pageId: string): Promise<{ id: string; url: string }> {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${pageId}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  return (await r.json()) as { id: string; url: string };
}

test(`cost: a workspace of ${PAGES} pages with ${VERSIONS} versions each is deleted, and the job runs on a database of that size`, { timeout: 600_000 }, async () => {
  const alice = await app.signUp('Alice');
  const mk = async (name: string) => {
    const ws = (await app.call('POST', '/workspaces', alice.token, { name })).data.id as string;
    const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, alice.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
    const section = (await app.call('POST', `/notebooks/${nb}/sections`, alice.token, { name: 'Section' })).data.id as string;
    return { ws, section };
  };
  const big = await mk('Big'); // deleted below
  const plain = await mk('Plain'); // deleted first, while no kept file exists: the deletion without collection and search
  const rest = await mk('Rest'); // stays: what the search has to read afterwards

  // The made-up pages, written straight into the database: the same number in each of the three workspaces.
  const t0 = performance.now();
  const now = new Date().toISOString();
  const page = db.prepare("INSERT INTO pages (id, section_id, title, kind, ydoc, text, position, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, 'canvas', ?, ?, ?, ?, ?, ?, ?)");
  const version = db.prepare("INSERT INTO page_versions (id, page_id, ydoc, title, author_id, reason, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?, 'auto', ?, ?)");
  const task = db.prepare('INSERT INTO tasks (id, workspace_id, title, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  let bytes = 0;
  for (const [where, count] of [
    [big, PAGES],
    [plain, PAGES],
    [rest, PAGES],
  ] as const)
    for (let i = 0; i < count; i++) {
      const id = crypto.randomUUID();
      const body = docBytes(i);
      page.run(id, where.section, `Page ${i}`, body, `Page ${i} ${'Lorem ipsum dolor sit amet. '.repeat(40)}`, i + 10, alice.user.id, now, now, alice.user.id);
      for (let v = 0; v < VERSIONS; v++) version.run(crypto.randomUUID(), id, body, `Page ${i}`, alice.user.id, now, now);
      bytes += body.length * (VERSIONS + 1);
      if (i % 5 === 0) task.run(crypto.randomUUID(), where.ws, `Task ${i}`, 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.', alice.user.id, now, now);
    }
  say('data', { pagesPerWorkspace: PAGES, versionsPerPage: VERSIONS, documentMB: +(bytes / 1e6).toFixed(1), insertMs: ms(t0) });

  // 0. For comparison: the same deletion with nothing to collect and nothing to search (no kept file exists yet).
  let t = performance.now();
  assert.equal((await app.call('DELETE', `/workspaces/${plain.ws}`, alice.token)).status, 200);
  const plainMs = ms(t);
  say('workspace-deletion-without-files', { pages: PAGES, totalMs: plainMs });

  // Kept files (the `detached_at` mark): without at least one, the collection reads no page at all.
  const first = (await app.call('POST', `/sections/${big.section}/pages`, alice.token, { title: 'First' })).data.id as string;
  const kept: { id: string; url: string }[] = [];
  for (let i = 0; i < 20; i++) kept.push(await upload(alice, big.ws, first));
  const hub = (await app.call('POST', `/sections/${big.section}/pages`, alice.token, { title: 'Hub' })).data.id as string;
  collab.editPageDoc(hub, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(kept.map((k) => k.url).join(' '))]);
    doc.getXmlFragment('default').push([p]);
  });
  assert.equal((await app.call('DELETE', `/pages/${first}`, alice.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${first}`, alice.token)).status, 200);
  assert.equal(count('SELECT COUNT(*) AS n FROM files WHERE detached_at IS NOT NULL AND page_id IS NULL'), kept.length, 'the files are kept for the hub page');

  // 1. The collection alone, as holdWorkspaceFiles runs it inside the deletion's transaction.
  const pageIds = (db.prepare('SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ?').all(big.ws) as { id: string }[]).map((r) => r.id);
  t = performance.now();
  const fromPages = runSync(db, purge.purgeCandidates(pageIds, ''));
  const pagesMs = ms(t);
  t = performance.now();
  const fromRest = runSync(db, purge.namedByWorkspaces([big.ws]));
  const restMs = ms(t);
  assert.equal(fromPages.length, kept.length, 'the collection finds the kept files the hub page names');
  say('collection', { pages: pageIds.length, fromPagesMs: pagesMs, fromTasksTemplatesFlowMs: restMs, found: fromPages.length + fromRest.length });

  // 2. The search alone: are these files named anywhere in the database (both workspaces, every table)?
  t = performance.now();
  // One id nothing names is among them, so the search cannot stop early: it reads every table to the end.
  const used = runSync(db, purge.filesStillUsed([...kept.map((k) => k.id), crypto.randomUUID()], new Set()));
  const searchMs = ms(t);
  assert.equal(used.size, kept.length, 'all are named by the hub page');
  say('search', { files: kept.length + 1, pagesRead: 2 * PAGES, wholeDatabaseMs: searchMs });

  // 3. The whole deletion, as the app does it: collection, search, the deletion itself, in one transaction.
  t = performance.now();
  const del = await app.call('DELETE', `/workspaces/${big.ws}`, alice.token);
  const deleteMs = ms(t);
  assert.equal(del.status, 200, `workspace deleted: ${JSON.stringify(del.data)}`);
  say('workspace-deletion', { pages: pageIds.length, totalMs: deleteMs, withoutFilesMs: plainMs });
  assert.equal(count(`SELECT COUNT(*) AS n FROM files WHERE id IN (${kept.map(() => '?').join(',')})`, ...kept.map((k) => k.id)), 0, 'nothing names the kept files any more: they went with the workspace');

  // 4. One run of the job on the database that is left, with files waiting.
  const more = (await app.call('POST', `/sections/${rest.section}/pages`, alice.token, { title: 'More' })).data.id as string;
  for (let i = 0; i < 20; i++) await upload(alice, rest.ws, more);
  purge.searchHooks.beforeTable = () => {
    throw new Error('test: a table could not be read');
  };
  assert.equal((await app.call('DELETE', `/pages/${more}`, alice.token)).status, 200);
  assert.equal((await app.call('DELETE', `/trash/page/${more}`, alice.token)).status, 200);
  purge.searchHooks.beforeTable = null;
  t = performance.now();
  const r = await decide.decideFilesAgain(new Date(Date.now() + 3600_000));
  const jobMs = ms(t);
  assert.equal(r.removed, 20, JSON.stringify(r));
  say('decide-again-job', { waiting: r.due, removed: r.removed, pagesInDatabase: PAGES, totalMs: jobMs });

  for (const [what, took] of [
    ['the collection', pagesMs + restMs],
    ['the search', searchMs],
    ['the workspace deletion', deleteMs],
    ['the job', jobMs],
  ] as const)
    assert.ok(took < LIMIT_MS, `${what} took ${took} ms, more than ${LIMIT_MS} ms`);
});
