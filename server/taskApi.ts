// The public task API, version 1: a small, stable, documented subset for integrations (the church-platform
// task link). docs/design/task-webhooks-api.md. Mounted at /api/v1 after requireAuth, so it takes the same
// credentials as the app (our access tokens, core access tokens, the web session).
//
//   GET    /api/v1/tasks?workspace_id=…&status=open|done|all&updated_since=ISO&limit=1..200&cursor=…
//   GET    /api/v1/tasks/:id
//   POST   /api/v1/tasks                {workspace_id, title, description?, due_date?, due_time?, priority?, assignee_id?}
//   PATCH  /api/v1/tasks/:id            any of title, description, status, due_date, due_time, priority, assignee_id
//   DELETE /api/v1/tasks/:id            to the Trash (restorable for 60 days in the app)
//
// Field names are snake_case and never change within v1; new optional fields may be added. Tasks on locked pages
// are never listed or returned. Errors: { error: <message>, code?: <machine code> } with the HTTP status.
import { Router } from 'express';
import { HttpError, h, param } from './http.ts';
import { withAccountScope, withOrgScope, type Db } from './data/db.ts';
import { requireRole, taskVisibleNoLocked } from './data/access/repo.ts';
import * as tasks from './data/tasks/repo.ts';
import * as repo from './data/taskApi/repo.ts';
import { requireEntitlement } from './identity/entitlements.ts';
import type { Priority, Task, TaskPatch } from '../shared/types.ts';

export const API_VERSION = '1';

const PRIORITY_NAMES = { 1: 'urgent', 2: 'high', 3: 'medium', 4: 'none' } as const;
type PriorityName = (typeof PRIORITY_NAMES)[keyof typeof PRIORITY_NAMES];

export interface ApiTask {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  status: 'open' | 'done';
  priority: PriorityName;
  due_date: string | null;
  due_time: string | null;
  assignee_id: string | null;
  page_id: string | null;
  parent_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  completed_by: string | null;
}

export function toApiTask(t: Task): ApiTask {
  return {
    id: t.id,
    workspace_id: t.workspaceId,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: PRIORITY_NAMES[t.priority] ?? 'none',
    due_date: t.dueDate,
    due_time: t.dueTime,
    assignee_id: t.assigneeId,
    page_id: t.pageId,
    parent_id: t.parentId,
    created_by: t.createdBy,
    created_at: t.createdAt,
    updated_at: t.updatedAt,
    completed_at: t.completedAt,
    completed_by: t.completedBy,
  };
}

/** v1 body → the app's TaskPatch. Unknown fields are ignored; wrong types are 400s. */
export function fromApiPatch(b: Record<string, unknown>): TaskPatch {
  const p: TaskPatch = {};
  const strOrNull = (k: string) => {
    const v = b[k];
    if (v !== null && typeof v !== 'string') throw new HttpError(400, `${k} must be a string or null`, 'invalid_field');
    return v as string | null;
  };
  if ('title' in b) {
    if (typeof b.title !== 'string' || b.title.length > 1000) throw new HttpError(400, 'title must be a string (at most 1000 characters)', 'invalid_field');
    p.title = b.title;
  }
  if ('description' in b) {
    if (typeof b.description !== 'string') throw new HttpError(400, 'description must be a string', 'invalid_field');
    p.description = b.description;
  }
  if ('status' in b) {
    if (b.status !== 'open' && b.status !== 'done') throw new HttpError(400, 'status must be "open" or "done"', 'invalid_field');
    p.status = b.status;
  }
  if ('priority' in b) {
    const n = Object.entries(PRIORITY_NAMES).find(([, v]) => v === b.priority)?.[0];
    if (!n) throw new HttpError(400, 'priority must be one of urgent, high, medium, none', 'invalid_field');
    p.priority = Number(n) as Priority;
  }
  if ('due_date' in b) p.dueDate = strOrNull('due_date');
  if ('due_time' in b) p.dueTime = strOrNull('due_time');
  if ('assignee_id' in b) p.assigneeId = strOrNull('assignee_id');
  return p;
}

const cursorOf = (t: Task) => Buffer.from(`${t.updatedAt}|${t.id}`).toString('base64url');
function parseCursor(raw: unknown): { ts: string; id: string } | null {
  if (typeof raw !== 'string' || !raw) return null;
  const s = Buffer.from(raw, 'base64url').toString('utf8');
  const i = s.indexOf('|');
  if (i < 1) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
  return { ts: s.slice(0, i), id: s.slice(i + 1) };
}

export const taskApiRoutes = Router();

taskApiRoutes.use(requireEntitlement('api.v1')); // default allow (server/identity/entitlements.ts)
taskApiRoutes.use((_req, res, next) => {
  res.setHeader('Notivelo-Api-Version', API_VERSION);
  next();
});

taskApiRoutes.get(
  '/tasks',
  h(async (req) => {
    const ws = req.query.workspace_id;
    if (typeof ws !== 'string' || !ws) throw new HttpError(400, 'workspace_id is required', 'invalid_field');
    const status = req.query.status ?? 'open';
    if (status !== 'open' && status !== 'done' && status !== 'all') throw new HttpError(400, 'status must be open, done or all', 'invalid_field');
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const since = typeof req.query.updated_since === 'string' ? req.query.updated_since : null;
    if (since && Number.isNaN(Date.parse(since))) throw new HttpError(400, 'updated_since must be an ISO 8601 timestamp', 'invalid_field');
    const cursor = parseCursor(req.query.cursor);
    return withOrgScope(ws, async (db) => {
      await requireRole(db, ws, req.user.id, 'viewer');
      const rows = await repo.visibleTaskPage(db, {
        ws,
        userId: req.user.id,
        status,
        since: since ? new Date(since).toISOString() : null,
        cts: cursor?.ts ?? null,
        cid: cursor?.id ?? null,
        lim: limit + 1,
      });
      const list: Task[] = [];
      for (const r of rows.slice(0, limit)) list.push(await tasks.rowToTask(db, r));
      return { data: list.map(toApiTask), next_cursor: rows.length > limit ? cursorOf(list[list.length - 1]) : null };
    });
  }),
);

async function visibleTask(db: Db, id: string, userId: string): Promise<Task> {
  const t = await tasks.getTask(db, id);
  if (!t || !(await taskVisibleNoLocked(db, id, userId))) throw new HttpError(404, 'Task not found', 'not_found');
  return t;
}

taskApiRoutes.get(
  '/tasks/:id',
  h((req) => withAccountScope(req.user.id, async (db) => ({ data: toApiTask(await visibleTask(db, param(req, 'id'), req.user.id)) }))),
);

taskApiRoutes.post(
  '/tasks',
  h(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ws = b.workspace_id;
    if (typeof ws !== 'string') throw new HttpError(400, 'workspace_id is required', 'invalid_field');
    const patch = fromApiPatch(b);
    const title = patch.title;
    if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'title is required', 'invalid_field');
    const { status, ...rest } = patch;
    const t = await withOrgScope(ws, async (db) => {
      const created = await tasks.createTask(db, req.user.id, ws, { ...rest, title });
      return status === 'done' ? tasks.updateTask(db, req.user.id, created.id, { status }) : created;
    });
    res.status(201);
    return { data: toApiTask(t) };
  }),
);

taskApiRoutes.patch(
  '/tasks/:id',
  h((req) => {
    const id = param(req, 'id');
    const patch = fromApiPatch((req.body ?? {}) as Record<string, unknown>);
    return withAccountScope(req.user.id, async (db) => {
      await visibleTask(db, id, req.user.id);
      return { data: toApiTask(await tasks.updateTask(db, req.user.id, id, patch)) };
    });
  }),
);

taskApiRoutes.delete(
  '/tasks/:id',
  h((req) => {
    const id = param(req, 'id');
    return withAccountScope(req.user.id, async (db) => {
      await visibleTask(db, id, req.user.id);
      await tasks.trashTask(db, req.user.id, id);
      return { deleted: true, id };
    });
  }),
);
