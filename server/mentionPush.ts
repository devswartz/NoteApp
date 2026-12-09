// Push for @mentions (owner: Collaboration & Access).
//
// When notify() stores a `mention` notification it also sends it as a push through the same
// channels the reminders use (server/reminders): Web Push, APNs, FCM and WNS. Email is not used.
// The rules of notify() apply first (no self-notification, dedupe of a re-added mention, rate
// limit), and callers only notify people who can see the page, so a push only follows a
// notification that was actually stored. Delivery is idempotent per notification id
// (reminders/deliver.ts, key "mention:<id>").
//
// Per user: Settings → Notifications → "Notify me about @mentions" (notification_settings.push_mentions,
// migration 036); per device: the OS.
import { deliver, type DeliveryReport } from './reminders/deliver.ts';
import { defaultChannels } from './reminders/scheduler.ts';
import { pageLockedBy } from './data/access/repo.ts';
import { withAccountScope } from './data/db.ts';
import { getSettings } from './data/reminders/repo.ts';
import type { DeliveryChannel, Notice } from './reminders/channels.ts';
import type { AppNotification } from '../shared/types.ts';

/** Channels a mention push goes out on (DeliveryChannel.name). */
export const MENTION_PUSH_CHANNELS = ['push', 'apns', 'fcm', 'wns'];
/** Longest push body (characters). */
export const MENTION_PREVIEW_MAX = 140;

let channels: DeliveryChannel[] | null = null;
/** Tests swap the channels; null goes back to the real ones (created once: APNs caches its token). */
export function setMentionPushChannels(c: DeliveryChannel[] | null) {
  channels = c;
}
const activeChannels = () => (channels ??= defaultChannels());

const pending = new Set<Promise<unknown>>();
/** Resolves when every push started so far has settled (tests). */
export async function flushMentionPushes() {
  while (pending.size) await Promise.allSettled([...pending]);
}

export const clipPreview = (s: string, max = MENTION_PREVIEW_MAX) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** The push for one stored mention notification, or null if none should go out. */
export async function mentionNotice(userId: string, n: AppNotification): Promise<Notice | null> {
  if (n.kind !== 'mention') return null;
  const pageId = typeof n.data?.pageId === 'string' ? n.data.pageId : null;
  const threadId = typeof n.data?.threadId === 'string' ? n.data.threadId : null;
  // A locked page (server/locks.ts) exists only for whoever locked it, and a push never shows its content.
  const { lockedBy, on } = await withAccountScope(userId, async (db) => ({
    lockedBy: await pageLockedBy(db, pageId),
    on: (await getSettings(db, userId)).pushMentions,
  }));
  if (!on) return null;
  if (lockedBy && lockedBy !== userId) return null;
  const base = n.link || '/';
  const path = threadId ? `${base}${base.includes('?') ? '&' : '?'}thread=${encodeURIComponent(threadId)}` : base;
  return {
    key: `mention:${n.id}`,
    userId,
    title: n.title,
    body: lockedBy ? '' : clipPreview(n.body),
    path,
    tag: pageId ? `mention-${threadId ?? pageId}` : undefined,
    channels: MENTION_PUSH_CHANNELS,
  };
}

/** Send the push for a mention notification. Never throws; failures are logged by deliver(). */
export function pushMention(userId: string, n: AppNotification): Promise<DeliveryReport | null> {
  const p = (async () => {
    const notice = await mentionNotice(userId, n);
    return notice ? deliver(notice, activeChannels()) : null;
  })().catch((e: unknown) => {
    console.warn(`Mention push failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  });
  pending.add(p);
  void p.finally(() => pending.delete(p));
  return p;
}
