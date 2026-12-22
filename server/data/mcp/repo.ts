// The AI connector's own queries (domain 13e; rules in server/mcp/tools.ts). Same SQL text and order as before.
// Every listing uses the NO_LOCKED predicates: AI connectors never see locked pages.
import { all, column, first, run, value } from '../../platform/db/index.ts';
import { NOTEBOOK_VISIBLE, PAGE_VISIBLE_NO_LOCKED as PAGE_VISIBLE, TASK_VISIBLE_NO_LOCKED as TASK_VISIBLE } from '../access/repo.ts';
import type { Db } from '../db.ts';

// ── Activity "via <app>" (the 15-minute merge of repeated edits) ──

export const lastViaEntry = (exec: Db, targetType: string, targetId: string, actorId: string, verb: string) =>
  first<{ id: number; created_at: string; summary: string }>(
    exec,
    'SELECT id, created_at, summary FROM activity WHERE target_type = ? AND target_id = ? AND actor_id = ? AND verb = ? ORDER BY id DESC LIMIT 1',
    [targetType, targetId, actorId, verb],
  );
export const newestActivityId = async (exec: Db, workspaceId: string) =>
  (await first<{ id: number }>(exec, 'SELECT MAX(id) AS id FROM activity WHERE workspace_id = ?', [workspaceId]))!.id;
export const touchActivity = (exec: Db, id: number, at: string) => run(exec, 'UPDATE activity SET created_at = ? WHERE id = ?', [at, id]);

// ── Pages and people ──

export const markPageEdited = (exec: Db, pageId: string, userId: string, at: string) =>
  run(exec, 'UPDATE pages SET updated_at = ?, updated_by = ? WHERE id = ?', [at, userId, pageId]);
export const pageTitle = async (exec: Db, pageId: string) => (await first<{ title: string }>(exec, 'SELECT title FROM pages WHERE id = ?', [pageId]))?.title ?? '';
export const userName = async (exec: Db, id: string) => (await first<{ name: string }>(exec, 'SELECT name FROM users WHERE id = ?', [id]))?.name ?? null;

// ── Workspaces ──

export const myWorkspaceIds = (exec: Db, userId: string) =>
  column<string>(exec, 'SELECT w.id FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at, w.id', [userId]);
export const defaultWorkspaceIfMember = (exec: Db, userId: string) =>
  value<string | null>(
    exec,
    'SELECT u.default_workspace_id FROM users u JOIN workspace_members m ON m.workspace_id = u.default_workspace_id AND m.user_id = u.id WHERE u.id = ?',
    [userId],
  );
export const defaultWorkspaceId = async (exec: Db, userId: string) =>
  ((await value<string | null>(exec, 'SELECT default_workspace_id FROM users WHERE id = ?', [userId])) ?? null) as string | null;
export const myWorkspaces = (exec: Db, userId: string) =>
  all<{ id: string; name: string; role: string }>(
    exec,
    `SELECT w.id, w.name, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
         WHERE m.user_id = ? ORDER BY w.created_at, w.id`,
    [userId],
  );
export const workspaceMembers = (exec: Db, workspaceId: string) =>
  all<{ id: string; name: string; role: string }>(
    exec,
    `SELECT u.id, u.name, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? ORDER BY u.name, u.id`,
    [workspaceId],
  );
export const pagesSharedWith = (exec: Db, userId: string) =>
  all<{ id: string; title: string; workspaceName: string }>(
    exec,
    `SELECT p.id, p.title, w.name AS workspaceName FROM page_shares ps JOIN pages p ON p.id = ps.page_id
         JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id
       WHERE ps.user_id = ? AND p.deleted_at IS NULL AND p.locked_by IS NULL ORDER BY ps.created_at DESC, p.id LIMIT 100`,
    [userId],
  );

// ── Tree ──

export const visibleNotebooksIn = (exec: Db, wsIds: string[], userId: string) =>
  all<{ id: string; name: string; visibility: string; workspaceId: string; workspaceName: string }>(
    exec,
    `SELECT n.id, n.name, n.visibility, n.workspace_id AS workspaceId, w.name AS workspaceName FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id
       WHERE n.workspace_id IN (SELECT value FROM json_each(@ws)) AND ${NOTEBOOK_VISIBLE} ORDER BY w.created_at, w.id, n.position, n.id`,
    { ws: JSON.stringify(wsIds), userId },
  );
export const visibleSectionsIn = (exec: Db, wsIds: string[], userId: string) =>
  all<{ id: string; notebookId: string; parentId: string | null; name: string }>(
    exec,
    `SELECT s.id, s.notebook_id AS notebookId, s.parent_id AS parentId, s.name FROM sections s JOIN notebooks n ON n.id = s.notebook_id
       WHERE n.workspace_id IN (SELECT value FROM json_each(@ws)) AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE} ORDER BY s.position, s.id LIMIT 2000`,
    { ws: JSON.stringify(wsIds), userId },
  );
export const notebookName = async (exec: Db, notebookId: string) => (await first<{ name: string }>(exec, 'SELECT name FROM notebooks WHERE id = ?', [notebookId]))!.name;
export const unlockedPageCount = async (exec: Db, sectionId: string) =>
  (await value<number>(exec, 'SELECT COUNT(*) FROM pages WHERE section_id = ? AND deleted_at IS NULL AND locked_by IS NULL', [sectionId]))!;
export const unlockedPages = (exec: Db, sectionId: string, limit: number, offset: number) =>
  all<{ id: string; title: string; updatedAt: string }>(
    exec,
    'SELECT id, title, updated_at AS updatedAt FROM pages WHERE section_id = ? AND deleted_at IS NULL AND locked_by IS NULL ORDER BY position, id LIMIT ? OFFSET ?',
    [sectionId, limit, offset],
  );

/** Full-text search (SQLite FTS5: MATCH, snippet, bm25). */
export const searchPages = (exec: Db, p: { fts: string; workspaceId: string | null; userId: string; limit: number; offset: number }) =>
  all<{ id: string; title: string; workspaceId: string; sectionId: string; notebookName: string; updatedAt: string; snippet: string }>(
    exec,
    `SELECT pg.id, pg.title, n.workspace_id AS workspaceId, s.id AS sectionId, n.name AS notebookName, pg.updated_at AS updatedAt,
         CASE WHEN length(f.text) > 0 THEN snippet(pages_fts, 2, '«', '»', '…', 14) ELSE '' END AS snippet
       FROM pages_fts f JOIN pages pg ON pg.id = f.page_id JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
       WHERE pages_fts MATCH @fts AND (@workspaceId IS NULL OR n.workspace_id = @workspaceId) AND ${PAGE_VISIBLE}
       ORDER BY bm25(pages_fts, 0, 10, 1), pg.updated_at DESC, pg.id LIMIT @limit OFFSET @offset`,
    p,
  );

export const pageMeta = async (exec: Db, pageId: string) =>
  (await first<{ title: string; updatedAt: string; sectionId: string; notebookName: string }>(
    exec,
    'SELECT p.title, p.updated_at AS updatedAt, p.section_id AS sectionId, n.name AS notebookName FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ?',
    [pageId],
  ))!;

export async function insertPage(exec: Db, v: { id: string; sectionId: string; title: string; position: number; userId: string; ts: string }) {
  await run(
    exec,
    `INSERT INTO pages (id, section_id, title, kind, position, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, 'canvas', ?, ?, ?, ?, ?)`,
    [v.id, v.sectionId, v.title, v.position, v.userId, v.ts, v.ts, v.userId],
  );
  await run(exec, 'INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [v.id, v.title, '']);
}

// ── Tasks ──

export function taskIds(exec: Db, f: { wsIds: string[]; userId: string; pageId?: string; status: 'open' | 'done' | 'all'; assignedToMe: boolean; completedAfter?: string; completedBefore?: string; limit: number; offset: number }) {
  const where = [
    't.workspace_id IN (SELECT value FROM json_each(@ws))',
    't.occurrence_of IS NULL',
    TASK_VISIBLE,
    ...(f.pageId ? ['t.page_id = @pageId'] : []),
    ...(f.status !== 'all' ? ['t.status = @status'] : []),
    ...(f.assignedToMe ? ['t.assignee_id = @userId'] : []),
    ...(f.completedAfter ? ['t.completed_at >= @completedAfter'] : []),
    ...(f.completedBefore ? ['t.completed_at < @completedBefore'] : []),
  ].join(' AND ');
  const p = {
    ws: JSON.stringify(f.wsIds),
    userId: f.userId,
    pageId: f.pageId ?? null,
    status: f.status,
    completedAfter: f.completedAfter ?? null,
    completedBefore: f.completedBefore ?? null,
    limit: f.limit,
    offset: f.offset,
  };
  // A completion window lists the newest completion first (the weekly-report case); otherwise open first, by due date.
  const order = f.completedAfter || f.completedBefore ? 't.completed_at DESC, t.id' : "t.status = 'done', t.due_date IS NULL, t.due_date, t.priority, t.created_at, t.id";
  return column<string>(
    exec,
    `SELECT t.id FROM tasks t WHERE ${where}
         ORDER BY ${order} LIMIT @limit OFFSET @offset`,
    p,
  );
}
export const subtaskIds = (exec: Db, taskId: string) => column<string>(exec, 'SELECT id FROM tasks WHERE parent_id = ? AND occurrence_of IS NULL ORDER BY created_at, id', [taskId]);
export const taskOnLockedPage = async (exec: Db, taskId: string) =>
  !!(await first(exec, 'SELECT 1 FROM tasks t JOIN pages p ON p.id = t.page_id WHERE t.id = ? AND p.locked_by IS NOT NULL', [taskId]));

// ── Saved views (list_task_views, list_tasks({view_id})): where pages are, and the tag and team names of the user's workspaces ──
export const sectionLinksIn = (exec: Db, wsIds: string[], userId: string) =>
  all<{ id: string; notebookId: string; parentId: string | null }>(
    exec,
    `SELECT s.id, s.notebook_id AS notebookId, s.parent_id AS parentId FROM sections s JOIN notebooks n ON n.id = s.notebook_id
       WHERE n.workspace_id IN (SELECT value FROM json_each(@ws)) AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE}`,
    { ws: JSON.stringify(wsIds), userId },
  );
export const unlockedPageSections = (exec: Db, pageIds: string[]) =>
  all<{ id: string; sectionId: string }>(
    exec,
    'SELECT id, section_id AS sectionId FROM pages WHERE id IN (SELECT value FROM json_each(@ids)) AND deleted_at IS NULL AND locked_by IS NULL',
    { ids: JSON.stringify(pageIds) },
  );
export const tagNamesIn = (exec: Db, wsIds: string[]) =>
  all<{ id: string; name: string }>(exec, 'SELECT id, name FROM tags WHERE workspace_id IN (SELECT value FROM json_each(@ws))', { ws: JSON.stringify(wsIds) });
export const teamsIn = (exec: Db, wsIds: string[]) =>
  all<{ id: string; name: string; parent_id: string | null }>(exec, 'SELECT id, name, parent_id FROM teams WHERE workspace_id IN (SELECT value FROM json_each(@ws))', {
    ws: JSON.stringify(wsIds),
  });
