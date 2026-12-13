// Saved task views above workspaces (migration 037; docs/rewrite/tasks-workspaces-calendar.md §2). Rules live in
// server/savedViews.ts; routes in server/routes/savedViews.ts (new API) and server/routes/teams.ts (old API).
import { all, column, first, run } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';
import type { Role } from '../../../shared/types.ts';

export interface SavedViewRow {
  id: string;
  owner_id: string;
  shared_workspace_id: string | null;
  workspace_scope: 'all' | 'picked';
  presentation: 'list' | 'calendar';
  calendar_mode: 'week' | 'month' | null;
  name: string;
  query: string;
  position: number;
  created_at: string;
  updated_at: string;
}

const ORDER = 'ORDER BY v.position, v.created_at, v.id';

export const getView = (exec: Db, id: string) => first<SavedViewRow>(exec, 'SELECT * FROM saved_task_views WHERE id = ?', [id]);

/** The caller's personal views and the shared views of every workspace they are in. */
export const listForAccount = (exec: Db, userId: string) =>
  all<SavedViewRow>(
    exec,
    `SELECT v.* FROM saved_task_views v
      WHERE (v.owner_id = @userId AND v.shared_workspace_id IS NULL)
         OR v.shared_workspace_id IN (SELECT m.workspace_id FROM workspace_members m WHERE m.user_id = @userId)
      ${ORDER}`,
    { userId },
  );

/** The old per-workspace list: personal views whose scope includes the workspace, and the workspace's shared views. */
export const listForWorkspace = (exec: Db, wsId: string, userId: string) =>
  all<SavedViewRow>(
    exec,
    `SELECT v.* FROM saved_task_views v
      WHERE (v.owner_id = @userId AND v.shared_workspace_id IS NULL
             AND (v.workspace_scope = 'all' OR EXISTS (SELECT 1 FROM saved_task_view_workspaces x WHERE x.view_id = v.id AND x.workspace_id = @wsId)))
         OR v.shared_workspace_id = @wsId
      ${ORDER}`,
    { wsId, userId },
  );

/** The picked workspaces of these views (all of them, member or not; callers intersect with memberships). */
export async function picksOf(exec: Db, viewIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!viewIds.length) return out;
  const rows = await all<{ view_id: string; workspace_id: string }>(
    exec,
    `SELECT x.view_id, x.workspace_id FROM saved_task_view_workspaces x JOIN workspaces w ON w.id = x.workspace_id
      WHERE x.view_id IN (SELECT value FROM json_each(@ids)) ORDER BY x.view_id, w.created_at, w.id`,
    { ids: JSON.stringify(viewIds) },
  );
  for (const r of rows) out.set(r.view_id, [...(out.get(r.view_id) ?? []), r.workspace_id]);
  return out;
}

/** The workspaces the user is in, oldest first, with their role there. */
export const memberships = (exec: Db, userId: string) =>
  all<{ workspace_id: string; role: Role }>(
    exec,
    'SELECT w.id AS workspace_id, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at, w.id',
    [userId],
  );

/** The user ids of a workspace's members (who hears about its shared views). */
export const memberIds = (exec: Db, wsId: string) => column<string>(exec, 'SELECT user_id FROM workspace_members WHERE workspace_id = ? ORDER BY user_id', [wsId]);

/** How many personal views the user owns, and the highest position among all their views. */
export async function ownerStats(exec: Db, ownerId: string): Promise<{ n: number; maxPos: number | null }> {
  const r = await first<{ n: number; maxPos: number | null }>(
    exec,
    'SELECT SUM(CASE WHEN shared_workspace_id IS NULL THEN 1 ELSE 0 END) AS n, MAX(position) AS maxPos FROM saved_task_views WHERE owner_id = ?',
    [ownerId],
  );
  return { n: Number(r?.n ?? 0), maxPos: r?.maxPos ?? null };
}

/** How many views are shared in the workspace. */
export async function sharedCount(exec: Db, wsId: string): Promise<number> {
  const r = await first<{ n: number }>(exec, 'SELECT COUNT(*) AS n FROM saved_task_views WHERE shared_workspace_id = ?', [wsId]);
  return Number(r?.n ?? 0);
}

export async function insertView(exec: Db, v: SavedViewRow): Promise<void> {
  await run(
    exec,
    `INSERT INTO saved_task_views (id, owner_id, shared_workspace_id, workspace_scope, presentation, calendar_mode, name, query, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [v.id, v.owner_id, v.shared_workspace_id, v.workspace_scope, v.presentation, v.calendar_mode, v.name, v.query, v.position, v.created_at, v.updated_at],
  );
}

export async function updateView(exec: Db, v: SavedViewRow): Promise<void> {
  await run(
    exec,
    `UPDATE saved_task_views SET shared_workspace_id = ?, workspace_scope = ?, presentation = ?, calendar_mode = ?, name = ?, query = ?, position = ?, updated_at = ?
      WHERE id = ?`,
    [v.shared_workspace_id, v.workspace_scope, v.presentation, v.calendar_mode, v.name, v.query, v.position, v.updated_at, v.id],
  );
}

/** Make the view's picked workspaces exactly `wsIds` ([] for 'all' and shared views). Call in a transaction. */
export async function setPicks(exec: Db, viewId: string, wsIds: string[]): Promise<void> {
  await run(exec, 'DELETE FROM saved_task_view_workspaces WHERE view_id = ?', [viewId]);
  for (const ws of new Set(wsIds)) await run(exec, 'INSERT INTO saved_task_view_workspaces (view_id, workspace_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [viewId, ws]);
}

export async function deleteView(exec: Db, id: string): Promise<void> {
  await run(exec, 'DELETE FROM saved_task_views WHERE id = ?', [id]);
}
