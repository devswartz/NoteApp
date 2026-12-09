// In-app notifications (the bell inbox). Owner: Collaboration & Access.
//
//   import { notify } from './notifications.ts';
//   notify(userId, { kind: 'assigned', workspaceId, actorId, title: 'Sam assigned you “Pay rent”', link: `/w/${ws}/tasks/my` });
//
// Stores one row per recipient and pushes a live `notification` event to them.
// Never notifies people about their own actions. Other areas (Tasks,
// Reminders) can call notify() directly.
//
// The logic and SQL are dual-mode (server/data/notifications/core.ts): these synchronous exports are kept for callers
// not ported yet (server/routes/accessRequests.ts, and the comment and page-mention hooks below, which their
// emitters call synchronously); repositories use server/data/notifications/repo.ts.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import { onComment } from './routes/comments.ts';
import { onPageMentions } from './collab.ts';
import * as core from './data/notifications/core.ts';
import type { NotifyInput } from './data/notifications/core.ts';
import type { AppNotification } from '../shared/types.ts';

export type { NotifyInput };
export { rowToNotification, DEDUP_WINDOW_MS, MAX_PER_MINUTE, mentionsIn, plainMentions } from './data/notifications/core.ts';

/**
 * Notify one user. Returns the notification, or null if skipped: your own action,
 * a duplicate (same kind, actor and page/link within DEDUP_WINDOW_MS, e.g. deleting
 * and re-adding an @mention), or over MAX_PER_MINUTE for this recipient.
 */
export function notify(userId: string, n: NotifyInput): AppNotification | null {
  return runSync(db, core.notify(userId, n));
}

export const userName = (id: string | null | undefined): string => runSync(db, core.userName(id));

/**
 * A short preview of where `userId` is mentioned on a page: the first line of its saved text
 * (server/collab.ts extractPage writes mentions as "@Label") that mentions them by name.
 */
export function pageMentionPreview(pageId: string, userId: string): string {
  return runSync(db, core.pageMentionPreview(pageId, userId));
}

/** Notify people newly @mentioned on a page (called when a page is saved). Skips people who can't see the page. */
export function notifyPageMentions(pageId: string, workspaceId: string, userIds: Iterable<string>, actorId: string | null) {
  runSync(db, core.notifyPageMentions(pageId, workspaceId, userIds, actorId));
}

// New comments: notify people mentioned, and others in the thread (participants).
// sync caller: routes/comments.ts (13c) calls its hooks synchronously.
onComment((e) => runSync(db, core.notifyComment(e)));

// sync caller: collab.ts (5) calls the hook synchronously after a save.
onPageMentions((pageId, workspaceId, userIds, actorId) => notifyPageMentions(pageId, workspaceId, userIds, actorId));
