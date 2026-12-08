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
import { db, newId, now } from './db.ts';
import { IS_PROD } from './config.ts';
import { log } from './log.ts';
import { onPublish } from './events.ts';
import { getTask } from './tasks.ts';
import { taskVisibleNoLocked } from './access.ts';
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

interface SubRow {
  id: string;
  workspace_id: string;
  url: string;
  secret_enc: string;
  events: string;
  description: string | null;
  active: number;
  created_by: string | null;
  created_at: string;
  disabled_reason: string | null;
}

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
export function createSubscription(p: { workspaceId: string; url: string; events: WebhookEvent[]; description: string | null; userId: string }): WebhookSubscription & { secret: string } {
  const id = newId();
  const secret = `whsec_${crypto.randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO webhook_subscriptions (id, workspace_id, url, secret_enc, events, description, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)').run(
    id, p.workspaceId, p.url, sealSecret(SEAL, secret), JSON.stringify(p.events), p.description, p.userId, now(),
  );
  return { ...getSubscription(id)!, secret };
}

export function getSubscription(id: string): WebhookSubscription | null {
  const r = db.prepare('SELECT * FROM webhook_subscriptions WHERE id = ?').get(id) as SubRow | undefined;
  return r ? toSub(r) : null;
}

export function listSubscriptions(workspaceId: string): WebhookSubscription[] {
  return (db.prepare('SELECT * FROM webhook_subscriptions WHERE workspace_id = ? ORDER BY created_at').all(workspaceId) as SubRow[]).map(toSub);
}

export function updateSubscription(id: string, p: { url?: string; events?: WebhookEvent[]; description?: string | null; active?: boolean }) {
  const cur = getSubscription(id);
  if (!cur) return null;
  db.prepare('UPDATE webhook_subscriptions SET url = ?, events = ?, description = ?, active = ?, disabled_reason = CASE WHEN ? THEN NULL ELSE disabled_reason END WHERE id = ?').run(
    p.url ?? cur.url,
    JSON.stringify(p.events ?? cur.events),
    p.description === undefined ? cur.description : p.description,
    (p.active ?? cur.active) ? 1 : 0,
    p.active === true ? 1 : 0,
    id,
  );
  return getSubscription(id);
}

export function rotateSecret(id: string): string {
  const secret = `whsec_${crypto.randomBytes(32).toString('base64url')}`;
  db.prepare('UPDATE webhook_subscriptions SET secret_enc = ? WHERE id = ?').run(sealSecret(SEAL, secret), id);
  return secret;
}

export function deleteSubscription(id: string) {
  db.prepare('DELETE FROM webhook_subscriptions WHERE id = ?').run(id);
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

export function listDeliveries(subscriptionId: string, limit = 50): DeliveryLogEntry[] {
  return (
    db
      .prepare('SELECT * FROM webhook_deliveries WHERE subscription_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(subscriptionId, Math.min(200, Math.max(1, limit))) as {
      id: string;
      event_id: string;
      event_type: string;
      status: DeliveryLogEntry['status'];
      attempts: number;
      next_attempt_at: string | null;
      last_status: number | null;
      last_error: string | null;
      created_at: string;
      delivered_at: string | null;
    }[]
  ).map((r) => ({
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
export function redeliver(deliveryId: string) {
  db.prepare("UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ? WHERE id = ?").run(now(), deliveryId);
  kick();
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

export function enqueueTaskEvent(type: WebhookEvent, workspaceId: string, taskId: string, task: Task | null) {
  const subs = (db.prepare('SELECT * FROM webhook_subscriptions WHERE workspace_id = ? AND active = 1').all(workspaceId) as SubRow[]).map(toSub);
  if (!subs.length) return;
  const eventId = `evt_${crypto.randomBytes(12).toString('base64url')}`;
  const ts = now();
  const ins = db.prepare(
    "INSERT INTO webhook_deliveries (id, subscription_id, event_id, event_type, payload, status, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)",
  );
  let queued = 0;
  for (const s of subs) {
    if (!s.events.includes(type)) continue;
    let data: TaskWebhookEvent['data'];
    if (type === 'task.deleted') data = { task: { id: taskId } };
    else {
      if (!task || !s.createdBy || !taskVisibleNoLocked(taskId, s.createdBy)) continue;
      const key = `${s.id}:${taskId}:${task.updatedAt}:${type}`;
      if (recent.has(key)) continue;
      recent.set(key, Date.now());
      data = { task: toApiTask(task) };
    }
    const body: TaskWebhookEvent = { id: eventId, type, api_version: '2026-12-01', created_at: ts, workspace_id: workspaceId, data };
    ins.run(newId(), s.id, eventId, type, JSON.stringify(body), ts, ts);
    queued++;
  }
  if (recent.size > 5000) for (const [k, t] of recent) if (Date.now() - t > 60_000) recent.delete(k);
  if (queued) kick();
}

function onEvent(ev: ServerEvent) {
  if (ev.type === 'task') {
    const t = ev.task;
    enqueueTaskEvent(classify(t), t.workspaceId, t.id, getTask(t.id) ?? t);
  } else if (ev.type === 'task-deleted') enqueueTaskEvent('task.deleted', ev.workspaceId, ev.id, null);
}
onPublish(onEvent);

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
    const due = db
      .prepare(
        `SELECT d.*, s.url, s.secret_enc, s.active FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id
          WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at LIMIT ?`,
      )
      .all(now(), limit) as { id: string; payload: string; event_type: string; attempts: number; url: string; secret_enc: string; active: number }[];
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
        if (!error) {
          db.prepare("UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, last_status = ?, last_error = NULL, delivered_at = ?, next_attempt_at = NULL WHERE id = ?").run(attempts, status, ts, d.id);
        } else if (attempts > RETRY_DELAYS_S.length) {
          db.prepare("UPDATE webhook_deliveries SET status = 'failed', attempts = ?, last_status = ?, last_error = ?, next_attempt_at = NULL WHERE id = ?").run(attempts, status || null, error, d.id);
          log.warn('webhook delivery failed', { delivery: d.id, attempts });
        } else {
          const next = new Date(Date.now() + RETRY_DELAYS_S[attempts - 1] * 1000).toISOString();
          db.prepare('UPDATE webhook_deliveries SET attempts = ?, last_status = ?, last_error = ?, next_attempt_at = ? WHERE id = ?').run(attempts, status || null, error, next, d.id);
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
export function pruneWebhookDeliveries() {
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
  db.prepare("DELETE FROM webhook_deliveries WHERE created_at < ? AND status <> 'pending'").run(cutoff);
}
