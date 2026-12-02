// Health check for the container/proxy (docs/DEPLOY_CONTRACT.md). No auth.
import { Router } from 'express';
import { db } from '../db.ts';
import { VERSION } from '../config.ts';
import { changeFeedEnabled } from '../changes.ts';

export const healthRoutes = Router();

healthRoutes.get('/health', (_req, res) => {
  try {
    db.prepare('SELECT 1').get();
    // features: server abilities newer clients check before using them (additive; older clients ignore it).
    res.json({ ok: true, version: VERSION, features: changeFeedEnabled() ? ['changes'] : [] });
  } catch {
    res.status(503).json({ ok: false, version: VERSION });
  }
});
