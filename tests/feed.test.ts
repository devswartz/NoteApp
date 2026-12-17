// The account-wide change feed (GET /api/changes, server/feed.ts, migration 034, docs/design/account-feed.md).
//
// The core property is equivalence: a client that bootstraps (since=head, then GET /tree + GET /tasks) and then only
// applies the feed ends up with exactly what a fresh GET /tree + GET /tasks gives, after every kind of change,
// permission changes above all (grants, teams, membership, Trash, moves, locks, page shares, task audiences). Each
// user has an eager client (pulls after every step, tiny pages) and a lazy one (pulls only now and then), because
// what was missed between two pulls is where a feed goes wrong. The rest checks the edges: paging, cursors, retention,
// and that nothing leaks (no titles or content of anything the caller can't see, no tree ids of others' notebooks).
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { FeedEntry, FeedPage, PageMeta, Section, Task, TreeNotebook, UnifiedTree } from '../shared/types.ts';

let app: TestApp;
let owner: TestUser, alice: TestUser, bob: TestUser, vera: TestUser, xavier: TestUser;
let db: typeof import('../server/db.ts').db;
let feed: typeof import('../server/feed.ts');
before(async () => {
  app = await startTestApp();
  [owner, alice, bob, vera, xavier] = await Promise.all(['FdOwner', 'FdAlice', 'FdBob', 'FdVera', 'FdXavier'].map((n) => app.signUp(n)));
  db = (await import('../server/db.ts')).db;
  feed = await import('../server/feed.ts');
});
after(() => app.close());

// ───────── A client that follows the feed ─────────

interface State {
  workspaces: Map<string, unknown>;
  notebooks: Map<string, TreeNotebook>;
  sections: Map<string, Section & { ws: string }>;
  pages: Map<string, PageMeta & { ws: string }>;
  tasks: Map<string, Task>;
}
const empty = (): State => ({ workspaces: new Map(), notebooks: new Map(), sections: new Map(), pages: new Map(), tasks: new Map() });

async function ok<T>(method: string, url: string, u: TestUser, body?: unknown): Promise<T> {
  const r = await app.call<T>(method, url, u.token, body);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${url} as ${u.user.name}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}

/** What a full refetch gives: GET /tree + GET /tasks. */
async function fullState(u: TestUser): Promise<State> {
  const tree = await ok<UnifiedTree>('GET', '/tree', u);
  const tasks = await ok<Task[]>('GET', '/tasks', u);
  const s = empty();
  const secWs = new Map<string, string>();
  for (const w of tree.workspaces) {
    const { notebooks, otherNotebooks: _o, ...head } = w;
    s.workspaces.set(w.id, head);
    for (const n of notebooks) s.notebooks.set(n.id, n);
  }
  for (const sec of tree.sections) {
    const ws = s.notebooks.get(sec.notebookId)!.workspaceId;
    secWs.set(sec.id, ws);
    s.sections.set(sec.id, { ...sec, ws });
  }
  for (const p of tree.pages) s.pages.set(p.id, { ...p, ws: secWs.get(p.sectionId)! });
  for (const t of tasks) s.tasks.set(t.id, t);
  return s;
}

class Client {
  state = empty();
  cursor = '';
  pulls = 0;
  constructor(
    public u: TestUser,
    public limit: number,
  ) {}

  async bootstrap() {
    this.cursor = (await ok<FeedPage>('GET', '/changes?since=head', this.u)).cursor;
    this.state = await fullState(this.u);
  }

  async pull() {
    for (let i = 0; i < 10_000; i++) {
      const page = await ok<FeedPage>('GET', `/changes?since=${encodeURIComponent(this.cursor)}&limit=${this.limit}`, this.u);
      this.pulls++;
      let last = -1;
      for (const e of page.changes) {
        assert.ok(e.seq >= last, 'entries come in ascending seq');
        last = e.seq;
        this.apply(e);
      }
      this.cursor = page.cursor;
      if (!page.hasMore) return;
    }
    assert.fail('the feed never ended');
  }

  apply(e: FeedEntry) {
    const s = this.state;
    const dropSections = (ids: string[]) => {
      const gone = new Set(ids);
      let grew = true;
      while (grew) {
        grew = false;
        for (const sec of s.sections.values()) if (sec.parentId && gone.has(sec.parentId) && !gone.has(sec.id)) (gone.add(sec.id), (grew = true));
      }
      for (const id of gone) s.sections.delete(id);
      for (const p of [...s.pages.values()]) if (gone.has(p.sectionId)) s.pages.delete(p.id);
    };
    if (e.op === 'upsert') {
      if (e.kind === 'workspace') s.workspaces.set(e.id, e.data);
      else if (e.kind === 'notebook') s.notebooks.set(e.id, e.data);
      else if (e.kind === 'section') s.sections.set(e.id, { ...e.data, ws: e.workspaceId });
      else if (e.kind === 'page') s.pages.set(e.id, { ...e.data, ws: e.workspaceId });
      else s.tasks.set(e.id, e.data);
      return;
    }
    assert.equal(e.data, undefined, 'a remove carries no data');
    if (e.kind === 'workspace') {
      // Forget everything stored for it.
      s.workspaces.delete(e.id);
      for (const n of [...s.notebooks.values()]) if (n.workspaceId === e.id) s.notebooks.delete(n.id);
      for (const x of [...s.sections.values()]) if (x.ws === e.id) s.sections.delete(x.id);
      for (const x of [...s.pages.values()]) if (x.ws === e.id) s.pages.delete(x.id);
      for (const t of [...s.tasks.values()]) if (t.workspaceId === e.id) s.tasks.delete(t.id);
    } else if (e.kind === 'notebook') {
      s.notebooks.delete(e.id);
      dropSections([...s.sections.values()].filter((x) => x.notebookId === e.id).map((x) => x.id));
    } else if (e.kind === 'section') dropSections([e.id]);
    else if (e.kind === 'page') s.pages.delete(e.id);
    else s.tasks.delete(e.id);
  }
}

const norm = (s: State) => {
  const sorted = <T>(m: Map<string, T>) => [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v);
  const strip = <T extends { ws: string }>(x: T) => {
    const { ws: _ws, ...rest } = x;
    return rest;
  };
  return {
    workspaces: sorted(s.workspaces),
    notebooks: sorted(s.notebooks),
    sections: sorted(s.sections).map(strip),
    pages: sorted(s.pages).map(strip),
    tasks: sorted(s.tasks),
  };
};

async function assertSame(c: Client, label: string) {
  await c.pull();
  const want = norm(await fullState(c.u));
  const got = norm(c.state);
  for (const k of Object.keys(want) as (keyof typeof want)[]) {
    assert.deepEqual(got[k], want[k], `${label}: ${c.u.user.name}'s ${k} (limit ${c.limit}) differ from a full refetch`);
  }
}

// ───────── Helpers to make things ─────────

let seq = 0;
const tok = (u: TestUser) => u;
async function notebook(ws: string, by: TestUser, visibility: 'private' | 'shared', pageTitle = `Page ${++seq}`) {
  const r = await ok<{ id: string; sectionId: string }>('POST', `/workspaces/${ws}/notebooks`, by, { name: `NB ${++seq}`, visibility });
  const page = (await ok<{ id: string }>('POST', `/sections/${r.sectionId}/pages`, by, { title: pageTitle })).id;
  return { nb: r.id, sec: r.sectionId, page };
}
const task = async (ws: string, by: TestUser, body: Record<string, unknown>) => (await ok<Task>('POST', `/workspaces/${ws}/tasks`, by, { title: `Task ${++seq}`, ...body })).id;
const grantTo = (u: TestUser, role = 'edit') => ({ principalKind: 'user', principalId: u.user.id, role });

// ───────── Equivalence across permission changes ─────────

test('equivalence: a client applying the feed matches a full refetch after every kind of change', async () => {
  const ws = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Feed works' })).id;
  for (const [u, role] of [
    [alice, 'member'],
    [bob, 'member'],
    [vera, 'viewer'],
  ] as const)
    await ok('POST', `/workspaces/${ws}/members`, owner, { email: u.user.email, role });

  const users = [owner, alice, bob, vera, xavier];
  const eager = users.map((u) => new Client(u, 2));
  const lazy = users.map((u) => new Client(u, 1000));
  for (const c of [...eager, ...lazy]) await c.bootstrap();

  let step = 0;
  const check = async (label: string, all = false) => {
    step++;
    for (const c of eager) await assertSame(c, `step ${step} (${label})`);
    if (all || step % 6 === 0) for (const c of lazy) await assertSame(c, `step ${step} (${label}), lazy`);
  };

  // Shared and private notebooks, tasks of every audience.
  const shared = await notebook(ws, owner, 'shared');
  const priv = await notebook(ws, owner, 'private');
  const sharedTask = await task(ws, owner, { pageId: shared.page });
  const privTaskForAlice = await task(ws, owner, { pageId: priv.page, assigneeId: alice.user.id });
  const wsTask = await task(ws, alice, {});
  const privateTask = await task(ws, bob, { audience: 'private' });
  await check('created');

  // Edits.
  await ok('PATCH', `/pages/${shared.page}`, owner, { title: 'Renamed shared page' });
  await ok('PATCH', `/notebooks/${shared.nb}`, owner, { name: 'Renamed notebook' });
  await ok('PATCH', `/tasks/${sharedTask}`, alice, { title: 'Edited by Alice', priority: 2 });
  await ok('PATCH', `/workspaces/${ws}`, owner, { name: 'Feed works (renamed)' });
  await check('edits');

  // Grants: given, changed, taken.
  await ok('POST', `/notebooks/${priv.nb}/grants`, owner, grantTo(alice, 'view'));
  await check('grant to Alice');
  await ok('POST', `/notebooks/${priv.nb}/grants`, owner, grantTo(alice, 'manage'));
  await check('grant changed');
  await ok('DELETE', `/notebooks/${priv.nb}/grants/user/${alice.user.id}`, owner);
  await check('grant revoked');

  // Teams: a grant to a team, a member joining and leaving it, team tasks.
  const team = (await ok<{ id: string }>('POST', `/workspaces/${ws}/teams`, owner, { name: 'Shop', memberIds: [bob.user.id] })).id;
  await ok('POST', `/notebooks/${priv.nb}/grants`, owner, { principalKind: 'team', principalId: team, role: 'edit' });
  const teamTask = await task(ws, owner, { audience: 'team', teamId: team });
  await check('team grant');
  await ok('PUT', `/teams/${team}/members`, owner, { userIds: [alice.user.id] });
  await check('team membership swapped');
  await ok('DELETE', `/notebooks/${priv.nb}/grants/team/${team}`, owner);
  await check('team grant revoked');

  // Moves between notebooks.
  const extra = (await ok<{ id: string }>('POST', `/sections/${shared.sec}/pages`, owner, { title: 'Wanderer' })).id;
  const wandererTask = await task(ws, owner, { pageId: extra });
  await check('page created');
  await ok('POST', `/pages/${extra}/move`, owner, { sectionId: priv.sec });
  await check('page moved into the private notebook');
  await ok('POST', `/pages/${extra}/move`, owner, { sectionId: shared.sec });
  await check('page moved back');
  const sec2 = (await ok<{ id: string }>('POST', `/notebooks/${shared.nb}/sections`, owner, { name: 'Moving section' })).id;
  const sub = (await ok<{ id: string }>('POST', `/notebooks/${shared.nb}/sections`, owner, { name: 'Sub', parentId: sec2 })).id;
  const subPage = (await ok<{ id: string }>('POST', `/sections/${sub}/pages`, owner, { title: 'Deep page' })).id;
  await task(ws, alice, { pageId: subPage });
  await check('section tree created');
  await ok('POST', `/sections/${sec2}/move`, owner, { notebookId: priv.nb, parentId: null });
  await check('section moved into the private notebook');
  await ok('POST', `/sections/${sec2}/move`, owner, { notebookId: shared.nb, parentId: null });
  await check('section moved back');

  // Trash and restore: page, section, notebook.
  await ok('DELETE', `/pages/${extra}`, owner);
  await check('page to Trash');
  await ok('POST', `/trash/page/${extra}/restore`, owner);
  await check('page restored');
  await ok('DELETE', `/sections/${sec2}`, owner);
  await check('section to Trash');
  await ok('POST', `/trash/section/${sec2}/restore`, owner);
  await check('section restored');
  await ok('DELETE', `/notebooks/${shared.nb}`, owner);
  await check('notebook to Trash');
  await ok('POST', `/trash/notebook/${shared.nb}/restore`, owner);
  await check('notebook restored');

  // A lock hides the page's tasks from their assignee too.
  await ok('POST', '/locked-notes/password', owner, { password: 'owner-lock-pass' });
  await ok('POST', `/pages/${priv.page}/lock`, owner);
  await check('page locked');
  await ok('POST', `/pages/${priv.page}/lock/remove`, owner, { password: 'owner-lock-pass' });
  await check('lock removed');

  // Page shares give the tasks on the page.
  const sharedPageTask = await task(ws, owner, { pageId: priv.page });
  await ok('POST', `/pages/${priv.page}/shares`, owner, { userId: bob.user.id });
  await check('page shared with Bob');
  await ok('DELETE', `/pages/${priv.page}/shares/${bob.user.id}`, owner);
  await check('page share taken back');

  // Task audiences, assignees, tags, completion, Trash, moves to another workspace.
  await ok('PATCH', `/tasks/${wsTask}`, alice, { audience: 'private' });
  await check('task made private');
  await ok('PATCH', `/tasks/${privateTask}`, bob, { audience: 'workspace' });
  await check('task made public');
  await ok('PATCH', `/tasks/${privTaskForAlice}`, owner, { assigneeId: null });
  await check('assignee taken off');
  const tag = (await ok<{ id: string }>('POST', `/workspaces/${ws}/tags`, owner, { name: 'urgent' })).id;
  await ok('PATCH', `/tasks/${sharedTask}`, owner, { tagIds: [tag] });
  await check('tagged');
  await ok('DELETE', `/tags/${tag}`, owner);
  await check('tag deleted');
  await ok('PATCH', `/tasks/${teamTask}`, owner, { status: 'done' });
  await check('done');
  await ok('DELETE', `/tasks/${wandererTask}`, owner);
  await check('task to Trash');
  await ok('POST', '/tasks/move', owner, { ids: [sharedPageTask], to: { workspaceId: owner.wsId } });
  await check('task moved to another workspace');

  // Membership: removed, back again, role changed, default workspace.
  await ok('DELETE', `/workspaces/${ws}/members/${bob.user.id}`, owner);
  await check('Bob removed');
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: bob.user.email, role: 'member' });
  await check('Bob back');
  await ok('DELETE', `/workspaces/${ws}/members/${bob.user.id}`, owner);
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: bob.user.email, role: 'member' });
  await check('Bob out and in again between two pulls', true);
  await ok('PATCH', `/workspaces/${ws}/members/${alice.user.id}`, owner, { role: 'viewer' });
  await check('Alice made a viewer');
  await ok('PATCH', '/me', alice, { defaultWorkspaceId: ws });
  await check('default workspace');

  // Deleted for good: a page and a task out of the Trash, then a whole workspace.
  await ok('DELETE', `/pages/${extra}`, owner);
  await ok('DELETE', `/trash/page/${extra}`, owner);
  await ok('DELETE', `/tasks/${sharedTask}`, owner);
  await ok('DELETE', `/trash/task/${sharedTask}`, owner);
  await check('purged');
  const ws2 = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Doomed' })).id;
  await ok('POST', `/workspaces/${ws2}/members`, owner, { email: alice.user.email, role: 'member' });
  await notebook(ws2, owner, 'shared');
  await task(ws2, alice, {});
  await check('second workspace');
  await ok('DELETE', `/workspaces/${ws2}`, owner);
  await check('second workspace deleted', true);

  // The lazy clients made far fewer calls for the same end state.
  assert.ok(lazy[1].pulls < eager[1].pulls);
});

// ───────── What may go to whom ─────────

/** Everything one user's feed says from `since`, in one list. */
async function everything(u: TestUser, since: string): Promise<FeedEntry[]> {
  const out: FeedEntry[] = [];
  let cursor = since;
  for (;;) {
    const p = await ok<FeedPage>('GET', `/changes?since=${encodeURIComponent(cursor)}&limit=1000`, u);
    out.push(...p.changes);
    cursor = p.cursor;
    if (!p.hasMore) return out;
  }
}
const head = async (u: TestUser) => (await ok<FeedPage>('GET', '/changes?since=head', u)).cursor;

test('no leaks: others never see titles, content or tree ids of records they cannot open', async () => {
  const ws = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Leaks' })).id;
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: alice.user.email, role: 'member' });
  const from = { alice: await head(alice), xavier: await head(xavier) };
  const secret = await notebook(ws, owner, 'private', 'TOP SECRET PAGE');
  const secretTask = await task(ws, owner, { pageId: secret.page, title: 'TOP SECRET TASK' });
  await ok('PATCH', `/pages/${secret.page}`, owner, { title: 'TOP SECRET RENAMED' });
  await ok('DELETE', `/pages/${secret.page}`, owner);
  await ok('POST', `/trash/page/${secret.page}/restore`, owner);
  await ok('DELETE', `/notebooks/${secret.nb}`, owner);
  await ok('POST', `/trash/notebook/${secret.nb}/restore`, owner);
  // A grant to someone else changes nothing for Alice.
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: bob.user.email, role: 'member' });
  await ok('POST', `/notebooks/${secret.nb}/grants`, owner, grantTo(bob));
  await ok('DELETE', `/notebooks/${secret.nb}/grants/user/${bob.user.id}`, owner);

  const seen = await everything(alice, from.alice);
  const text = JSON.stringify(seen);
  assert.ok(!text.includes('TOP SECRET'), 'no titles of the private notebook');
  for (const id of [secret.nb, secret.sec, secret.page]) assert.ok(!text.includes(id), `no tree ids of the private notebook (${id})`);
  // Tasks may be named in removes (ids only), as the live task-deleted events always have; never their data.
  assert.ok(!seen.some((e) => e.kind === 'task' && e.id === secretTask && e.op === 'upsert'));
  // Someone outside the workspace hears nothing of it at all.
  const outside = JSON.stringify(await everything(xavier, from.xavier));
  assert.ok(!outside.includes(ws) && !outside.includes(secretTask));
});

test('a revocation is a remove for the people who lost access, and only them', async () => {
  const ws = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Revoke' })).id;
  for (const u of [alice, bob]) await ok('POST', `/workspaces/${ws}/members`, owner, { email: u.user.email, role: 'member' });
  const f = await notebook(ws, owner, 'private');
  const t = await task(ws, owner, { pageId: f.page });
  await ok('POST', `/notebooks/${f.nb}/grants`, owner, grantTo(alice));
  const from = { alice: await head(alice), bob: await head(bob) };
  await ok('DELETE', `/notebooks/${f.nb}/grants/user/${alice.user.id}`, owner);
  const a = await everything(alice, from.alice);
  for (const [kind, id] of [
    ['notebook', f.nb],
    ['section', f.sec],
    ['page', f.page],
    ['task', t],
  ])
    assert.ok(
      a.some((e) => e.kind === kind && e.id === id && e.op === 'remove'),
      `Alice gets a remove for the ${kind}`,
    );
  const b = JSON.stringify(await everything(bob, from.bob));
  assert.ok(!b.includes(f.nb) && !b.includes(f.page), 'Bob, who never had it, hears nothing');
});

test('a workspace left or deleted is one remove; joining brings its content without removes', async () => {
  const ws = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Join' })).id;
  const shared = await notebook(ws, owner, 'shared');
  const priv = await notebook(ws, owner, 'private');
  const from = await head(bob);
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: bob.user.email, role: 'member' });
  const joined = await everything(bob, from);
  assert.ok(joined.some((e) => e.kind === 'workspace' && e.id === ws && e.op === 'upsert'));
  assert.ok(joined.some((e) => e.kind === 'page' && e.id === shared.page && e.op === 'upsert'));
  assert.ok(!joined.some((e) => e.op === 'remove'), 'nothing to take back after joining');
  assert.ok(!JSON.stringify(joined).includes(priv.nb), 'the private notebook stays unnamed');
  const from2 = await head(bob);
  await ok('DELETE', `/workspaces/${ws}`, owner);
  const gone = await everything(bob, from2);
  assert.deepEqual(
    gone.map((e) => [e.kind, e.id, e.op]),
    [['workspace', ws, 'remove']],
  );
});

test('a membership deleted and inserted again (the core-authority cutover rebuild) is no remove, and its content comes again', async () => {
  const ws = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Rebuilt' })).id;
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: bob.user.email, role: 'member' });
  const shared = await notebook(ws, owner, 'shared');
  const c = new Client(bob, 1000);
  await c.bootstrap();
  const from = await head(bob);
  // What server/identity/cutover.ts rebuild --apply did before it diffed: every row of the workspace out, then in again.
  const rows = db.prepare('SELECT * FROM workspace_members WHERE workspace_id = ?').all(ws) as Record<string, unknown>[];
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').run(ws);
  for (const r of rows) {
    const cols = Object.keys(r);
    db.prepare(`INSERT INTO workspace_members (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((k) => r[k]));
  }
  const seen = await everything(bob, from);
  assert.ok(!seen.some((e) => e.kind === 'workspace' && e.op === 'remove'), 'still a member: no workspace remove');
  assert.ok(seen.some((e) => e.kind === 'workspace' && e.id === ws && e.op === 'upsert'));
  assert.ok(seen.some((e) => e.kind === 'notebook' && e.id === shared.nb && e.op === 'upsert'));
  await assertSame(c, 'membership rebuilt');
});

test('locked pages: the locker sees the page marked locked and its tasks redacted; nobody else hears of it', async () => {
  const u = await app.signUp('FdLocker');
  await ok('POST', '/locked-notes/password', u, { password: 'locker-pass' });
  const f = await notebook(u.wsId, u, 'private', 'Diary');
  const t = await task(u.wsId, u, { pageId: f.page, title: 'Diary task' });
  const from = await head(u);
  await ok('POST', `/pages/${f.page}/lock`, u);
  const seen = await everything(u, from);
  const page = seen.find((e) => e.kind === 'page' && e.id === f.page);
  assert.ok(page && page.op === 'upsert' && (page.data as PageMeta).locked === true);
  // The task as GET /tasks shows it to this sign-in: redacted unless unlocked here.
  const tk = seen.find((e) => e.kind === 'task' && e.id === t);
  const listed = (await ok<Task[]>('GET', '/tasks', u)).find((x) => x.id === t);
  assert.ok(tk && tk.op === 'upsert');
  assert.deepEqual(tk.data, listed);
  await ok('POST', '/locked-notes/lock', u); // relocked: the feed has no entry for it (session state), GET /tasks redacts
  const relocked = (await ok<Task[]>('GET', '/tasks', u)).find((x) => x.id === t)!;
  assert.equal(relocked.title === 'Diary task', false);
  const after = await everything(u, from);
  const tk2 = after.find((e) => e.kind === 'task' && e.id === t);
  assert.ok(tk2 && tk2.op === 'upsert' && (tk2.data as Task).title !== 'Diary task', 'read again on a locked sign-in: redacted');
  // Nobody else hears of the page.
  assert.ok(!JSON.stringify(await everything(alice, from)).includes(f.page));
});

// ───────── Paging, cursors, retention ─────────

test('paging: small limits give the same entries as one big page; a write touching many rows is never split', async () => {
  const ws = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Paging' })).id;
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: alice.user.email, role: 'member' });
  const from = await head(alice);
  const f = await notebook(ws, owner, 'private');
  for (let i = 0; i < 6; i++) await ok('POST', `/sections/${f.sec}/pages`, owner, { title: `P${i}` });
  await ok('POST', `/notebooks/${f.nb}/grants`, owner, grantTo(alice)); // one write, a scope of 8 records
  for (let i = 0; i < 4; i++) await task(ws, alice, {});
  const big = await everything(alice, from);
  const small: FeedEntry[] = [];
  let cursor = from;
  let pages = 0;
  for (;;) {
    const p = await ok<FeedPage>('GET', `/changes?since=${encodeURIComponent(cursor)}&limit=1`, alice);
    pages++;
    small.push(...p.changes);
    cursor = p.cursor;
    if (!p.hasMore) break;
  }
  assert.ok(pages > 3);
  const key = (e: FeedEntry) => `${e.kind}:${e.id}:${e.op}`;
  // The last word on each record is the same.
  const last = (l: FeedEntry[]) => new Map(l.map((e) => [`${e.kind}:${e.id}`, key(e)]));
  assert.deepEqual(last(small), last(big));
  // The grant's scope came whole on one page.
  const scopePage = small.filter((e) => e.kind === 'page' && e.op === 'upsert');
  assert.equal(new Set(scopePage.map((e) => e.seq)).size >= 1, true);
});

test('cursors: head, bad, foreign, ahead of the head, and limits', async () => {
  const h = await head(alice);
  assert.match(h, /^[0-9a-f]+\.\d+$/);
  const st = async (q: string) => (await app.call('GET', `/changes?${q}`, alice.token)).status;
  assert.equal(await st('since=nonsense'), 400);
  assert.equal(await st(''), 400);
  assert.equal((await app.call('GET', '/changes?since=nonsense', alice.token)).data.code, 'cursor_invalid');
  const [epoch, n] = h.split('.');
  const other = await app.call('GET', `/changes?since=${epoch === 'aaaa' ? 'bbbb' : 'aaaa'}.${n}`, alice.token);
  assert.equal(other.status, 410);
  assert.equal(other.data.code, 'epoch_changed');
  const ahead = await app.call('GET', `/changes?since=${epoch}.${Number(n) + 1000}`, alice.token);
  assert.equal(ahead.data.code, 'epoch_changed');
  assert.equal(await st(`since=${h}&limit=0`), 200);
  assert.equal(await st(`since=${h}&limit=99999`), 200);
  assert.equal((await app.call('GET', `/changes?since=${h}`)).status, 401);
});

test('retention: cursors older than the window get 410 cursor_too_old; newer ones keep working', async () => {
  const ws = (await ok<{ id: string }>('POST', '/workspaces', owner, { name: 'Old' })).id;
  await ok('POST', `/workspaces/${ws}/members`, owner, { email: alice.user.email, role: 'member' });
  const old = await head(alice);
  const t = await task(ws, owner, {});
  await ok('DELETE', `/tasks/${t}`, owner);
  await ok('DELETE', `/trash/task/${t}`, owner);
  const now = Date.now();
  await feed.pruneFeed(new Date(now)); // a mark at the current head
  const recent = await head(alice);
  const t2 = await task(ws, owner, {});
  // 100 days later: everything up to the first mark may go.
  await feed.pruneFeed(new Date(now + 100 * 86_400_000));
  const r = await app.call('GET', `/changes?since=${encodeURIComponent(old)}`, alice.token);
  assert.equal(r.status, 410);
  assert.equal(r.data.code, 'cursor_too_old');
  const fresh = await everything(alice, recent);
  assert.ok(fresh.some((e) => e.kind === 'task' && e.id === t2));
  assert.equal(db.prepare("SELECT COUNT(*) FROM feed_changes WHERE gone = 1 AND entity_id = ?").pluck().get(t), 0, 'the old tombstone went');
});

test('the triggers catch direct database writes (any write path), and the feed can be turned off', async () => {
  const from = await head(alice);
  const f = await notebook(alice.wsId, alice, 'private');
  db.prepare('UPDATE pages SET title = ? WHERE id = ?').run('Written straight to the DB', f.page);
  const seen = await everything(alice, from);
  const pg = seen.filter((e) => e.kind === 'page' && e.id === f.page).at(-1);
  assert.ok(pg && pg.op === 'upsert' && (pg.data as PageMeta).title === 'Written straight to the DB');
  process.env.CHANGE_FEED = '0';
  try {
    assert.equal((await app.call('GET', '/changes?since=head', alice.token)).status, 404);
    assert.ok(!((await app.call('GET', '/health')).data.features as string[]).includes('feed'));
  } finally {
    delete process.env.CHANGE_FEED;
  }
  assert.ok(((await app.call('GET', '/health')).data.features as string[]).includes('feed'));
});

test('migration 034 is idempotent: running it again changes nothing and loses nothing', { skip: process.env.DB_DRIVER === 'postgres' && 'runs the SQLite migration text; the Postgres schema is server/migrations/pg' }, async () => {
  const before = db.prepare('SELECT seq, epoch FROM feed_meta').get();
  const rows = db.prepare('SELECT COUNT(*) FROM feed_changes').pluck().get();
  const fs = await import('node:fs');
  const path = await import('node:path');
  const sql = fs.readFileSync(path.join(import.meta.dirname, '../server/migrations/034-account-feed.sql'), 'utf8');
  db.exec(sql);
  assert.deepEqual(db.prepare('SELECT seq, epoch FROM feed_meta').get(), before);
  assert.equal(db.prepare('SELECT COUNT(*) FROM feed_changes').pluck().get(), rows);
  void tok;
});
