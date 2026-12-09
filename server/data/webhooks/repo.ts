// Outbound task webhooks (migration 035, docs/design/task-webhooks-api.md): subscriptions and the delivery log.
// Callers: server/webhooks.ts.
import type { Db } from '../db.ts';
import { all, first, run } from '../../platform/db/raw.ts';
import type { WebhookDeliveriesTable, WebhookSubscriptionsTable } from '../schema.ts';

export type SubRow = WebhookSubscriptionsTable;
export type DeliveryRow = WebhookDeliveriesTable;

export async function insertSubscription(
  exec: Db,
  s: { id: string; workspaceId: string; url: string; secretEnc: string; events: string; description: string | null; createdBy: string; createdAt: string },
): Promise<void> {
  await run(exec, 'INSERT INTO webhook_subscriptions (id, workspace_id, url, secret_enc, events, description, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)', [
    s.id,
    s.workspaceId,
    s.url,
    s.secretEnc,
    s.events,
    s.description,
    s.createdBy,
    s.createdAt,
  ]);
}

export async function subscription(exec: Db, id: string): Promise<SubRow | undefined> {
  return first(exec, 'SELECT * FROM webhook_subscriptions WHERE id = ?', [id]);
}

export async function subscriptionsOf(exec: Db, workspaceId: string): Promise<SubRow[]> {
  return all(exec, 'SELECT * FROM webhook_subscriptions WHERE workspace_id = ? ORDER BY created_at', [workspaceId]);
}

export async function activeSubscriptionsOf(exec: Db, workspaceId: string): Promise<SubRow[]> {
  return all(exec, 'SELECT * FROM webhook_subscriptions WHERE workspace_id = ? AND active = 1', [workspaceId]);
}

/** `reenable`: clear disabled_reason (the subscription was switched on again). */
export async function updateSubscription(exec: Db, id: string, p: { url: string; events: string; description: string | null; active: boolean; reenable: boolean }): Promise<void> {
  await run(exec, 'UPDATE webhook_subscriptions SET url = ?, events = ?, description = ?, active = ?, disabled_reason = CASE WHEN ? THEN NULL ELSE disabled_reason END WHERE id = ?', [
    p.url,
    p.events,
    p.description,
    p.active ? 1 : 0,
    p.reenable ? 1 : 0,
    id,
  ]);
}

export async function setSecret(exec: Db, id: string, secretEnc: string): Promise<void> {
  await run(exec, 'UPDATE webhook_subscriptions SET secret_enc = ? WHERE id = ?', [secretEnc, id]);
}

export async function deleteSubscription(exec: Db, id: string): Promise<void> {
  await run(exec, 'DELETE FROM webhook_subscriptions WHERE id = ?', [id]);
}

/** Newest first. Ties on created_at break on rowid (insertion order); Postgres: order by id (UUIDv7) instead. */
export async function deliveriesOf(exec: Db, subscriptionId: string, limit: number): Promise<DeliveryRow[]> {
  return all(exec, 'SELECT * FROM webhook_deliveries WHERE subscription_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', [subscriptionId, limit]);
}

/** Put one of a subscription's deliveries back in the queue. False when it isn't that subscription's. */
export async function requeueDelivery(exec: Db, id: string, subscriptionId: string, ts: string): Promise<boolean> {
  if (!(await first(exec, 'SELECT id FROM webhook_deliveries WHERE id = ? AND subscription_id = ?', [id, subscriptionId]))) return false;
  await run(exec, "UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ? WHERE id = ?", [ts, id]);
  return true;
}

export async function insertDelivery(exec: Db, d: { id: string; subscriptionId: string; eventId: string; eventType: string; payload: string; ts: string }): Promise<void> {
  await run(
    exec,
    "INSERT INTO webhook_deliveries (id, subscription_id, event_id, event_type, payload, status, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)",
    [d.id, d.subscriptionId, d.eventId, d.eventType, d.payload, d.ts, d.ts],
  );
}

export interface DueDelivery {
  id: string;
  payload: string;
  event_type: string;
  attempts: number;
  url: string;
  secret_enc: string;
  active: number;
}

export async function dueDeliveries(exec: Db, nowIso: string, limit: number): Promise<DueDelivery[]> {
  return all(
    exec,
    `SELECT d.*, s.url, s.secret_enc, s.active FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at LIMIT ?`,
    [nowIso, limit],
  );
}

export async function markDelivered(exec: Db, id: string, attempts: number, status: number, ts: string): Promise<void> {
  await run(exec, "UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, last_status = ?, last_error = NULL, delivered_at = ?, next_attempt_at = NULL WHERE id = ?", [
    attempts,
    status,
    ts,
    id,
  ]);
}

export async function markFailed(exec: Db, id: string, attempts: number, status: number | null, error: string): Promise<void> {
  await run(exec, "UPDATE webhook_deliveries SET status = 'failed', attempts = ?, last_status = ?, last_error = ?, next_attempt_at = NULL WHERE id = ?", [attempts, status, error, id]);
}

export async function scheduleRetry(exec: Db, id: string, attempts: number, status: number | null, error: string, next: string): Promise<void> {
  await run(exec, 'UPDATE webhook_deliveries SET attempts = ?, last_status = ?, last_error = ?, next_attempt_at = ? WHERE id = ?', [attempts, status, error, next, id]);
}

export async function pruneDeliveries(exec: Db, cutoff: string): Promise<void> {
  await run(exec, "DELETE FROM webhook_deliveries WHERE created_at < ? AND status <> 'pending'", [cutoff]);
}
