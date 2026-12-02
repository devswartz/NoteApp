// The change feed: GET /workspaces/:id/changes?since=<cursor|head>&limit=<n> (server/changes.ts,
// docs/rewrite/status/notes/m7-server.md). Read-only; today's web and mobile apps never call it.
import { Router } from 'express';
import { requireRole } from '../access.ts';
import { HttpError, h, param } from '../http.ts';
import { DEFAULT_LIMIT, changeFeedEnabled, readChanges } from '../changes.ts';

export const changeRoutes = Router();

changeRoutes.get(
  '/workspaces/:id/changes',
  h((req) => {
    if (!changeFeedEnabled()) throw new HttpError(404, 'Not found');
    const workspaceId = param(req, 'id');
    requireRole(workspaceId, req.user.id, 'viewer'); // 404 once you're out: forget the workspace
    const since = typeof req.query.since === 'string' ? req.query.since : '';
    if (!since) throw new HttpError(400, 'since is required: a cursor from this endpoint, or "head"', 'cursor_invalid');
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : DEFAULT_LIMIT;
    return readChanges(workspaceId, req.user.id, since, limit);
  }),
);
