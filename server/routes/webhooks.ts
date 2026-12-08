// Outbound webhook subscriptions (server/webhooks.ts, docs/design/task-webhooks-api.md). Workspace owners and
// admins only. Entitlement "webhooks" (default allow).
//
//   GET    /workspaces/:id/webhooks          list
//   POST   /workspaces/:id/webhooks          {url, events?, description?} → subscription + secret (shown once)
//   PATCH  /webhooks/:id                     {url?, events?, description?, active?}
//   DELETE /webhooks/:id
//   POST   /webhooks/:id/rotate-secret       → {secret}
//   GET    /webhooks/:id/deliveries?limit=   delivery log, newest first
//   POST   /webhooks/:id/deliveries/:deliveryId/redeliver
import { Router } from 'express';
import { requireRole } from '../access.ts';
import { HttpError, h, param } from '../http.ts';
import { defaultWorkspaceOf, requireEntitlement } from '../identity/entitlements.ts';
import {
  createSubscription,
  deleteSubscription,
  getSubscription,
  listDeliveries,
  listSubscriptions,
  parseEvents,
  redeliver,
  rotateSecret,
  updateSubscription,
  validWebhookUrl,
} from '../webhooks.ts';
import { db } from '../db.ts';

export const webhookRoutes = Router();
// Gated by the workspace's org entitlements (default allow): /workspaces/:id/… directly, /webhooks/:id via its subscription.
const gate = requireEntitlement('webhooks', (req) => defaultWorkspaceOf(req) ?? getSubscription(String(req.params.id ?? ''))?.workspaceId ?? null);

const MAX_PER_WORKSPACE = 10;

function mine(req: import('express').Request) {
  const s = getSubscription(param(req, 'id'));
  if (!s) throw new HttpError(404, 'Webhook not found');
  requireRole(s.workspaceId, req.user.id, 'admin');
  return s;
}

const description = (v: unknown) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 200) throw new HttpError(400, 'description must be a string (at most 200 characters)');
  return v;
};

webhookRoutes.get('/workspaces/:id/webhooks', gate, h((req) => {
  requireRole(param(req, 'id'), req.user.id, 'admin');
  return listSubscriptions(param(req, 'id'));
}));

webhookRoutes.post('/workspaces/:id/webhooks', gate, h((req, res) => {
  const ws = param(req, 'id');
  requireRole(ws, req.user.id, 'admin');
  const url = validWebhookUrl(req.body?.url);
  if (!url) throw new HttpError(400, 'url must be an https URL');
  const events = parseEvents(req.body?.events);
  if (!events) throw new HttpError(400, 'events must be a non-empty list of task.created, task.updated, task.completed, task.deleted');
  if (listSubscriptions(ws).length >= MAX_PER_WORKSPACE) throw new HttpError(409, `At most ${MAX_PER_WORKSPACE} webhooks per workspace`);
  res.status(201);
  return createSubscription({ workspaceId: ws, url, events, description: description(req.body?.description) ?? null, userId: req.user.id });
}));

webhookRoutes.patch('/webhooks/:id', gate, h((req) => {
  const s = mine(req);
  const b = req.body ?? {};
  const url = b.url === undefined ? undefined : validWebhookUrl(b.url);
  if (url === null) throw new HttpError(400, 'url must be an https URL');
  const events = b.events === undefined ? undefined : parseEvents(b.events);
  if (events === null) throw new HttpError(400, 'Invalid events');
  if (b.active !== undefined && typeof b.active !== 'boolean') throw new HttpError(400, 'active must be true or false');
  return updateSubscription(s.id, { url, events, description: description(b.description), active: b.active });
}));

webhookRoutes.delete('/webhooks/:id', gate, h((req) => {
  deleteSubscription(mine(req).id);
  return { ok: true };
}));

webhookRoutes.post('/webhooks/:id/rotate-secret', gate, h((req) => ({ secret: rotateSecret(mine(req).id) })));

webhookRoutes.get('/webhooks/:id/deliveries', gate, h((req) => listDeliveries(mine(req).id, Number(req.query.limit) || 50)));

webhookRoutes.post('/webhooks/:id/deliveries/:deliveryId/redeliver', gate, h((req) => {
  const s = mine(req);
  const d = db.prepare('SELECT id FROM webhook_deliveries WHERE id = ? AND subscription_id = ?').get(param(req, 'deliveryId'), s.id);
  if (!d) throw new HttpError(404, 'Delivery not found');
  redeliver(param(req, 'deliveryId'));
  return { ok: true };
}));
