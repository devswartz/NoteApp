// Instance admin endpoints. Owner: Foundation.
import { Router } from 'express';
import fs from 'node:fs';
import { withSystemScope } from '../data/db.ts';
import * as adminRepo from '../data/admin/repo.ts';
import { isInstanceAdmin } from '../admin.ts';
import { requestStats } from '../requests.ts';
import { collabStats } from '../collab.ts';
import { eventStats } from '../events.ts';
import { DB_FILE, VERSION } from '../config.ts';
import { HttpError, h } from '../http.ts';

export const adminRoutes = Router();

adminRoutes.use('/admin', async (req, _res, next) => next((await isInstanceAdmin(req.user)) ? undefined : new HttpError(403, 'Admins only')));

/** GET /admin/stats: basic health and usage numbers for whoever runs the server. */
adminRoutes.get(
  '/admin/stats',
  h(async (req) => {
    const counts = await withSystemScope('admin stats', (db) => adminRepo.stats(db, new Date().toISOString()));
    const fileSize = (f: string) => {
      try {
        return fs.statSync(f).size;
      } catch {
        return 0;
      }
    };
    const mem = process.memoryUsage();
    return {
      version: VERSION,
      uptimeS: Math.round(process.uptime()),
      memoryMb: { rss: Math.round(mem.rss / 1e6), heapUsed: Math.round(mem.heapUsed / 1e6) },
      db: {
        bytes: DB_FILE === ':memory:' ? 0 : fileSize(DB_FILE) + fileSize(`${DB_FILE}-wal`),
        ...counts,
      },
      sockets: { collab: collabStats(), events: eventStats() },
      requests: requestStats(),
    };
  }),
);

/** GET /admin/me: lets the UI decide whether to show admin tools. */
adminRoutes.get('/admin/me', h(() => ({ admin: true })));
