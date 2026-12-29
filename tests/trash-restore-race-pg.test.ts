// Restore against "Delete forever", Empty Trash and the daily expiry on REAL concurrent Postgres connections
// (tests/helpers/pgConn.ts). Postgres only: it runs in the Postgres CI job (which runs every tests/*.test.ts with
// DB_DRIVER=postgres) and is skipped on SQLite, where one connection cannot be in two transactions.
//
// tests/trash-restore-race.test.ts forces every order on one connection. What only separate sessions can show is
// here: one side stops INSIDE its transaction, holding its row locks, while the other really runs:
//   - the other side waits for the lock (seen in pg_stat_activity), and when the first commits it looks again at the
//     row as it is now and finds the entry is no longer in the Trash: 404, nothing changed;
//   - a page restored on its own out of a section that is being deleted is left out of the delete by Postgres's
//     re-check of the waiting statement, and stays whole.
// The two sides run the server's own code (server/data/trash/core.ts), each on its own session.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { PgConn, gate, guardServerConnection, untilWaitingForLock, type StepHooks } from './helpers/pgConn.ts';
import type { Op } from '../server/platform/db/dual.ts';

const PG = process.env.DB_DRIVER === 'postgres';
const skip = !PG && 'needs Postgres: two sessions in two transactions (runs in the Postgres CI job)';
const DAY = 86_400_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let core: typeof import('../server/data/trash/core.ts');
let owner: TestUser;
let A: PgConn; // the purge
let B: PgConn; // the restore
let monitor: PgConn;

before(async () => {
  if (!PG) return;
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  core = await import('../server/data/trash/core.ts');
  owner = await app.signUp('Race Owner');
  await guardServerConnection();
  A = await PgConn.open('purge');
  B = await PgConn.open('restore');
  monitor = await PgConn.open('monitor');
  assert.equal(new Set([A.pid, B.pid, monitor.pid]).size, 3, 'three separate Postgres sessions');
});
after(async () => {
  if (!PG) return;
  await Promise.allSettled([A?.close(), B?.close(), monitor?.close()]);
  await app.close();
});

// ── Fixtures (as in tests/trash-restore-race.test.ts) ──

interface Space {
  ws: string;
  nb: string;
  general: string;
}
interface Page {
  id: string;
  word: string;
  task: string;
  file: string;
}

async function ok<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await app.call(method, path, owner.token, body);
  assert.equal(r.status, 200, `${method} ${path}: ${JSON.stringify(r.data)}`);
  return r.data as T;
}
async function space(): Promise<Space> {
  const ws = (await ok('POST', '/workspaces', { name: 'Race' })).id as string;
  const nb = await ok<{ id: string; sectionId: string }>('POST', `/workspaces/${ws}/notebooks`, { name: 'Notebook' });
  return { ws, nb: nb.id, general: nb.sectionId };
}
/** A page with a word only it has (search), a task on it and a file attached to it. */
async function page(s: Space, section = s.general): Promise<Page> {
  const word = `quokka${crypto.randomBytes(6).toString('hex').replace(/\d/g, (d) => 'ghijklmnop'[Number(d)])}`;
  const id = (await ok('POST', `/sections/${section}/pages`, { title: `Page ${word}` })).id as string;
  const task = (await ok('POST', `/workspaces/${s.ws}/tasks`, { title: 'On the page', pageId: id })).id as string;
  const r = await fetch(`${app.origin}/api/workspaces/${s.ws}/files?pageId=${id}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  return { id, word, task, file: ((await r.json()) as { id: string }).id };
}
async function trashedPage(s: Space, section = s.general): Promise<Page> {
  const p = await page(s, section);
  await ok('DELETE', `/pages/${p.id}`);
  return p;
}

const row = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as T | undefined;
const exists = (table: string, id: string) => !!row(`SELECT 1 AS x FROM ${table} WHERE id = ?`, id);
const found = async (s: Space, p: Page) => ((await ok(`GET`, `/workspaces/${s.ws}/search?q=${p.word}`)).pages as { id: string }[]).some((x) => x.id === p.id);

/** The page is as it was before it went to the Trash: live, in `section`, searchable, with its task and its file. */
async function assertWhole(s: Space, p: Page, section: string, what: string) {
  const r = row<{ deleted_at: string | null; trash_id: string | null; section_id: string }>('SELECT deleted_at, trash_id, section_id FROM pages WHERE id = ?', p.id);
  assert.ok(r, `${what}: the page exists (it was restored: it must not be deleted for good)`);
  assert.equal(r.deleted_at, null, `${what}: the page is live`);
  assert.equal(r.trash_id, null, `${what}: the page has no Trash entry`);
  assert.equal(r.section_id, section, `${what}: the page is in its section`);
  assert.ok(await found(s, p), `${what}: the page is found by search (its search row was not removed)`);
  const t = row<{ deleted_at: string | null; page_id: string | null }>('SELECT deleted_at, page_id FROM tasks WHERE id = ?', p.task);
  assert.ok(t, `${what}: its task exists`);
  assert.equal(t.deleted_at, null, `${what}: its task is live`);
  assert.equal(t.page_id, p.id, `${what}: its task is still on the page`);
  const f = row<{ workspace_id: string | null; page_id: string | null }>('SELECT workspace_id, page_id FROM files WHERE id = ?', p.file);
  assert.equal(f?.workspace_id, s.ws, `${what}: its file still belongs to the workspace`);
  assert.equal(f?.page_id, p.id, `${what}: its file is still attached to the page`);
}
/** The page went for good, with the task that was in the Trash with it; its file is no longer the workspace's. */
function assertGone(p: Page, what: string) {
  assert.ok(!exists('pages', p.id), `${what}: the page is gone`);
  assert.ok(!exists('tasks', p.task), `${what}: the task that went to the Trash with it is gone`);
  assert.ok(!row('SELECT 1 AS x FROM pages_fts WHERE page_id = ?', p.id), `${what}: no search row is left`);
  assert.equal(row<{ workspace_id: string | null }>('SELECT workspace_id FROM files WHERE id = ?', p.file)?.workspace_id ?? null, null, `${what}: its file left the workspace`);
}

// ── The two sides ──

const NOT_IN_TRASH = { status: 404, message: 'That is not in the Trash' };
const me = () => owner.user.id;

const isSql = (start: string) => (op: Op) => op.m !== 'tx' && op.sql.startsWith(start);
/** The first statement of a purge's or a restore's transaction: it takes the entry's row lock (claimEntry). */
const claims = (table: 'pages' | 'sections' | 'notebooks' | 'tasks') => isSql(`UPDATE ${table} SET deleted_at = deleted_at WHERE id = ?`);
/** A section purge has locked the pages it will delete. */
const lockedPagesOfSections = isSql('UPDATE pages SET deleted_at = deleted_at WHERE section_id IN');

/** Stop (once) right after the first statement `match` accepts: inside the transaction, with its locks held. */
function pauseAfter(match: (op: Op) => boolean) {
  const g = gate();
  let done = false;
  const hooks: StepHooks = {
    after: async (op, at) => {
      if (done || !match(op)) return;
      done = true;
      assert.ok(at.inTx, 'the pause is inside the transaction');
      await g.wait();
    },
  };
  return { hooks, reached: g.reached, open: g.open };
}
/** Stop (once) before the first transaction: everything was read, nothing is written or locked yet. */
function pauseBeforeTx() {
  const g = gate();
  let done = false;
  const hooks: StepHooks = {
    before: async (op) => {
      if (done || op.m !== 'tx') return;
      done = true;
      await g.wait();
    },
  };
  return { hooks, reached: g.reached, open: g.open };
}

/** Start one side now; its result is looked at later. */
function start<R>(p: Promise<R>): Promise<PromiseSettledResult<R>> {
  return Promise.allSettled([p]).then(([r]) => r);
}
function assertWon<R>(r: PromiseSettledResult<R>, what: string): R {
  if (r.status === 'rejected') assert.fail(`${what}: expected it to succeed, got ${(r.reason as Error)?.message ?? r.reason}`);
  return r.value;
}
function assertLost(r: PromiseSettledResult<unknown>, what: string) {
  assert.equal(r.status, 'rejected', `${what}: expected "not in the Trash"`);
  const e = (r as PromiseRejectedResult).reason as { status?: number; message?: string };
  assert.deepEqual({ status: e.status, message: e.message }, NOT_IN_TRASH, what);
}

// ── Delete forever a page ──

test('Postgres: a restore that commits after Delete forever has read the page: the purge answers 404, the page is whole', { skip }, async () => {
  const s = await space();
  const p = await trashedPage(s);
  const pause = pauseBeforeTx();
  const purge = start(A.run(core.purgeItem('page', p.id, me()), pause.hooks));
  await pause.reached; // it has checked the entry and the person: the state the old unguarded DELETE acted on
  await B.run(core.restoreItem('page', p.id, me()));
  pause.open();
  assertLost(await purge, 'Delete forever');
  await assertWhole(s, p, s.general, 'restored first');
});

test('Postgres: a restore that arrives while Delete forever is inside its transaction waits, then answers 404; the page is gone', { skip }, async () => {
  const s = await space();
  const p = await trashedPage(s);
  const pause = pauseAfter(claims('pages'));
  const purge = start(A.run(core.purgeItem('page', p.id, me()), pause.hooks));
  await pause.reached;
  const restore = start(B.run(core.restoreItem('page', p.id, me())));
  await untilWaitingForLock(monitor, B.pid, 'the restore');
  assert.ok(exists('pages', p.id), 'nothing is decided while both are open');
  pause.open();
  assertWon(await purge, 'Delete forever');
  assertLost(await restore, 'Restore');
  assertGone(p, 'purged first');
});

test('Postgres: Delete forever that arrives while a restore is inside its transaction waits, then answers 404; the page is whole', { skip }, async () => {
  const s = await space();
  const p = await trashedPage(s);
  const pause = pauseAfter(claims('pages'));
  const restore = start(B.run(core.restoreItem('page', p.id, me()), pause.hooks));
  await pause.reached;
  const purge = start(A.run(core.purgeItem('page', p.id, me())));
  await untilWaitingForLock(monitor, A.pid, 'Delete forever');
  pause.open();
  assertWon(await restore, 'Restore');
  assertLost(await purge, 'Delete forever');
  await assertWhole(s, p, s.general, 'restored first');
});

test('Postgres: Delete forever and Restore started together, twenty times: always exactly one wins and the page matches', { skip }, async () => {
  const s = await space();
  const winners = { purge: 0, restore: 0 };
  for (let i = 0; i < 20; i++) {
    const p = await trashedPage(s);
    const runPurge = () => start(A.run(core.purgeItem('page', p.id, me())));
    const runRestore = () => start(B.run(core.restoreItem('page', p.id, me())));
    let purging: ReturnType<typeof runPurge>;
    let restoring: ReturnType<typeof runRestore>;
    if (i % 2) {
      restoring = runRestore();
      purging = runPurge();
    } else {
      purging = runPurge();
      restoring = runRestore();
    }
    const [purge, restore] = [await purging, await restoring];
    if (restore.status === 'fulfilled') {
      assertLost(purge, `round ${i}: Delete forever`);
      await assertWhole(s, p, s.general, `round ${i}`);
      winners.restore++;
    } else {
      assertLost(restore, `round ${i}: Restore`);
      assertWon(purge, `round ${i}: Delete forever`);
      assertGone(p, `round ${i}`);
      winners.purge++;
    }
  }
  assert.equal(winners.purge + winners.restore, 20, JSON.stringify(winners));
});

// ── Delete forever a section, with a page in it that has its own Trash entry ──

async function sectionWithOwnPage(s: Space) {
  const sub = (await ok('POST', `/notebooks/${s.nb}/sections`, { name: 'Going' })).id as string;
  const own = await page(s, sub); // its own Trash entry: can be restored on its own
  const other = await page(s, sub); // goes with the section
  await ok('DELETE', `/pages/${own.id}`);
  await ok('DELETE', `/sections/${sub}`);
  return { sub, own, other };
}

test('Postgres: a page restored out of a section after the section purge began, before its pages were locked: left alone, whole', { skip }, async () => {
  const s = await space();
  const f = await sectionWithOwnPage(s);
  const pause = pauseAfter(claims('sections'));
  const purge = start(A.run(core.purgeItem('section', f.sub, me()), pause.hooks));
  await pause.reached;
  await B.run(core.restoreItem('page', f.own.id, me())); // does not wait: the purge holds the section, not yet the page
  pause.open();
  assertWon(await purge, 'Delete forever (section)');
  assert.ok(!exists('sections', f.sub), 'the section is gone');
  assertGone(f.other, 'the page trashed with the section');
  await assertWhole(s, f.own, s.general, 'restored out of the section');
});

test('Postgres: a page restore that holds its page while the section purge wants it: the purge waits, then leaves the moved page alone', { skip }, async () => {
  const s = await space();
  const f = await sectionWithOwnPage(s);
  const pause = pauseAfter(claims('pages')); // the restore has its page's lock; the page is still in the doomed section
  const restore = start(B.run(core.restoreItem('page', f.own.id, me()), pause.hooks));
  await pause.reached;
  const purge = start(A.run(core.purgeItem('section', f.sub, me())));
  await untilWaitingForLock(monitor, A.pid, 'the section purge');
  pause.open();
  assertWon(await restore, 'Restore');
  assertWon(await purge, 'Delete forever (section)');
  assert.ok(!exists('sections', f.sub), 'the section is gone');
  assertGone(f.other, 'the page trashed with the section');
  await assertWhole(s, f.own, s.general, 'restored out of the section');
});

test('Postgres: a page restore that arrives after the section purge locked its pages waits, then answers 404; the page went with the section', { skip }, async () => {
  const s = await space();
  const f = await sectionWithOwnPage(s);
  const pause = pauseAfter(lockedPagesOfSections);
  const purge = start(A.run(core.purgeItem('section', f.sub, me()), pause.hooks));
  await pause.reached;
  const restore = start(B.run(core.restoreItem('page', f.own.id, me())));
  await untilWaitingForLock(monitor, B.pid, 'the restore');
  pause.open();
  assertWon(await purge, 'Delete forever (section)');
  assertLost(await restore, 'Restore');
  assertGone(f.own, 'went with the section');
  assertGone(f.other, 'the page trashed with the section');
});

// ── Delete forever a notebook, with a page in it that has its own Trash entry ──
//
// A page trashed on its own, in a notebook trashed later, cannot be restored (409) but can be deleted for good on its
// own. Both purges want the page and the task that went to the Trash with it. The notebook purge locks its sections,
// then its pages, before it touches a task, so both take the page first: one waits for the other, neither is stopped
// by a deadlock ("database is locked" would fail assertWon here).

/** The notebook purge has locked the pages in the notebook; no task or file is touched yet. */
const lockedPagesOfNotebook = isSql('UPDATE pages SET deleted_at = deleted_at WHERE section_id IN (SELECT id FROM sections WHERE notebook_id');

async function notebookWithOwnPage(s: Space) {
  const nb = await ok<{ id: string; sectionId: string }>('POST', `/workspaces/${s.ws}/notebooks`, { name: 'Going' });
  const own = await page(s, nb.sectionId); // its own Trash entry
  const other = await page(s, nb.sectionId); // goes with the notebook
  await ok('DELETE', `/pages/${own.id}`);
  await ok('DELETE', `/notebooks/${nb.id}`);
  return { nb: nb.id, own, other };
}
function assertNotebookGone(f: Awaited<ReturnType<typeof notebookWithOwnPage>>, what: string) {
  assert.ok(!exists('notebooks', f.nb), `${what}: the notebook is gone`);
  assertGone(f.own, `${what}: the page with its own entry`);
  assertGone(f.other, `${what}: the page trashed with the notebook`);
}

test('Postgres: a page purge that holds its page while the notebook purge wants it: the notebook purge waits, both succeed, no deadlock', { skip }, async () => {
  const s = await space();
  const f = await notebookWithOwnPage(s);
  const pause = pauseAfter(claims('pages')); // the page purge has its page; its task is not touched yet
  const pagePurge = start(B.run(core.purgeItem('page', f.own.id, me()), pause.hooks));
  await pause.reached;
  const nbPurge = start(A.run(core.purgeItem('notebook', f.nb, me())));
  await untilWaitingForLock(monitor, A.pid, 'the notebook purge');
  // It waits for the page before it has touched a task: the page's task is not locked, so the page purge can go on.
  assert.ok(exists('tasks', f.own.task), 'nothing is decided while both are open');
  pause.open();
  assertWon(await pagePurge, 'Delete forever (page)');
  assertWon(await nbPurge, 'Delete forever (notebook)');
  assertNotebookGone(f, 'page purge first');
});

test('Postgres: a page purge that arrives after the notebook purge locked its pages waits, then answers 404; all went with the notebook', { skip }, async () => {
  const s = await space();
  const f = await notebookWithOwnPage(s);
  const pause = pauseAfter(lockedPagesOfNotebook);
  const nbPurge = start(A.run(core.purgeItem('notebook', f.nb, me()), pause.hooks));
  await pause.reached;
  const pagePurge = start(B.run(core.purgeItem('page', f.own.id, me())));
  await untilWaitingForLock(monitor, B.pid, 'the page purge');
  pause.open();
  assertWon(await nbPurge, 'Delete forever (notebook)');
  assertLost(await pagePurge, 'Delete forever (page)');
  assertNotebookGone(f, 'notebook purge first');
});

test('Postgres: a page purged after the notebook purge began, before its pages were locked: both succeed', { skip }, async () => {
  const s = await space();
  const f = await notebookWithOwnPage(s);
  const pause = pauseAfter(claims('notebooks'));
  const nbPurge = start(A.run(core.purgeItem('notebook', f.nb, me()), pause.hooks));
  await pause.reached;
  await B.run(core.purgeItem('page', f.own.id, me())); // does not wait: the notebook purge holds the notebook only
  assertGone(f.own, 'purged on its own');
  pause.open();
  assertWon(await nbPurge, 'Delete forever (notebook)');
  assertNotebookGone(f, 'page purged in between');
});

test('Postgres: a notebook purge and the purge of a page inside it started together, ten times: never a deadlock, everything goes', { skip }, async () => {
  const s = await space();
  for (let i = 0; i < 10; i++) {
    const f = await notebookWithOwnPage(s);
    const runNb = () => start(A.run(core.purgeItem('notebook', f.nb, me())));
    const runPage = () => start(B.run(core.purgeItem('page', f.own.id, me())));
    const both = i % 2 ? [runPage(), runNb()].reverse() : [runNb(), runPage()];
    const [nbPurge, pagePurge] = [await both[0], await both[1]];
    assertWon(nbPurge, `round ${i}: Delete forever (notebook)`);
    if (pagePurge.status === 'rejected') assertLost(pagePurge, `round ${i}: Delete forever (page)`); // the notebook took it first
    assertNotebookGone(f, `round ${i}`);
  }
});

// ── A task ──

test('Postgres: restoring a task while its Delete forever is inside its transaction waits, then answers 404', { skip }, async () => {
  const s = await space();
  const id = (await ok('POST', `/workspaces/${s.ws}/tasks`, { title: 'Standalone' })).id as string;
  await ok('DELETE', `/tasks/${id}`);
  const pause = pauseAfter(claims('tasks'));
  const purge = start(A.run(core.purgeItem('task', id, me()), pause.hooks));
  await pause.reached;
  const restore = start(B.run(core.restoreItem('task', id, me())));
  await untilWaitingForLock(monitor, B.pid, 'the restore');
  pause.open();
  assertWon(await purge, 'Delete forever (task)');
  assertLost(await restore, 'Restore');
  assert.ok(!exists('tasks', id), 'the task is gone');
});

// ── Empty Trash and the daily expiry: skip what was restored, carry on ──

test('Postgres: Empty Trash while a notebook in it is restored on another session: the notebook is whole and not counted, the rest goes', { skip }, async () => {
  const s = await space();
  const nb = await ok<{ id: string; sectionId: string }>('POST', `/workspaces/${s.ws}/notebooks`, { name: 'Restored meanwhile' });
  const inNb = await page(s, nb.sectionId);
  await ok('DELETE', `/notebooks/${nb.id}`);
  const other = await trashedPage(s);
  const pause = pauseBeforeTx(); // the Trash has been listed; the first entry is about to go
  const empty = start(A.run(core.emptyTrash(s.ws, me()), pause.hooks));
  await pause.reached;
  await B.run(core.restoreItem('notebook', nb.id, me()));
  pause.open();
  assert.equal(assertWon(await empty, 'Empty Trash'), 1, 'one entry removed: the restored notebook is not counted');
  assertGone(other, 'the other entry');
  assert.equal(row<{ deleted_at: string | null }>('SELECT deleted_at FROM notebooks WHERE id = ?', nb.id)?.deleted_at, null, 'the notebook is live');
  await assertWhole(s, inNb, nb.sectionId, 'in the restored notebook');
  assert.deepEqual(await ok('GET', `/workspaces/${s.ws}/trash`), []);
});

test('Postgres: the daily expiry while an expired page is restored on another session: that page is whole, the other expired page goes', { skip }, async () => {
  const later = new Date(Date.now() + 61 * DAY);
  await A.run(core.purgeExpired(new Date(Date.now() + 1000 * DAY))); // nothing left of the tests above
  const s = await space();
  const kept = await trashedPage(s);
  const expired = await trashedPage(s);
  const pause = pauseBeforeTx(); // the job has its list of expired entries
  const job = start(A.run(core.purgeExpired(later), pause.hooks));
  await pause.reached;
  await B.run(core.restoreItem('page', kept.id, me()));
  pause.open();
  assert.equal(assertWon(await job, 'the expiry job'), 1, 'it removed the one that was still in the Trash');
  assertGone(expired, 'the other expired page');
  await assertWhole(s, kept, s.general, 'restored during the job');
});
