// A restore that arrives while "Delete forever", Empty Trash or the daily expiry is working on the same Trash entry
// (server/data/trash/core.ts claimEntry). The purge used to read the entry, then write in several steps, the last an
// unguarded DELETE: a restore that committed in between was answered "restored" and the item was deleted for good.
//
// Here the purge is run one database step at a time and a real restore is committed before step k, for every k. Each
// time exactly one of the two must win, and the loser must have changed nothing:
//   the restore won: the item is live and whole (searchable, its task, its file still the workspace's), the purge
//                    answers 404 / skips it and carries on with the other entries;
//   the purge won:   the item is gone and the restore answers 404.
// Runs on SQLite and, in the Postgres CI job, on Postgres (one connection: the order is forced by the stepping).
// tests/trash-restore-race-pg.test.ts does the same with separate Postgres connections that really run concurrently.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { runSync, type Op, type Q } from '../server/platform/db/dual.ts';

const DAY = 86_400_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let trash: typeof import('../server/trash.ts');
let core: typeof import('../server/data/trash/core.ts');
let owner: TestUser;

before(async () => {
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  trash = await import('../server/trash.ts');
  core = await import('../server/data/trash/core.ts');
  owner = await app.signUp('Race Owner');
});
after(() => app.close());

// ── Fixtures ──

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

const row = <T>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as T | undefined;
const exists = (table: string, id: string) => !!row(`SELECT 1 AS x FROM ${table} WHERE id = ?`, id);
const liveRow = (table: string, id: string) => {
  const r = row<{ deleted_at: string | null }>(`SELECT deleted_at FROM ${table} WHERE id = ?`, id);
  return !!r && r.deleted_at === null;
};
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

// ── Stepping ──

type Outcome<R> = { ok: true; value: R } | { ok: false; status: number };

function attempt<R>(fn: () => R): Outcome<R> {
  try {
    return { ok: true, value: fn() };
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status !== 404) throw e; // only "That is not in the Trash" is an acceptable way to lose
    assert.equal((e as Error).message, 'That is not in the Trash');
    return { ok: false, status };
  }
}

/**
 * Run `g` as runSync does, one top-level step at a time (a transaction is one step: nothing else can run inside it
 * on one connection), and call `between` once, before step `at`. `fired` is false when `g` ended before step `at`.
 */
function stepped<R>(g: Q<R>, at: number, between: () => void): { result: Outcome<R>; fired: boolean } {
  let fired = false;
  const result = attempt(() => {
    let input: unknown;
    let failure: { e: unknown } | null = null;
    for (let n = 0; ; n++) {
      const step = failure ? g.throw(failure.e) : g.next(input);
      failure = null;
      if (step.done) return step.value;
      const op: Op = step.value;
      if (n === at) {
        fired = true;
        between();
      }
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
  });
  return { result, fired };
}

/**
 * For every step k of the purge: a fresh fixture, the restore committed before step k, then `check`; and a last round
 * with the restore after the purge has ended. Both winners must have been seen (else the window was not covered).
 */
async function everyInterleaving<F, P>(
  fixture: () => Promise<F>,
  purge: (f: F) => Q<P>,
  restore: (f: F) => unknown,
  check: (f: F, restored: boolean, purged: Outcome<P>, k: number) => Promise<void>,
) {
  const winners = new Set<string>();
  for (let k = 0; k < 400; k++) {
    const f = await fixture();
    let restored: Outcome<unknown> | null = null;
    const { result, fired } = stepped(purge(f), k, () => {
      restored = attempt(() => restore(f));
    });
    // The purge ended before step k: the last round, with the restore arriving after it.
    if (!fired) restored = attempt(() => restore(f));
    const r = restored as Outcome<unknown> | null;
    assert.ok(r, 'the restore ran');
    winners.add(r.ok ? 'restore' : 'purge');
    await check(f, r.ok, result, k);
    if (!fired) {
      assert.ok(!r.ok, 'a restore after the purge finds nothing');
      assert.ok(winners.has('restore') && winners.has('purge'), `both orders were covered (saw: ${[...winners].join(', ')})`);
      return;
    }
  }
  assert.fail('the purge never ended');
}

function drainTrash() {
  runSync(db, core.purgeExpired(new Date(Date.now() + 1000 * DAY)));
}

// ── Delete forever ──

test('Delete forever a page while it is restored: whichever wins, the other changes nothing (every interleaving)', async () => {
  const s = await space();
  await everyInterleaving(
    async () => {
      const p = await page(s);
      await ok('DELETE', `/pages/${p.id}`);
      return p;
    },
    (p) => core.purgeItem('page', p.id, owner.user.id),
    (p) => trash.restoreItem('page', p.id, owner.user.id),
    async (p, restored, purged, k) => {
      const what = `restore before step ${k}`;
      assert.notEqual(restored, purged.ok, `${what}: exactly one of restore and Delete forever succeeds`);
      if (restored) await assertWhole(s, p, s.general, what);
      else assertGone(p, what);
    },
  );
});

test('Delete forever a section while a page in it, trashed on its own earlier, is restored: the page is left alone or goes, never half', async () => {
  const s = await space();
  await everyInterleaving(
    async () => {
      const sub = (await ok('POST', `/notebooks/${s.nb}/sections`, { name: 'Going' })).id as string;
      const own = await page(s, sub); // its own Trash entry
      const other = await page(s, sub); // goes with the section
      await ok('DELETE', `/pages/${own.id}`);
      await ok('DELETE', `/sections/${sub}`);
      return { sub, own, other };
    },
    (f) => core.purgeItem('section', f.sub, owner.user.id),
    (f) => trash.restoreItem('page', f.own.id, owner.user.id),
    async (f, restored, purged, k) => {
      const what = `restore before step ${k}`;
      assert.ok(purged.ok, `${what}: the section itself was not restored, so it goes`);
      assert.ok(!exists('sections', f.sub), `${what}: the section is gone`);
      assertGone(f.other, `${what}, the page trashed with the section`);
      // Restored: the page moved to the notebook's first section (its own is in the Trash) and must be untouched.
      if (restored) await assertWhole(s, f.own, s.general, what);
      else assertGone(f.own, what);
    },
  );
});

test('Delete forever a section while a subsection, trashed on its own earlier, is restored: the subsection and its page are left alone or go', async () => {
  const s = await space();
  await everyInterleaving(
    async () => {
      const top = (await ok('POST', `/notebooks/${s.nb}/sections`, { name: 'Going' })).id as string;
      const sub = (await ok('POST', `/notebooks/${s.nb}/sections`, { name: 'Inside', parentId: top })).id as string;
      const inSub = await page(s, sub);
      await ok('DELETE', `/sections/${sub}`); // its own Trash entry, with its page
      await ok('DELETE', `/sections/${top}`);
      return { top, sub, inSub };
    },
    (f) => core.purgeItem('section', f.top, owner.user.id),
    (f) => trash.restoreItem('section', f.sub, owner.user.id),
    async (f, restored, purged, k) => {
      const what = `restore before step ${k}`;
      assert.ok(purged.ok, `${what}: the outer section was not restored, so it goes`);
      assert.ok(!exists('sections', f.top), `${what}: the outer section is gone`);
      if (restored) {
        const sec = row<{ deleted_at: string | null; parent_id: string | null }>('SELECT deleted_at, parent_id FROM sections WHERE id = ?', f.sub);
        assert.ok(sec, `${what}: the restored subsection exists`);
        assert.equal(sec.deleted_at, null, `${what}: the restored subsection is live`);
        assert.equal(sec.parent_id, null, `${what}: it went to the top of its notebook`);
        await assertWhole(s, f.inSub, f.sub, what);
      } else {
        assert.ok(!exists('sections', f.sub), `${what}: the subsection is gone`);
        assertGone(f.inSub, what);
      }
    },
  );
});

test('Delete forever a task while it is restored: exactly one of them succeeds', async () => {
  const s = await space();
  await everyInterleaving(
    async () => {
      const id = (await ok('POST', `/workspaces/${s.ws}/tasks`, { title: 'Standalone' })).id as string;
      await ok('DELETE', `/tasks/${id}`);
      return id;
    },
    (id) => core.purgeItem('task', id, owner.user.id),
    (id) => trash.restoreItem('task', id, owner.user.id),
    async (id, restored, purged, k) => {
      const what = `restore before step ${k}`;
      assert.notEqual(restored, purged.ok, `${what}: exactly one of restore and Delete forever succeeds`);
      if (restored) assert.ok(liveRow('tasks', id), `${what}: the restored task is live`);
      else assert.ok(!exists('tasks', id), `${what}: the task is gone`);
    },
  );
});

// ── Empty Trash ──

test('Empty Trash while a notebook in it is restored: the notebook is skipped whole and not counted, the rest still goes', async () => {
  await everyInterleaving(
    async () => {
      const s = await space();
      const nb = await ok<{ id: string; sectionId: string }>('POST', `/workspaces/${s.ws}/notebooks`, { name: 'Restored meanwhile' });
      const inNb = await page(s, nb.sectionId);
      const other = await page(s);
      await ok('DELETE', `/notebooks/${nb.id}`);
      await ok('DELETE', `/pages/${other.id}`);
      return { s, nb, inNb, other };
    },
    (f) => core.emptyTrash(f.s.ws, owner.user.id),
    (f) => trash.restoreItem('notebook', f.nb.id, owner.user.id),
    async (f, restored, purged, k) => {
      const what = `restore before step ${k}`;
      assert.ok(purged.ok, `${what}: Empty Trash itself succeeds`);
      assertGone(f.other, `${what}, the other entry`);
      if (restored) {
        assert.ok(liveRow('notebooks', f.nb.id), `${what}: the restored notebook is live`);
        assert.ok(liveRow('sections', f.nb.sectionId), `${what}: its section is live`);
        await assertWhole(f.s, f.inNb, f.nb.sectionId, what);
        assert.equal(purged.value, 1, `${what}: only the other entry is counted as removed`);
      } else {
        assert.ok(!exists('notebooks', f.nb.id), `${what}: the notebook is gone`);
        assertGone(f.inNb, what);
        assert.equal(purged.value, 2, `${what}: both entries are counted`);
      }
      assert.deepEqual(await ok('GET', `/workspaces/${f.s.ws}/trash`), [], `${what}: the Trash is empty`);
    },
  );
});

// ── The daily expiry ──

test('Daily expiry while an expired page is restored: that page is skipped whole, the other expired entries still go', async () => {
  const s = await space();
  const later = new Date(Date.now() + 61 * DAY);
  await everyInterleaving(
    async () => {
      drainTrash(); // the job looks at every workspace: nothing of an earlier round may be left
      const kept = await page(s);
      const expired = await page(s);
      await ok('DELETE', `/pages/${kept.id}`);
      await ok('DELETE', `/pages/${expired.id}`);
      return { kept, expired };
    },
    () => core.purgeExpired(later),
    (f) => trash.restoreItem('page', f.kept.id, owner.user.id),
    async (f, restored, purged, k) => {
      const what = `restore before step ${k}`;
      assert.ok(purged.ok, `${what}: the job itself succeeds`);
      assertGone(f.expired, `${what}, the other expired page`);
      if (restored) await assertWhole(s, f.kept, s.general, what);
      else assertGone(f.kept, what);
      assert.equal(purged.value, restored ? 1 : 2, `${what}: the job counts what it removed`);
    },
  );
});

// ── Over HTTP ──

// This checks the answers only (one 200, one 404, and a page that matches the winner). It is NOT proof of the race fix:
// the server handles the two requests one after the other on its one connection, so it passes without the claim too.
// The proof is the tests above (a restore between the purge's read and its write) and, with two real sessions, those
// in tests/trash-restore-race-pg.test.ts.
test('Delete forever and Restore sent at the same moment: one answers 200, the other 404, and the page matches', async () => {
  const s = await space();
  for (let i = 0; i < 8; i++) {
    const p = await page(s);
    await ok('DELETE', `/pages/${p.id}`);
    const calls = [app.call('DELETE', `/trash/page/${p.id}`, owner.token), app.call('POST', `/trash/page/${p.id}/restore`, owner.token)];
    const [purged, restored] = await Promise.all(i % 2 ? calls.reverse() : calls).then((r) => (i % 2 ? r.reverse() : r));
    assert.deepEqual([purged.status, restored.status].sort(), [200, 404], `round ${i}: one wins, the other is told it is not in the Trash`);
    if (restored.status === 200) await assertWhole(s, p, s.general, `round ${i}`);
    else assertGone(p, `round ${i}`);
  }
});
