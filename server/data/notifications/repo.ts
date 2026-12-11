// In-app notifications (the bell inbox). notify() and the mention helpers are dual-mode (./core.ts); the inbox
// queries are here.
import { runAsync } from '../../platform/db/dual.ts';
import { all, column, run } from '../../platform/db/raw.ts';
import { PAGE_VISIBLE, TASK_VISIBLE_NO_LOCKED } from '../access/repo.ts';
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

export const markRead = (exec: Db, id: string, userId: string, ts: string) =>
  run(exec, 'UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?', [ts, id, userId]);

export const markAllRead = (exec: Db, userId: string, ts: string) =>
  run(exec, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [ts, userId]);

/** Dismiss: delete one of the user's own notifications (no "dismissed" state; it is gone on every device). */
export const dismiss = (exec: Db, id: string, userId: string) => run(exec, 'DELETE FROM notifications WHERE id = ? AND user_id = ?', [id, userId]);

/** Clear read: delete every notification the user has already read. */
export const clearRead = (exec: Db, userId: string) => run(exec, 'DELETE FROM notifications WHERE user_id = ? AND read_at IS NOT NULL', [userId]);

/**
 * The unread rows, newest first, at most `cap`: only what the access recheck needs (the bell's count). The count
 * shown is capped ("99+"), so reading more than `cap` is never needed.
 */
export const unreadForCount = (exec: Db, userId: string, cap: number) =>
  all<Pick<NotificationRow, 'id' | 'kind' | 'workspace_id' | 'data'>>(
    exec,
    'SELECT id, kind, workspace_id, data FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?',
    [userId, cap],
  );

const named = (prefix: string, ids: string[]) => {
  const params: Record<string, string> = {};
  ids.forEach((id, i) => (params[`${prefix}${i}`] = id));
  return { list: ids.map((_, i) => `@${prefix}${i}`).join(', '), params };
};

/**
 * Of `pageIds`, those `userId` may still see in a listing (PAGE_VISIBLE: not in Trash, notebook or share access
 * still held, not locked by someone else), with who locked each one (null: not locked). One query.
 */
export async function visiblePages(exec: Db, userId: string, pageIds: string[]): Promise<Map<string, string | null>> {
  if (!pageIds.length) return new Map();
  const { list, params } = named('p', pageIds);
  const rows = await all<{ id: string; locked_by: string | null }>(
    exec,
    `SELECT pg.id, pg.locked_by FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
     WHERE pg.id IN (${list}) AND s.deleted_at IS NULL AND ${PAGE_VISIBLE}`,
    { ...params, userId },
  );
  return new Map(rows.map((r) => [r.id, r.locked_by]));
}

/** Of `taskIds`, those `userId` may still see (TASK_VISIBLE_NO_LOCKED). One query. */
export async function visibleTasks(exec: Db, userId: string, taskIds: string[]): Promise<Set<string>> {
  if (!taskIds.length) return new Set();
  const { list, params } = named('t', taskIds);
  return new Set(await column<string>(exec, `SELECT t.id FROM tasks t WHERE t.id IN (${list}) AND ${TASK_VISIBLE_NO_LOCKED}`, { ...params, userId }));
}

/** The workspaces `userId` is a member of. */
export const memberWorkspaces = async (exec: Db, userId: string) =>
  new Set(await column<string>(exec, 'SELECT workspace_id FROM workspace_members WHERE user_id = ?', [userId]));
