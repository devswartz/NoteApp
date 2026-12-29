// "Decide again" (server/data/files/purge.ts decideAgain, migration 050; docs/design/delete-forever-files.md).
// When pages go for good, their files are decided right afterwards: deleted when nothing else uses them, kept
// otherwise. That decision can be lost: the search fails or runs out of time, or the server stops between the pages'
// deletion and the decision. The files then carry the `decide_after` mark, set in the pages' own transaction, and a
// job (hourly and at server start) decides them later by the same search.
//
// Here: each way a decision is lost, on each route (Delete forever, Empty Trash, the 60-day removal, a workspace
// deleted, an account deleted); both settings read again when the job runs; a file that is used is kept; a workspace
// deletion also takes kept files that only its tasks, templates or flow graphs named; two runs of the job at once.
// A "stop of the server" is the purge run one database step at a time and abandoned before the file decision.
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { settled, storedPath } from './helpers/storage.ts';
import { PgConn } from './helpers/pgConn.ts';
import { collabClient, synced, waitFor } from './helpers/collab.ts';
import { runSync, type Op, type Q } from '../server/platform/db/dual.ts';

const PW = 'password123';
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_SEARCH_MS'];

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let purge: typeof import('../server/data/files/purge.ts');
let decide: typeof import('../server/data/files/decide.ts');
let collab: typeof import('../server/collab.ts');
let files: typeof import('../server/routes/files.ts');
let core: typeof import('../server/data/trash/core.ts');
let logMod: typeof import('../server/log.ts');

before(async () => {
  for (const k of SETTINGS) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  purge = await import('../server/data/files/purge.ts');
  decide = await import('../server/data/files/decide.ts');
  collab = await import('../server/collab.ts');
  files = await import('../server/routes/files.ts');
  core = await import('../server/data/trash/core.ts');
  logMod = await import('../server/log.ts');
});
after(() => app.close());
beforeEach(() => {
  for (const k of SETTINGS) delete process.env[k];
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
});

// ── Fixtures ──

interface Upload {
  id: string;
  url: string;
  path: string;
}
interface Place {
  ws: string;
  section: string;
  page: string;
}

/** A notebook with one section and one page in workspace `ws`. */
async function place(u: TestUser, ws: string): Promise<Place> {
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const section = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'Section' })).data.id as string;
  return { ws, section, page: await pageIn(u, section) };
}
const pageIn = async (u: TestUser, section: string) => (await app.call('POST', `/sections/${section}/pages`, u.token, { title: 'Page' })).data.id as string;
/** A second workspace of `u`, with a page. */
const workspace = async (u: TestUser) => place(u, (await app.call('POST', '/workspaces', u.token, { name: 'Another' })).data.id as string);

/** A file attached to `pageId`, and shown on it. */
async function upload(u: TestUser, ws: string, pageId: string): Promise<Upload> {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files?pageId=${pageId}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const data = (await r.json()) as { id: string; url: string };
  write(pageId, data.url);
  return { id: data.id, url: data.url, path: await storedPath(data.id) };
}
function write(pageId: string, text: string) {
  collab.editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}

type Row = { workspace_id: string | null; page_id: string | null; detached_at: string | null; decide_after: string | null; decide_why: string | null };
const row = (f: Upload) => db.prepare('SELECT workspace_id, page_id, detached_at, decide_after, decide_why FROM files WHERE id = ?').get(f.id) as Row | undefined;
const count = (sql: string, ...params: unknown[]) => Number((db.prepare(sql).get(...params) as { n: number }).n);
const pageExists = (id: string) => db.prepare('SELECT 1 AS x FROM pages WHERE id = ?').get(id) !== undefined;

const toTrash = async (u: TestUser, pageId: string) => assert.equal((await app.call('DELETE', `/pages/${pageId}`, u.token)).status, 200, 'to the Trash');
async function deleteForever(u: TestUser, pageId: string) {
  await toTrash(u, pageId);
  assert.equal((await app.call('DELETE', `/trash/page/${pageId}`, u.token)).status, 200, 'Delete forever');
}
const deleteWorkspace = async (u: TestUser, ws: string) => assert.equal((await app.call('DELETE', `/workspaces/${ws}`, u.token)).status, 200, 'workspace deleted');

/** Every search fails until `searchWorks()`. */
function searchFails() {
  purge.searchHooks.beforeTable = () => {
    throw new Error('test: a table could not be read');
  };
}
const searchWorks = () => (purge.searchHooks.beforeTable = null);

/** The job as the server runs it, `ms` from now (0: right now, inside the grace time of a fresh mark). */
const job = (ms = HOUR) => decide.decideFilesAgain(new Date(Date.now() + ms));

async function opens(f: Upload, u: TestUser): Promise<number> {
  files.clearFileReadCache();
  return (await app.fetchFile(f.url, u)).status;
}
async function assertGone(f: Upload, why: string) {
  assert.equal(row(f), undefined, `${why}: the database record is gone`);
  await settled();
  assert.equal(fs.existsSync(f.path), false, `${why}: the stored object is gone`);
}
async function assertStored(f: Upload, why: string) {
  assert.ok(row(f), `${why}: the database record stays`);
  await settled();
  assert.equal(fs.existsSync(f.path), true, `${why}: the stored object stays`);
}

/**
 * Runs `g` as the server does, one top-level step at a time (a transaction is one step), and abandons it before its
 * `n`th transaction, or before the first transaction at which `n()` holds: what a stop of the server at that point
 * leaves in the database.
 */
function stoppedBeforeTx(g: Q<unknown>, n: number | (() => boolean)): void {
  let input: unknown;
  let failure: { e: unknown } | null = null;
  for (let seen = 0; ; ) {
    const step = failure ? g.throw(failure.e) : g.next(input);
    failure = null;
    if (step.done) throw new Error(`the run ended before its transaction ${n}`);
    const op: Op = step.value;
    if (op.m === 'tx' && (typeof n === 'number' ? ++seen === n : n())) return;
    try {
      input = runSync(
        db,
        (function* (): Q<unknown> {
          return yield op;
        })(),
      );
    } catch (e) {
      failure = { e };
    }
  }
}

// ── A failed search (R2) ──

test('Delete forever, the search fails: the file is kept and marked; the job leaves a fresh mark alone, then deletes the file nothing names', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const f = await upload(alice, a.ws, a.page);
  searchFails();
  await deleteForever(alice, a.page);
  searchWorks();
  const kept = row(f);
  assert.ok(kept?.decide_after && kept.detached_at, `kept and marked: ${JSON.stringify(kept)}`);
  assert.equal(kept.decide_why, 'trash');
  assert.equal(await opens(f, alice), 403, 'while the decision is owed, having uploaded it does not open it');

  const early = await job(0);
  assert.ok(row(f)?.decide_after, `a mark inside the grace time is not acted on (${JSON.stringify(early)})`);

  const r = await job();
  assert.ok(r.removed >= 1 && !r.searchFailed, JSON.stringify(r));
  await assertGone(f, 'decided later');
});

test('Delete forever, the search fails, and another page shows the file (a link pasted afterwards counts): the job keeps it, and it goes with that page', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const other = await pageIn(alice, a.section);
  const f = await upload(alice, a.ws, a.page);
  searchFails();
  await deleteForever(alice, a.page);
  searchWorks();
  write(other, f.url); // pasted after the deletion, before the job
  await job();
  const kept = row(f);
  assert.ok(kept, 'kept: a page shows it');
  assert.equal(kept.decide_after, null, 'decided: nothing is owed any more');
  assert.ok(kept.detached_at, 'kept for the pages that show it');
  assert.equal(await opens(f, alice), 200, 'it opens through the page that shows it');
  await job(2 * HOUR);
  await assertStored(f, 'a later run');
  await deleteForever(alice, other);
  await assertGone(f, 'with its last page');
});

test('the search keeps failing: the marks stay, a warning each run, and an error line once a file has waited 24 hours', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const f = await upload(alice, a.ws, a.page);
  searchFails();
  await deleteForever(alice, a.page);
  const warn = mock.method(logMod.log, 'warn', () => {});
  const error = mock.method(logMod.log, 'error', () => {});
  try {
    const first = await job();
    assert.equal(first.searchFailed, true);
    assert.equal(error.mock.callCount(), 0, 'not yet an error');
    assert.equal(warn.mock.calls.filter((c) => c.arguments[0] === 'files: file search failed, decision left for the next run').length, 1);
    assert.ok(row(f)?.decide_after, 'still owed');
    await job(25 * HOUR);
    const lines = error.mock.calls.filter((c) => c.arguments[0] === 'files: kept files could not be decided for 24 hours');
    assert.equal(lines.length, 1, 'the error line an alert watches');
    const fields = lines[0].arguments[1] as Record<string, unknown>;
    assert.ok((fields.oldestHours as number) >= 24 && (fields.waiting as number) >= 1, JSON.stringify(fields));
    assert.equal(JSON.stringify(fields).includes(f.id), false, 'counts only: no file id in the log');
    assert.ok(row(f)?.decide_after, 'still owed');
  } finally {
    warn.mock.restore();
    error.mock.restore();
  }
  searchWorks();
  await job();
  await assertGone(f, 'once the search works again');
});

test('a workspace is deleted and the search fails: its files are kept and marked, and the job deletes them later', async () => {
  const alice = await app.signUp('Alice');
  const w = await workspace(alice);
  const f = await upload(alice, w.ws, w.page);
  searchFails();
  await deleteWorkspace(alice, w.ws);
  searchWorks();
  const kept = row(f);
  assert.ok(kept?.decide_after, `kept and marked: ${JSON.stringify(kept)}`);
  assert.equal(kept.decide_why, 'deletion');
  await job();
  await assertGone(f, 'decided later');
});

test('an account is deleted and the search fails: the files are kept and marked, and the job deletes them later; one a page that stays shows is kept', async () => {
  const alice = await app.signUp('Alice');
  const bob = await app.signUp('Bob');
  assert.equal((await app.call('POST', `/workspaces/${alice.wsId}/members`, alice.token, { email: bob.user.email, role: 'admin' })).status, 200);
  const shared = await place(alice, alice.wsId); // stays with Bob
  const own = await workspace(alice); // goes with Alice
  const unused = await upload(alice, own.ws, own.page);
  const used = await upload(alice, own.ws, own.page);
  write(shared.page, used.url);
  searchFails();
  const r = await app.call('DELETE', '/auth/account', alice.token, { password: PW });
  assert.equal(r.status, 200, `account deletion: ${JSON.stringify(r.data)}`);
  searchWorks();
  assert.ok(row(unused)?.decide_after && row(used)?.decide_after, 'both kept and marked');
  await job();
  await assertGone(unused, 'decided later');
  assert.equal(row(used)?.decide_after, null, 'decided');
  assert.equal(await opens(used, bob), 200, 'the page that stays still shows it');
});

// ── The server stops between the pages' deletion and the file decision (F5, G1) ──

test('the server stops right after "Delete forever" removed the page: the file carries the mark, and the job deletes it', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const f = await upload(alice, a.ws, a.page);
  await toTrash(alice, a.page);
  stoppedBeforeTx(core.purgeItem('page', a.page, null), 2);
  assert.equal(pageExists(a.page), false, 'the page is gone');
  const left = row(f);
  assert.ok(left && left.page_id === null && left.decide_after, `the file is stored, undecided and marked: ${JSON.stringify(left)}`);
  assert.equal(left.detached_at, null);
  assert.equal(await opens(f, alice), 403, 'not handed to the uploader meanwhile');
  await job();
  await assertGone(f, 'decided later');
});

test('the server stops in the middle of Empty Trash: files of the entries already removed are decided by the job, the rest of the Trash is untouched', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const second = await pageIn(alice, a.section);
  const f1 = await upload(alice, a.ws, a.page);
  const f2 = await upload(alice, a.ws, second);
  await toTrash(alice, a.page);
  await toTrash(alice, second);
  stoppedBeforeTx(core.emptyTrash(a.ws, alice.user.id), 2); // one entry went, the second not yet
  const gone = [a.page, second].filter((p) => !pageExists(p));
  assert.equal(gone.length, 1, 'exactly one entry went before the stop');
  const [went, stayed] = gone[0] === a.page ? [f1, f2] : [f2, f1];
  assert.ok(row(went)?.decide_after, 'its file is marked');
  assert.equal(row(stayed)?.decide_after, null, 'the file of the page still in the Trash is not');
  await job();
  await assertGone(went, 'decided later');
  await assertStored(stayed, 'still in the Trash');
  assert.ok(row(stayed)?.page_id, 'and still its page’s file');
});

test('the 60-day removal with its setting on, stopped before the file decision: the job deletes the file while the setting is on', async () => {
  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const f = await upload(alice, a.ws, a.page);
  await toTrash(alice, a.page);
  stoppedBeforeTx(core.purgeExpired(new Date(Date.now() + 61 * DAY)), () => !pageExists(a.page));
  assert.equal(pageExists(a.page), false, 'the page expired');
  assert.equal(row(f)?.decide_why, 'expiry');
  await job();
  await assertGone(f, 'decided later');
});

// ── Both settings are read when the job runs ──

test('TRASH_EXPIRY_DELETES_FILES switched off before the job runs: the file of an expired page stays, its mark is taken off, and it is never touched later', async () => {
  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const f = await upload(alice, a.ws, a.page);
  await toTrash(alice, a.page);
  stoppedBeforeTx(core.purgeExpired(new Date(Date.now() + 61 * DAY)), () => !pageExists(a.page));
  assert.equal(row(f)?.decide_why, 'expiry');
  delete process.env.TRASH_EXPIRY_DELETES_FILES; // off, the default
  const r = await job();
  assert.ok(r.released >= 1, JSON.stringify(r));
  const left = row(f);
  assert.ok(left, 'the file stays');
  assert.equal(left.decide_after, null, 'no decision is owed: the setting says such files stay');
  assert.equal(left.detached_at, null);
  assert.equal(await opens(f, alice), 200, 'as with the setting off all along: its uploader opens it');
  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  await job(2 * HOUR);
  await assertStored(f, 'the setting on again later');
});

test('the 60-day removal with its setting off (the default) marks nothing, and the job never touches those files', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const f = await upload(alice, a.ws, a.page);
  await toTrash(alice, a.page);
  runSync(db, core.purgeExpired(new Date(Date.now() + 61 * DAY)));
  assert.equal(pageExists(a.page), false, 'the page expired');
  assert.equal(row(f)?.decide_after, null, 'no mark');
  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  await job();
  await assertStored(f, 'left by the 60-day removal while it was off');
});

test('PURGE_DELETES_FILES=0: Delete forever marks nothing; and switched off before the job runs, the job touches nothing until it is on again', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const second = await pageIn(alice, a.section);
  const offAtDeletion = await upload(alice, a.ws, a.page);
  const offAtJob = await upload(alice, a.ws, second);

  process.env.PURGE_DELETES_FILES = '0';
  await deleteForever(alice, a.page);
  assert.equal(row(offAtDeletion)?.decide_after, null, 'the kill switch: no mark');
  delete process.env.PURGE_DELETES_FILES;

  searchFails();
  await deleteForever(alice, second);
  searchWorks();
  assert.ok(row(offAtJob)?.decide_after, 'marked: the search failed');

  process.env.PURGE_DELETES_FILES = '0';
  const off = await job();
  assert.deepEqual(off, { due: 0, removed: 0, kept: 0, released: 0, searchFailed: false }, 'the job does nothing at all');
  assert.ok(row(offAtJob)?.decide_after, 'the mark waits');
  await assertStored(offAtJob, 'kill switch on');

  delete process.env.PURGE_DELETES_FILES;
  await job();
  await assertGone(offAtJob, 'the switch on again');
  await assertStored(offAtDeletion, 'never marked, never touched');
});

// ── What the job must not take ──

test('a marked file that belongs to a page again, and a marked pre-042 disk file: the marks are taken off and the files stay', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const other = await pageIn(alice, a.section);
  const again = await upload(alice, a.ws, a.page);
  const old = await upload(alice, a.ws, a.page);
  searchFails();
  await deleteForever(alice, a.page);
  searchWorks();
  db.prepare('UPDATE files SET page_id = ?, workspace_id = ? WHERE id = ?').run(other, a.ws, again.id); // attached again
  db.prepare('UPDATE files SET sha256 = NULL WHERE id = ?').run(old.id); // as a file stored before migration 042
  const r = await job();
  assert.ok(r.released >= 2, JSON.stringify(r));
  assert.deepEqual([row(again)?.decide_after, row(again)?.page_id], [null, other], 'its page’s file, nothing owed');
  assert.ok(row(old), 'a disk file is never removed here');
  assert.equal(row(old)?.decide_after, null);
});

test('a file kept for a page that is open and not saved yet stays; a room left open for a page that no longer exists does not keep a file', async () => {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const other = await pageIn(alice, a.section);
  const ghost = await pageIn(alice, a.section);
  const shown = await upload(alice, a.ws, a.page);
  const onGhost = await upload(alice, a.ws, a.page);
  const onOther = collabClient(app, other, alice.token);
  const onGhostPage = collabClient(app, ghost, alice.token);
  try {
    await synced(onOther);
    await synced(onGhostPage);
    write(ghost, onGhost.url);
    searchFails();
    await deleteForever(alice, a.page);
    searchWorks();
    // The ghost page's row goes without its room being closed: what a deletion in another server process leaves here.
    assert.ok(collab.openPageIds().includes(ghost), 'the room is open');
    db.prepare('DELETE FROM pages WHERE id = ?').run(ghost);
    // Typed into the open page, by its editor; only the live room has it so far.
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(shown.url)]);
    onOther.doc.getXmlFragment('default').push([p]);
    await waitFor(() => Buffer.from(collab.liveDocState(other) ?? []).includes(shown.id), 3000, 'the room to have the link');
    await job();
    await assertStored(shown, 'shown on an open page');
    await assertGone(onGhost, 'named only by the room of a page that is gone');
  } finally {
    onOther.destroy();
    onGhostPage.destroy();
  }
});

// ── A workspace goes: kept files that only its tasks, templates or flow graphs named (R9c) ──

/** A kept file (the `detached_at` mark, decided) that `name(url)` makes something in the workspace name; then the workspace goes. */
async function keptAndNamed(what: string, name: (alice: TestUser, w: Place, url: string) => Promise<void>) {
  const alice = await app.signUp('Alice');
  const w = await workspace(alice);
  const first = await pageIn(alice, w.section);
  const f = await upload(alice, w.ws, first);
  await name(alice, w, f.url);
  await deleteForever(alice, first);
  const kept = row(f);
  assert.ok(kept?.detached_at, `kept for the ${what}`);
  assert.equal(kept.decide_after, null, 'and decided');
  await job();
  await assertStored(f, `while the ${what} names it`);
  await deleteWorkspace(alice, w.ws);
  assert.equal(row(f), undefined, `nothing names it any more: it goes with the workspace (${JSON.stringify(row(f))})`);
}

test('REVIEW R9c a kept file that only a task without a page in the deleted workspace named goes with it', () =>
  keptAndNamed('task', async (alice, w, url) => {
    const t = await app.call('POST', `/workspaces/${w.ws}/tasks`, alice.token, { title: `see ${url}` });
    assert.ok(t.status === 200 || t.status === 201, `task: ${JSON.stringify(t.data)}`);
  }));

test('a kept file that only a template of the deleted workspace named goes with it', () =>
  keptAndNamed('template', async (alice, w, url) => {
    const t = await app.call('POST', `/pages/${w.page}/templates`, alice.token, { name: 'Template', content: { type: 'doc', content: [] } });
    assert.equal(t.status, 200, `template: ${JSON.stringify(t.data)}`);
    db.prepare('UPDATE templates SET content = ? WHERE id = ?').run(JSON.stringify({ note: `see ${url}` }), t.data.id); // a link put there by hand
  }));

test('a kept file that only a flow graph of the deleted workspace named goes with it (its description, a node, its history)', async () => {
  for (const where of ['graph', 'node', 'history'] as const)
    await keptAndNamed(`flow graph (${where})`, async (alice, w, url) => {
      const g = await app.call('POST', `/workspaces/${w.ws}/flow/graphs`, alice.token, { name: 'Graph', description: where === 'graph' ? `see ${url}` : '' });
      assert.equal(g.status, 200, `graph: ${JSON.stringify(g.data)}`);
      if (where === 'graph') return;
      const b = await app.call('POST', `/flow/graphs/${g.data.id}/batch`, alice.token, { ops: [{ op: 'create_node', ref: '$n', node: { name: 'Service', type: 'service', description: `see ${url}` } }] });
      assert.equal(b.status, 200, `node: ${JSON.stringify(b.data)}`);
      if (where === 'node') return;
      // Only the history keeps the link: the node's own text no longer has it.
      assert.ok(count('SELECT COUNT(*) AS n FROM flow_revisions WHERE graph_id = ?', g.data.id) > 0, 'the graph has history');
      db.prepare("UPDATE flow_nodes SET description = '' WHERE graph_id = ?").run(g.data.id);
    });
});

test('a kept file that a task of the deleted workspace and a page elsewhere both name stays, and goes with that page', async () => {
  const alice = await app.signUp('Alice');
  const home = await place(alice, alice.wsId);
  const w = await workspace(alice);
  const first = await pageIn(alice, w.section);
  const f = await upload(alice, w.ws, first);
  write(home.page, f.url);
  assert.ok([200, 201].includes((await app.call('POST', `/workspaces/${w.ws}/tasks`, alice.token, { title: `see ${f.url}` })).status));
  await deleteForever(alice, first);
  await deleteWorkspace(alice, w.ws);
  await assertStored(f, 'a page elsewhere shows it');
  assert.equal(await opens(f, alice), 200);
  await job();
  await assertStored(f, 'looked at once more: still shown');
  assert.equal(row(f)?.decide_after, null);
  await deleteForever(alice, home.page);
  await assertGone(f, 'with its last page');
});

// ── Two deletions at the same moment ──

test('a file a workspace deletion kept because a page elsewhere named it is looked at once more: when that page went at the same moment, the job deletes it', async () => {
  // Two server processes delete two workspaces whose pages both name a kept file. Each sees the other's page still
  // there and keeps the file; afterwards nothing names it. Shown here by its outcome: the first deletion keeps the
  // file for the second workspace's page, and that page then goes without a file decision of its own.
  const alice = await app.signUp('Alice');
  const w1 = await workspace(alice);
  const w2 = await workspace(alice);
  const first = await pageIn(alice, w1.section);
  const f = await upload(alice, w1.ws, first);
  write(w1.page, f.url);
  write(w2.page, f.url);
  await deleteForever(alice, first);
  assert.ok(row(f)?.detached_at, 'kept: two pages show it');
  await deleteWorkspace(alice, w1.ws);
  const kept = row(f);
  assert.ok(kept?.decide_after, `kept for the other workspace's page, and to be looked at again: ${JSON.stringify(kept)}`);
  collab.closeRoom(w2.page);
  db.prepare('DELETE FROM pages WHERE id = ?').run(w2.page); // the other deletion's commit, which did not look at the file
  await job();
  await assertGone(f, 'nothing names it');
});

test('REVIEW 673-3 a file left stored that a workspace deletion kept for a page elsewhere, while that page was being deleted forever: the job deletes it', async () => {
  // Two server processes: "Delete forever" of the last page that shows a file left stored from workspace W lists its
  // candidates first (the file carries no mark yet, so it is none); W's deletion then still sees the page, keeps the
  // file and marks it; the page's removal commits. Shown by its outcome: nothing names the file and no deletion will
  // look at it again, but it carries the mark of W's deletion.
  const alice = await app.signUp('Alice');
  const w = await workspace(alice);
  const other = await workspace(alice);
  const first = await pageIn(alice, w.section);
  const f = await upload(alice, w.ws, first);
  write(other.page, f.url);
  process.env.PURGE_DELETES_FILES = '0';
  await deleteForever(alice, first);
  delete process.env.PURGE_DELETES_FILES;
  const left = row(f);
  assert.ok(left && !left.workspace_id && !left.detached_at && !left.decide_after, `left stored, no mark: ${JSON.stringify(left)}`);
  await deleteWorkspace(alice, w.ws);
  const kept = row(f);
  assert.ok(kept?.detached_at && kept.decide_after, `kept for the page elsewhere, and to be looked at again: ${JSON.stringify(kept)}`);
  collab.closeRoom(other.page);
  db.prepare('DELETE FROM pages WHERE id = ?').run(other.page); // the purge's commit: it had listed its candidates before the mark existed
  await job();
  await assertGone(f, 'nothing names it');
});

// ── Two runs of the job at once ──

/** `n` files whose decision is owed and that nothing names. */
async function owed(n: number): Promise<Upload[]> {
  const alice = await app.signUp('Alice');
  const a = await place(alice, alice.wsId);
  const out: Upload[] = [];
  for (let i = 0; i < n; i++) out.push(await upload(alice, a.ws, a.page));
  searchFails();
  await deleteForever(alice, a.page);
  searchWorks();
  for (const f of out) assert.ok(row(f)?.decide_after, 'marked');
  return out;
}

test('two runs of the job that both read the same waiting files (two server processes): each file is deleted once, neither run fails', async () => {
  const waiting = await owed(3);
  const at = new Date(Date.now() + HOUR);
  const g1 = purge.decideAgain(at);
  const g2 = purge.decideAgain(at);
  const results: import('../server/data/files/purge.ts').DecidedAgain[] = [];
  // Step both in turn: each has read the list of waiting files before either decides.
  const runs = [g1, g2].map((g) => ({ g, input: undefined as unknown, done: false }));
  while (runs.some((r) => !r.done))
    for (const r of runs) {
      if (r.done) continue;
      const step = r.g.next(r.input);
      if (step.done) {
        r.done = true;
        results.push(step.value);
        continue;
      }
      const op = step.value;
      r.input = runSync(
        db,
        (function* (): Q<unknown> {
          return yield op;
        })(),
      );
    }
  assert.equal(results.length, 2);
  assert.ok(results.every((r) => !r.searchFailed), JSON.stringify(results));
  assert.ok(results.every((r) => r.due >= 3), `both had the files on their list: ${JSON.stringify(results)}`);
  assert.equal(results[0].removed + results[1].removed >= 3, true);
  for (const f of waiting) await assertGone(f, 'decided once');
});

const PG = process.env.DB_DRIVER === 'postgres';
test('Postgres: two sessions run the job at the same time, ten times: every waiting file is deleted exactly once and a used one stays', { skip: !PG && 'needs Postgres: two sessions (runs in the Postgres CI job)' }, async () => {
  const A = await PgConn.open('decide A');
  const B = await PgConn.open('decide B');
  try {
    assert.notEqual(A.pid, B.pid, 'two separate Postgres sessions');
    for (let round = 0; round < 10; round++) {
      const waiting = await owed(4);
      const alice = await app.signUp('Keeper');
      const a = await place(alice, alice.wsId);
      const other = await pageIn(alice, a.section);
      const used = await upload(alice, a.ws, a.page);
      write(other, used.url);
      collab.closeRoom(other); // saved: both sessions read it from the database
      searchFails();
      await deleteForever(alice, a.page);
      searchWorks();
      assert.ok(row(used)?.decide_after, 'marked');
      const at = new Date(Date.now() + HOUR);
      const [x, y] = await Promise.all([A.run(purge.decideAgain(at)), B.run(purge.decideAgain(at))]);
      assert.ok(!x.searchFailed && !y.searchFailed, `round ${round}: ${JSON.stringify([x, y])}`);
      const mine = waiting.length;
      assert.ok(x.removed + y.removed >= mine, `round ${round}: every waiting file was deleted by one of the two: ${JSON.stringify([x, y])}`);
      for (const f of waiting) assert.equal(row(f), undefined, `round ${round}: gone`);
      assert.ok(row(used), `round ${round}: the used file stays`);
      assert.equal(row(used)?.decide_after, null, `round ${round}: decided`);
    }
  } finally {
    await Promise.allSettled([A.close(), B.close()]);
  }
});
