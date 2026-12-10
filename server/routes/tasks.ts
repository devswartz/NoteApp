// Task REST endpoints (rules live in server/data/tasks/). Owner: Tasks & Dashboard.
import { Router } from 'express';
import { requireRole, taskVisible } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope } from '../data/db.ts';
import * as tasks from '../data/tasks/repo.ts';
import { parseIds, parseTo } from '../taskPlacement.ts';
import { HttpError, h, param } from '../http.ts';
import * as locks from '../data/locks/repo.ts';

export const taskRoutes = Router();

taskRoutes.get(
  '/workspaces/:id/tasks',
  h((req) =>
    withOrgScope(param(req, 'id'), async (db) => {
      await requireRole(db, param(req, 'id'), req.user.id, 'viewer');
      return await locks.viewTasks(db, await tasks.listTasks(db, param(req, 'id'), req.user.id), req.user.id); // tasks on a locked page: "Locked task" until unlocked
    }),
  ),
);

taskRoutes.get(
  '/workspaces/:id/tasks/completed',
  h((req) =>
    withOrgScope(param(req, 'id'), async (db) => {
      await requireRole(db, param(req, 'id'), req.user.id, 'viewer');
      return await locks.viewTasks(db, await tasks.listCompleted(db, param(req, 'id'), req.user.id, (req.query.before as string) || null), req.user.id);
    }),
  ),
);

// Empty titles are allowed: inserting a task in a note (/task) creates it before its title is typed.
taskRoutes.post(
  '/workspaces/:id/tasks',
  h((req) =>
    withOrgScope(param(req, 'id'), async (db) => {
      const title = req.body.title ?? '';
      if (typeof title !== 'string' || title.length > 1000) throw new HttpError(400, 'Invalid title');
      // An older client's Undo of a delete creates the task again with the same id: it is in Trash now, so it comes back
      // from there (with its creator, reminders and history, and its line on its page) instead of failing as a duplicate.
      const id = req.body.id;
      // (A task trashed in a bulk delete is in that batch's entry: the whole batch comes back, as its Undo would.)
      const batch = typeof id === 'string' && (await tasks.isTrashed(db, id)) ? await tasks.trashBatchOf(db, id) : null;
      if (batch && (await tasks.taskTrashRoot(db, batch))?.workspaceId === param(req, 'id')) {
        await tasks.restoreTask(db, req.user.id, batch);
        return await locks.viewTask(db, (await tasks.getTask(db, id))!, req.user.id);
      }
      return await locks.viewTask(db, await tasks.createTask(db, req.user.id, param(req, 'id'), { ...req.body, title }), req.user.id);
    }),
  ),
);

taskRoutes.patch(
  '/tasks/:id',
  h((req) => withAccountScope(req.user.id, async (db) => await locks.viewTask(db, await tasks.updateTask(db, req.user.id, param(req, 'id'), req.body), req.user.id))),
);

// A task's notes (for the task panel's "From the note", and the notes editor of a task without a line): read from its
// page as it is now (the live room's copy when it's open), or from the task itself when it has no line on a page
// (migration 032). `markdown` is '' without notes; `notes` is the same as ProseMirror JSON; `placed` says where they are.
taskRoutes.get(
  '/tasks/:id/notes',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      const task = await tasks.getTask(db, id);
      if (!task || !(await taskVisible(db, id, req.user.id))) throw new HttpError(404, 'Task not found');
      if ((await locks.viewTask(db, task, req.user.id)).locked) return { markdown: '', notes: [], placed: true };
      return tasks.readTaskNotes(db, req.user.id, task);
    }),
  ),
);

// The notes of a task without a line on a page: { notes: [...ProseMirror nodes] }. 409 for a task on a page (its notes
// are edited in the page).
taskRoutes.put('/tasks/:id/notes', h((req) => withAccountScope(req.user.id, (db) => tasks.writeTaskNotes(db, req.user.id, param(req, 'id'), req.body?.notes))));

// ── Where tasks are (server/data/tasks/placement.ts; docs/design/task-model.md §3-§5) ──
// Every one takes { ids: [...] } and is all or nothing. Results carry the tasks as they are now.
// Moves can span two workspaces: on Postgres they need a two-org write (withTwoOrgScope) once the target is resolved;
// on SQLite the account scope covers them.

// Move to a page or into a task's notes: { ids, to: { pageId, boxId?, index? | afterTaskId? } | { parentTaskId, index? | afterTaskId? } }.
// Paste after a cut, drag. Their lines (notes, checklists, subtask lines) go with them; across workspaces, `changes`
// lists what had to change (an assignee who isn't a member there, the team, tags not found by name).
taskRoutes.post(
  '/tasks/move',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const r = await tasks.moveTasks(db, req.user.id, parseIds(req.body?.ids), parseTo(req.body?.to));
      return { tasks: await locks.viewTasks(db, r.tasks, req.user.id), changes: r.changes };
    }),
  ),
);
// Attach a task without a line to a page ("Place on page…"): the same as a move; its notes go into the page.
taskRoutes.post(
  '/tasks/attach',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const r = await tasks.moveTasks(db, req.user.id, parseIds(req.body?.ids), parseTo(req.body?.to));
      return { tasks: await locks.viewTasks(db, r.tasks, req.user.id), changes: r.changes };
    }),
  ),
);
// Detach from the page ("Break free from page"): { ids }. The line leaves, its notes go onto the task.
taskRoutes.post(
  '/tasks/detach',
  h((req) => withAccountScope(req.user.id, async (db) => ({ tasks: await locks.viewTasks(db, await tasks.detachTasks(db, req.user.id, parseIds(req.body?.ids)), req.user.id) }))),
);
// Duplicate (copy then paste): { ids, subtasks?: boolean (default true), to?: as for move }. Without `to`, each copy
// goes right after its original.
taskRoutes.post(
  '/tasks/duplicate',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const r = await tasks.duplicateTasks(db, req.user.id, parseIds(req.body?.ids), { subtasks: req.body?.subtasks !== false, to: req.body?.to ? parseTo(req.body.to) : undefined });
      return { tasks: await locks.viewTasks(db, r.tasks, req.user.id), ids: r.ids, changes: r.changes };
    }),
  ),
);
// The bulk bar: { ids, action: complete | reopen | set | move | detach | delete | duplicate, patch?, to?, subtasks? }.
// One request, one Undo: delete makes one Trash entry per workspace (restore it to undo).
taskRoutes.post(
  '/tasks/batch',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const r = await tasks.batchTasks(db, req.user.id, (req.body ?? {}) as Record<string, unknown>);
      return { ...r, tasks: await locks.viewTasks(db, r.tasks, req.user.id) };
    }),
  ),
);

// Deleting a task moves it to Trash (server/data/tasks/trash.ts), from wherever it's deleted, old clients included. The
// editor sends `anchor` (where the line was, and the line) when it has already taken the task's line out of the page.
// Undo / restore: POST /trash/task/:id/restore.
taskRoutes.delete(
  '/tasks/:id',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const r = await tasks.trashTask(db, req.user.id, param(req, 'id'), { clientAnchor: req.body?.anchor });
      return { ok: true, ...r };
    }),
  ),
);
