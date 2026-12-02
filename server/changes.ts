// The change feed (M7, docs/rewrite/status/notes/m7-server.md): "which tree and task records of this workspace changed
// after cursor N?", answered with each record as it is NOW, filtered for the caller as GET /tree and GET /tasks
// filter it. The `changes` table (migration 025) is written by triggers and holds ids and positions only, never
// titles or content, so nothing in it needs redacting and permissions are always judged at read time.
//
// Cursor: "<epoch>.<seq>", opaque to clients. seq is one counter for the whole server (feed_meta), handed out in
// commit order (SQLite has one writer), so a cursor never skips a change that commits later.
import { db } from './db.ts';
import { HttpError, NOTEBOOK_VISIBLE, NOTEBOOK_VISIBLE_ANY, TASK_VISIBLE } from './access.ts';
import { rowToTask } from './tasks.ts';
import { viewTasks } from './locks.ts';
import type { ChangeEntry, ChangeKind, ChangesPage, Notebook, PageMeta, Section } from '../shared/types.ts';

/** Off with CHANGE_FEED=0: the endpoint 404s and /health stops advertising it. The triggers write either way. */
export const changeFeedEnabled = () => process.env.CHANGE_FEED !== '0';

export const DEFAULT_LIMIT = 500;
export const MAX_LIMIT = 1000;
/** Tombstones (deleted records) are kept this long; a cursor older than the newest pruned one gets 410 cursor_too_old. */
export const TOMBSTONE_DAYS = 90;

interface Meta {
  seq: number;
  floor: number;
  epoch: string;
}
interface Row {
  kind: ChangeKind | 'access';
  entity_id: string;
  seq: number;
  gone: number;
  audience: string | null;
}

const meta = () => db.prepare('SELECT seq, floor, epoch FROM feed_meta WHERE id = 1').get() as Meta;
const cursorOf = (m: Meta, seq: number) => `${m.epoch}.${seq}`;
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/** The current head, as a cursor: what a client keeps before a full fetch. */
export function headCursor(): string {
  const m = meta();
  return cursorOf(m, m.seq);
}

/**
 * Changes in `workspaceId` after `since` for `userId` (who must be a member: the route checks), at most `limit`
 * entries scanned. Runs as the request's viewer, so tasks on the caller's locked pages come out redacted unless this
 * sign-in has them unlocked (viewTasks).
 */
export function readChanges(workspaceId: string, userId: string, since: string, limit = DEFAULT_LIMIT): ChangesPage {
  return db.transaction((): ChangesPage => {
    const m = meta();
    if (since === 'head') return { cursor: cursorOf(m, m.seq), hasMore: false, reconcile: false, changes: [] };
    const c = /^([0-9a-f]{1,32})\.(\d{1,15})$/.exec(since);
    if (!c) throw new HttpError(400, 'since must be a cursor from this endpoint, or "head"', 'cursor_invalid');
    const after = Number(c[2]);
    // Another database (or this one restored from an older backup, which would hand out these positions again).
    if (c[1] !== m.epoch || after > m.seq) throw new HttpError(410, 'That cursor is from another copy of the data: fetch everything again', 'epoch_changed');
    if (after < m.floor) throw new HttpError(410, 'That cursor is too old: fetch everything again', 'cursor_too_old');

    const n = Math.min(Math.max(1, Math.floor(limit) || DEFAULT_LIMIT), MAX_LIMIT);
    const rows = db
      .prepare('SELECT kind, entity_id, seq, gone, audience FROM changes WHERE workspace_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(workspaceId, after, n + 1) as Row[];
    const hasMore = rows.length > n;
    if (hasMore) rows.length = n;
    // The cursor moves past everything scanned, including entries this caller may not see, so they aren't rescanned.
    const cursor = cursorOf(m, hasMore ? rows[rows.length - 1].seq : m.seq);
    const reconcile = rows.some((r) => r.kind === 'access');
    return { cursor, hasMore, reconcile, changes: entries(rows, workspaceId, userId) };
  })();
}

function entries(rows: Row[], workspaceId: string, userId: string): ChangeEntry[] {
  const ids = (kind: ChangeKind) => rows.filter((r) => r.kind === kind).map((r) => r.entity_id);
  const p = { workspaceId, userId };

  const notebooks = byId(
    ids('notebook'),
    (list) =>
      db
        .prepare(
          `SELECT n.id, n.workspace_id AS workspaceId, n.name, n.color, n.visibility, n.created_by AS createdBy, n.position
           FROM notebooks n WHERE n.id IN (${marks(list.length)}) AND n.workspace_id = @workspaceId AND ${NOTEBOOK_VISIBLE}`,
        )
        .all(p, ...list) as Notebook[],
  );
  const sections = byId(
    ids('section'),
    (list) =>
      db
        .prepare(
          `SELECT s.id, s.notebook_id AS notebookId, s.parent_id AS parentId, s.name, s.color, s.position,
             s.default_template_id AS defaultTemplateId, s.no_default_template AS noDefaultTemplate FROM sections s
           JOIN notebooks n ON n.id = s.notebook_id
           WHERE s.id IN (${marks(list.length)}) AND n.workspace_id = @workspaceId AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE}`,
        )
        .all(p, ...list)
        .map((s) => ({ ...(s as Section), noDefaultTemplate: !!(s as { noDefaultTemplate: unknown }).noDefaultTemplate })),
  );
  const pages = byId(
    ids('page'),
    (list) =>
      (
        db
          .prepare(
            `SELECT pg.id, pg.section_id AS sectionId, pg.title, pg.icon, pg.kind, pg.position, pg.updated_at AS updatedAt,
               pg.updated_by AS updatedBy, pg.locked_by IS NOT NULL AS locked
             FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
             WHERE pg.id IN (${marks(list.length)}) AND n.workspace_id = @workspaceId AND pg.deleted_at IS NULL AND s.deleted_at IS NULL
               AND ${NOTEBOOK_VISIBLE} AND (pg.locked_by IS NULL OR pg.locked_by = @userId)`,
          )
          .all(p, ...list) as (Omit<PageMeta, 'locked'> & { locked: number })[]
      ).map(({ locked, ...pg }) => (locked ? { ...pg, locked: true } : pg)) as PageMeta[],
  );
  const tasks = byId(ids('task'), (list) =>
    viewTasks(
      (db.prepare(`SELECT * FROM tasks t WHERE t.id IN (${marks(list.length)}) AND t.workspace_id = @workspaceId AND ${TASK_VISIBLE}`).all(p, ...list) as Parameters<
        typeof rowToTask
      >[0][]).map((r) => rowToTask(r)),
      userId,
    ),
  );
  // Deleted (or trashed) tree records that still exist: tell only the people who could see them (Trash keeps them).
  const goneSeen = {
    notebook: seenAmong(ids('notebook'), (list) => `SELECT n.id FROM notebooks n WHERE n.id IN (${list}) AND ${NOTEBOOK_VISIBLE_ANY}`, p),
    section: seenAmong(
      ids('section'),
      (list) => `SELECT s.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE s.id IN (${list}) AND ${NOTEBOOK_VISIBLE_ANY}`,
      p,
    ),
    page: seenAmong(
      ids('page'),
      (list) =>
        `SELECT pg.id FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
         WHERE pg.id IN (${list}) AND ${NOTEBOOK_VISIBLE_ANY} AND (pg.locked_by IS NULL OR pg.locked_by = @userId)`,
      p,
    ),
  };
  const exists = {
    notebook: existing('notebooks', ids('notebook')),
    section: existing('sections', ids('section')),
    page: existing('pages', ids('page')),
  };

  const out: ChangeEntry[] = [];
  for (const r of rows) {
    if (r.kind === 'access') continue;
    const id = r.entity_id;
    const remove = { seq: r.seq, kind: r.kind, id, op: 'remove' } as const;
    if (r.kind === 'task') {
      const t = tasks.get(id);
      if (t) out.push({ seq: r.seq, kind: 'task', id, op: 'upsert', data: t });
      // A task the caller can't see (deleted, or out of their sight now) is a remove, as the live events have always
      // sent members a task-deleted for it. A deleted task on a locked page is told only to that page's owner.
      else if (!r.gone || r.audience === null || r.audience === userId) out.push(remove);
      continue;
    }
    const live = r.kind === 'notebook' ? notebooks.get(id) : r.kind === 'section' ? sections.get(id) : pages.get(id);
    if (live) {
      out.push({ seq: r.seq, kind: r.kind, id, op: 'upsert', data: live } as ChangeEntry);
      continue;
    }
    // Not visible and not deleted (someone else's private notebook or locked page): say nothing. Changes in who may see
    // what are 'access' entries, which make the client refetch.
    if (!r.gone) continue;
    if (exists[r.kind].has(id) ? goneSeen[r.kind].has(id) : r.audience === null || r.audience === userId) out.push(remove);
  }
  return out;
}

function byId<T extends { id: string }>(list: string[], fetch: (list: string[]) => T[]): Map<string, T> {
  return new Map(list.length ? fetch(list).map((x) => [x.id, x]) : []);
}

function seenAmong(list: string[], sql: (marks: string) => string, p: { userId: string }): Set<string> {
  if (!list.length) return new Set();
  return new Set((db.prepare(sql(marks(list.length))).all(p, ...list) as { id: string }[]).map((r) => r.id));
}

function existing(table: 'notebooks' | 'sections' | 'pages', list: string[]): Set<string> {
  if (!list.length) return new Set();
  return new Set(db.prepare(`SELECT id FROM ${table} WHERE id IN (${marks(list.length)})`).pluck().all(...list) as string[]);
}

/**
 * Housekeeping: forget tombstones older than TOMBSTONE_DAYS and raise the floor past them, so a cursor that might have
 * missed one gets cursor_too_old (and refetches) instead of silently keeping a deleted record. Returns how many went.
 */
export function pruneChanges(at = new Date()): number {
  const cutoff = new Date(at.getTime() - TOMBSTONE_DAYS * 86_400_000).toISOString();
  return db.transaction(() => {
    const top = db.prepare('SELECT MAX(seq) FROM changes WHERE gone = 1 AND changed_at < ?').pluck().get(cutoff) as number | null;
    if (top === null) return 0;
    const n = db.prepare('DELETE FROM changes WHERE gone = 1 AND changed_at < ?').run(cutoff).changes;
    db.prepare('UPDATE feed_meta SET floor = MAX(floor, ?) WHERE id = 1').run(top);
    return n;
  })();
}
