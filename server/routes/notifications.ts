// In-app notifications (the bell inbox). Owner: Collaboration & Access.
import { Router } from 'express';
import { now } from '../db.ts';
import { rowToNotification } from '../notifications.ts';
import { h, param } from '../http.ts';
import { lockOpen, pageLockedBy } from '../data/access/repo.ts';
import { withAccountScope, type Db } from '../data/db.ts';
import * as repo from '../data/notifications/repo.ts';
import type { AppNotification } from '../../shared/types.ts';

export const notificationRoutes = Router();

/**
 * A notification about a locked page (server/locks.ts), as `userId` may see it: gone if someone else locked the
 * page; for its owner, without the comment text until this sign-in unlocks.
 */
async function lockedView(db: Db, n: AppNotification, userId: string): Promise<AppNotification | null> {
  const pageId = typeof n.data?.pageId === 'string' ? n.data.pageId : null;
  const by = await pageLockedBy(db, pageId);
  if (!by) return n;
  if (by !== userId) return null;
  return (await lockOpen(db, by, userId)) ? n : { ...n, body: '' };
}

// Newest first. ?before=<createdAt> pages back; ?limit= (default 30, max 100).
notificationRoutes.get(
  '/notifications',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
      const before = typeof req.query.before === 'string' ? req.query.before : '9999';
      const rows = await repo.listNotifications(db, req.user.id, before, limit);
      const unreadRows = await repo.unreadNotifications(db, req.user.id);
      let unread = 0;
      for (const n of unreadRows.map(rowToNotification)) if (await lockedView(db, n, req.user.id)) unread++;
      const items: AppNotification[] = [];
      for (const n of rows.map(rowToNotification)) {
        const v = await lockedView(db, n, req.user.id);
        if (v) items.push(v);
      }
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
