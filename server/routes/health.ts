// Health check for the container/proxy (docs/DEPLOY_CONTRACT.md). No auth.
import { Router } from 'express';
import { db } from '../db.ts';
import { VERSION } from '../config.ts';

export const healthRoutes = Router();

/**
 * Optional capabilities clients can rely on. "unified": unified workspaces (docs/design/unified-workspaces.md) —
 * notebook grants and the account-wide calls GET /tree, /tasks, /tasks/completed, /search, the grants API.
 */
export const FEATURES = ['unified'];

healthRoutes.get('/health', (_req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ ok: true, version: VERSION, features: FEATURES });
  } catch {
    res.status(503).json({ ok: false, version: VERSION });
  }
});
