// Workspace export/import and "Export my data" (domain 13d). Rules stay in server/export.ts and server/userExport.ts;
// this is their SQL, unchanged in text and order.
import { all, first, run, value } from '../../platform/db/index.ts';
import { NOTEBOOK_VISIBLE, PAGE_VISIBLE, TASK_VISIBLE } from '../access/repo.ts';
import type { Db } from '../db.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

// ── Workspace export ──

export const workspace = (exec: Db, workspaceId: string) => first<Row>(exec, 'SELECT id, name, created_at FROM workspaces WHERE id = ?', [workspaceId]);
export const members = (exec: Db, workspaceId: string) =>
  all<Row>(exec, 'SELECT u.id, u.email, u.name, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY u.id', [workspaceId]);
export const visibleNotebooks = (exec: Db, workspaceId: string, userId: string) =>
  all<Row>(
    exec,
    `SELECT n.id, n.name, n.color, n.visibility, n.created_by, n.position FROM notebooks n WHERE n.workspace_id = @workspaceId AND ${NOTEBOOK_VISIBLE} ORDER BY n.position, n.id`,
    { workspaceId, userId },
  );
export const liveSections = (exec: Db) => all<Row>(exec, 'SELECT id, notebook_id, parent_id, name, color, position FROM sections WHERE deleted_at IS NULL ORDER BY position, id');
export const livePages = (exec: Db) =>
  all<Row>(
    exec,
    'SELECT id, section_id, title, icon, kind, position, ydoc, created_by, created_at, updated_at, locked_by FROM pages WHERE deleted_at IS NULL ORDER BY position, id',
  );
export const lockedPages = (exec: Db) => all<Row>(exec, 'SELECT id, locked_by FROM pages WHERE locked_by IS NOT NULL');
export const visibleTasks = (exec: Db, workspaceId: string, userId: string) =>
  all<Row>(exec, `SELECT t.* FROM tasks t WHERE t.workspace_id = @workspaceId AND ${TASK_VISIBLE} ORDER BY t.created_at, t.id`, { workspaceId, userId });
export const tags = (exec: Db, workspaceId: string) => all<Row>(exec, 'SELECT id, name, color FROM tags WHERE workspace_id = ? ORDER BY name, id', [workspaceId]);
export const taskTags = (exec: Db, workspaceId: string) =>
  all<Row>(exec, 'SELECT tt.task_id, tt.tag_id FROM task_tags tt JOIN tags g ON g.id = tt.tag_id WHERE g.workspace_id = ? ORDER BY g.name COLLATE NOCASE, g.id', [workspaceId]);
export const teams = (exec: Db, workspaceId: string) =>
  all<Row>(exec, 'SELECT id, parent_id, name, color, position FROM teams WHERE workspace_id = ? ORDER BY position, id', [workspaceId]);
export const teamMemberRows = (exec: Db, teamId: string) => all<Row>(exec, 'SELECT user_id FROM team_members WHERE team_id = ? ORDER BY user_id', [teamId]);
export const taskViews = (exec: Db, workspaceId: string, userId: string) =>
  all<Row>(
    exec,
    'SELECT id, owner_id, shared, name, query, position FROM task_views WHERE workspace_id = ? AND (owner_id = ? OR shared = 1) ORDER BY position, id',
    [workspaceId, userId],
  );
export const templates = (exec: Db, workspaceId: string, userId: string) =>
  all<Row>(exec, `SELECT * FROM templates WHERE workspace_id = ? AND (visibility = 'workspace' OR created_by = ?) ORDER BY created_at, id`, [workspaceId, userId]);
export const templateSections = (exec: Db, workspaceId: string) =>
  all<Row>(exec, 'SELECT ts.* FROM template_sections ts JOIN templates t ON t.id = ts.template_id WHERE t.workspace_id = ? ORDER BY ts.template_id, ts.section_id', [workspaceId]);
export const files = (exec: Db, workspaceId: string) => all<Row>(exec, 'SELECT * FROM files WHERE workspace_id = ? ORDER BY created_at, id', [workspaceId]);

// ── Workspace import (all inside one transaction, in server/export.ts) ──

export const userIdEmail = (exec: Db, userId: string) => first<{ id: string; email: string }>(exec, 'SELECT id, email FROM users WHERE id = ?', [userId]);

export async function insertWorkspace(exec: Db, workspaceId: string, name: string, userId: string, ts: string) {
  await run(exec, 'INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', [workspaceId, name, userId, ts]);
  await run(exec, "INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", [workspaceId, userId, ts]);
}
export const insertNotebook = (exec: Db, v: unknown[]) =>
  run(exec, 'INSERT INTO notebooks (id, workspace_id, name, color, visibility, created_by, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', v);
export const insertSection = (exec: Db, v: unknown[]) => run(exec, 'INSERT INTO sections (id, notebook_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?)', v);
export const setSectionParent = (exec: Db, parentId: string | undefined, id: string | undefined) => run(exec, 'UPDATE sections SET parent_id = ? WHERE id = ?', [parentId, id]);
export async function insertPage(exec: Db, v: unknown[], fts: [string, string, string]) {
  await run(
    exec,
    `INSERT INTO pages (id, section_id, title, icon, kind, ydoc, text, position, created_by, created_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v,
  );
  await run(exec, 'INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', fts);
}
export const insertTeam = (exec: Db, v: unknown[]) =>
  run(exec, 'INSERT INTO teams (id, workspace_id, parent_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', v);
export const insertTeamMember = (exec: Db, teamId: string | undefined, userId: string) => run(exec, 'INSERT INTO team_members (team_id, user_id) VALUES (?, ?)', [teamId, userId]);
/** Returns the number of rows added (0 when a tag of that name exists). */
export const insertTagIfAbsent = (exec: Db, v: unknown[]) =>
  run(exec, 'INSERT INTO tags (id, workspace_id, name, color, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', v);
export const tagIdByName = async (exec: Db, workspaceId: string, name: string) =>
  (await first<Row>(exec, 'SELECT id FROM tags WHERE workspace_id = ? AND name = ?', [workspaceId, name]))!.id as string;
export const insertTask = (exec: Db, v: unknown[]) =>
  run(
    exec,
    `INSERT INTO tasks (id, workspace_id, title, description, status, priority, due_date, due_time, recurrence, reminder_at,
             assignee_id, created_by, page_id, completed_at, completed_by, created_at, updated_at, private_owner_only, team_id, assigned_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v,
  );
export const setTaskNotes = (exec: Db, notes: string, id: string) => run(exec, 'UPDATE tasks SET notes = ? WHERE id = ?', [notes, id]);
export const tagTask = (exec: Db, taskId: string, tagId: string) => run(exec, 'INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [taskId, tagId]);
export const insertTaskView = (exec: Db, v: unknown[]) =>
  run(exec, 'INSERT INTO task_views (id, workspace_id, owner_id, shared, name, query, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', v);
export const linkTask = (exec: Db, parent: string | null, occ: string | null, id: string | undefined) =>
  run(exec, 'UPDATE tasks SET parent_id = ?, occurrence_of = ? WHERE id = ?', [parent, occ, id]);
export const insertTemplate = (exec: Db, v: unknown[]) =>
  run(
    exec,
    `INSERT INTO templates (id, workspace_id, name, icon, visibility, content, tasks, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v,
  );
export const insertTemplateSection = (exec: Db, v: unknown[]) =>
  run(exec, 'INSERT INTO template_sections (template_id, section_id, include_subsections) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', v);
export const insertFile = (exec: Db, v: unknown[]) =>
  run(exec, `INSERT INTO files (id, workspace_id, page_id, template_id, name, ext, mime, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, v);

// ── "Export my data" (server/userExport.ts) ──

export const profile = (exec: Db, userId: string) =>
  first<Row>(exec, 'SELECT id, email, name, color, created_at, email_verified_at FROM users WHERE id = ?', [userId]);
export const memberships = (exec: Db, userId: string) =>
  all<Row>(exec, 'SELECT w.id, w.name, m.role, m.joined_at FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.name, w.id', [userId]);
export const visiblePagesWithPlace = (exec: Db, userId: string) =>
  all<Row>(
    exec,
    `SELECT pg.id, pg.title, pg.icon, pg.kind, pg.ydoc, pg.section_id, pg.created_at, pg.updated_at, s.notebook_id, n.name AS notebook, n.workspace_id
       FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
       WHERE ${PAGE_VISIBLE} ORDER BY n.workspace_id, n.position, n.id, s.position, s.id, pg.position, pg.id`,
    { userId },
  );
export const sectionsOfNotebook = (exec: Db, notebookId: string) =>
  all<Row>(exec, 'SELECT id, parent_id, name FROM sections WHERE notebook_id = ? AND deleted_at IS NULL', [notebookId]);
export const visibleTaskTitles = (exec: Db, userId: string) => all<Row>(exec, `SELECT t.id, t.title, t.status, t.due_date FROM tasks t WHERE ${TASK_VISIBLE}`, { userId });
export const uploadedBy = (exec: Db, userId: string) =>
  all<Row>(exec, 'SELECT id, name, ext, mime, size, workspace_id, page_id, created_at FROM files WHERE created_by = ? ORDER BY created_at, id', [userId]);
export const myTasks = (exec: Db, userId: string) =>
  all<Row>(
    exec,
    `SELECT t.id, t.workspace_id, t.title, t.description, t.status, t.priority, t.due_date, t.due_time, t.recurrence, t.parent_id, t.page_id,
                t.created_by = @userId AS created_by_me, t.assignee_id = @userId AS assigned_to_me, t.completed_at, t.created_at, t.updated_at
         FROM tasks t WHERE (t.created_by = @userId OR t.assignee_id = @userId) AND ${TASK_VISIBLE} ORDER BY t.created_at, t.id`,
    { userId },
  );
export const pageTitle = async (exec: Db, pageId: string) => (await first<Row>(exec, 'SELECT title FROM pages WHERE id = ?', [pageId]))?.title as string | undefined;
export const myTaskReminders = (exec: Db, taskId: string, userId: string) =>
  all<Row>(exec, 'SELECT kind, at, minutes FROM task_reminders WHERE task_id = ? AND user_id = ? ORDER BY created_at, id', [taskId, userId]);
export const myComments = (exec: Db, userId: string) =>
  all<Row>(
    exec,
    `SELECT c.id, c.body, c.created_at, c.edited_at, th.id AS thread_id, th.quote, th.page_id, th.resolved_at, pg.title AS page_title
         FROM comments c JOIN comment_threads th ON th.id = c.thread_id JOIN pages pg ON pg.id = th.page_id
         WHERE c.author_id = ? AND pg.deleted_at IS NULL ORDER BY c.created_at, c.id`,
    [userId],
  );
export const myAccessRequests = (exec: Db, userId: string) =>
  all<Row>(
    exec,
    'SELECT notebook_id, workspace_id, role, message, status, created_at, decided_at FROM access_requests WHERE requester_id = ? ORDER BY created_at, id',
    [userId],
  );
export const notebookName = (exec: Db, notebookId: string) => value<string>(exec, 'SELECT name FROM notebooks WHERE id = ?', [notebookId]);
export const notificationSettings = (exec: Db, userId: string) =>
  first<Row>(exec, 'SELECT time_zone, email_enabled, default_reminder_time, digest_enabled, digest_time, updated_at FROM notification_settings WHERE user_id = ?', [userId]);
export const quietHours = (exec: Db, userId: string) => all<Row>(exec, 'SELECT workspace_id, start_time, end_time, updated_at FROM quiet_hours WHERE user_id = ?', [userId]);
export const hasCalendarFeed = async (exec: Db, userId: string) => !!(await first(exec, 'SELECT 1 FROM calendar_feeds WHERE user_id = ?', [userId]));
export const pushSubscriptions = (exec: Db, userId: string) =>
  all<Row>(exec, 'SELECT user_agent, created_at, last_success_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at', [userId]);
export const deviceTokens = (exec: Db, userId: string) =>
  all<Row>(exec, 'SELECT platform, created_at, last_success_at FROM device_tokens WHERE user_id = ? ORDER BY created_at', [userId]);
export const hasLockedPage = async (exec: Db, userId: string) => !!(await first(exec, 'SELECT 1 FROM pages WHERE locked_by = ? LIMIT 1', [userId]));
