// Outbound webhooks: per-workspace subscriptions to task events, HMAC-signed, retried with backoff, with a
// delivery log. docs/design/task-webhooks-api.md.
//
// A subscription sees what the person who created it sees (like an API token of theirs): a task event is sent only
// if that person can see the task, and never for tasks on locked pages. Deletions send only the id.
//
// Delivery: POST <url>, JSON body (see TaskWebhookEvent), headers
//   Notivelo-Event: task.created | task.updated | task.completed | task.deleted
//   Notivelo-Delivery: <delivery id>      (stable across retries)
//   Notivelo-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>
// 2xx = delivered. Anything else (or no answer in 10 s) is retried after 1 min, 5 min, 30 min, 2 h, 6 h, 12 h;
// then the delivery is marked failed. Delivery URLs must be https (http only to loopback outside production)
// and must not resolve to private addresses (checked at connect time, like client metadata fetches).
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { newId, now } from './db.ts';
import { withOrgScope, withSystemScope } from './data/db.ts';
import * as repo from './data/webhooks/repo.ts';
import { getTask } from './data/tasks/repo.ts';
import { taskVisibleNoLocked } from './data/access/repo.ts';
import { IS_PROD } from './config.ts';
import { log } from './log.ts';
import { onPublish } from './events.ts';
import { isBlockedAddress } from './oauth/clients.ts';
import { openSecret, sealSecret } from './auth.ts';
import type { ServerEvent, Task } from '../shared/types.ts';
import { toApiTask, type ApiTask } from './taskApi.ts';

export const WEBHOOK_EVENTS = ['task.created', 'task.updated', 'task.completed', 'task.deleted'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface TaskWebhookEvent {
  /** Unique per event (the same across subscriptions). */
  id: string;
  type: WebhookEvent;
  api_version: '2026-12-01';
  created_at: string;
  workspace_id: string;
  data: { task: ApiTask } | { task: { id: string } };
}

const SEAL = 'webhook-secret';
export const RETRY_DELAYS_S = [60, 300, 1800, 7200, 21600, 43200];
const TIMEOUT_MS = 10_000;
const MAX_BODY_LOG = 500;

// ── Subscriptions ──

export interface WebhookSubscription {
  id: string;
  workspaceId: string;
  url: string;
  events: WebhookEvent[];
  description: string | null;
  active: boolean;
  createdBy: string | null;
  createdAt: string;
  disabledReason: string | null;
}

type SubRow = repo.SubRow;

const toSub = (r: SubRow): WebhookSubscription => ({
  id: r.id,
  workspaceId: r.workspace_id,
  url: r.url,
  events: JSON.parse(r.events),
  description: r.description,
  active: !!r.active,
  createdBy: r.created_by,
  createdAt: r.created_at,
  disabledReason: r.disabled_reason,
});

/** Outside production, http to loopback (and WEBHOOK_ALLOW_PRIVATE=1 private targets) is allowed for tests and local dev. */
const allowPrivate = () => !IS_PROD && process.env.WEBHOOK_ALLOW_PRIVATE === '1';

export function validWebhookUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password || u.hash) return null;
  if (u.protocol === 'https:') return u.toString();
  if (u.protocol === 'http:' && !IS_PROD && (['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) || allowPrivate())) return u.toString();
  return null;
}

export function parseEvents(raw: unknown): WebhookEvent[] | null {
  if (raw === undefined) return [...WEBHOOK_EVENTS];
  if (!Array.isArray(raw) || !raw.length) return null;
  const set = new Set<WebhookEvent>();
  for (const e of raw) {
    if (!(WEBHOOK_EVENTS as readonly string[]).includes(e)) return null;
    set.add(e as WebhookEvent);
  }
  return WEBHOOK_EVENTS.filter((e) => set.has(e));
}

/** Create a subscription; the signing secret is returned once (it is stored sealed). */
/** Subscriptions are reached through their workspace (an org scope); routes check the workspace first. */
export async function createSubscription(p: { workspaceId: string; url: string; events: WebhookEvent[]; description: string | null; userId: string }): Promise<WebhookSubscription & { secret: string }> {
  const id = newId();
  const secret = `whsec_${crypto.randomBytes(32).toString('base64url')}`;
  const row = await withOrgScope(p.workspaceId, async (db) => {
    await repo.insertSubscription(db, { id, workspaceId: p.workspaceId, url: p.url, secretEnc: sealSecret(SEAL, secret), events: JSON.stringify(p.events), description: p.description, createdBy: p.userId, createdAt: now() });
    return repo.subscription(db, id);
  });
  return { ...toSub(row!), secret };
}

/** A subscription by id, before its workspace is known (routes then check that workspace). */
export async function getSubscription(id: string): Promise<WebhookSubscription | null> {
  const r = await withSystemScope('webhook lookup', (db) => repo.subscription(db, id));
  return r ? toSub(r) : null;
}

export async function listSubscriptions(workspaceId: string): Promise<WebhookSubscription[]> {
  return (await withOrgScope(workspaceId, (db) => repo.subscriptionsOf(db, workspaceId))).map(toSub);
}

export async function updateSubscription(id: string, p: { url?: string; events?: WebhookEvent[]; description?: string | null; active?: boolean }): Promise<WebhookSubscription | null> {
  const cur = await getSubscription(id);
  if (!cur) return null;
  const row = await withOrgScope(cur.workspaceId, async (db) => {
    await repo.updateSubscription(db, id, {
      url: p.url ?? cur.url,
      events: JSON.stringify(p.events ?? cur.events),
      description: p.description === undefined ? cur.description : p.description,
      active: p.active ?? cur.active,
      reenable: p.active === true,
    });
    return repo.subscription(db, id);
  });
  return row ? toSub(row) : null;
}

export async function rotateSecret(id: string, workspaceId: string): Promise<string> {
  const secret = `whsec_${crypto.randomBytes(32).toString('base64url')}`;
  await withOrgScope(workspaceId, (db) => repo.setSecret(db, id, sealSecret(SEAL, secret)));
  return secret;
}

export async function deleteSubscription(id: string, workspaceId: string): Promise<void> {
  await withOrgScope(workspaceId, (db) => repo.deleteSubscription(db, id));
}

export interface DeliveryLogEntry {
  id: string;
  eventId: string;
  eventType: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  nextAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export async function listDeliveries(subscriptionId: string, workspaceId: string, limit = 50): Promise<DeliveryLogEntry[]> {
  return (await withOrgScope(workspaceId, (db) => repo.deliveriesOf(db, subscriptionId, Math.min(200, Math.max(1, limit))))).map((r) => ({
    id: r.id,
    eventId: r.event_id,
    eventType: r.event_type,
    status: r.status,
    attempts: r.attempts,
    nextAttemptAt: r.next_attempt_at,
    lastStatus: r.last_status,
    lastError: r.last_error,
    createdAt: r.created_at,
    deliveredAt: r.delivered_at,
  }));
}

/** Put a delivery back in the queue now (the "redeliver" button). */
export async function redeliver(deliveryId: string, sub: Pick<WebhookSubscription, 'id' | 'workspaceId'>): Promise<boolean> {
  const ok = await withOrgScope(sub.workspaceId, (db) => repo.requeueDelivery(db, deliveryId, sub.id, now()));
  if (ok) kick();
  return ok;
}

// ── Events → deliveries ──

/** What kind of change a published task is: its timestamps say. */
export function classify(task: Task): WebhookEvent {
  if (task.status === 'done' && task.completedAt && task.completedAt === task.updatedAt) return 'task.completed';
  if (task.createdAt === task.updatedAt && task.status === 'open') return 'task.created';
  return 'task.updated';
}

/** Recently sent (subscription, task, updatedAt): a task published twice for one change is sent once. */
const recent = new Map<string, number>();

/** `task` null: look the task up (after the change committed); falls back to `fallback` when it is gone. */
export async function enqueueTaskEvent(type: WebhookEvent, workspaceId: string, taskId: string, task: Task | null, fallback: Task | null = null): Promise<void> {
  let queued = 0;
  await withOrgScope(workspaceId, async (db) => {
    const subs = (await repo.activeSubscriptionsOf(db, workspaceId)).map(toSub);
    if (!subs.length) return;
    if (type !== 'task.deleted' && !task) task = (await getTask(db, taskId)) ?? fallback;
    const eventId = `evt_${crypto.randomBytes(12).toString('base64url')}`;
    const ts = now();
    for (const s of subs) {
      if (!s.events.includes(type)) continue;
      let data: TaskWebhookEvent['data'];
      if (type === 'task.deleted') data = { task: { id: taskId } };
      else {
        if (!task || !s.createdBy || !(await taskVisibleNoLocked(db, taskId, s.createdBy))) continue;
        const key = `${s.id}:${taskId}:${task.updatedAt}:${type}`;
        if (recent.has(key)) continue;
        recent.set(key, Date.now());
        data = { task: toApiTask(task) };
      }
      const body: TaskWebhookEvent = { id: eventId, type, api_version: '2026-12-01', created_at: ts, workspace_id: workspaceId, data };
      await repo.insertDelivery(db, { id: newId(), subscriptionId: s.id, eventId, eventType: type, payload: JSON.stringify(body), ts });
      queued++;
    }
  });
  if (recent.size > 5000) for (const [k, t] of recent) if (Date.now() - t > 60_000) recent.delete(k);
  if (queued) kick();
}

/** Events still being turned into deliveries (tests wait for them: webhooksSettled). */
const pending = new Set<Promise<void>>();

/**
 * publish() may run inside a transaction (synchronous or a repository one): queue the work for after the current
 * macrotask, when that transaction has ended, and never issue a query from inside it.
 */
function onEvent(ev: ServerEvent) {
  let work: (() => Promise<void>) | null = null;
  if (ev.type === 'task') {
    const t = ev.task;
    work = () => enqueueTaskEvent(classify(t), t.workspaceId, t.id, null, t);
  } else if (ev.type === 'task-deleted') {
    const { workspaceId, id } = ev;
    work = () => enqueueTaskEvent('task.deleted', workspaceId, id, null);
  }
  if (!work) return;
  const run = work;
  const p = new Promise<void>((resolve) => setImmediate(resolve))
    .then(run)
    .catch((err) => log.warn('webhook enqueue failed', { err: err instanceof Error ? err.message : String(err) }))
    .finally(() => pending.delete(p));
  pending.add(p);
}
onPublish(onEvent);

/** Resolves once every published task event so far has been queued as deliveries (tests). */
export async function webhooksSettled(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

// ── Delivery worker ──

export function signPayload(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    const cb = callback as unknown as (e: Error | null, a: string | dns.LookupAddress[], f?: number) => void;
    if (err) return cb(err, '', 0);
    const list = addresses as unknown as dns.LookupAddress[];
    if (!list.length || (!allowPrivate() && !isLoopbackDev(hostname) && list.some((a) => isBlockedAddress(a.address))))
      return cb(new Error('Refusing to deliver to a non-public address'), '', 0);
    if ((options as dns.LookupOptions).all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
};
const isLoopbackDev = (host: string) => !IS_PROD && (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]');

/** POST once. Resolves with the HTTP status, or throws on network errors and timeouts. */
function post(url: string, body: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isLoopbackDev(host) && !allowPrivate() && isBlockedAddress(host)) return reject(new Error('Refusing to deliver to a non-public address'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      u,
      { method: 'POST', lookup: safeLookup, timeout: TIMEOUT_MS, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), 'user-agent': 'Notivelo-Webhooks/1', ...headers } },
      (res) => {
        res.resume(); // the receiver's body is ignored
        res.on('end', () => resolve(res.statusCode ?? 0));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

let running = false;
let again = false;

/** Deliver everything due now (one pass). Exported for tests. */
export async function deliverDue(limit = 20): Promise<number> {
  if (running) {
    again = true;
    return 0;
  }
  running = true;
  let n = 0;
  try {
    const due = await withSystemScope('webhook delivery', (db) => repo.dueDeliveries(db, now(), limit));
    await Promise.all(
      due.map(async (d) => {
        if (!d.active) return;
        const secret = openSecret(SEAL, d.secret_enc);
        const attempts = d.attempts + 1;
        let status = 0;
        let error: string | null = null;
        try {
          if (!secret) throw new Error('signing secret unavailable');
          status = await post(d.url, d.payload, { 'notivelo-event': d.event_type, 'notivelo-delivery': d.id, 'notivelo-signature': signPayload(secret, d.payload) });
          if (status < 200 || status >= 300) error = `HTTP ${status}`;
        } catch (e) {
          error = (e instanceof Error ? e.message : String(e)).slice(0, MAX_BODY_LOG);
        }
        const ts = now();
        const failure = error;
        if (!failure) {
          await withSystemScope('webhook delivery', (db) => repo.markDelivered(db, d.id, attempts, status, ts));
        } else if (attempts > RETRY_DELAYS_S.length) {
          await withSystemScope('webhook delivery', (db) => repo.markFailed(db, d.id, attempts, status || null, failure));
          log.warn('webhook delivery failed', { delivery: d.id, attempts });
        } else {
          const next = new Date(Date.now() + RETRY_DELAYS_S[attempts - 1] * 1000).toISOString();
          await withSystemScope('webhook delivery', (db) => repo.scheduleRetry(db, d.id, attempts, status || null, failure, next));
        }
        n++;
      }),
    );
  } finally {
    running = false;
  }
  if (again) {
    again = false;
    n += await deliverDue(limit);
  }
  return n;
}

let kickTimer: NodeJS.Timeout | null = null;
function kick() {
  if (kickTimer || !workerOn) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    void deliverDue();
  }, 50);
  kickTimer.unref();
}

let workerOn = false;
/** Start the delivery loop (server/index.ts; tests start it too). Returns a stop function. */
export function startWebhookWorker(everyMs = 5000): () => void {
  workerOn = true;
  const t = setInterval(() => void deliverDue(), everyMs);
  t.unref();
  return () => {
    workerOn = false;
    clearInterval(t);
  };
}

/** Housekeeping: keep 30 days of delivery log. */
export function pruneWebhookDeliveries(): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
  return withSystemScope('housekeeping', (db) => repo.pruneDeliveries(db, cutoff));
}
