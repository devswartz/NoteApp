// In-app notifications as dual-mode computations (server/platform/db/dual.ts): ONE copy of notify() and the mention
// helpers, run synchronously by server/notifications.ts (for callers not ported yet: access requests, the comment
// and page-mention hooks) and asynchronously by server/data/notifications/repo.ts.
import { first, run, value, type Q } from '../../platform/db/dual.ts';
import { newId, now } from '../../db.ts';
import { publish } from '../../events.ts';
import { pageAccess } from '../access/core.ts';
import { clipPreview, pushMention } from '../../mentionPush.ts';
import type { AppNotification, NotificationKind } from '../../../shared/types.ts';

export interface NotifyInput {
  kind: NotificationKind;
  workspaceId?: string | null;
  actorId?: string | null;
  title: string;
  body?: string;
  link?: string | null;
  data?: Record<string, unknown> | null;
}

export interface NotificationRow {
  id: string;
  kind: NotificationKind;
  workspace_id: string | null;
  actor_id: string | null;
  title: string;
  body: string;
  link: string | null;
  data: string | null;
  created_at: string;
  read_at: string | null;
}

export const rowToNotification = (r: NotificationRow): AppNotification => ({
  id: r.id,
  kind: r.kind,
  workspaceId: r.workspace_id,
  actorId: r.actor_id,
  title: r.title,
  body: r.body,
  link: r.link,
  data: r.data ? (JSON.parse(r.data) as Record<string, unknown>) : null,
  createdAt: r.created_at,
  readAt: r.read_at,
});

/** The same (recipient, kind, actor, page/link) within this window is delivered once. */
export const DEDUP_WINDOW_MS = 10 * 60_000;
/** At most this many notifications per recipient per minute; the rest are dropped. */
export const MAX_PER_MINUTE = 20;

/**
 * Notify one user. Returns the notification, or null if skipped: your own action,
 * a duplicate (same kind, actor and page/link within DEDUP_WINDOW_MS, e.g. deleting
 * and re-adding an @mention), or over MAX_PER_MINUTE for this recipient.
 */
export function* notify(userId: string, n: NotifyInput): Q<AppNotification | null> {
  if (n.actorId && n.actorId === userId) return null;
  const since = (ms: number) => new Date(Date.now() - ms).toISOString();
  const dup = yield* first(
    `SELECT 1 FROM notifications WHERE user_id = ? AND kind = ? AND actor_id IS ? AND COALESCE(link, title) = ? AND created_at > ? LIMIT 1`,
    [userId, n.kind, n.actorId ?? null, n.link ?? n.title.slice(0, 300), since(DEDUP_WINDOW_MS)],
  );
  if (dup) return null;
  const recent = (yield* value<number>('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND created_at > ?', [userId, since(60_000)])) ?? 0;
  if (recent >= MAX_PER_MINUTE) return null;
  const row: NotificationRow = {
    id: newId(),
    kind: n.kind,
    workspace_id: n.workspaceId ?? null,
    actor_id: n.actorId ?? null,
    title: n.title.slice(0, 300),
    body: (n.body ?? '').slice(0, 1000),
    link: n.link ?? null,
    data: n.data ? JSON.stringify(n.data) : null,
    created_at: now(),
    read_at: null,
  };
  yield* run(
    `INSERT INTO notifications (id, user_id, workspace_id, kind, actor_id, title, body, link, data, created_at)
     VALUES (@id, @userId, @workspace_id, @kind, @actor_id, @title, @body, @link, @data, @created_at)`,
    { ...row, userId },
  );
  const notification = rowToNotification(row);
  publish({ type: 'notification', notification }, { userIds: [userId] });
  // Mentions also go out as a push (Web Push, APNs, FCM, WNS); replies and the rest stay in-app.
  if (notification.kind === 'mention') void pushMention(userId, notification);
  return notification;
}

export function* userName(id: string | null | undefined): Q<string> {
  return (id && (yield* first<{ name: string }>('SELECT name FROM users WHERE id = ?', [id]))?.name) || 'Someone';
}

export function* pageTitle(pageId: string): Q<string> {
  return (yield* first<{ title: string }>('SELECT title FROM pages WHERE id = ?', [pageId]))?.title || 'Untitled';
}

/**
 * A short preview of where `userId` is mentioned on a page: the first line of its saved text
 * (server/collab.ts extractPage writes mentions as "@Label") that mentions them by name.
 */
export function* pageMentionPreview(pageId: string, userId: string): Q<string> {
  const text = (yield* value<string | null>('SELECT text FROM pages WHERE id = ?', [pageId])) ?? '';
  const name = yield* userName(userId);
  if (!text || name === 'Someone') return '';
  const line = text.split('\n').find((l) => l.includes(`@${name}`));
  return line ? clipPreview(line) : '';
}

/** Notify people newly @mentioned on a page (called when a page is saved). Skips people who can't see the page. */
export function* notifyPageMentions(pageId: string, workspaceId: string, userIds: Iterable<string>, actorId: string | null): Q<void> {
  const title = yield* pageTitle(pageId);
  for (const uid of userIds) {
    if (!(yield* pageAccess(pageId, uid))) continue;
    yield* notify(uid, {
      kind: 'mention',
      workspaceId,
      actorId,
      title: `${yield* userName(actorId)} mentioned you in “${title}”`,
      body: yield* pageMentionPreview(pageId, uid),
      link: `/w/${workspaceId}/p/${pageId}`,
      data: { pageId },
    });
  }
}

// ───────────── Mentions in comments ─────────────
// Comment bodies store mentions as `@[Display Name](userId)`; page documents
// use `mention` nodes with an `id` attribute (src/editor/collabMentions.ts).

const MENTION_RE = /@\[([^\]\n]{1,100})\]\(([0-9a-f-]{36})\)/gi;

/** User ids mentioned in a comment body. */
export function mentionsIn(text: string): Set<string> {
  const ids = new Set<string>();
  for (const m of text.matchAll(MENTION_RE)) ids.add(m[2].toLowerCase());
  return ids;
}

/** Comment body as plain text (mentions become "@Name"), for notification previews. */
export const plainMentions = (text: string) => text.replace(MENTION_RE, '@$1');

export interface CommentNotice {
  thread: { id: string; pageId: string; workspaceId: string; createdBy: string; comments: { authorId: string }[] };
  comment: { id: string; body: string };
  actorId: string;
}

/** A new comment: notify people mentioned, and others in the thread (participants). */
export function* notifyComment({ thread, comment, actorId }: CommentNotice): Q<void> {
  const title = yield* pageTitle(thread.pageId);
  const link = `/w/${thread.workspaceId}/p/${thread.pageId}`;
  const data = { pageId: thread.pageId, threadId: thread.id, commentId: comment.id };
  const preview = plainMentions(comment.body);
  const mentioned = mentionsIn(comment.body);
  const done = new Set<string>([actorId]);
  for (const uid of mentioned) {
    if (done.has(uid) || !(yield* pageAccess(thread.pageId, uid))) continue;
    done.add(uid);
    yield* notify(uid, { kind: 'mention', workspaceId: thread.workspaceId, actorId, title: `${yield* userName(actorId)} mentioned you in a comment on “${title}”`, body: preview, link, data });
  }
  const participants = new Set([thread.createdBy, ...thread.comments.map((c) => c.authorId)]);
  for (const uid of participants) {
    if (done.has(uid) || !(yield* pageAccess(thread.pageId, uid))) continue;
    done.add(uid);
    yield* notify(uid, { kind: 'comment', workspaceId: thread.workspaceId, actorId, title: `${yield* userName(actorId)} replied on “${title}”`, body: preview, link, data });
  }
}
