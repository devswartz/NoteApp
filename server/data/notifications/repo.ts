// In-app notifications (the bell inbox). notify() and the mention helpers are dual-mode (./core.ts); the inbox
// queries are here.
import { runAsync } from '../../platform/db/dual.ts';
import { all, run } from '../../platform/db/raw.ts';
import * as core from './core.ts';
import type { NotificationRow, NotifyInput, CommentNotice } from './core.ts';
import type { Db } from '../db.ts';

export const notify = (exec: Db, userId: string, n: NotifyInput) => runAsync(exec, core.notify(userId, n));
export const userName = (exec: Db, id: string | null | undefined) => runAsync(exec, core.userName(id));
export const pageMentionPreview = (exec: Db, pageId: string, userId: string) => runAsync(exec, core.pageMentionPreview(pageId, userId));
export const notifyPageMentions = (exec: Db, pageId: string, workspaceId: string, userIds: Iterable<string>, actorId: string | null) =>
  runAsync(exec, core.notifyPageMentions(pageId, workspaceId, userIds, actorId));
export const notifyComment = (exec: Db, e: CommentNotice) => runAsync(exec, core.notifyComment(e));

/** Newest first, before `before` (a created_at), at most `limit`. */
export const listNotifications = (exec: Db, userId: string, before: string, limit: number) =>
  all<NotificationRow>(exec, 'SELECT * FROM notifications WHERE user_id = ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT ?', [
    userId,
    before,
    limit,
  ]);

export const unreadNotifications = (exec: Db, userId: string) =>
  all<NotificationRow>(exec, 'SELECT * FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC, id DESC', [userId]);

export const markRead = (exec: Db, id: string, userId: string, ts: string) =>
  run(exec, 'UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?', [ts, id, userId]);

export const markAllRead = (exec: Db, userId: string, ts: string) =>
  run(exec, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [ts, userId]);
