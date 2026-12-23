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
 * "clientIds": POST /workspaces/:id/notebooks, /notebooks/:id/sections and /sections/:id/pages take a client-chosen
 * `id` (a UUID); a repeat with the same id answers the node made by the first (server/data/tree/clientIds.ts).
 * "feed": the account-wide change feed, GET /changes (docs/design/account-feed.md); off with CHANGE_FEED=0.
 * "module:<id>": a suite module's back end answers at /x/<id>/* on this origin (combined-app plan, Phase 1), so the web
 * app shows the module (src/modules/registry.ts). Only from SUITE_MODULES (e.g. `files`); none by default.
 */
export const FEATURES = ['unified', 'tasks2', 'access-requests', 'workspace-order', 'saved-views', 'clientIds'];
/**
 * SUITE_MODULES: the suite modules routed to their BFFs at /x/<id>/* on this host, comma-separated (staging: `files`).
 * Set it only where that route exists: the web app then shows the module's entry in the navigation. Unset (prod) = none.
 */
export function suiteModules(raw = process.env.SUITE_MODULES): string[] {
  const ids = (raw ?? '').split(',').map((s) => s.trim().toLowerCase());
  return [...new Set(ids.filter((s) => /^[a-z][a-z0-9-]{0,31}$/.test(s)))];
}

const features = () => [...FEATURES, ...(feedEnabled() ? ['feed'] : []), ...suiteModules().map((id) => `module:${id}`)];

healthRoutes.get('/health', async (_req, res) => {
  try {
    await withSystemScope('health check', ping);
    res.json({ ok: true, version: VERSION, features: features() });
  } catch {
    res.status(503).json({ ok: false, version: VERSION });
  }
});
