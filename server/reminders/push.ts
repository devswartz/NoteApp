// Web push delivery (VAPID, the web-push library) and per-device subscriptions.
// Skipped when VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY aren't set.
import webpush from 'web-push';
// SQL: server/data/reminders/repo.ts. Lookups by endpoint alone (delivery) run in a system scope.
import { newId, now } from '../db.ts';
import { HttpError } from '../access.ts';
import { withAccountScope, withSystemScope } from '../data/db.ts';
import * as repo from '../data/reminders/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { TargetGoneError, type DeliveryChannel, type Notice } from './channels.ts';
import type { PushSubscriptionInput } from '../../shared/types.ts';

export function vapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY ? process.env.VAPID_PUBLIC_KEY : null;
}

let configured = '';
function configure() {
  const key = `${process.env.VAPID_PUBLIC_KEY}|${process.env.VAPID_SUBJECT}`;
  if (configured === key) return;
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
    process.env.VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!,
  );
  configured = key;
}

// Only real push services: the server POSTs to the endpoint, so an arbitrary
// URL would let a user make it call internal hosts.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

export async function saveSubscription(userId: string, sub: PushSubscriptionInput, userAgent?: string) {
  if (
    !sub ||
    typeof sub.endpoint !== 'string' ||
    !isPushEndpoint(sub.endpoint) ||
    sub.endpoint.length > 2000 ||
    typeof sub.keys?.p256dh !== 'string' ||
    typeof sub.keys?.auth !== 'string' ||
    sub.keys.p256dh.length > 200 ||
    sub.keys.auth.length > 200
  )
    throw new HttpError(400, 'Invalid push subscription');
  // An endpoint belongs to one browser. If another user signs in there, the
  // old owner's row is removed so their reminders stop going to this browser.
  // The endpoint may be another user's row until now: a system scope; check and writes in one transaction.
  await withSystemScope('push delivery', (sys) =>
    inTx(sys, async (exec) => {
      const prev = await repo.pushOwner(exec, sub.endpoint);
      if (prev && prev.user_id !== userId) {
        await repo.deletePushEndpoint(exec, sub.endpoint);
        console.info('Push subscription re-registered by a different user; removed it from the previous user');
      }
      await repo.upsertPushSubscription(exec, {
        id: newId(),
        userId,
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        ua: userAgent?.slice(0, 300) ?? null,
        ts: now(),
      });
    }),
  );
}

export async function deleteSubscription(userId: string, endpoint: string): Promise<void> {
  await withAccountScope(userId, (exec) => repo.deleteUserPushEndpoint(exec, userId, endpoint));
}

export function countSubscriptions(userId: string): Promise<number> {
  return withAccountScope(userId, (exec) => repo.countPushSubscriptions(exec, userId));
}

/** The JSON the service worker (public/sw-push.js) receives. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
  taskId?: string;
  /** POST /api/reminders/snooze { token, option } — see public/sw-push.js. */
  snoozeToken?: string;
}

export function webPushChannel(send: typeof webpush.sendNotification = webpush.sendNotification): DeliveryChannel {
  return {
    name: 'push',
    available: () => vapidPublicKey() !== null,
    targets: (userId) => withAccountScope(userId, (exec) => repo.pushEndpoints(exec, userId)),
    async send(endpoint, n: Notice) {
      const row = await withSystemScope('push delivery', (exec) => repo.pushSubscription(exec, endpoint));
      if (!row) throw new TargetGoneError('Subscription removed');
      configure();
      const payload: PushPayload = { title: n.title, body: n.body, url: n.path, tag: n.tag, taskId: n.taskId, snoozeToken: n.snoozeToken };
      try {
        await send({ endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify(payload), { TTL: 12 * 3600, urgency: 'high' });
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) throw new TargetGoneError(`Push endpoint gone (${status})`);
        throw e;
      }
      await withSystemScope('push delivery', (exec) => repo.markPushSuccess(exec, endpoint, now()));
    },
    forget: (endpoint) => withSystemScope('push delivery', (exec) => repo.deletePushEndpoint(exec, endpoint)),
  };
}
