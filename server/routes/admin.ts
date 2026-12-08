// Instance admin endpoints. Owner: Foundation.
import { Router } from 'express';
import fs from 'node:fs';
import { db } from '../db.ts';
import { isInstanceAdmin } from '../admin.ts';
import { requestStats } from '../requests.ts';
import { collabStats } from '../collab.ts';
import { eventStats } from '../events.ts';
import { DB_FILE, VERSION } from '../config.ts';
import { HttpError, h } from '../http.ts';
import { authMode, coreIssuer, isAbsoluteUri, oidcSettings, runtimeAuthMode, runtimeCoreIssuer, setRuntimeAuthMode, setRuntimeCoreIssuer } from '../identity/config.ts';
import { checkIssuer, refreshJwks, resetCoreCache } from '../identity/core.ts';
import { log } from '../log.ts';

export const adminRoutes = Router();

adminRoutes.use('/admin', (req, _res, next) => next(isInstanceAdmin(req.user) ? undefined : new HttpError(403, 'Admins only')));

/** GET /admin/stats: basic health and usage numbers for whoever runs the server. */
adminRoutes.get(
  '/admin/stats',
  h(() => {
    const count = (sql: string, ...params: unknown[]) => (db.prepare(sql).get(...params) as { n: number }).n;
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
        users: count("SELECT COUNT(*) AS n FROM users WHERE id <> 'deleted-user'"),
        workspaces: count('SELECT COUNT(*) AS n FROM workspaces'),
        notebooks: count('SELECT COUNT(*) AS n FROM notebooks'),
        pages: count('SELECT COUNT(*) AS n FROM pages'),
        tasksOpen: count("SELECT COUNT(*) AS n FROM tasks WHERE status = 'open'"),
        tasksDone: count("SELECT COUNT(*) AS n FROM tasks WHERE status = 'done'"),
        // Live refresh tokens = signed-in devices (dates are ISO strings, so compare with an ISO now).
        activeSessions: count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE revoked_at IS NULL AND used_at IS NULL AND expires_at > ?', new Date().toISOString()),
      },
      sockets: { collab: collabStats(), events: eventStats() },
      requests: requestStats(),
    };
  }),
);

/** GET /admin/me: lets the UI decide whether to show admin tools. */
adminRoutes.get('/admin/me', h(() => ({ admin: true })));

// Universal Core cutover (docs/design/core-auth-migration.md §9): read and flip AUTH_MODE at runtime, no restart. Existing
// sign-ins keep working whatever the mode; oidc/both need OIDC configured. `mode: null` clears the flag (back to AUTH_MODE).
// The core's issuer: the one value a domain swap changes (docs/design/core-auth-migration.md §5.1). PUT checks the new
// issuer's discovery (its `issuer` must equal the value and it must publish a JWKS) before writing the runtime file,
// so a typo can't take sign-in down. {"issuer": null} returns to CORE_ISSUER from the env.
adminRoutes.get('/admin/core-issuer', h(() => ({ issuer: coreIssuer() || null, runtime: runtimeCoreIssuer(), env: process.env.CORE_ISSUER || process.env.OIDC_ISSUER || null })));
adminRoutes.put(
  '/admin/core-issuer',
  h(async (req) => {
    const issuer = req.body?.issuer;
    if (issuer !== null && (typeof issuer !== 'string' || !isAbsoluteUri(issuer.trim()))) throw new HttpError(400, 'issuer must be an absolute https URI, or null');
    if (issuer !== null) {
      const problem = await checkIssuer(issuer.trim());
      if (problem) throw new HttpError(409, `The core at that issuer is not usable: ${problem}`, 'issuer_unusable');
    }
    setRuntimeCoreIssuer(issuer === null ? null : issuer.trim());
    resetCoreCache();
    void refreshJwks(true);
    log.info('core issuer changed', { by: req.user.id, runtime: issuer !== null });
    return { issuer: coreIssuer() || null, runtime: runtimeCoreIssuer() };
  }),
);

adminRoutes.get('/admin/auth-mode', h(() => ({ mode: authMode(), runtime: runtimeAuthMode(), env: process.env.AUTH_MODE ?? null, oidcConfigured: !!oidcSettings() })));
adminRoutes.put(
  '/admin/auth-mode',
  h((req) => {
    const mode = req.body?.mode;
    if (mode !== null && mode !== 'local' && mode !== 'both' && mode !== 'oidc') throw new HttpError(400, 'mode must be local, both, oidc or null');
    if ((mode === 'both' || mode === 'oidc') && !oidcSettings()) throw new HttpError(409, 'OIDC is not configured (CORE_ISSUER)');
    setRuntimeAuthMode(mode);
    log.info('auth mode changed', { by: req.user.id, mode });
    return { mode: authMode(), runtime: runtimeAuthMode() };
  }),
);
