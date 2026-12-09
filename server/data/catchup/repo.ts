// Catch up (docs/design/catch-up-plan.md, API: docs/design/catch-up-api.md): follow levels, "caught up to" cursors,
// per-page seen state, Yjs client ownership, and the reads behind the Catch up list. Portable SQL only (no SQLite
// functions); access through the shared predicates (PAGE_VISIBLE, TASK_VISIBLE, NOTEBOOK_VISIBLE).
//
// Scopes: everything here is the signed-in user's own rows or reads across their workspaces (withAccountScope),
// except page_clients writes from collab (withOrgScope) and housekeeping (withSystemScope('housekeeping')).
import { all, column, first, run, value } from '../../platform/db/raw.ts';
import { MY_GROUPS_SQL, NOTEBOOK_VISIBLE, PAGE_VISIBLE, TASK_VISIBLE } from '../access/repo.ts';
import type { Db } from '../db.ts';

export type Level = 'all' | 'catchup' | 'muted';

/** Named parameters for an `IN (…)` list. */
const inList = (prefix: string, ids: string[]) => {
  const params: Record<string, string> = {};
  ids.forEach((id, i) => (params[`${prefix}${i}`] = id));
  return { list: ids.length ? ids.map((_, i) => `@${prefix}${i}`).join(', ') : 'NULL', params };
};

/** When migration 036 was applied here: the release moment, the oldest a default cursor can be. */
export const migrationTime = (exec: Db) => value<string>(exec, 'SELECT applied_at FROM schema_migrations WHERE version = 36');

// ───────────── Scopes ─────────────

/** A notebook someone else can see too: only those can have anything to catch up on. */
const NOTEBOOK_SHARED = `(n.visibility = 'shared' AND (
    EXISTS (SELECT 1 FROM workspace_members om WHERE om.workspace_id = n.workspace_id AND om.user_id <> @userId)
    OR EXISTS (SELECT 1 FROM notebook_grants og WHERE og.notebook_id = n.id AND og.principal_kind = 'user' AND og.principal_id <> @userId)))`;

export interface NotebookScopeRow {
  id: string;
  name: string;
  workspace_id: string;
  joined_at: string;
  granted_at: string | null;
  level: Level | null;
  caught_up_at: string | null;
}

/** Notebooks `userId` can see (not in Trash, a member of their workspace) that someone else can see too. */
export const notebookScopes = (exec: Db, userId: string) =>
  all<NotebookScopeRow>(
    exec,
    `SELECT n.id, n.name, n.workspace_id, m.joined_at,
            (SELECT MIN(g.created_at) FROM notebook_grants g WHERE g.notebook_id = n.id AND (
               (g.principal_kind = 'user' AND g.principal_id = @userId)
               OR (g.principal_kind = 'workspace' AND g.principal_id = n.workspace_id)
               OR (g.principal_kind = 'team' AND g.principal_id IN ${MY_GROUPS_SQL('n.workspace_id')}))) AS granted_at,
            fl.level, cc.caught_up_at
       FROM notebooks n
       JOIN workspace_members m ON m.workspace_id = n.workspace_id AND m.user_id = @userId
       LEFT JOIN follow_levels fl ON fl.user_id = @userId AND fl.notebook_id = n.id
       LEFT JOIN catchup_cursors cc ON cc.user_id = @userId AND cc.scope_id = n.id
      WHERE ${NOTEBOOK_VISIBLE} AND ${NOTEBOOK_SHARED}
      ORDER BY n.name, n.id`,
    { userId },
  );

export interface PageScopeRow {
  id: string;
  title: string;
  workspace_id: string;
  granted_at: string;
  level: Level | null;
  caught_up_at: string | null;
}

/** Pages shared with `userId` on their own (a page share, no access to the page's notebook). */
export const pageScopes = (exec: Db, userId: string) =>
  all<PageScopeRow>(
    exec,
    `SELECT pg.id, pg.title, n.workspace_id, ps.created_at AS granted_at, fl.level, cc.caught_up_at
       FROM page_shares ps
       JOIN pages pg ON pg.id = ps.page_id
       JOIN sections s ON s.id = pg.section_id
       JOIN notebooks n ON n.id = s.notebook_id
       LEFT JOIN follow_levels fl ON fl.user_id = @userId AND fl.page_id = pg.id
       LEFT JOIN catchup_cursors cc ON cc.user_id = @userId AND cc.scope_id = pg.id
      WHERE ps.user_id = @userId AND ${PAGE_VISIBLE}
        AND NOT (${NOTEBOOK_VISIBLE} AND EXISTS (SELECT 1 FROM workspace_members pm WHERE pm.workspace_id = n.workspace_id AND pm.user_id = @userId))
      ORDER BY pg.title, pg.id`,
    { userId },
  );

// ───────────── Follow levels ─────────────

/** Set a level; 'catchup' (the default) removes the row. */
export async function setLevel(exec: Db, r: { id: string; userId: string; workspaceId: string; notebookId: string | null; pageId: string | null; level: Level; at: string }) {
  const col = r.notebookId ? 'notebook_id' : 'page_id';
  const scopeId = r.notebookId ?? r.pageId;
  if (r.level === 'catchup') return run(exec, `DELETE FROM follow_levels WHERE user_id = ? AND ${col} = ?`, [r.userId, scopeId]);
  const n = await run(exec, `UPDATE follow_levels SET level = ?, updated_at = ? WHERE user_id = ? AND ${col} = ?`, [r.level, r.at, r.userId, scopeId]);
  if (n) return n;
  return run(
    exec,
    `INSERT INTO follow_levels (id, user_id, workspace_id, notebook_id, page_id, level, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [r.id, r.userId, r.workspaceId, r.notebookId, r.pageId, r.level, r.at],
  );
}

// ───────────── Cursors and seen state ─────────────

/** Move a cursor forward to `at` (never back: an offline replay can't undo a newer read). */
export const advanceCursor = (exec: Db, r: { userId: string; workspaceId: string; scopeId: string; at: string; now: string }) =>
  run(
    exec,
    `INSERT INTO catchup_cursors (user_id, workspace_id, scope_id, caught_up_at, caught_up_id, updated_at) VALUES (@userId, @workspaceId, @scopeId, @at, '', @now)
     ON CONFLICT (user_id, scope_id) DO UPDATE SET caught_up_at = excluded.caught_up_at, updated_at = excluded.updated_at
     WHERE excluded.caught_up_at > catchup_cursors.caught_up_at`,
    r,
  );

/**
 * Record that `userId` saw a page at `at` (latest wins). `marker` undefined keeps the stored marker; null clears it
 * (seen, no highlight baseline).
 */
export function putSeen(exec: Db, r: { userId: string; workspaceId: string; pageId: string; at: string; marker?: Buffer | null }) {
  const keep = r.marker === undefined;
  return run(
    exec,
    `INSERT INTO page_seen (user_id, workspace_id, page_id, seen_at, marker) VALUES (@userId, @workspaceId, @pageId, @at, @marker)
     ON CONFLICT (user_id, page_id) DO UPDATE SET seen_at = excluded.seen_at${keep ? '' : ', marker = excluded.marker'}
     WHERE excluded.seen_at > page_seen.seen_at`,
    { userId: r.userId, workspaceId: r.workspaceId, pageId: r.pageId, at: r.at, marker: r.marker ?? null },
  );
}

export async function seenAt(exec: Db, userId: string, pageIds: string[]): Promise<Map<string, string>> {
  if (!pageIds.length) return new Map();
  const { list, params } = inList('p', pageIds);
  const rows = await all<{ page_id: string; seen_at: string }>(exec, `SELECT page_id, seen_at FROM page_seen WHERE user_id = @userId AND page_id IN (${list})`, {
    ...params,
    userId,
  });
  return new Map(rows.map((r) => [r.page_id, r.seen_at]));
}

export const seenRow = (exec: Db, userId: string, pageId: string) =>
  first<{ seen_at: string; marker: Buffer | Uint8Array | null }>(exec, 'SELECT seen_at, marker FROM page_seen WHERE user_id = ? AND page_id = ?', [userId, pageId]);

/** Forget seen rows a cursor has passed: the pages of `notebookIds` and the pages `pageIds`, seen at or before `upTo`. */
export async function dropSeenBehind(exec: Db, userId: string, notebookIds: string[], pageIds: string[], upTo: string) {
  let n = 0;
  if (notebookIds.length) {
    const { list, params } = inList('n', notebookIds);
    n += await run(
      exec,
      `DELETE FROM page_seen WHERE user_id = @userId AND seen_at <= @upTo AND page_id IN (
         SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id IN (${list}))`,
      { ...params, userId, upTo },
    );
  }
  if (pageIds.length) {
    const { list, params } = inList('p', pageIds);
    n += await run(exec, `DELETE FROM page_seen WHERE user_id = @userId AND seen_at <= @upTo AND page_id IN (${list})`, { ...params, userId, upTo });
  }
  return n;
}

// ───────────── Yjs clients ─────────────

export const addPageClient = (exec: Db, r: { pageId: string; clientId: number; userId: string; workspaceId: string; at: string }) =>
  run(
    exec,
    `INSERT INTO page_clients (page_id, client_id, user_id, workspace_id, first_seen_at) VALUES (@pageId, @clientId, @userId, @workspaceId, @at)
     ON CONFLICT (page_id, client_id) DO NOTHING`,
    r,
  );

/** `userId`'s Yjs client ids on a page, newest first, at most 200. */
export const ownClients = (exec: Db, userId: string, pageId: string) =>
  column<number>(exec, 'SELECT client_id FROM page_clients WHERE page_id = ? AND user_id = ? ORDER BY first_seen_at DESC, client_id DESC LIMIT 200', [pageId, userId]).then((ids) =>
    ids.map(Number),
  );

// ───────────── What changed ─────────────

export type EventKind = 'edit' | 'rename' | 'comment' | 'reply' | 'resolved' | 'task_added' | 'task_done';

export interface EventRow {
  page_id: string;
  page_title: string;
  notebook_id: string;
  locked_by: string | null;
  kind: EventKind;
  actor_id: string;
  at: string;
  text: string | null;
}

/**
 * Everything other people did on pages `userId` can see, after `since`: edits and renames (activity), comments,
 * replies and resolved threads, tasks added and completed on a page (visible tasks only). Optionally for one page.
 * Pages in Trash and pages locked by someone else are left out by PAGE_VISIBLE.
 */
export function events(exec: Db, userId: string, since: string, pageId?: string): Promise<EventRow[]> {
  const nbOf = `JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id`;
  const one = pageId ? ' AND pg.id = @pageId' : '';
  const cols = 'pg.id AS page_id, pg.title AS page_title, n.id AS notebook_id, pg.locked_by';
  return all<EventRow>(
    exec,
    `SELECT ${cols}, CASE WHEN a.verb = 'renamed' THEN 'rename' ELSE 'edit' END AS kind, a.actor_id, a.created_at AS at, NULL AS text
       FROM activity a JOIN pages pg ON pg.id = a.page_id ${nbOf}
      WHERE a.page_id IS NOT NULL AND a.target_type = 'page' AND a.verb IN ('edited', 'renamed') AND a.created_at > @since
        AND a.actor_id IS NOT NULL AND a.actor_id <> @userId AND ${PAGE_VISIBLE}${one}
     UNION ALL
     SELECT ${cols},
            CASE WHEN EXISTS (SELECT 1 FROM comments c0 WHERE c0.thread_id = c.thread_id AND (c0.created_at < c.created_at OR (c0.created_at = c.created_at AND c0.id < c.id)))
                 THEN 'reply' ELSE 'comment' END AS kind,
            c.author_id AS actor_id, c.created_at AS at, c.body AS text
       FROM comments c JOIN comment_threads th ON th.id = c.thread_id JOIN pages pg ON pg.id = th.page_id ${nbOf}
      WHERE c.created_at > @since AND c.author_id <> @userId AND ${PAGE_VISIBLE}${one}
     UNION ALL
     SELECT ${cols}, 'resolved' AS kind, th.resolved_by AS actor_id, th.resolved_at AS at, NULL AS text
       FROM comment_threads th JOIN pages pg ON pg.id = th.page_id ${nbOf}
      WHERE th.resolved_at IS NOT NULL AND th.resolved_at > @since AND th.resolved_by IS NOT NULL AND th.resolved_by <> @userId AND ${PAGE_VISIBLE}${one}
     UNION ALL
     SELECT ${cols}, 'task_added' AS kind, t.created_by AS actor_id, t.created_at AS at, t.title AS text
       FROM tasks t JOIN pages pg ON pg.id = t.page_id ${nbOf}
      WHERE t.created_at > @since AND t.created_by <> @userId AND t.title <> '' AND ${TASK_VISIBLE} AND ${PAGE_VISIBLE}${one}
     UNION ALL
     SELECT ${cols}, 'task_done' AS kind, t.completed_by AS actor_id, t.completed_at AS at, t.title AS text
       FROM tasks t JOIN pages pg ON pg.id = t.page_id ${nbOf}
      WHERE t.status = 'done' AND t.completed_at IS NOT NULL AND t.completed_at > @since AND t.completed_by IS NOT NULL AND t.completed_by <> @userId
        AND ${TASK_VISIBLE} AND ${PAGE_VISIBLE}${one}`,
    pageId ? { userId, since, pageId } : { userId, since },
  );
}

export async function userNames(exec: Db, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { list, params } = inList('u', ids);
  const rows = await all<{ id: string; name: string }>(exec, `SELECT id, name FROM users WHERE id IN (${list})`, params);
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** The newest stored version of a page at or before `at` (the baseline for "what changed"). */
export const versionBefore = (exec: Db, pageId: string, at: string) =>
  first<{ ydoc: Buffer | Uint8Array; created_at: string }>(
    exec,
    'SELECT ydoc, created_at FROM page_versions WHERE page_id = ? AND created_at <= ? ORDER BY created_at DESC, id DESC LIMIT 1',
    [pageId, at],
  );

// ───────────── Housekeeping ─────────────

/** Seen rows older than `before` (the 30-day window): the cursor floor has passed them. */
export const pruneSeen = (exec: Db, before: string) => run(exec, 'DELETE FROM page_seen WHERE seen_at < ?', [before]);

/** Over `cap` markers for one user: the oldest lose their marker (the row stays, so the page still counts as seen). */
export async function capMarkers(exec: Db, cap: number): Promise<number> {
  const over = await all<{ user_id: string }>(
    exec,
    'SELECT user_id FROM page_seen WHERE marker IS NOT NULL GROUP BY user_id HAVING COUNT(*) > ?',
    [cap],
  );
  let n = 0;
  for (const { user_id } of over) {
    const keep = await value<string>(
      exec,
      'SELECT seen_at FROM page_seen WHERE user_id = ? AND marker IS NOT NULL ORDER BY seen_at DESC LIMIT 1 OFFSET ?',
      [user_id, cap - 1],
    );
    if (keep) n += await run(exec, 'UPDATE page_seen SET marker = NULL WHERE user_id = ? AND marker IS NOT NULL AND seen_at < ?', [user_id, keep]);
  }
  return n;
}

/** Keep the newest `keep` clients per page and user. */
export async function compactClients(exec: Db, keep: number): Promise<number> {
  const over = await all<{ page_id: string; user_id: string }>(
    exec,
    'SELECT page_id, user_id FROM page_clients GROUP BY page_id, user_id HAVING COUNT(*) > ?',
    [keep],
  );
  let n = 0;
  for (const o of over) {
    const edge = await value<string>(
      exec,
      'SELECT first_seen_at FROM page_clients WHERE page_id = ? AND user_id = ? ORDER BY first_seen_at DESC LIMIT 1 OFFSET ?',
      [o.page_id, o.user_id, keep - 1],
    );
    if (edge) n += await run(exec, 'DELETE FROM page_clients WHERE page_id = ? AND user_id = ? AND first_seen_at < ?', [o.page_id, o.user_id, edge]);
  }
  return n;
}
