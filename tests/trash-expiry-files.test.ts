// The daily Trash expiry with TRASH_EXPIRY_DELETES_FILES=1, and restores that land while a purge runs, with files.
// (The EXPIRY tests and the stepping runner come from the independent review of #647; the restore tests were
// reproductions of its finding F1 and are adapted here to the fixed purge.)
//
//   RESTORE: a page, or a notebook, restored while Delete forever, Empty Trash or the daily job is running keeps its
//            files, and files it shows that belong to pages that did go. The purge claims its Trash entry first and
//            reads the files that may go only after that (server/data/trash/core.ts purgeRoot), so the files of a
//            restored entry are never even candidates.
//   EXPIRY:  what the daily job must keep and remove before TRASH_EXPIRY_DELETES_FILES=1 is switched on.
//
// The interleavings are forced with a stepping runner: it runs the same generator the server runs
// (server/data/trash/core.ts) step by step, and lets another request commit between two top-level steps (a statement,
// or a whole transaction). tests/trash-restore-race.test.ts does the same for the entries themselves, and
// tests/trash-restore-race-pg.test.ts on real concurrent Postgres sessions. Generated example data only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { settled, storedPath } from './helpers/storage.ts';
import { collabClient, synced, waitFor } from './helpers/collab.ts';
import { runSync, type Op, type Q } from '../server/platform/db/dual.ts';

const DAY = 86_400_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let storage: typeof import('../server/storage/files.ts');
let purge: typeof import('../server/data/files/purge.ts');
let collab: typeof import('../server/collab.ts');
let trash: typeof import('../server/trash.ts');
let core: typeof import('../server/data/trash/core.ts');
let owner: TestUser;

const SETTINGS = ['PURGE_DELETES_FILES', 'TRASH_EXPIRY_DELETES_FILES', 'PURGE_FILES_WARN', 'PURGE_FILES_SEARCH_MS'];

before(async () => {
  for (const k of SETTINGS) delete process.env[k];
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  storage = await import('../server/storage/files.ts');
  purge = await import('../server/data/files/purge.ts');
  collab = await import('../server/collab.ts');
  trash = await import('../server/trash.ts');
  core = await import('../server/data/trash/core.ts');
  owner = await app.signUp('Review Owner');
});
after(async () => {
  storage.setFileStorage(null);
  await app.close();
});
beforeEach(() => {
  for (const k of SETTINGS) delete process.env[k];
  purge.searchHooks.afterRooms = null;
  purge.searchHooks.beforeTable = null;
  storage.sweepHooks.beforeObjectDelete = null;
});

// ── Helpers (as in tests/delete-forever-files.test.ts) ──

interface Space {
  u: TestUser;
  ws: string;
  nb: string;
  section: string;
}
interface Upload {
  id: string;
  url: string;
  path: string;
}

async function space(u: TestUser = owner, name = 'Files'): Promise<Space> {
  const ws = (await app.call('POST', '/workspaces', u.token, { name })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notebook' })).data as { id: string; sectionId: string };
  return { u, ws, nb: nb.id, section: nb.sectionId };
}
const newPage = async (s: Space, title = 'Page', section = s.section) => (await app.call('POST', `/sections/${section}/pages`, s.u.token, { title })).data.id as string;

async function upload(s: Space, pageId: string | null): Promise<Upload> {
  const r = await fetch(`${app.origin}/api/workspaces/${s.ws}/files${pageId ? `?pageId=${pageId}` : ''}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${s.u.token}`, 'content-type': 'application/octet-stream', 'x-filename': 'note.txt' },
    body: new Uint8Array(Buffer.from(`file ${crypto.randomUUID()}`)),
  });
  assert.equal(r.status, 200, 'upload');
  const data = (await r.json()) as { id: string; url: string };
  return { id: data.id, url: data.url, path: await storedPath(data.id) };
}
function write(pageId: string, text: string) {
  collab.editPageDoc(pageId, (doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('default').push([p]);
  });
}
/** Removes everything from a page's document (the saved versions keep what was there). */
function clear(pageId: string) {
  collab.editPageDoc(pageId, (doc) => {
    const f = doc.getXmlFragment('default');
    f.delete(0, f.length);
  });
}
async function pageWithFile(s: Space, title = 'Has a file'): Promise<{ page: string; file: Upload }> {
  const page = await newPage(s, title);
  const file = await upload(s, page);
  write(page, `see ${file.url}`);
  return { page, file };
}
const toTrash = async (s: Space, page: string) => assert.equal((await app.call('DELETE', `/pages/${page}`, s.u.token)).status, 200, 'to Trash');
const pageExists = (id: string) => !!db.prepare('SELECT 1 FROM pages WHERE id = ?').get(id);
const row = (f: Upload) => db.prepare('SELECT id, workspace_id, page_id, detached_at FROM files WHERE id = ?').get(f.id) as { id: string; workspace_id: string | null; page_id: string | null; detached_at: string | null } | undefined;

async function assertGone(f: Upload, why = 'file') {
  assert.equal(row(f), undefined, `${why}: the database record is gone`);
  await settled();
  assert.equal(fs.existsSync(f.path), false, `${why}: the stored object is gone`);
}
async function assertKept(f: Upload, why = 'file') {
  assert.ok(row(f), `${why}: the database record stays`);
  await settled();
  assert.equal(fs.existsSync(f.path), true, `${why}: the stored object stays`);
}

/** The daily job, 61 days from now, with the file setting on. */
function expire(): number {
  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  return trash.purgeExpired(new Date(Date.now() + 61 * DAY));
}
/** Clears what earlier tests left in the Trash, files untouched, so a test's counts are its own. */
function drainTrash() {
  delete process.env.TRASH_EXPIRY_DELETES_FILES;
  trash.purgeExpired(new Date(Date.now() + 61 * DAY));
}

class Crash extends Error {}

/**
 * runSync, one top-level statement at a time. `between(op, n)` runs before the n-th top-level step (a statement, or a
 * whole `tx` block): there another request may commit, as it may on Postgres. Throwing from it is a process crash
 * at that point (everything committed so far stays).
 */
function stepped<R>(g: Q<R>, between: (op: Op, n: number) => void): R {
  let input: unknown;
  let failure: { e: unknown } | null = null;
  for (let n = 0; ; n++) {
    const step = failure ? g.throw(failure.e) : g.next(input);
    failure = null;
    if (step.done) return step.value;
    const op = step.value;
    between(op, n);
    try {
      input =
        op.m === 'tx'
          ? db.transaction(() => runSync(db, op.body()))()
          : runSync(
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
/** Before every top-level step of `g` in turn (a fresh fixture each time), and once after it ended: run `between`. */
async function atEveryStep<F>(fixture: () => Promise<F>, g: (f: F) => Q<unknown>, between: (f: F) => void, check: (f: F, when: string) => Promise<void>) {
  for (let at = 0; ; at++) {
    const f = await fixture();
    let ran = false;
    let steps = 0;
    try {
      stepped(g(f), (_op, n) => {
        steps = n + 1;
        if (n !== at) return;
        between(f);
        ran = true;
      });
    } catch (e) {
      // The request that lost answers "That is not in the Trash" (404).
      if ((e as { status?: number }).status !== 404) throw e;
    }
    if (!ran) between(f); // the purge had no step `at`: the other request arrives after it ended
    await settled();
    await check(f, ran ? `restore before step ${at} of ${steps}` : 'restore after the purge ended');
    if (!ran) return;
  }
}
/** A restore that may lose (404): returns whether it went through. */
function tryRestore(kind: 'page' | 'notebook', id: string, userId: string): boolean {
  try {
    trash.restoreItem(kind, id, userId);
    return true;
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
    return false;
  }
}

// ───────── RESTORE: a restore that lands while the purge is running ─────────

test('RESTORE delete forever: wherever a restore lands, the page is either restored whole with its file, or gone with it', async () => {
  const s = await space();
  let won = 0;
  let lost = 0;
  await atEveryStep(
    async () => {
      const a = await pageWithFile(s);
      await toTrash(s, a.page);
      return { ...a, restored: false };
    },
    (f) => core.purgeItem('page', f.page, s.u.user.id),
    (f) => {
      f.restored = tryRestore('page', f.page, s.u.user.id);
    },
    async (f, when) => {
      if (f.restored) {
        won++;
        assert.ok(pageExists(f.page), `${when}: a page that was restored must not be deleted for good`);
        await assertKept(f.file, `${when}: the file of the restored page`);
        assert.deepEqual({ ws: row(f.file)!.workspace_id, page: row(f.file)!.page_id, mark: row(f.file)!.detached_at }, { ws: s.ws, page: f.page, mark: null }, `${when}: the file is untouched`);
      } else {
        lost++;
        assert.ok(!pageExists(f.page), `${when}: the restore answered 404, so the page went`);
        await assertGone(f.file, `${when}: the file of the deleted page`);
      }
    },
  );
  assert.ok(won > 0 && lost > 0, `both outcomes were seen (restored ${won}, purged ${lost})`);
});

test('RESTORE daily expiry (TRASH_EXPIRY_DELETES_FILES=1): a page restored while the job runs keeps its file and a file it shows from a page that expired', async () => {
  const s = await space();
  let won = 0;
  await atEveryStep(
    async () => {
      drainTrash();
      const a = await pageWithFile(s, 'Restored during the job');
      const gone = await pageWithFile(s, 'Expires');
      write(a.page, `also shows ${gone.file.url}`);
      await toTrash(s, a.page);
      await toTrash(s, gone.page);
      process.env.TRASH_EXPIRY_DELETES_FILES = '1';
      return { a, gone, restored: false };
    },
    () => core.purgeExpired(new Date(Date.now() + 61 * DAY)),
    (f) => {
      f.restored = tryRestore('page', f.a.page, s.u.user.id);
    },
    async (f, when) => {
      assert.ok(!pageExists(f.gone.page), `${when}: the other page expired`);
      if (!f.restored) {
        assert.ok(!pageExists(f.a.page), `${when}: the restore answered 404, so the page expired`);
        await assertGone(f.a.file, `${when}: its file`);
        await assertGone(f.gone.file, `${when}: the other file (nothing shows it any more)`);
        return;
      }
      won++;
      assert.ok(pageExists(f.a.page), `${when}: the restored page survives the job`);
      await assertKept(f.a.file, `${when}: the file of the restored page`);
      assert.equal(row(f.a.file)!.page_id, f.a.page, `${when}: still attached to it`);
      await assertKept(f.gone.file, `${when}: a file of the expired page that the restored page shows`);
    },
  );
  assert.ok(won > 0, 'the restore went through in at least one position');
});

test('RESTORE Empty Trash: a notebook restored while the Trash is being emptied keeps its pages and files; the other entry and its file go', async () => {
  let won = 0;
  await atEveryStep(
    async () => {
      const s = await space();
      const other = await pageWithFile(s, 'Other entry');
      await toTrash(s, other.page);
      const nb = (await app.call('POST', `/workspaces/${s.ws}/notebooks`, s.u.token, { name: 'Restored meanwhile' })).data as { id: string; sectionId: string };
      const a = await pageWithFile({ ...s, nb: nb.id, section: nb.sectionId });
      assert.equal((await app.call('DELETE', `/notebooks/${nb.id}`, s.u.token)).status, 200, 'notebook to Trash');
      return { s, nb: nb.id, a, other, restored: false, removed: -1 };
    },
    function* (f) {
      f.removed = yield* core.emptyTrash(f.s.ws, f.s.u.user.id);
    },
    (f) => {
      f.restored = tryRestore('notebook', f.nb, f.s.u.user.id);
    },
    async (f, when) => {
      assert.ok(!pageExists(f.other.page), `${when}: the other entry went`);
      await assertGone(f.other.file, `${when}: the other entry's file`);
      if (!f.restored) {
        assert.equal(f.removed, 2, `${when}: both entries removed`);
        await assertGone(f.a.file, `${when}: the notebook's file`);
        return;
      }
      won++;
      assert.equal(f.removed, 1, `${when}: the restored notebook is not counted`);
      assert.ok(db.prepare('SELECT 1 FROM notebooks WHERE id = ?').get(f.nb), `${when}: the restored notebook survives`);
      assert.ok(pageExists(f.a.page), `${when}: and its page`);
      await assertKept(f.a.file, `${when}: and its file`);
      assert.equal(row(f.a.file)!.page_id, f.a.page, `${when}: still attached to its page`);
    },
  );
  assert.ok(won > 0, 'the restore went through in at least one position');
});

// ───────── SEARCH: a paste that arrives while the search is reading the tables ─────────

test('SEARCH keeps a file pasted into an open page after the open pages were read and saved after its row was read', async () => {
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Open while the search runs');
  const client = collabClient(app, b, s.u.token);
  try {
    await synced(client);
    await waitFor(() => collab.liveDocStates().length > 0, 3000, 'the room to be open');
    await toTrash(s, a.page);
    let pasted = 0;
    // `pages` (and every table that could name the file) has been read when the search reaches `users`, the last one.
    purge.searchHooks.beforeTable = (t) => {
      if (t !== 'users' || pasted++) return;
      write(b, `pasted meanwhile ${a.file.url}`); // into the open room, and saved at once
    };
    assert.equal((await app.call('DELETE', `/trash/page/${a.page}`, s.u.token)).status, 200, 'Delete forever');
    assert.equal(pasted, 1, 'the paste landed inside the search');
    assert.ok(!pageExists(a.page));
    await assertKept(a.file, 'named by a page that got it during the search');
  } finally {
    client.destroy();
  }
});

// ───────── EXPIRY: what the daily job must keep ─────────

test('EXPIRY keeps a file used on a live page of another person in another workspace; removes it when that page expires too', async () => {
  drainTrash();
  const s = await space();
  const other = await app.signUp('Expiry Other');
  const o = await space(other, 'Other workspace');
  const a = await pageWithFile(s);
  const b = await newPage(o, 'Uses it');
  write(b, `from elsewhere ${a.file.url}`);
  const lone = await pageWithFile(s, 'Nobody else uses this');
  await toTrash(s, a.page);
  await toTrash(s, lone.page);
  assert.equal(expire(), 2);
  await assertKept(a.file, 'used in another workspace');
  assert.ok(row(a.file)!.detached_at, 'kept with the mark, so it can go with its last page');
  await assertGone(lone.file, 'used nowhere else');
  await toTrash(o, b);
  assert.equal(expire(), 1);
  await assertGone(a.file, 'after its last page expired');
});

test('EXPIRY keeps a file that is only in an older saved version of a live page (the version can be restored)', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Had it once');
  write(b, `was here ${a.file.url}`);
  assert.equal((await app.call('POST', `/pages/${b}/versions`, s.u.token, { reason: 'manual' })).status, 200, 'a saved version');
  clear(b);
  assert.ok(!String((db.prepare('SELECT text FROM pages WHERE id = ?').get(b) as { text: string | null }).text ?? '').includes(a.file.id), 'the current page no longer names it');
  await toTrash(s, a.page);
  assert.equal(expire(), 1);
  await assertKept(a.file, 'named by a version only');
});

test('EXPIRY keeps a file used on a page that is in the Trash but not expired yet; restoring that page still shows it', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'In the Trash, younger');
  write(b, a.file.url);
  await toTrash(s, a.page);
  await toTrash(s, b);
  // Only `a` is old enough: its entry is dated back 61 days, `b` stays fresh.
  db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 61 * DAY).toISOString(), a.page);
  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  assert.equal(trash.purgeExpired(new Date()), 1);
  assert.ok(!pageExists(a.page) && pageExists(b));
  await assertKept(a.file, 'named by a page still in the Trash');
  assert.equal((await app.call('POST', `/trash/page/${b}/restore`, s.u.token, {})).status, 200, 'restore');
  assert.equal((await app.fetchFile(a.file.url, s.u)).status, 200, 'the restored page still shows the file');
});

test('EXPIRY keeps a file pasted into a page somebody has open and that is not saved yet', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  const b = await newPage(s, 'Open');
  const client = collabClient(app, b, s.u.token);
  try {
    await synced(client);
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`pasting ${a.file.url}`)]);
    client.doc.getXmlFragment('default').push([p]);
    await waitFor(() => collab.liveDocStates().some((st) => Buffer.from(st).includes(a.file.id)), 3000, 'the paste to reach the server');
    await toTrash(s, a.page);
    assert.equal(expire(), 1);
    await assertKept(a.file, 'named by an open page');
  } finally {
    client.destroy();
  }
});

test('EXPIRY two expired pages share a file: it goes; with a third, live page it stays', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  const a2 = await newPage(s, 'Copy');
  write(a2, a.file.url);
  const c = await pageWithFile(s);
  const c2 = await newPage(s, 'Copy');
  write(c2, c.file.url);
  const live = await newPage(s, 'Live');
  write(live, c.file.url);
  for (const p of [a.page, a2, c.page, c2]) await toTrash(s, p);
  assert.equal(expire(), 4);
  await assertGone(a.file, 'only expired pages used it');
  await assertKept(c.file, 'a live page uses it');
});

test('EXPIRY an expired notebook takes the files of all its pages, also of a page trashed on its own before; a file used outside stays', async () => {
  drainTrash();
  const s = await space();
  const nb = (await app.call('POST', `/workspaces/${s.ws}/notebooks`, s.u.token, { name: 'Goes' })).data as { id: string; sectionId: string };
  const inNb = { ...s, nb: nb.id, section: nb.sectionId };
  const a = await pageWithFile(inNb);
  const early = await pageWithFile(inNb, 'Trashed on its own first');
  const usedOutside = await pageWithFile(inNb, 'Used outside');
  const live = await newPage(s, 'Live, other notebook');
  write(live, usedOutside.file.url);
  await toTrash(inNb, early.page);
  assert.equal((await app.call('DELETE', `/notebooks/${nb.id}`, s.u.token)).status, 200, 'notebook to Trash');
  assert.ok(expire() >= 1);
  assert.equal(db.prepare('SELECT 1 FROM notebooks WHERE id = ?').get(nb.id), undefined, 'the notebook expired');
  await assertGone(a.file, 'in the notebook');
  await assertGone(early.file, 'on the page trashed before the notebook');
  await assertKept(usedOutside.file, 'used by a page outside the notebook');
});

test('EXPIRY a page restored before the job runs keeps its files, and files it shares', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  const gone = await pageWithFile(s, 'Expires');
  write(a.page, gone.file.url);
  await toTrash(s, a.page);
  await toTrash(s, gone.page);
  assert.equal((await app.call('POST', `/trash/page/${a.page}/restore`, s.u.token, {})).status, 200, 'restore');
  assert.equal(expire(), 1);
  assert.ok(pageExists(a.page));
  await assertKept(a.file, 'its own file');
  await assertKept(gone.file, 'a file of the expired page that the restored page shows');
});

test('EXPIRY when the search fails or runs out of time: the pages still expire, every file stays, and the job does not throw', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  const b = await pageWithFile(s);
  await toTrash(s, a.page);
  purge.searchHooks.beforeTable = (t) => {
    if (t === 'tasks') throw new Error('cannot read');
  };
  assert.equal(expire(), 1);
  assert.ok(!pageExists(a.page));
  await assertKept(a.file, 'search failed');
  purge.searchHooks.beforeTable = null;

  await toTrash(s, b.page);
  process.env.PURGE_FILES_SEARCH_MS = '1';
  // The clock passes the 1 ms budget while the first table is read.
  purge.searchHooks.afterRooms = () => {
    const until = Date.now() + 5;
    while (Date.now() < until);
  };
  assert.equal(expire(), 1);
  assert.ok(!pageExists(b.page));
  await assertKept(b.file, 'out of time');
  // What this costs (documented, not a loss): both are now marked leftovers that nothing will remove.
  for (const f of [a.file, b.file]) assert.ok(row(f)!.detached_at, 'kept and marked');
});

test('EXPIRY the kill switch wins: PURGE_DELETES_FILES=0 with TRASH_EXPIRY_DELETES_FILES=1 removes no file', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  await toTrash(s, a.page);
  process.env.PURGE_DELETES_FILES = '0';
  assert.equal(expire(), 1);
  await assertKept(a.file, 'kill switch');
  assert.equal(row(a.file)!.detached_at, null, 'and no mark: exactly the old behaviour');
});

test('EXPIRY a crash after the pages went and before the files were decided loses nothing (the files stay, for good)', async () => {
  drainTrash();
  const s = await space();
  const a = await pageWithFile(s);
  await toTrash(s, a.page);
  process.env.TRASH_EXPIRY_DELETES_FILES = '1';
  let blocks = 0;
  assert.throws(
    () =>
      stepped(core.purgeExpired(new Date(Date.now() + 61 * DAY)), (op) => {
        // Block 1 deletes the page; block 2 is the one decision about the files. The process dies before it.
        if (op.m === 'tx' && ++blocks === 2) throw new Crash();
      }),
    Crash,
  );
  assert.ok(!pageExists(a.page), 'the page deletion had committed');
  await assertKept(a.file, 'crash before the decision');
  assert.deepEqual({ ...row(a.file)! }, { id: a.file.id, workspace_id: null, page_id: null, detached_at: null }, 'left without a page and without the mark');
  // Nothing takes it later: not the next run, and not a deletion of a page that names it (no mark).
  const b = await newPage(s, 'Names the leftover');
  write(b, a.file.url);
  await toTrash(s, b);
  assert.equal(expire(), 1);
  await assertKept(a.file, 'a leftover stays stored');
});
