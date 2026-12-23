// Task persistence and business rules (completion, recurrence, linking to notes), as dual-mode computations
// (server/platform/db/dual.ts): written once, run synchronously by server/tasks.ts for code not ported yet (collab
// saves, templates, the OneNote import, trash) and asynchronously by the task routes. Same SQL and order as before.
import { newId, now } from '../../db.ts';
import { HttpError, TASK_VISIBLE, atLeast } from '../../access.ts';
import { pageAccess, pageShare, roleIn } from '../access/core.ts';
import { publish } from '../../events.ts';
import { recurrenceError } from '../../../shared/recurrence.ts';
import { nextDueDate } from '../reminders/core.ts';
import { all, column, first, run, tx, value, type Q } from '../../platform/db/dual.ts';
import type { Priority, Recurrence, Task, TaskAudience, TaskPatch } from '../../../shared/types.ts';

export interface TaskRow {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  status: 'open' | 'done';
  priority: number;
  due_date: string | null;
  due_time: string | null;
  recurrence: string | null;
  reminder_at: string | null;
  assignee_id: string | null;
  created_by: string;
  page_id: string | null;
  parent_id: string | null;
  team_id?: string | null;
  audience?: TaskAudience;
  assigned_by?: string | null;
  checklist_done?: number | null;
  checklist_total?: number | null;
  completed_at: string | null;
  completed_by: string | null;
  created_at: string;
  updated_at: string;
  /** In Trash since (migration 031); such rows are hidden from every read (TASK_VISIBLE). */
  deleted_at?: string | null;
  /** Placement cache and unplaced notes (migration 032). */
  box_id?: string | null;
  notes?: string | null;
  copied_from?: string | null;
}

/** Tag ids of one task (task_tags, migration 014). */
export function* taskTagIds(taskId: string): Q<string[]> {
  return yield* column<string>(
    'SELECT tt.tag_id FROM task_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.task_id = ? ORDER BY g.name COLLATE NOCASE, g.id',
    [taskId],
  );
}

/** A row as the API's Task. Reads its tags unless given. */
export function* rowToTask(r: TaskRow, tagIds?: string[]): Q<Task> {
  return taskFromRow(r, tagIds ?? (yield* taskTagIds(r.id)));
}

/** A row as the API's Task, with its tags already known (no database). */
export function taskFromRow(r: TaskRow, tagIds: string[]): Task {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority as Priority,
    dueDate: r.due_date,
    dueTime: r.due_time,
    recurrence: r.recurrence ? (JSON.parse(r.recurrence) as Recurrence) : null,
    reminderAt: r.reminder_at,
    assigneeId: r.assignee_id,
    createdBy: r.created_by,
    pageId: r.page_id,
    parentId: r.parent_id ?? null,
    teamId: r.team_id ?? null,
    audience: r.audience ?? 'workspace',
    tagIds,
    assignedBy: r.assigned_by ?? null,
    checklist: r.checklist_total ? { done: r.checklist_done ?? 0, total: r.checklist_total } : null,
    boxId: r.page_id ? (r.box_id ?? null) : null,
    hasNotes: !!r.notes,
    copiedFrom: r.copied_from ?? null,
    completedAt: r.completed_at,
    completedBy: r.completed_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Whether the task is in Trash (server/taskTrash.ts). */
export function* isTrashed(id: string): Q<boolean> {
  return !!(yield* first('SELECT 1 AS x FROM tasks WHERE id = ? AND deleted_at IS NOT NULL', [id]));
}

export function* taskRow(id: string): Q<TaskRow | undefined> {
  return yield* first<TaskRow>('SELECT * FROM tasks WHERE id = ?', [id]);
}

export function* getTask(id: string): Q<Task | null> {
  const r = yield* taskRow(id);
  return r ? yield* rowToTask(r) : null;
}

function* rowsToTasks(rows: TaskRow[], tags?: Map<string, string[]>): Q<Task[]> {
  const out: Task[] = [];
  for (const r of rows) out.push(tags ? taskFromRow(r, tags.get(r.id) ?? []) : yield* rowToTask(r));
  return out;
}

export function* listTasks(workspaceId: string, userId: string): Q<Task[]> {
  // Completed tasks are capped to keep payloads reasonable; the Completed view
  // pages further back via /tasks/completed.
  const rows = yield* all<TaskRow>(
    `SELECT * FROM tasks t WHERE t.workspace_id = @workspaceId AND ${TASK_VISIBLE}
       AND (t.status = 'open' OR t.completed_at > @since)
       ORDER BY t.created_at, t.id`,
    { workspaceId, userId, since: new Date(Date.now() - 30 * 864e5).toISOString() },
  );
  const tags = yield* workspaceTaskTags(workspaceId);
  return yield* rowsToTasks(rows, tags);
}

/** task id → tag ids for every tagged task in a workspace (one query for list endpoints). */
function* workspaceTaskTags(workspaceId: string): Q<Map<string, string[]>> {
  const m = new Map<string, string[]>();
  const rows = yield* all<{ task_id: string; tag_id: string }>(
    'SELECT tt.task_id, tt.tag_id FROM task_tags tt JOIN tags g ON g.id = tt.tag_id WHERE g.workspace_id = ? ORDER BY g.name COLLATE NOCASE, g.id',
    [workspaceId],
  );
  for (const r of rows) m.set(r.task_id, [...(m.get(r.task_id) ?? []), r.tag_id]);
  return m;
}

export function* listCompleted(workspaceId: string, userId: string, before: string | null, limit = 100): Q<Task[]> {
  const rows = yield* all<TaskRow>(
    `SELECT * FROM tasks t WHERE t.workspace_id = @workspaceId AND t.status = 'done' AND ${TASK_VISIBLE}
       AND (@before IS NULL OR t.completed_at < @before)
       ORDER BY t.completed_at DESC, t.id DESC LIMIT @limit`,
    { workspaceId, userId, before, limit },
  );
  return yield* rowsToTasks(rows);
}

// ── Unified workspaces (phase 2): one task list across workspaces ──

/** listTasks over several workspaces (callers pass only workspaces the user is a member of). */
export function* listTasksIn(workspaceIds: string[], userId: string): Q<Task[]> {
  if (!workspaceIds.length) return [];
  const rows = yield* all<TaskRow>(
    `SELECT * FROM tasks t WHERE t.workspace_id IN (SELECT value FROM json_each(@ws)) AND ${TASK_VISIBLE}
       AND (t.status = 'open' OR t.completed_at > @since)
       ORDER BY t.created_at, t.id`,
    { ws: JSON.stringify(workspaceIds), userId, since: new Date(Date.now() - 30 * 864e5).toISOString() },
  );
  const tags = new Map<string, string[]>();
  for (const w of workspaceIds) for (const [k, v] of yield* workspaceTaskTags(w)) tags.set(k, v);
  return yield* rowsToTasks(rows, tags);
}

/** listCompleted over several workspaces. */
export function* listCompletedIn(workspaceIds: string[], userId: string, before: string | null, limit = 100): Q<Task[]> {
  if (!workspaceIds.length) return [];
  const rows = yield* all<TaskRow>(
    `SELECT * FROM tasks t WHERE t.workspace_id IN (SELECT value FROM json_each(@ws)) AND t.status = 'done' AND ${TASK_VISIBLE}
       AND (@before IS NULL OR t.completed_at < @before)
       ORDER BY t.completed_at DESC, t.id DESC LIMIT @limit`,
    { ws: JSON.stringify(workspaceIds), userId, before, limit },
  );
  return yield* rowsToTasks(rows);
}

export function* validate(p: TaskPatch, workspaceId: string): Q<void> {
  if (p.title !== undefined && (typeof p.title !== 'string' || p.title.length > 1000)) throw new HttpError(400, 'Invalid title');
  if (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 50_000))
    throw new HttpError(400, 'Invalid description');
  if (p.reminderAt && (typeof p.reminderAt !== 'string' || Number.isNaN(Date.parse(p.reminderAt))))
    throw new HttpError(400, 'Invalid reminder');
  if (p.assigneeId !== undefined && p.assigneeId !== null && typeof p.assigneeId !== 'string') throw new HttpError(400, 'Invalid assignee');
  if (p.pageId !== undefined && p.pageId !== null && typeof p.pageId !== 'string') throw new HttpError(400, 'Invalid page');
  if (p.priority !== undefined && ![1, 2, 3, 4].includes(p.priority)) throw new HttpError(400, 'Invalid priority');
  if (p.status !== undefined && !['open', 'done'].includes(p.status)) throw new HttpError(400, 'Invalid status');
  if (p.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(p.dueDate)) throw new HttpError(400, 'Invalid due date');
  if (p.dueTime && !/^\d{2}:\d{2}$/.test(p.dueTime)) throw new HttpError(400, 'Invalid due time');
  if (p.recurrence) {
    const err = recurrenceError(p.recurrence);
    if (err) throw new HttpError(400, err);
  }
  if (p.parentId !== undefined && p.parentId !== null && typeof p.parentId !== 'string') throw new HttpError(400, 'Invalid parent');
  if (p.teamId !== undefined && p.teamId !== null) {
    if (typeof p.teamId !== 'string' || !(yield* first('SELECT 1 AS x FROM teams WHERE id = ? AND workspace_id = ?', [p.teamId, workspaceId])))
      throw new HttpError(400, 'Invalid team');
  }
  if (p.audience !== undefined && !['workspace', 'team', 'private'].includes(p.audience as string)) throw new HttpError(400, 'Invalid audience');
  if (p.tagIds !== undefined && (!Array.isArray(p.tagIds) || p.tagIds.length > 50 || p.tagIds.some((x) => typeof x !== 'string')))
    throw new HttpError(400, 'Invalid tags');
}

/**
 * Who a task may be assigned to (#98 follow-up). Workspace members, as always, when a member
 * assigns it; on a page shared one by one, also the people that page is shared with. Someone
 * outside the workspace (assigning a task on a page shared with them) may pick anyone who can
 * open that page, and nobody else: the page's people are all they know of the workspace.
 */
export function* checkAssignee(assigneeId: string | null | undefined, workspaceId: string, pageId: string | null, actorIsMember: boolean): Q<void> {
  if (!assigneeId) return;
  const ok = actorIsMember
    ? !!(yield* roleIn(workspaceId, assigneeId)) || (!!pageId && !!(yield* pageShare(pageId, assigneeId)))
    : !!pageId && !!(yield* pageAccess(pageId, assigneeId));
  if (!ok) throw new HttpError(400, pageId ? 'Assignee can’t open this page' : 'Assignee is not a workspace member');
}

/**
 * Tasks assigned to someone who can no longer see them: outside the workspace, and without a
 * share on the task's page (a share removed, the task moved off the page). They're unassigned
 * so they don't linger as "assigned to" someone who can't open them. `where` scopes the
 * update (e.g. 'page_id = ?'). Publishes the changed tasks; returns their ids.
 */
export function* unassignOutsiders(where: string, ...args: unknown[]): Q<string[]> {
  const ids = yield* column<string>(
    `SELECT t.id FROM tasks t WHERE (${where}) AND t.assignee_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = t.workspace_id AND m.user_id = t.assignee_id)
       AND NOT (t.page_id IS NOT NULL AND EXISTS (SELECT 1 FROM page_shares ps WHERE ps.page_id = t.page_id AND ps.user_id = t.assignee_id))`,
    args,
  );
  if (!ids.length) return ids;
  const ts = now();
  for (const id of ids) yield* run('UPDATE tasks SET assignee_id = NULL, assigned_by = NULL, updated_at = ? WHERE id = ?', [ts, id]);
  for (const id of ids) publish({ type: 'task', task: (yield* getTask(id))! });
  return ids;
}

/** Throws unless `userId` may add tasks in the workspace: a member (not a viewer), or (onto a page they can edit) someone outside it. */
function* mustCreate(workspaceId: string, userId: string, input: TaskPatch): Q<boolean> {
  const role = yield* roleIn(workspaceId, userId);
  if (role === 'viewer') throw new HttpError(403, 'You do not have permission to do that');
  if (role) return true;
  // Outside the workspace (#98 follow-up): only on a page shared with them to edit (checked by the caller), never standalone.
  if (!input.pageId && !input.parentId) throw new HttpError(404, 'Workspace not found');
  if (input.teamId || input.tagIds?.length || input.audience) throw new HttpError(400, 'Teams and tags are for workspace members');
  return false;
}

/**
 * Replace a task's tags. Ids that aren't tags of this workspace are ignored (a tag may have been
 * deleted while an offline edit was queued).
 */
function* setTaskTags(taskId: string, workspaceId: string, tagIds: string[]): Q<void> {
  yield* run('DELETE FROM task_tags WHERE task_id = ?', [taskId]);
  for (const id of new Set(tagIds))
    yield* run('INSERT INTO task_tags (task_id, tag_id) SELECT ?, id FROM tags WHERE id = ? AND workspace_id = ? ON CONFLICT DO NOTHING', [taskId, id, workspaceId]);
}

const IN_PRIVATE_NOTEBOOK = `SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id
  JOIN notebooks n ON n.id = s.notebook_id WHERE n.visibility = 'private'`;

/**
 * Before tasks lose their page: those leaving a page in a private notebook stay
 * private (creator and assignee only, see TASK_VISIBLE) instead of becoming
 * workspace-visible standalone tasks. Covers subtasks and completion history,
 * which share the page. `where` selects the tasks, e.g. 'page_id = ?'.
 */
export function* keepPrivateWhenDetaching(where: string, ...args: unknown[]): Q<void> {
  yield* run(`UPDATE tasks SET private_owner_only = 1 WHERE (${where}) AND page_id IN (${IN_PRIVATE_NOTEBOOK})`, args);
}

function* privateOwnerOnly(id: string): Q<number> {
  return (yield* value<number>('SELECT private_owner_only AS v FROM tasks WHERE id = ?', [id])) ?? 0;
}

/** A valid parent for a subtask: same workspace, visible, and itself top-level (one level only). */
function* resolveParent(userId: string, workspaceId: string, parentId: string, selfId?: string): Q<Task> {
  const parent = yield* getTask(parentId);
  if (!parent || parent.workspaceId !== workspaceId || !(yield* taskVisibleTo(parentId, userId))) throw new HttpError(400, 'Invalid parent task');
  if (parent.id === selfId) throw new HttpError(400, 'A task cannot be its own subtask');
  if (parent.parentId) throw new HttpError(400, 'Subtasks cannot have subtasks');
  // A subtask goes into the parent's note, so the same rule as creating a task
  // there applies: seeing the parent (e.g. as its assignee) isn't enough.
  if (parent.pageId) {
    const a = yield* pageAccess(parent.pageId, userId);
    if (!a || !a.canEdit) throw new HttpError(400, 'You can’t add tasks to that note');
  }
  return parent;
}

function* taskVisibleTo(id: string, userId: string): Q<boolean> {
  return !!(yield* first(`SELECT 1 AS x FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE}`, { id, userId }));
}

export function* childIds(parentId: string): Q<string[]> {
  return yield* column<string>('SELECT id FROM tasks WHERE parent_id = ?', [parentId]);
}

/** Subtasks live in their parent's note (and so share its visibility). Returns the children that moved. */
export function* cascadePage(parentId: string, pageId: string | null): Q<string[]> {
  const ids = yield* column<string>('SELECT id FROM tasks WHERE parent_id = ? AND page_id IS NOT ?', [parentId, pageId]);
  if (!ids.length) return ids;
  if (pageId === null) yield* keepPrivateWhenDetaching('parent_id = ?', parentId);
  yield* run(
    `UPDATE tasks SET page_id = @pageId, updated_at = @ts,
       private_owner_only = CASE WHEN @pageId IS NULL THEN private_owner_only ELSE 0 END WHERE parent_id = @parentId`,
    { pageId, ts: now(), parentId },
  );
  return ids;
}

/**
 * The checks createTask makes before it writes anything, without writing (no `id`: a client-chosen id is not part of
 * them). Throws what createTask would. For callers that create several tasks all-or-nothing: they check every one
 * first, so a refusal late in the batch does not leave earlier tasks (and their live events) behind.
 */
export function* checkCreate(userId: string, workspaceId: string, input: TaskPatch & { title: string }): Q<void> {
  const member = yield* mustCreate(workspaceId, userId, input);
  yield* validate(input, workspaceId);
  let pageId = input.pageId || null;
  const parentId = input.parentId || null;
  if (parentId) pageId = (yield* resolveParent(userId, workspaceId, parentId)).pageId;
  else if (pageId) {
    const a = yield* pageAccess(pageId, userId);
    if (!a || a.workspaceId !== workspaceId || !a.canEdit) throw new HttpError(400, 'Invalid page');
  }
  yield* checkAssignee(input.assigneeId, workspaceId, pageId, member);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function* createTask(userId: string, workspaceId: string, input: TaskPatch & { title: string; id?: string }): Q<Task> {
  const member = yield* mustCreate(workspaceId, userId, input);
  yield* validate(input, workspaceId);
  // Clients may supply the id so a task can be embedded in a note instantly
  // (before the request round-trips). Retrying with the same id is idempotent.
  if (input.id !== undefined) {
    if (typeof input.id !== 'string' || !UUID_RE.test(input.id)) throw new HttpError(400, 'Invalid id');
    const existing = yield* getTask(input.id);
    if (existing) {
      if (existing.workspaceId !== workspaceId || existing.createdBy !== userId) throw new HttpError(409, 'Task id already used');
      return existing;
    }
  }
  let pageId = input.pageId || null; // '' means none (an empty id is not a page: it failed the foreign key, a 500)
  const parentId = input.parentId || null;
  if (parentId) {
    pageId = (yield* resolveParent(userId, workspaceId, parentId)).pageId;
  } else if (pageId) {
    const a = yield* pageAccess(pageId, userId);
    if (!a || a.workspaceId !== workspaceId || !a.canEdit) throw new HttpError(400, 'Invalid page');
  }
  yield* checkAssignee(input.assigneeId, workspaceId, pageId, member);
  // Who sees a standalone task (migration 029): whatever the client asks for. Without `audience` it is the whole
  // workspace, as before 029: old clients (today's web app, older native builds, the MCP connector) never send it and
  // must not make tasks silently private; a team on such a task stays a label, as it was. New clients send 'private'
  // (creator + assignee, decision of 2026-12-07) or 'team'. A subtask of a standalone task has its parent's audience.
  // A task on a page follows the page ('workspace' is just the default).
  let teamId = input.teamId ?? null;
  let audience: TaskAudience = 'workspace';
  if (!pageId) {
    if (parentId) {
      const parent = (yield* getTask(parentId))!;
      audience = parent.audience ?? 'workspace';
      if (audience === 'team' && !teamId) teamId = parent.teamId;
    } else audience = input.audience ?? 'workspace';
    if (audience === 'team' && !teamId) throw new HttpError(400, 'Pick a team for a task only that team can see');
  }
  const id = input.id ?? newId();
  const ts = now();
  yield* run(
    `INSERT INTO tasks (id, workspace_id, title, description, priority, due_date, due_time, recurrence, reminder_at,
       assignee_id, assigned_by, team_id, created_by, page_id, parent_id, private_owner_only, audience, created_at, updated_at)
     VALUES (@id, @workspaceId, @title, @description, @priority, @dueDate, @dueTime, @recurrence, @reminderAt,
       @assigneeId, @assignedBy, @teamId, @userId, @pageId, @parentId, @privateOnly, @audience, @ts, @ts)`,
    {
    id,
    workspaceId,
    userId,
    ts,
    title: input.title.trim(),
    description: input.description ?? '',
    priority: input.priority ?? 4,
    dueDate: input.dueDate ?? null,
    dueTime: input.dueTime ?? null,
    recurrence: input.recurrence ? JSON.stringify(input.recurrence) : null,
    reminderAt: input.reminderAt ?? null,
    assigneeId: input.assigneeId === undefined ? null : input.assigneeId,
    assignedBy: input.assigneeId ? userId : null,
    teamId,
    pageId,
    parentId,
    audience,
    // Kept for older servers (rollback): anything narrower than the workspace is private to them.
    privateOnly: audience === 'workspace' ? 0 : 1,
    },
  );
  if (input.tagIds?.length) yield* setTaskTags(id, workspaceId, input.tagIds);
  const task = (yield* getTask(id))!;
  publish({ type: 'task', task });
  return task;
}

const COLUMNS: Record<keyof TaskPatch, string> = {
  title: 'title',
  description: 'description',
  status: 'status',
  priority: 'priority',
  dueDate: 'due_date',
  dueTime: 'due_time',
  recurrence: 'recurrence',
  reminderAt: 'reminder_at',
  assigneeId: 'assignee_id',
  pageId: 'page_id',
  parentId: 'parent_id',
  teamId: 'team_id',
  audience: 'audience',
  tagIds: '', // task_tags, not a column
};

/**
 * Changing a task that lives on a note needs edit access to that note (#98 review): seeing it
 * (e.g. through a view-only page share) is not enough. The one exception: the person it's assigned
 * to may tick it off or reopen it, and nothing else, without edit access to its note.
 */
/** May `userId` move this task off its current note? Needs edit access to that note (or it has none). No assignee exception. */
export function* canMoveTask(taskId: string, userId: string): Q<boolean> {
  const task = yield* getTask(taskId);
  if (!task || !atLeast(yield* roleIn(task.workspaceId, userId), 'member')) return false;
  return !task.pageId || editsTasksOn(yield* pageAccess(task.pageId, userId));
}

/**
 * May whoever has this access to a page edit the tasks living on it? Its editors, and, while the page is in Trash
 * (read-only), the members who could restore it: its tasks stay in the task views, so they must stay workable.
 */
const editsTasksOn = (a: { canEdit: boolean; trashed?: boolean } | null) => !!a && (a.canEdit || !!a.trashed);

/**
 * Throws unless `userId` may change (or delete) the task. Returns whether they're a workspace member.
 * Tasks on a page: whoever may edit that page, members or not (#98 follow-up: an edit page share
 * covers the tasks living on that page). Standalone tasks: workspace members. Viewers never.
 */
export function* mustEditTask(task: Task, userId: string, patch?: TaskPatch): Q<boolean> {
  const role = yield* roleIn(task.workspaceId, userId);
  if (role === 'viewer') throw new HttpError(403, 'You do not have permission to do that');
  if (!task.pageId) {
    if (!role) throw new HttpError(404, 'Workspace not found');
    return true;
  }
  const a = yield* pageAccess(task.pageId, userId);
  if (editsTasksOn(a)) return !!role;
  const statusOnly = !!patch && Object.keys(patch).every((k) => k === 'status');
  if (statusOnly && task.assigneeId === userId && (role || a)) return !!role;
  if (!role && !a) throw new HttpError(404, 'Task not found');
  throw new HttpError(403, 'You have view-only access to the note this task is in');
}

export function* updateTask(userId: string, id: string, input: TaskPatch): Q<Task> {
  const patch: TaskPatch = { ...input };
  if (patch.pageId === '') patch.pageId = null; // an empty id is "none", not a page (it failed the foreign key, a 500)
  if (patch.parentId === '') patch.parentId = null;
  const task = yield* getTask(id);
  if (!task || !(yield* first(`SELECT 1 AS x FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE}`, { id, userId })))
    throw new HttpError(404, 'Task not found');
  const member = yield* mustEditTask(task, userId, patch);
  yield* validate(patch, task.workspaceId);
  if (!member && (patch.teamId !== undefined || patch.tagIds !== undefined)) throw new HttpError(400, 'Teams and tags are for workspace members');
  if (patch.pageId) {
    const a = yield* pageAccess(patch.pageId, userId);
    if (!a || a.workspaceId !== task.workspaceId || !a.canEdit) throw new HttpError(400, 'Invalid page');
  }
  if (patch.parentId) {
    const parent = yield* resolveParent(userId, task.workspaceId, patch.parentId, id);
    if ((yield* childIds(id)).length) throw new HttpError(400, 'A task with subtasks cannot become a subtask');
    patch.pageId = parent.pageId;
  } else if (patch.parentId === null && task.parentId) {
    patch.pageId ??= null; // leaving the parent's note too: it becomes a standalone task
  } else if (task.parentId && patch.pageId !== undefined && patch.pageId !== task.pageId) {
    throw new HttpError(400, 'A subtask stays in its parent’s note');
  }
  const pageAfter = patch.pageId !== undefined ? patch.pageId : task.pageId;
  // Taking a task off its page makes it a workspace task: for members only.
  if (!member && !pageAfter) throw new HttpError(403, 'Only workspace members can take a task off its page');
  if (patch.audience !== undefined) {
    // Who sees a standalone task: its creator decides (or a workspace admin).
    if (pageAfter) throw new HttpError(400, 'A task on a page is seen by whoever can open the page');
    if (task.createdBy !== userId && !atLeast(yield* roleIn(task.workspaceId, userId), 'admin')) throw new HttpError(403, 'Only the task’s creator can change who sees it');
    if (patch.audience === 'team' && !(patch.teamId !== undefined ? patch.teamId : task.teamId)) throw new HttpError(400, 'Pick a team for a task only that team can see');
  }
  if (patch.assigneeId !== undefined) yield* checkAssignee(patch.assigneeId, task.workspaceId, pageAfter ?? null, member);

  const ts = now();
  const sets: string[] = [];
  if (patch.pageId) sets.push('private_owner_only = 0');
  else if (patch.parentId && (yield* privateOwnerOnly(patch.parentId))) sets.push('private_owner_only = 1');
  else if (patch.audience !== undefined) sets.push(`private_owner_only = ${patch.audience === 'workspace' ? 0 : 1}`);
  const params: Record<string, unknown> = { id, ts };
  for (const [key, col] of Object.entries(COLUMNS) as [keyof TaskPatch, string][]) {
    if (patch[key] === undefined || key === 'tagIds') continue;
    let v: unknown = patch[key];
    if (key === 'recurrence') v = v ? JSON.stringify(v) : null;
    if (key === 'title') v = String(v).trim();
    sets.push(`${col} = @${key}`);
    params[key] = v;
  }

  // "Assigned by" is whoever changed the assignee, and clears when the task is unassigned.
  if (patch.assigneeId !== undefined && (patch.assigneeId ?? null) !== task.assigneeId) {
    sets.push('assigned_by = @assignedBy');
    params.assignedBy = patch.assigneeId ? userId : null;
  }
  const tagsChanged = patch.tagIds !== undefined;

  const completing = patch.status === 'done' && task.status === 'open';
  const reopening = patch.status === 'open' && task.status === 'done';
  const recurrence = patch.recurrence !== undefined ? patch.recurrence : task.recurrence;

  let reopenedChildren: string[] = [];
  let completedChildren: string[] = [];
  yield* tx(function* () {
    // Leaving a private note keeps the task private (entering a note clears it, above).
    if (patch.pageId === null && task.pageId) yield* keepPrivateWhenDetaching('id = ?', id);
    if (tagsChanged) yield* setTaskTags(id, task.workspaceId, patch.tagIds!);
    // Recurring: the next due date in the completing user's time zone, or null
    // when the series has ended (until / count) and the task completes for good.
    const dueDate = completing && recurrence ? yield* nextDueDate(recurrence, patch.dueDate ?? task.dueDate, id, userId) : null;
    if (completing && recurrence && dueDate) {
      // Record a completed occurrence for history, then roll the original
      // forward to its next due date and keep it open (docs/REMINDERS.md).
      // The history row keeps page_id and private_owner_only: visibility follows
      // them, so history is exactly as private as the task (reconcile skips occurrences).
      const occId = newId();
      yield* run(
        `INSERT INTO tasks (id, workspace_id, title, description, status, priority, due_date, due_time, assignee_id, assigned_by, team_id,
           created_by, page_id, private_owner_only, audience, occurrence_of, completed_at, completed_by, created_at, updated_at)
         SELECT @occId, workspace_id, title, description, 'done', priority, due_date, due_time, assignee_id, assigned_by, team_id,
           created_by, page_id, private_owner_only, audience, id, @ts, @userId, @ts, @ts FROM tasks WHERE id = @id`,
        { occId, id, ts, userId },
      );
      yield* run('INSERT INTO task_tags (task_id, tag_id) SELECT ?, tag_id FROM task_tags WHERE task_id = ?', [occId, id]);
      // Shift the reminder by the same offset relative to the due date.
      let reminderAt = task.reminderAt;
      if (reminderAt && task.dueDate) {
        const delta = Date.parse(dueDate) - Date.parse(task.dueDate);
        reminderAt = new Date(Date.parse(reminderAt) + delta).toISOString();
      }
      const filtered = sets.filter((s) => !s.startsWith('status') && !s.startsWith('due_date') && !s.startsWith('reminder_at'));
      filtered.push('due_date = @nextDue', 'reminder_at = @nextReminder');
      yield* run(`UPDATE tasks SET ${filtered.join(', ')}, updated_at = @ts WHERE id = @id`, {
        ...params,
        nextDue: dueDate,
        nextReminder: reminderAt,
      });
      // The next occurrence starts with its subtasks open again.
      reopenedChildren = yield* column<string>(`SELECT id FROM tasks WHERE parent_id = ? AND status = 'done'`, [id]);
      if (reopenedChildren.length)
        yield* run(`UPDATE tasks SET status = 'open', completed_at = NULL, completed_by = NULL, updated_at = ? WHERE parent_id = ? AND status = 'done'`, [ts, id]);
      publish({ type: 'task', task: (yield* getTask(occId))! });
      return;
    }
    if (completing) sets.push('completed_at = @ts', 'completed_by = @userId');
    if (reopening) sets.push('completed_at = NULL', 'completed_by = NULL');
    params.userId = userId;
    if (sets.length || tagsChanged) yield* run(`UPDATE tasks SET ${[...sets, 'updated_at = @ts'].join(', ')} WHERE id = @id`, params);
    // Completing a parent completes its open subtasks too, silently (Devon, 2026-12-08; docs/design/task-model.md §2).
    // A recurring subtask is left as it is: ticking it means "roll it forward", which is its own decision.
    if (completing) {
      const where = `parent_id = @id AND status = 'open' AND recurrence IS NULL AND deleted_at IS NULL AND occurrence_of IS NULL`;
      completedChildren = yield* column<string>(`SELECT id FROM tasks WHERE ${where}`, { id });
      if (completedChildren.length)
        yield* run(`UPDATE tasks SET status = 'done', completed_at = @ts, completed_by = @userId, updated_at = @ts WHERE ${where}`, { id, ts, userId });
    }
  });

  let updated = (yield* getTask(id))!;
  publish({ type: 'task', task: updated });
  if (updated.pageId !== task.pageId) {
    for (const c of yield* cascadePage(id, updated.pageId)) publish({ type: 'task', task: (yield* getTask(c))! });
    // Off a shared page: someone who had it only through that page can't be its assignee any more.
    if ((yield* unassignOutsiders('t.id = ? OR t.parent_id = ?', id, id)).includes(id)) updated = (yield* getTask(id))!;
  }
  for (const c of [...reopenedChildren, ...completedChildren]) publish({ type: 'task', task: (yield* getTask(c))! });
  return updated;
}

// Deleting a task moves it to Trash: server/taskTrash.ts (trashTask / restoreTask).

/**
 * Called when a note is saved, after syncPageTasks, with the tasks whose place in the note changed since the last
 * save (server/taskNotes.ts): a task block inside another task's notes is that task's subtask (one level: the
 * outermost task block), and one that moved out to the top is a task of its own again. Only tasks living on this
 * page are touched (whoever may edit a page may edit its tasks), and only where the usual rules allow: the parent
 * is a top-level task on this page, and a task that has subtasks of its own stays top-level. Returns the ids that
 * couldn't be decided yet (the task or its parent isn't created yet): the caller tries those again on its next save.
 */
export function* placePageTasks(pageId: string, places: { id: string; parent: string | null; depth: number }[]): Q<string[]> {
  const later: string[] = [];
  const moved: string[] = [];
  // Deepest first: a task's own subtasks move up to the new parent before the task itself becomes a subtask.
  const ordered = [...places].sort((a, b) => b.depth - a.depth);
  yield* tx(function* () {
    const ts = now();
    for (const { id, parent } of ordered) {
      const task = yield* getTask(id);
      if (!task) {
        later.push(id);
        continue;
      }
      if (yield* isTrashed(id)) continue; // in Trash: its line is a leftover (an old client); leave the row as it is
      if (task.pageId !== pageId || (yield* first('SELECT 1 AS x FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL', [id]))) continue;
      if ((task.parentId ?? null) === parent) continue;
      if (parent) {
        const p = yield* getTask(parent);
        if (!p) {
          later.push(id);
          continue;
        }
        if (p.pageId !== pageId || p.parentId || p.workspaceId !== task.workspaceId || p.id === id || (yield* childIds(id)).length) continue;
      }
      yield* run('UPDATE tasks SET parent_id = ?, updated_at = ? WHERE id = ?', [parent, ts, id]);
      moved.push(id);
    }
  });
  for (const id of moved) publish({ type: 'task', task: (yield* getTask(id))! });
  return later;
}

/**
 * Called when a note is saved: store, for each task living on it, the ticked / total count of the plain checklists in
 * its notes (server/taskNotes.ts; the chip in the Tasks views) and the box its line is in (tasks.box_id, migration 032:
 * the placement cache). Only tasks living on this page; only changes are written. A task on this page whose line isn't
 * in it (yet) keeps what it had.
 */
export function* setChecklistCounts(pageId: string, places: { id: string; checklist: { done: number; total: number }; box?: string | null }[]): Q<void> {
  const stored = new Map(
    (yield* all<{ id: string; d: number | null; t: number | null; b: string | null }>(
      'SELECT id, checklist_done AS d, checklist_total AS t, box_id AS b FROM tasks WHERE page_id = ?',
      [pageId],
    )).map((r) => [r.id, r]),
  );
  const changed: string[] = [];
  yield* tx(function* () {
    for (const { id, checklist, box } of places) {
      const row = stored.get(id);
      if (!row) continue;
      const done = checklist.total ? checklist.done : null;
      const total = checklist.total || null;
      const boxId = box === undefined ? row.b : box;
      if (row.d === done && row.t === total && row.b === boxId) continue;
      yield* run('UPDATE tasks SET checklist_done = ?, checklist_total = ?, box_id = ? WHERE id = ?', [done, total, boxId, id]);
      changed.push(id);
    }
  });
  for (const id of changed) publish({ type: 'task', task: (yield* getTask(id))! });
}

/**
 * Called whenever a note is saved. Reconciles which tasks the note embeds:
 * - tasks referenced in the doc are linked to the page (e.g. after being moved
 *   or pasted from another note),
 * - tasks that claim the page but are no longer in it become standalone tasks
 *   (the server never deletes them; deleting a task's line in the editor moves the
 *   task to Trash from the client, see src/editor/undoTasks.ts, so what's left here is a task
 *   cut and not pasted, or removed by an older client). Tasks in Trash are left alone.
 */
export function* syncPageTasks(
  pageId: string,
  workspaceId: string,
  taskIds: Set<string>,
  mayAttach: (taskId: string) => boolean = () => true,
  mayDetach: (taskId: string) => boolean = () => true,
): Q<void> {
  const changed: string[] = [];
  yield* tx(function* () {
    const current = yield* column<string>(`SELECT id FROM tasks WHERE page_id = ? AND occurrence_of IS NULL AND parent_id IS NULL AND deleted_at IS NULL`, [pageId]);
    for (const id of current) {
      // mayDetach / mayAttach are the caller's synchronous checks (collab.ts, not ported yet: sync-in-tx).
      if (!taskIds.has(id) && mayDetach(id)) {
        yield* keepPrivateWhenDetaching('id = ?', id);
        yield* run('UPDATE tasks SET page_id = NULL, updated_at = ? WHERE id = ?', [now(), id]);
        changed.push(id);
      }
    }
    for (const id of taskIds) {
      // A reference to a task on another page (or standalone) moves it here only if whoever put the
      // reference in may see that task (#98 review): otherwise pasting an id would pull in, and
      // un-privatise, a task the editor can't see. Tasks already on this page are untouched.
      if (!mayAttach(id)) continue;
      const n = yield* run(
        'UPDATE tasks SET page_id = ?, private_owner_only = 0, updated_at = ? WHERE id = ? AND workspace_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND (page_id IS NOT ? OR page_id IS NULL)',
        [pageId, now(), id, workspaceId, pageId],
      );
      if (n) changed.push(id);
    }
    // Subtasks follow their parent between notes.
    for (const id of [...changed]) changed.push(...(yield* cascadePage(id, (yield* getTask(id))?.pageId ?? null)));
  });
  // Tasks that left the page lose an assignee who had them only through its page share.
  if (changed.length) yield* unassignOutsiders(`t.id IN (${changed.map(() => '?').join(', ')})`, ...changed);
  for (const id of changed) {
    const t = yield* getTask(id);
    if (t) publish({ type: 'task', task: t });
  }
}
