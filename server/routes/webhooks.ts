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
import { withOrgScope } from '../data/db.ts';
import { requireRole as requireRoleIn } from '../data/access/repo.ts';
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

export const webhookRoutes = Router();
const requireRole = (ws: string, userId: string, min: 'admin') => withOrgScope(ws, (db) => requireRoleIn(db, ws, userId, min));
// Gated by the workspace's org entitlements (default allow): /workspaces/:id/… directly, /webhooks/:id via its subscription.
// The gate is async: wrap it so a lookup failure reaches the error handler.
const gateFor = requireEntitlement('webhooks', (req) => (req as { webhookWs?: string | null }).webhookWs ?? defaultWorkspaceOf(req));
const gate = (req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => {
  if (defaultWorkspaceOf(req)) return void gateFor(req, res, next);
  getSubscription(String(req.params.id ?? ''))
    .then((s) => {
      (req as { webhookWs?: string | null }).webhookWs = s?.workspaceId ?? null;
      return gateFor(req, res, next);
    })
    .catch(next);
};

const MAX_PER_WORKSPACE = 10;

async function mine(req: import('express').Request) {
  const s = await getSubscription(param(req, 'id'));
  if (!s) throw new HttpError(404, 'Webhook not found');
  await requireRole(s.workspaceId, req.user.id, 'admin');
  return s;
}

const description = (v: unknown) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 200) throw new HttpError(400, 'description must be a string (at most 200 characters)');
  return v;
};

webhookRoutes.get('/workspaces/:id/webhooks', gate, h(async (req) => {
  await requireRole(param(req, 'id'), req.user.id, 'admin');
  return listSubscriptions(param(req, 'id'));
}));

webhookRoutes.post('/workspaces/:id/webhooks', gate, h(async (req, res) => {
  const ws = param(req, 'id');
  await requireRole(ws, req.user.id, 'admin');
  const url = validWebhookUrl(req.body?.url);
  if (!url) throw new HttpError(400, 'url must be an https URL');
  const events = parseEvents(req.body?.events);
  if (!events) throw new HttpError(400, 'events must be a non-empty list of task.created, task.updated, task.completed, task.deleted');
  if ((await listSubscriptions(ws)).length >= MAX_PER_WORKSPACE) throw new HttpError(409, `At most ${MAX_PER_WORKSPACE} webhooks per workspace`);
  res.status(201);
  return createSubscription({ workspaceId: ws, url, events, description: description(req.body?.description) ?? null, userId: req.user.id });
}));

webhookRoutes.patch('/webhooks/:id', gate, h(async (req) => {
  const s = await mine(req);
  const b = req.body ?? {};
  const url = b.url === undefined ? undefined : validWebhookUrl(b.url);
  if (url === null) throw new HttpError(400, 'url must be an https URL');
  const events = b.events === undefined ? undefined : parseEvents(b.events);
  if (events === null) throw new HttpError(400, 'Invalid events');
  if (b.active !== undefined && typeof b.active !== 'boolean') throw new HttpError(400, 'active must be true or false');
  return updateSubscription(s.id, { url, events, description: description(b.description), active: b.active });
}));

webhookRoutes.delete('/webhooks/:id', gate, h(async (req) => {
  const s = await mine(req);
  await deleteSubscription(s.id, s.workspaceId);
  return { ok: true };
}));

webhookRoutes.post('/webhooks/:id/rotate-secret', gate, h(async (req) => {
  const s = await mine(req);
  return { secret: await rotateSecret(s.id, s.workspaceId) };
}));

webhookRoutes.get('/webhooks/:id/deliveries', gate, h(async (req) => {
  const s = await mine(req);
  return listDeliveries(s.id, s.workspaceId, Number(req.query.limit) || 50);
}));

webhookRoutes.post('/webhooks/:id/deliveries/:deliveryId/redeliver', gate, h(async (req) => {
  const s = await mine(req);
  if (!(await redeliver(param(req, 'deliveryId'), s))) throw new HttpError(404, 'Delivery not found');
  return { ok: true };
}));
