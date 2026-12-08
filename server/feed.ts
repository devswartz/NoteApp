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
import { db } from './db.ts';
import { HttpError, TASK_VISIBLE } from './access.ts';
import { myWorkspaces, treeNotebooks, treePages, treeSections, type MyWorkspace } from './accountTree.ts';
import { rowToTask } from './tasks.ts';
import { viewTasks } from './locks.ts';
import type { FeedEntry, FeedKind, FeedPage, Task } from '../shared/types.ts';

/** Off with CHANGE_FEED=0: GET /changes 404s and /health stops advertising "feed". The triggers write either way. */
export const feedEnabled = () => process.env.CHANGE_FEED !== '0';

export const DEFAULT_LIMIT = 500;
export const MAX_LIMIT = 1000;
/** Cursors older than this are refused with 410 cursor_too_old: the client fetches everything again. */
export const RETENTION_DAYS = 90;
/** GET /tasks leaves out tasks completed longer ago than this; the feed does the same (as removes). */
const COMPLETED_DAYS = 30;

interface Meta {
  seq: number;
  floor: number;
  epoch: string;
}
interface Row {
  src: 'c' | 'a';
  kind: string;
  id: string;
  ws: string;
  seq: number;
  revoke: number;
  gone: number;
  audience: string | null;
}
type TaskRow = Parameters<typeof rowToTask>[0] & { status: string; completed_at: string | null };

const meta = () => db.prepare('SELECT seq, floor, epoch FROM feed_meta WHERE id = 1').get() as Meta;
const cursorOf = (m: Meta, seq: number) => `${m.epoch}.${seq}`;
const KIND_ORDER: Record<FeedKind, number> = { workspace: 0, notebook: 1, section: 2, page: 3, task: 4 };

/** The current head, as a cursor: what a client keeps before a full fetch. */
export function headCursor(): string {
  const m = meta();
  return cursorOf(m, m.seq);
}

// Rows after a position, for one user: their workspaces' record changes and their own scope rows.
const ROWS = `SELECT 'c' AS src, kind, entity_id AS id, workspace_id AS ws, seq, revoke_seq AS revoke, gone, audience FROM feed_changes
    WHERE workspace_id IN (SELECT value FROM json_each(@ws)) AND seq > @after
  UNION ALL
  SELECT 'a', scope_kind, scope_id, workspace_id, seq, 0, 0, NULL FROM feed_access WHERE user_id = @userId AND seq > @after`;

/**
 * What changed for `userId` after `since` (a cursor from this feed, or "head"), at most `limit` rows scanned (a
 * group of rows sharing one position is never split, and a scope expands to everything in it, so a page can hold
 * more entries than `limit`; it can also hold none while `hasMore` is true). Runs as the request's viewer, so tasks
 * on the caller's locked pages come out redacted unless this sign-in has them unlocked, as GET /tasks does.
 */
export function readFeed(userId: string, since: string, limit = DEFAULT_LIMIT): FeedPage {
  return db.transaction((): FeedPage => {
    const m = meta();
    if (since === 'head') return { cursor: cursorOf(m, m.seq), hasMore: false, changes: [] };
    const c = /^([0-9a-f]{1,32})\.(\d{1,15})$/.exec(since);
    if (!c) throw new HttpError(400, 'since must be a cursor from this endpoint, or "head"', 'cursor_invalid');
    const after = Number(c[2]);
    // Another database (or this one restored from an older backup, which would hand out these positions again).
    if (c[1] !== m.epoch || after > m.seq) throw new HttpError(410, 'That cursor is from another copy of the data: fetch everything again', 'epoch_changed');
    if (after < m.floor) throw new HttpError(410, 'That cursor is too old: fetch everything again', 'cursor_too_old');

    const n = Math.min(Math.max(1, Math.floor(limit) || DEFAULT_LIMIT), MAX_LIMIT);
    const mine = myWorkspaces(userId);
    const p = { userId, ws: JSON.stringify(mine.map((w) => w.id)), after };
    const last = db.prepare(`SELECT seq FROM (${ROWS}) ORDER BY seq LIMIT 1 OFFSET @off`).pluck();
    const cut = last.get({ ...p, off: n - 1 }) as number | undefined;
    let upTo = m.seq;
    let hasMore = false;
    if (cut !== undefined && last.get({ ...p, off: n }) !== undefined) {
      // More than `limit` rows: stop after the group at the limit's position (never split one write's rows).
      upTo = cut;
      hasMore = !!db.prepare(`SELECT 1 FROM (${ROWS}) WHERE seq > @upTo LIMIT 1`).get({ ...p, upTo });
      if (!hasMore) upTo = m.seq;
    }
    const rows = db.prepare(`SELECT * FROM (${ROWS}) WHERE seq <= @upTo ORDER BY seq`).all({ ...p, upTo }) as Row[];
    return { cursor: cursorOf(m, upTo), hasMore, changes: entries(rows, userId, mine, after) };
  })();
}

interface Want {
  kind: FeedKind;
  id: string;
  ws: string;
  seq: number;
  /** From a scope row addressed to this user: a remove if they can't see it. */
  force: boolean;
}

function entries(rows: Row[], userId: string, mine: MyWorkspace[], after: number): FeedEntry[] {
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
      if (r.kind === 'left') latest(left, r.ws, r.seq);
      else if (mineIds.has(r.ws)) {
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
  for (const s of scopes) expand(s, userId, add);

  const of = (kind: FeedKind) => [...want.values()].filter((w) => w.kind === kind).map((w) => w.id);
  const nbIds = of('notebook');
  const secIds = of('section');
  const pageIds = of('page');
  const visible = {
    notebook: new Map(nbIds.length ? treeNotebooks(userId, mine, nbIds).map((x) => [x.id, x] as const) : []),
    section: new Map(secIds.length ? treeSections(userId, mine, secIds).map((x) => [x.id, x] as const) : []),
    page: new Map(pageIds.length ? treePages(userId, mine, pageIds).map((x) => [x.id, x] as const) : []),
  };
  const tasks = visibleTasks(userId, mine, of('task'));

  const out: FeedEntry[] = [];
  // Left (or deleted): one remove, and the client forgets everything stored for it. Left and joined again since the
  // cursor: the remove first, then the workspace and what the caller sees in it now (the 'joined' scope).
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

const ids = (sql: string, ...args: unknown[]) => db.prepare(sql).pluck().all(...args) as string[];

/**
 * Everything in a scope row's scope as it is stored now, the root included even if it is gone. A scope is "force":
 * what the caller can't see goes out as a remove, except after joining a workspace (nothing to take back). Pages
 * someone else locked, and their tasks, are left out of notebook and section scopes: they never reached this caller
 * as anything but a remove (the lock's own page scope), so naming them again would only tell that they exist.
 */
function expand(s: Row, userId: string, add: (kind: FeedKind, id: string, ws: string, seq: number, force: boolean) => void) {
  const force = s.kind !== 'joined';
  const put = (kind: FeedKind, list: string[]) => list.forEach((id) => add(kind, id, s.ws, s.seq, force));
  const underSections = (sections: string[]) => {
    if (!sections.length) return;
    put('section', sections);
    const pages = ids(
      'SELECT id FROM pages WHERE section_id IN (SELECT value FROM json_each(?)) AND (locked_by IS NULL OR locked_by = ?)',
      JSON.stringify(sections),
      userId,
    );
    put('page', pages);
    put('task', ids('SELECT id FROM tasks WHERE page_id IN (SELECT value FROM json_each(?))', JSON.stringify(pages)));
  };
  switch (s.kind) {
    case 'joined':
      put('notebook', ids('SELECT id FROM notebooks WHERE workspace_id = ?', s.ws));
      underSections(ids('SELECT s.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ?', s.ws));
      put('task', ids('SELECT id FROM tasks WHERE workspace_id = ?', s.ws));
      return;
    case 'notebook':
      put('notebook', [s.id]);
      underSections(ids('SELECT id FROM sections WHERE notebook_id = ?', s.id));
      return;
    case 'section':
      put('section', [s.id]);
      underSections(
        ids(
          `WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT s.id FROM sections s JOIN sub ON s.parent_id = sub.id)
           SELECT id FROM sub WHERE id IN (SELECT id FROM sections)`,
          s.id,
        ),
      );
      return;
    case 'page':
      put('page', [s.id]);
      put('task', ids('SELECT id FROM tasks WHERE page_id = ?', s.id));
      return;
    case 'team':
      put('task', ids('SELECT id FROM tasks WHERE team_id = ? AND page_id IS NULL', s.id));
      return;
  }
}

/** The tasks among `list` the user can see, as GET /tasks shows them; `listed`: GET /tasks lists it (not completed long ago). */
function visibleTasks(userId: string, mine: MyWorkspace[], list: string[]): Map<string, { task: Task; listed: boolean }> {
  if (!list.length) return new Map();
  const rows = db
    .prepare(
      `SELECT * FROM tasks t WHERE t.id IN (SELECT value FROM json_each(@ids)) AND t.workspace_id IN (SELECT value FROM json_each(@ws)) AND ${TASK_VISIBLE}`,
    )
    .all({ userId, ids: JSON.stringify(list), ws: JSON.stringify(mine.map((w) => w.id)) }) as TaskRow[];
  const since = new Date(Date.now() - COMPLETED_DAYS * 864e5).toISOString();
  const listed = new Set(rows.filter((r) => r.status === 'open' || (r.completed_at !== null && r.completed_at > since)).map((r) => r.id));
  return new Map(viewTasks(rows.map((r) => rowToTask(r)), userId).map((t) => [t.id, { task: t, listed: listed.has(t.id) }]));
}

/**
 * Housekeeping (every 6 hours): note the head, then forget what only cursors older than RETENTION_DAYS could need
 * (task tombstones, revoke marks, scope rows, rows of records or workspaces that no longer exist) and raise the floor
 * to that point, so such a cursor gets 410 cursor_too_old (and the client refetches) instead of missing a remove.
 * Returns how many rows went.
 */
export function pruneFeed(at = new Date()): number {
  return db.transaction(() => {
    const m = meta();
    db.prepare('INSERT OR REPLACE INTO feed_marks (at, seq) VALUES (?, ?)').run(at.toISOString(), m.seq);
    const cutoff = new Date(at.getTime() - RETENTION_DAYS * 86_400_000).toISOString();
    const cut = db.prepare('SELECT MAX(seq) FROM feed_marks WHERE at < ?').pluck().get(cutoff) as number | null;
    let n = 0;
    // Rows that can never produce an entry again, whatever the cursor.
    n += db.prepare("DELETE FROM feed_changes WHERE kind = 'notebook' AND NOT EXISTS (SELECT 1 FROM notebooks WHERE id = entity_id)").run().changes;
    n += db.prepare("DELETE FROM feed_changes WHERE kind = 'section' AND NOT EXISTS (SELECT 1 FROM sections WHERE id = entity_id)").run().changes;
    n += db.prepare("DELETE FROM feed_changes WHERE kind = 'page' AND NOT EXISTS (SELECT 1 FROM pages WHERE id = entity_id)").run().changes;
    n += db.prepare('DELETE FROM feed_changes WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE id = workspace_id)').run().changes;
    n += db.prepare('DELETE FROM feed_access WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = user_id)').run().changes;
    if (cut === null || cut <= m.floor) return n;
    n += db.prepare('DELETE FROM feed_changes WHERE gone = 1 AND seq <= ?').run(cut).changes;
    db.prepare('UPDATE feed_changes SET revoke_seq = 0 WHERE revoke_seq > 0 AND revoke_seq <= ?').run(cut);
    n += db.prepare('DELETE FROM feed_access WHERE seq <= ?').run(cut).changes;
    db.prepare('DELETE FROM feed_marks WHERE at < ? AND seq < ?').run(cutoff, cut);
    db.prepare('UPDATE feed_meta SET floor = MAX(floor, ?) WHERE id = 1').run(cut);
    return n;
  })();
}
