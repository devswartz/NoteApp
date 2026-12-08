// Health check for the container/proxy (docs/DEPLOY_CONTRACT.md). No auth.
import { Router } from 'express';
import { db } from '../db.ts';
import { VERSION } from '../config.ts';

export const healthRoutes = Router();

/**
 * Optional capabilities clients can rely on. "unified": unified workspaces (docs/design/unified-workspaces.md) —
 * notebook grants and the account-wide calls GET /tree, /tasks, /tasks/completed, /search, the grants API.
 * "tasks2": the task model (docs/design/task-model.md, phase 2) — POST /tasks/move, /tasks/attach, /tasks/detach,
 * /tasks/duplicate, /tasks/batch, PUT /tasks/:id/notes, Task.boxId, and completing a parent completes its subtasks.
 */
export const FEATURES = ['unified', 'tasks2', 'access-requests', 'workspace-order'];

healthRoutes.get('/health', (_req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ ok: true, version: VERSION, features: FEATURES });
  } catch {
    res.status(503).json({ ok: false, version: VERSION });
  }
});
