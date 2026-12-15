// The account-wide change feed (docs/design/account-feed.md): "which workspaces, notebooks, sections, pages and
// tasks that I can see, or could see, changed after cursor N, in every workspace I am in?", answered with each
// record as it is NOW, filtered for the caller exactly as GET /tree and GET /tasks filter it (the same queries:
// server/accountTree.ts, TASK_VISIBLE). A record the caller lost (a revoked grant, a team or workspace they left,
// Trash, someone else's lock, a task taken private) comes as a remove.
//
// The tables (migration 034) are written by triggers and hold ids and positions only:
//   feed_changes  per record: read by every member of its workspace. Tree records go out to whoever sees them and
//                 are skipped for the rest. Tasks may also go out as removes to members who don't see them (ids
//                 only), when a change may have hidden them (revoke_seq) or they were deleted (gone).
//   feed_access   per (user, scope): only that user reads it, and gets everything in the scope again: upserts for
//                 what they see now, removes for the rest.
//
// Cursor: "<epoch>.<seq>", opaque to clients. seq is one counter for the whole server (feed_meta), handed out in
// commit order (SQLite has one writer), so a cursor never skips a change that commits later.
//
// Reads and housekeeping go through the repository layer (server/data/feed/repo.ts); a read is one transaction.
import { HttpError } from './access.ts';
import { inTx } from './platform/db/index.ts';
import { runAsync } from './platform/db/dual.ts';
import { withSystemScope, type Db } from './data/db.ts';
import * as repo from './data/feed/repo.ts';
import { myWorkspaces, treeNotebooks, treePages, treeSections } from './data/tree/repo.ts';
import { rowToTask } from './data/tasks/core.ts';
import { viewTasks } from './data/locks/repo.ts';
import type { MyWorkspace } from './accountTree.ts';
import type { FeedEntry, FeedKind, FeedPage, Task } from '../shared/types.ts';

/** Off with CHANGE_FEED=0: GET /changes 404s and /health stops advertising "feed". The triggers write either way. */
export const feedEnabled = () => process.env.CHANGE_FEED !== '0';

export const DEFAULT_LIMIT = 500;
export const MAX_LIMIT = 1000;
/** Cursors older than this are refused with 410 cursor_too_old: the client fetches everything again. */
export const RETENTION_DAYS = 90;
/** GET /tasks leaves out tasks completed longer ago than this; the feed does the same (as removes). */
const COMPLETED_DAYS = 30;

type Meta = repo.FeedMeta;
type Row = repo.FeedRow;

const cursorOf = (m: Meta, seq: number) => `${m.epoch}.${seq}`;
const KIND_ORDER: Record<FeedKind, number> = { workspace: 0, notebook: 1, section: 2, page: 3, task: 4 };

/** The current head, as a cursor: what a client keeps before a full fetch. */
export async function headCursor(exec: Db): Promise<string> {
  const m = await repo.feedMeta(exec);
  return cursorOf(m, m.seq);
}

/**
 * What changed for `userId` after `since` (a cursor from this feed, or "head"), at most `limit` rows scanned (a
 * group of rows sharing one position is never split, and a scope expands to everything in it, so a page can hold
 * more entries than `limit`; it can also hold none while `hasMore` is true). Runs as the request's viewer, so tasks
 * on the caller's locked pages come out redacted unless this sign-in has them unlocked, as GET /tasks does.
 */
export function readFeed(exec: Db, userId: string, since: string, limit = DEFAULT_LIMIT): Promise<FeedPage> {
  return inTx(exec, async (tx): Promise<FeedPage> => {
    const m = await repo.feedMeta(tx);
    if (since === 'head') return { cursor: cursorOf(m, m.seq), hasMore: false, changes: [] };
    const c = /^([0-9a-f]{1,32})\.(\d{1,15})$/.exec(since);
    if (!c) throw new HttpError(400, 'since must be a cursor from this endpoint, or "head"', 'cursor_invalid');
    const after = Number(c[2]);
    // Another database (or this one restored from an older backup, which would hand out these positions again).
    if (c[1] !== m.epoch || after > m.seq) throw new HttpError(410, 'That cursor is from another copy of the data: fetch everything again', 'epoch_changed');
    if (after < m.floor) throw new HttpError(410, 'That cursor is too old: fetch everything again', 'cursor_too_old');

    const n = Math.min(Math.max(1, Math.floor(limit) || DEFAULT_LIMIT), MAX_LIMIT);
    const mine = await myWorkspaces(tx, userId);
    const p = { userId, ws: JSON.stringify(mine.map((w) => w.id)), after };
    const cut = await repo.feedSeqAt(tx, p, n - 1);
    let upTo = m.seq;
    let hasMore = false;
    if (cut !== undefined && (await repo.feedSeqAt(tx, p, n)) !== undefined) {
      // More than `limit` rows: stop after the group at the limit's position (never split one write's rows).
      upTo = cut;
      hasMore = await repo.feedHasAfter(tx, p, upTo);
      if (!hasMore) upTo = m.seq;
    }
    const rows = await repo.feedRows(tx, p, upTo);
    return { cursor: cursorOf(m, upTo), hasMore, changes: await entries(tx, rows, userId, mine, after) };
  });
}

interface Want {
  kind: FeedKind;
  id: string;
  ws: string;
  seq: number;
  /** From a scope row addressed to this user: a remove if they can't see it. */
  force: boolean;
}

async function entries(exec: Db, rows: Row[], userId: string, mine: MyWorkspace[], after: number): Promise<FeedEntry[]> {
  const mineIds = new Set(mine.map((w) => w.id));
  const want = new Map<string, Want>();
  const add = (kind: FeedKind, id: string, ws: string, seq: number, force: boolean) => {
    const k = `${kind}:${id}`;
    const w = want.get(k);
    if (!w) want.set(k, { kind, id, ws, seq, force });
    else {
      if (seq > w.seq) w.seq = seq;
      w.force ||= force;
    }
  };
  /** Task rows: a task may have one per workspace it was in. */
  const taskMarks = new Map<string, { revoked: boolean; toldGone: boolean }>();
  /** Workspace entries: the latest position that touched each. */
  const workspaces = new Map<string, number>();
  /** Workspaces the caller left (or that were deleted) after the cursor: the latest such position. */
  const left = new Map<string, number>();
  const scopes: Row[] = [];
  const latest = (m: Map<string, number>, id: string, seq: number) => m.set(id, Math.max(m.get(id) ?? 0, seq));

  for (const r of rows) {
    if (r.src === 'a') {
      // A 'left' for a workspace the caller is in now was undone by a later 'joined' (rows are rewritten in place, one
      // per user, kind and workspace): no remove. A client applying the remove forgets the workspace, and shipped
      // native apps then lose its tree even though the 'joined' scope re-sends it (2026-12-15: the core-authority
      // cutover rebuild deleted and re-inserted every membership). What the caller sees now comes from the scope.
      if (r.kind === 'left') {
        if (!mineIds.has(r.ws)) latest(left, r.ws, r.seq);
      } else if (mineIds.has(r.ws)) {
        latest(workspaces, r.ws, r.seq);
        if (r.kind !== 'membership') scopes.push(r);
      }
      continue;
    }
    if (r.kind === 'workspace') {
      latest(workspaces, r.id, r.seq);
      continue;
    }
    add(r.kind as FeedKind, r.id, r.ws, r.seq, false);
    if (r.kind === 'task') {
      const t = taskMarks.get(r.id) ?? { revoked: false, toldGone: false };
      t.revoked ||= r.revoke > after;
      t.toldGone ||= !!r.gone && (r.audience === null || r.audience === userId);
      taskMarks.set(r.id, t);
    }
  }
  for (const s of scopes) await expand(exec, s, userId, add);

  const of = (kind: FeedKind) => [...want.values()].filter((w) => w.kind === kind).map((w) => w.id);
  const nbIds = of('notebook');
  const secIds = of('section');
  const pageIds = of('page');
  const visible = {
    notebook: new Map(nbIds.length ? (await treeNotebooks(exec, userId, mine, nbIds)).map((x) => [x.id, x] as const) : []),
    section: new Map(secIds.length ? (await treeSections(exec, userId, mine, secIds)).map((x) => [x.id, x] as const) : []),
    page: new Map(pageIds.length ? (await treePages(exec, userId, mine, pageIds)).map((x) => [x.id, x] as const) : []),
  };
  const tasks = await visibleTasks(exec, userId, mine, of('task'));

  const out: FeedEntry[] = [];
  // Left (or deleted), and not back: one remove, and the client forgets everything stored for it. Left and joined
  // again since the cursor: no remove, just the workspace and what the caller sees in it now (the 'joined' scope).
  for (const [id, seq] of left) out.push({ seq, workspaceId: id, kind: 'workspace', id, op: 'remove' });
  for (const [id, seq] of workspaces) {
    const w = mine.find((x) => x.id === id);
    if (w) out.push({ seq, workspaceId: id, kind: 'workspace', id, op: 'upsert', data: w });
  }
  for (const w of want.values()) {
    if (!mineIds.has(w.ws)) continue; // a workspace the caller isn't in (any more): covered by its remove
    const remove = { seq: w.seq, workspaceId: w.ws, kind: w.kind, id: w.id, op: 'remove' } as const;
    if (w.kind === 'task') {
      const t = tasks.get(w.id);
      const m = taskMarks.get(w.id);
      if (t?.listed) out.push({ seq: w.seq, workspaceId: t.task.workspaceId, kind: 'task', id: w.id, op: 'upsert', data: t.task });
      // Visible but completed longer ago than GET /tasks lists; or no longer visible to this caller.
      else if (t || w.force || m?.revoked || m?.toldGone) out.push(remove);
      continue;
    }
    const data = visible[w.kind as 'notebook' | 'section' | 'page'].get(w.id);
    if (data) out.push({ seq: w.seq, workspaceId: w.ws, kind: w.kind, id: w.id, op: 'upsert', data } as FeedEntry);
    else if (w.force) out.push(remove);
    // Otherwise a record of someone else's that this caller doesn't see and never lost: nothing.
  }
  return out.sort((a, b) => a.seq - b.seq || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Everything in a scope row's scope as it is stored now, the root included even if it is gone. A scope is "force":
 * what the caller can't see goes out as a remove, except after joining a workspace (nothing to take back). Pages
 * someone else locked, and their tasks, are left out of notebook and section scopes: they never reached this caller
 * as anything but a remove (the lock's own page scope), so naming them again would only tell that they exist.
 */
async function expand(exec: Db, s: Row, userId: string, add: (kind: FeedKind, id: string, ws: string, seq: number, force: boolean) => void) {
  const force = s.kind !== 'joined';
  const put = (kind: FeedKind, list: string[]) => list.forEach((id) => add(kind, id, s.ws, s.seq, force));
  const underSections = async (sections: string[]) => {
    if (!sections.length) return;
    put('section', sections);
    const pages = await repo.pagesInSections(exec, sections, userId);
    put('page', pages);
    put('task', await repo.tasksOnPages(exec, pages));
  };
  switch (s.kind) {
    case 'joined':
      put('notebook', await repo.notebooksInWorkspace(exec, s.ws));
      await underSections(await repo.sectionsInWorkspace(exec, s.ws));
      put('task', await repo.tasksInWorkspace(exec, s.ws));
      return;
    case 'notebook':
      put('notebook', [s.id]);
      await underSections(await repo.sectionsOfNotebook(exec, s.id));
      return;
    case 'section':
      put('section', [s.id]);
      await underSections(await repo.sectionWithSubsections(exec, s.id));
      return;
    case 'page':
      put('page', [s.id]);
      put('task', await repo.tasksOnPage(exec, s.id));
      return;
    case 'team':
      put('task', await repo.teamStandaloneTasks(exec, s.id));
      return;
  }
}

/** The tasks among `list` the user can see, as GET /tasks shows them; `listed`: GET /tasks lists it (not completed long ago). */
async function visibleTasks(exec: Db, userId: string, mine: MyWorkspace[], list: string[]): Promise<Map<string, { task: Task; listed: boolean }>> {
  if (!list.length) return new Map();
  const rows = await repo.visibleTaskRows(
    exec,
    userId,
    list,
    mine.map((w) => w.id),
  );
  const since = new Date(Date.now() - COMPLETED_DAYS * 864e5).toISOString();
  const listed = new Set(rows.filter((r) => r.status === 'open' || (r.completed_at !== null && r.completed_at > since)).map((r) => r.id));
  const all: Task[] = [];
  for (const r of rows) all.push(await runAsync(exec, rowToTask(r)));
  return new Map((await viewTasks(exec, all, userId)).map((t) => [t.id, { task: t, listed: listed.has(t.id) }]));
}

/**
 * Housekeeping (every 6 hours): note the head, then forget what only cursors older than RETENTION_DAYS could need
 * (task tombstones, revoke marks, scope rows, rows of records or workspaces that no longer exist) and raise the floor
 * to that point, so such a cursor gets 410 cursor_too_old (and the client refetches) instead of missing a remove.
 * Returns how many rows went.
 */
export function pruneFeed(at = new Date()): Promise<number> {
  return withSystemScope('housekeeping', (db) =>
    inTx(db, async (tx) => {
      const m = await repo.feedMeta(tx);
      await repo.putMark(tx, at.toISOString(), m.seq);
      const cutoff = new Date(at.getTime() - RETENTION_DAYS * 86_400_000).toISOString();
      const cut = await repo.lastMarkBefore(tx, cutoff);
      let n = await repo.pruneOrphans(tx);
      if (cut === null || cut <= m.floor) return n;
      n += await repo.pruneUpTo(tx, cut, cutoff);
      return n;
    }),
  );
}
