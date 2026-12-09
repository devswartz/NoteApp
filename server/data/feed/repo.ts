// The account-wide change feed (server/feed.ts): the feed tables (migration 034, written by triggers) and the reads
// the feed makes of the tree and tasks. Same SQL and order as the synchronous code it replaces.
import { all, column, first, run, value } from '../../platform/db/index.ts';
import { TASK_VISIBLE } from '../access/repo.ts';
import type { TaskRow } from '../tasks/core.ts';
import type { Db } from '../db.ts';

export interface FeedMeta {
  seq: number;
  floor: number;
  epoch: string;
}

/** One row of the feed for a user: a record change ('c') or one of their scope rows ('a'). */
export interface FeedRow {
  src: 'c' | 'a';
  kind: string;
  id: string;
  ws: string;
  seq: number;
  revoke: number;
  gone: number;
  audience: string | null;
}

/** Parameters of the feed's row query: the user, their workspaces (a JSON array) and the position to read after. */
export interface FeedParams {
  userId: string;
  ws: string;
  after: number;
}

export const feedMeta = async (exec: Db): Promise<FeedMeta> => (await first<FeedMeta>(exec, 'SELECT seq, floor, epoch FROM feed_meta WHERE id = 1'))!;

// Rows after a position, for one user: their workspaces' record changes and their own scope rows.
const ROWS = `SELECT 'c' AS src, kind, entity_id AS id, workspace_id AS ws, seq, revoke_seq AS revoke, gone, audience FROM feed_changes
    WHERE workspace_id IN (SELECT value FROM json_each(@ws)) AND seq > @after
  UNION ALL
  SELECT 'a', scope_kind, scope_id, workspace_id, seq, 0, 0, NULL FROM feed_access WHERE user_id = @userId AND seq > @after`;

/** The position of the row at `off` (0-based, by position), if there is one. */
export const feedSeqAt = (exec: Db, p: FeedParams, off: number) =>
  value<number>(exec, `SELECT seq FROM (${ROWS}) ORDER BY seq LIMIT 1 OFFSET @off`, { ...p, off });

/** Whether any row lies after `upTo`. */
export const feedHasAfter = async (exec: Db, p: FeedParams, upTo: number) =>
  !!(await first(exec, `SELECT 1 FROM (${ROWS}) WHERE seq > @upTo LIMIT 1`, { ...p, upTo }));

/** Every row up to `upTo`, by position. */
export const feedRows = (exec: Db, p: FeedParams, upTo: number) => all<FeedRow>(exec, `SELECT * FROM (${ROWS}) WHERE seq <= @upTo ORDER BY seq`, { ...p, upTo });

// ── What a scope row covers (ids only) ──

/** Pages in these sections, leaving out those someone other than `userId` locked. */
export const pagesInSections = (exec: Db, sections: string[], userId: string) =>
  column<string>(exec, 'SELECT id FROM pages WHERE section_id IN (SELECT value FROM json_each(?)) AND (locked_by IS NULL OR locked_by = ?)', [
    JSON.stringify(sections),
    userId,
  ]);
export const tasksOnPages = (exec: Db, pages: string[]) =>
  column<string>(exec, 'SELECT id FROM tasks WHERE page_id IN (SELECT value FROM json_each(?))', [JSON.stringify(pages)]);
export const notebooksInWorkspace = (exec: Db, ws: string) => column<string>(exec, 'SELECT id FROM notebooks WHERE workspace_id = ?', [ws]);
export const sectionsInWorkspace = (exec: Db, ws: string) =>
  column<string>(exec, 'SELECT s.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ?', [ws]);
export const tasksInWorkspace = (exec: Db, ws: string) => column<string>(exec, 'SELECT id FROM tasks WHERE workspace_id = ?', [ws]);
export const sectionsOfNotebook = (exec: Db, notebookId: string) => column<string>(exec, 'SELECT id FROM sections WHERE notebook_id = ?', [notebookId]);
/** A section and its subsections that still exist (the root left out if it is gone). */
export const sectionWithSubsections = (exec: Db, sectionId: string) =>
  column<string>(
    exec,
    `WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT s.id FROM sections s JOIN sub ON s.parent_id = sub.id)
           SELECT id FROM sub WHERE id IN (SELECT id FROM sections)`,
    [sectionId],
  );
export const tasksOnPage = (exec: Db, pageId: string) => column<string>(exec, 'SELECT id FROM tasks WHERE page_id = ?', [pageId]);
/** A team's standalone tasks (not on a page). */
export const teamStandaloneTasks = (exec: Db, teamId: string) => column<string>(exec, 'SELECT id FROM tasks WHERE team_id = ? AND page_id IS NULL', [teamId]);

/** The task rows among `ids`, in `workspaceIds`, that `userId` can see (TASK_VISIBLE). */
export const visibleTaskRows = (exec: Db, userId: string, ids: string[], workspaceIds: string[]) =>
  all<TaskRow & { status: string; completed_at: string | null }>(
    exec,
    `SELECT * FROM tasks t WHERE t.id IN (SELECT value FROM json_each(@ids)) AND t.workspace_id IN (SELECT value FROM json_each(@ws)) AND ${TASK_VISIBLE}`,
    { userId, ids: JSON.stringify(ids), ws: JSON.stringify(workspaceIds) },
  );

// ── Housekeeping (pruneFeed) ──

/** Note the head at `at` (replacing a mark at the same instant). */
export const putMark = (exec: Db, at: string, seq: number) =>
  run(exec, 'INSERT INTO feed_marks (at, seq) VALUES (?, ?) ON CONFLICT (at) DO UPDATE SET seq = excluded.seq', [at, seq]);
/** The latest head noted before `cutoff` (null if none). */
export const lastMarkBefore = async (exec: Db, cutoff: string) => (await value<number | null>(exec, 'SELECT MAX(seq) FROM feed_marks WHERE at < ?', [cutoff])) ?? null;

/** Rows that can never produce an entry again, whatever the cursor (records, workspaces or users that are gone). */
export async function pruneOrphans(exec: Db): Promise<number> {
  let n = 0;
  n += await run(exec, "DELETE FROM feed_changes WHERE kind = 'notebook' AND NOT EXISTS (SELECT 1 FROM notebooks WHERE id = entity_id)");
  n += await run(exec, "DELETE FROM feed_changes WHERE kind = 'section' AND NOT EXISTS (SELECT 1 FROM sections WHERE id = entity_id)");
  n += await run(exec, "DELETE FROM feed_changes WHERE kind = 'page' AND NOT EXISTS (SELECT 1 FROM pages WHERE id = entity_id)");
  n += await run(exec, 'DELETE FROM feed_changes WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE id = workspace_id)');
  n += await run(exec, 'DELETE FROM feed_access WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = user_id)');
  return n;
}

/** Forget what only cursors at or before `cut` could need, and raise the floor to it. Returns how many rows went. */
export async function pruneUpTo(exec: Db, cut: number, cutoff: string): Promise<number> {
  let n = 0;
  n += await run(exec, 'DELETE FROM feed_changes WHERE gone = 1 AND seq <= ?', [cut]);
  await run(exec, 'UPDATE feed_changes SET revoke_seq = 0 WHERE revoke_seq > 0 AND revoke_seq <= ?', [cut]);
  n += await run(exec, 'DELETE FROM feed_access WHERE seq <= ?', [cut]);
  await run(exec, 'DELETE FROM feed_marks WHERE at < ? AND seq < ?', [cutoff, cut]);
  await run(exec, 'UPDATE feed_meta SET floor = CASE WHEN floor > ? THEN floor ELSE ? END WHERE id = 1', [cut, cut]);
  return n;
}
