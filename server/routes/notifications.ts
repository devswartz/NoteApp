// In-app notifications (the bell inbox). Owner: Collaboration & Access.
import { Router } from 'express';
import { now } from '../db.ts';
import { rowToNotification } from '../notifications.ts';
import { h, param } from '../http.ts';
import { lockOpen } from '../data/access/repo.ts';
import { withAccountScope, type Db } from '../data/db.ts';
import * as repo from '../data/notifications/repo.ts';
import type { NotificationRow } from '../data/notifications/core.ts';
import type { AppNotification } from '../../shared/types.ts';

export const notificationRoutes = Router();

/** Kinds that stay readable after their workspace membership ends: they are about joining or asking to join. */
const OUTSIDE_KINDS = new Set(['invite', 'access_request']);
/** The bell counts at most this many unread rows (the badge shows "99+" well before). */
const UNREAD_CAP = 500;

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const refs = (data: string | null | undefined): { pageId: string | null; taskId: string | null } => {
  if (!data) return { pageId: null, taskId: null };
  try {
    const d = JSON.parse(data) as Record<string, unknown> | null;
    return { pageId: str(d?.pageId), taskId: str(d?.taskId) };
  } catch {
    return { pageId: null, taskId: null };
  }
};

/**
 * Access is checked again when the bell is read, not only when a notification is written: a notification is dropped
 * once its reader can no longer see what it is about (grant revoked, page or its section/notebook in Trash, page locked
 * by someone else, task hidden, removed from the workspace). Batched: one query for the pages, one for the tasks and
 * one for the memberships of a page of results. A page the reader locked keeps the row, without its comment text until
 * this sign-in unlocks (server/locks.ts).
 */
async function readable(db: Db, userId: string, rows: Pick<NotificationRow, 'kind' | 'workspace_id' | 'data'>[]) {
  const parsed = rows.map((r) => refs(r.data));
  const pageIds = [...new Set(parsed.map((p) => p.pageId).filter((x): x is string => !!x))];
  const taskIds = [...new Set(parsed.filter((p) => !p.pageId).map((p) => p.taskId).filter((x): x is string => !!x))];
  const pages = await repo.visiblePages(db, userId, pageIds);
  const tasks = await repo.visibleTasks(db, userId, taskIds);
  const needsMember = rows.some((r, i) => !parsed[i].pageId && !parsed[i].taskId && r.workspace_id && !OUTSIDE_KINDS.has(r.kind));
  const member = needsMember ? await repo.memberWorkspaces(db, userId) : new Set<string>();
  let unlocked: boolean | undefined;
  return Promise.all(
    rows.map(async (r, i): Promise<'hide' | 'show' | 'no-body'> => {
      const { pageId, taskId } = parsed[i];
      if (pageId) {
        if (!pages.has(pageId)) return 'hide';
        const by = pages.get(pageId);
        if (!by) return 'show';
        if (by !== userId) return 'hide';
        unlocked ??= await lockOpen(db, by, userId);
        return unlocked ? 'show' : 'no-body';
      }
      if (taskId) return tasks.has(taskId) ? 'show' : 'hide';
      if (r.workspace_id && !OUTSIDE_KINDS.has(r.kind) && !member.has(r.workspace_id)) return 'hide';
      return 'show';
    }),
  );
}

// Newest first. ?before=<createdAt> pages back; ?limit= (default 30, max 100). Rows the reader may no longer see are
// left out, so a page can hold fewer than `limit` items.
notificationRoutes.get(
  '/notifications',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
      const before = typeof req.query.before === 'string' ? req.query.before : '9999';
      const rows = await repo.listNotifications(db, req.user.id, before, limit);
      const unreadRows = await repo.unreadForCount(db, req.user.id, UNREAD_CAP);
      const unread = (await readable(db, req.user.id, unreadRows)).filter((v) => v !== 'hide').length;
      const views = await readable(db, req.user.id, rows);
      const items: AppNotification[] = [];
      rows.forEach((row, i) => {
        if (views[i] === 'hide') return;
        const n = rowToNotification(row);
        items.push(views[i] === 'no-body' ? { ...n, body: '' } : n);
      });
      return { items, unread };
    }),
  ),
);

notificationRoutes.post(
  '/notifications/:id/read',
  h(async (req) => {
    await withAccountScope(req.user.id, (db) => repo.markRead(db, param(req, 'id'), req.user.id, now()));
    return { ok: true };
  }),
);

notificationRoutes.post(
  '/notifications/read-all',
  h(async (req) => {
    await withAccountScope(req.user.id, (db) => repo.markAllRead(db, req.user.id, now()));
    return { ok: true };
  }),
);

// Dismiss: removes the notification from your inbox on every device (the row is deleted; there is no "dismissed" state).
notificationRoutes.post(
  '/notifications/:id/dismiss',
  h((req) => {
    db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(param(req, 'id'), req.user.id);
    return { ok: true };
  }),
);

// Clear read: dismisses every notification you have already read.
notificationRoutes.post(
  '/notifications/clear-read',
  h((req) => {
    db.prepare('DELETE FROM notifications WHERE user_id = ? AND read_at IS NOT NULL').run(req.user.id);
    return { ok: true };
  }),
);
