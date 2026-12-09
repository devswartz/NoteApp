// The activity feed's lookups and writers as dual-mode computations (server/platform/db/dual.ts), Postgres migration
// domain 13c: ONE copy, run asynchronously by the feed (server/routes/activity.ts: the request recorder, page-save
// entries) and synchronously by server/routes/activity.ts's sync exports for code not ported yet (the AI connector,
// server/mcp/tools.ts, domain 13e).
import { now } from '../../db.ts';
import { publish } from '../../events.ts';
import { first, run, type Q } from '../../platform/db/dual.ts';
import type { ActivityItem } from '../../../shared/types.ts';

type Target = ActivityItem['targetType'];
export interface ActivityEntry {
  workspaceId: string;
  actorId: string | null;
  verb: string;
  targetType: Target;
  targetId: string;
  summary: string;
  notebookId?: string | null;
  taskId?: string | null;
  /** The page the entry is about (migration 036): defaults to the target for page entries. */
  pageId?: string | null;
  private?: boolean;
}

// ───────────── Lookups ─────────────

export interface NotebookInfo {
  id: string;
  name: string;
  workspaceId: string;
  visibility: string;
}
export interface SectionInfo {
  id: string;
  name: string;
  notebookId: string;
}
export interface PageInfo {
  id: string;
  title: string;
  sectionId: string;
  notebookId: string;
}
export interface TaskInfo {
  id: string;
  title: string;
  workspaceId: string;
  status: string;
  assigneeId: string | null;
  pageId: string | null;
}

export function* nbInfo(id: unknown): Q<NotebookInfo | null> {
  return typeof id === 'string' ? ((yield* first<NotebookInfo>('SELECT id, name, workspace_id AS workspaceId, visibility FROM notebooks WHERE id = ?', [id])) ?? null) : null;
}
export function* secInfo(id: unknown): Q<SectionInfo | null> {
  return typeof id === 'string' ? ((yield* first<SectionInfo>('SELECT id, name, notebook_id AS notebookId FROM sections WHERE id = ?', [id])) ?? null) : null;
}
export function* pageInfo(id: unknown): Q<PageInfo | null> {
  return typeof id === 'string'
    ? ((yield* first<PageInfo>('SELECT p.id, p.title, p.section_id AS sectionId, s.notebook_id AS notebookId FROM pages p JOIN sections s ON s.id = p.section_id WHERE p.id = ?', [id])) ??
        null)
    : null;
}
export function* taskInfo(id: unknown): Q<TaskInfo | null> {
  return typeof id === 'string'
    ? ((yield* first<TaskInfo>('SELECT id, title, workspace_id AS workspaceId, status, assignee_id AS assigneeId, page_id AS pageId FROM tasks WHERE id = ?', [id])) ?? null)
    : null;
}
export function* userName(id: unknown): Q<string> {
  return (typeof id === 'string' && (yield* first<{ name: string }>('SELECT name FROM users WHERE id = ?', [id]))?.name) || 'someone';
}
export function* wsName(id: string): Q<string> {
  return (yield* first<{ name: string }>('SELECT name FROM workspaces WHERE id = ?', [id]))?.name ?? '';
}
/** A user by exact email (the members rule: someone added straight away). */
export function* userByEmail(email: string): Q<{ id: string; name: string } | undefined> {
  return yield* first<{ id: string; name: string }>('SELECT id, name FROM users WHERE email = ?', [email]);
}
/** Whether completing recurring task `id` since `at` inserted a done occurrence. */
export function* rolledSince(id: string, at: string): Q<boolean> {
  return !!(yield* first("SELECT 1 FROM tasks WHERE occurrence_of = ? AND status = 'done' AND completed_at >= ?", [id, at]));
}

export type NbCtx = { workspaceId: string; notebookId: string; private: boolean };
/** Context for a page/section/notebook: workspace, notebook and whether it's private. */
export function* nbCtx(notebookId: string | null | undefined): Q<NbCtx | null> {
  const nb = yield* nbInfo(notebookId);
  return nb ? { workspaceId: nb.workspaceId, notebookId: nb.id, private: nb.visibility === 'private' } : null;
}
export function* taskCtx(t: TaskInfo): Q<{ workspaceId: string; taskId: string; pageId: string | null; private: boolean }> {
  const p = t.pageId ? yield* pageInfo(t.pageId) : null;
  const nb = p ? yield* nbInfo(p.notebookId) : null;
  return { workspaceId: t.workspaceId, taskId: t.id, pageId: p?.id ?? null, private: nb?.visibility === 'private' };
}

/** Where an entry about a page or a task belongs, for callers outside the request recorder (the AI connector, server/mcp/). */
export function* pageActivityCtx(pageId: string): Q<NbCtx | null> {
  const p = yield* pageInfo(pageId);
  return p ? yield* nbCtx(p.notebookId) : null;
}
export function* taskActivityCtx(taskId: string): Q<{ workspaceId: string; taskId: string; pageId: string | null; private: boolean } | null> {
  const t = yield* taskInfo(taskId);
  return t ? yield* taskCtx(t) : null;
}

// ───────────── Writing ─────────────

const pendingEvents = new Map<string, NodeJS.Timeout>();
/** Tell the workspace's clients to refetch the feed (coalesced: at most one event per 300 ms). */
export function announce(workspaceId: string) {
  if (pendingEvents.has(workspaceId)) return;
  pendingEvents.set(
    workspaceId,
    setTimeout(() => {
      pendingEvents.delete(workspaceId);
      publish({ type: 'activity', workspaceId });
    }, 300),
  );
}

export function* recordActivity(e: ActivityEntry): Q<void> {
  yield* run(
    `INSERT INTO activity (workspace_id, actor_id, verb, target_type, target_id, summary, notebook_id, task_id, page_id, private, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      e.workspaceId,
      e.actorId,
      e.verb,
      e.targetType,
      e.targetId,
      e.summary,
      e.notebookId ?? null,
      e.taskId ?? null,
      e.pageId ?? (e.targetType === 'page' ? e.targetId : null),
      e.private ? 1 : 0,
      now(),
    ],
  );
  announce(e.workspaceId);
}

export const q = (s: string | null | undefined) => `“${(s || 'Untitled').slice(0, 80)}”`;

// Page content edits (collab saves), coalesced: one "edited" entry per person and page per 15 minutes.
const EDIT_WINDOW_MS = 15 * 60_000;

/** The page and where its entries go, or null when it (or its notebook) is gone. */
export function* pageEditCtx(pageId: string): Q<{ p: PageInfo; c: NbCtx } | null> {
  const p = yield* pageInfo(pageId);
  const c = p && (yield* nbCtx(p.notebookId));
  return p && c ? { p, c } : null;
}

/**
 * Record that `actorId` edited the page. Their last "edited" entry for it, if under 15 minutes old, is extended
 * (whatever came in between, so two people editing at once don't write a row per save): in place when it is still
 * the newest entry in the workspace, else replaced by a new one so the feed stays in time order. Returns true when
 * this started a new editing session (a new entry), false when it extended one.
 */
export function* recordPageEdit(p: PageInfo, c: NbCtx, actorId: string): Q<boolean> {
  const last = yield* first<{ id: number; created_at: string }>(
    "SELECT id, created_at FROM activity WHERE target_type = 'page' AND target_id = ? AND actor_id = ? AND verb = 'edited' ORDER BY id DESC LIMIT 1",
    [p.id, actorId],
  );
  const fresh = !!last && Date.now() - Date.parse(last.created_at) < EDIT_WINDOW_MS;
  if (last && fresh) {
    const newest = (yield* first<{ id: number }>('SELECT MAX(id) AS id FROM activity WHERE workspace_id = ?', [c.workspaceId]))!;
    if (Number(last.id) === Number(newest.id)) {
      yield* run('UPDATE activity SET created_at = ?, summary = ?, page_id = ? WHERE id = ?', [now(), `edited ${q(p.title)}`, p.id, last.id]);
      announce(c.workspaceId);
      return false;
    }
    yield* run('DELETE FROM activity WHERE id = ?', [last.id]);
  }
  yield* recordActivity({ ...c, actorId, verb: 'edited', targetType: 'page', targetId: p.id, pageId: p.id, summary: `edited ${q(p.title)}` });
  return !fresh;
}
