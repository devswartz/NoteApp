// Health check for the container/proxy (docs/DEPLOY_CONTRACT.md). No auth.
import { Router } from 'express';
import { withSystemScope } from '../data/db.ts';
import { ping } from '../data/health/repo.ts';
import { VERSION } from '../config.ts';
import { feedEnabled } from '../feed.ts';

export const healthRoutes = Router();

/**
 * Optional capabilities clients can rely on. "unified": unified workspaces (docs/design/unified-workspaces.md) —
 * notebook grants and the account-wide calls GET /tree, /tasks, /tasks/completed, /search, the grants API.
 * "tasks2": the task model (docs/design/task-model.md, phase 2) — POST /tasks/move, /tasks/attach, /tasks/detach,
 * /tasks/duplicate, /tasks/batch, PUT /tasks/:id/notes, Task.boxId, and completing a parent completes its subtasks.
 * "saved-views": saved task views above workspaces (docs/rewrite/tasks-workspaces-calendar.md §2.2) — GET|POST
 * /saved-views, PATCH|DELETE /saved-views/:id and the {type:'saved-views'} event; /workspaces/:id/task-views still works.
 * "feed": the account-wide change feed, GET /changes (docs/design/account-feed.md); off with CHANGE_FEED=0.
 */
export const FEATURES = ['unified', 'tasks2', 'access-requests', 'workspace-order', 'saved-views'];
const features = () => (feedEnabled() ? [...FEATURES, 'feed'] : FEATURES);

healthRoutes.get('/health', async (_req, res) => {
  try {
    await withSystemScope('health check', ping);
    res.json({ ok: true, version: VERSION, features: features() });
  } catch {
    res.status(503).json({ ok: false, version: VERSION });
  }
});
