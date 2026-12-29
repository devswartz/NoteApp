// Instance admin endpoints. Owner: Foundation.
import { Router } from 'express';
import fs from 'node:fs';
import * as adminRepo from '../data/admin/repo.ts';
import { isInstanceAdmin } from '../admin.ts';
import { requestStats } from '../requests.ts';
import { collabStats } from '../collab.ts';
import { eventStats } from '../events.ts';
import { DB_FILE, VERSION } from '../config.ts';
import { HttpError, h, str } from '../http.ts';
import { authMode, coreIssuer, isAbsoluteUri, oidcSettings, runtimeAuthMode, runtimeCoreIssuer, setRuntimeAuthMode, setRuntimeCoreIssuer } from '../identity/config.ts';
import { checkIssuer, refreshJwks, resetCoreCache } from '../identity/core.ts';
import { log } from '../log.ts';
import { now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withSystemScope } from '../data/db.ts';
import * as identityRepo from '../data/identity/repo.ts';
import { authorityProblem, localOnly, requestedAuthority, runtimeAuthority, setRuntimeAuthority, workspaceAuthority } from '../identity/authority.ts';
import { sweepStatus } from '../identity/orgSync.ts';
import { inboxStatus } from '../identity/webhookInbox.ts';
import { decideKept, deletionStatus, keptList, KeptRefused, keptStatus } from '../identity/accountErasure.ts';
import { closedOrgRetentionStatus } from '../identity/orgRetention.ts';
import * as authorityRepo from '../data/coreAuthority/repo.ts';

export const adminRoutes = Router();

adminRoutes.use('/admin', async (req, _res, next) => next((await isInstanceAdmin(req.user)) ? undefined : new HttpError(403, 'Admins only')));

/** GET /admin/stats: basic health and usage numbers for whoever runs the server. */
adminRoutes.get(
  '/admin/stats',
  h(async (req) => {
    const counts = await withSystemScope('admin stats', (db) => adminRepo.stats(db, new Date().toISOString()));
    // Which apps signed in or refreshed in the last 7 days (server/clientKind.ts): clients7d['tauri-windows'].users
    // falls to 0 once nobody uses the old Tauri desktop app any more.
    const clients7d = await withSystemScope('admin stats', (db) => adminRepo.clientUse(db, new Date(Date.now() - 7 * 864e5).toISOString()));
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
      clients7d,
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

// Workspace authority (docs/design/core-org-authority.md): local | shadow | core, at runtime (file <DATA_DIR>/workspace-authority,
// wins over WORKSPACE_AUTHORITY). shadow/core are refused unless AUTH_MODE=oidc, CORE_API_URL is set and the notivelo-core
// key is readable. {"mode": null} clears the file (back to the env). Rolling back core → shadow/local is always allowed.
async function authorityState() {
  return {
    mode: workspaceAuthority(),
    requested: requestedAuthority(),
    runtime: runtimeAuthority(),
    env: process.env.WORKSPACE_AUTHORITY ?? null,
    localOnly: localOnly(),
    problem: authorityProblem(),
    sweep: sweepStatus(),
    inbox: await inboxStatus(),
    accountDeletions: await deletionStatus(), // core account.deleted tasks per status (no subs)
    accountDeletionsKept: await keptStatus(), // erased but not confirmed: a workspace is kept (per reason, oldest since)
    closedOrgRetention: await closedOrgRetentionStatus(), // the last run's counts (kept: hold, 404 at the core, personal orgs) and the hold
    mismatches: await withSystemScope('admin stats', async (db) => Object.fromEntries((await authorityRepo.openMismatchCounts(db)).map((r) => [r.kind, Number(r.n)]))),
  };
}
adminRoutes.get('/admin/workspace-authority', h(() => authorityState()));
adminRoutes.put(
  '/admin/workspace-authority',
  h(async (req) => {
    const mode = req.body?.mode;
    if (mode !== null && mode !== 'local' && mode !== 'shadow' && mode !== 'core') throw new HttpError(400, 'mode must be local, shadow, core or null');
    if (mode === 'shadow' || mode === 'core') {
      const problem = authorityProblem();
      if (problem) throw new HttpError(409, problem, 'authority_unavailable');
    }
    setRuntimeAuthority(mode);
    log.info('workspace authority changed', { by: req.user.id, mode });
    return authorityState();
  }),
);

// Workspaces an account erasure kept (docs/design/core-account-erasure.md, "The operator's decision"): the list, and a
// decision on one of them. Every call is logged with who made it; no line and no answer carries a sub.
//
// `deletionId` and `target` are text an operator types or pastes. The log gets them as typed only when they named
// something (a deletion task with that id exists; the task holds that entry: every outcome but not_kept) or have the
// form of an id (a UUID, for the target also "ws:<UUID>"). Anything else is logged as "invalid": a pasted email or
// name must not end up in the log.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const typedId = (value: string, found: boolean) => (found || UUID.test(value.startsWith('ws:') ? value.slice(3) : value) ? value : 'invalid');
adminRoutes.get(
  '/admin/account-deletions/kept',
  h(async (req) => {
    const out = await keptList();
    log.info('kept workspaces of account deletions listed', { by: req.user.id, kept: out.kept.length, ownerless: out.ownerless.length });
    return out;
  }),
);
adminRoutes.post(
  '/admin/account-deletions/kept',
  h(async (req) => {
    const deletionId = str(req.body?.deletionId, 'deletionId', 200);
    const target = str(req.body?.target, 'target', 250);
    const decision = req.body?.decision;
    if (decision !== 'delete' && decision !== 'not_theirs') throw new HttpError(400, 'decision must be delete or not_theirs');
    try {
      const out = await decideKept(deletionId, target, decision);
      log.info('kept workspace of an account deletion decided', { by: req.user.id, deletionId, target, decision, reason: out.reason, left: out.left });
      return { decision, ...out };
    } catch (err) {
      if (!(err instanceof KeptRefused)) throw err;
      const found = err.code !== 'not_kept';
      log.info('kept workspace of an account deletion: decision refused', {
        by: req.user.id,
        deletionId: err.taskKnown || UUID.test(deletionId) ? deletionId : 'invalid',
        target: typedId(target, found),
        decision,
        code: err.code,
      });
      throw new HttpError(err.code === 'not_kept' ? 404 : 409, err.message, err.code);
    }
  }),
);

// Cutover data (docs/design/core-auth-migration.md §9.3): the core imported our accounts and orgs with our UUIDs
// (contract v0.2), so `sub` = users.id and org id = workspaces.id unless given. Links accounts (users.external_sub)
// and maps orgs to workspaces (org_workspaces). Idempotent; a user or sub already linked elsewhere is reported, never
// overwritten. One transaction: all or nothing.
//   POST /admin/core-links {"accounts":[{"userId":"…","sub":"…"?}], "orgs":[{"workspaceId":"…","orgId":"…"?,"name":"…"?}]}
const UUIDISH = /^[\w.:-]{1,200}$/;
adminRoutes.post(
  '/admin/core-links',
  h(async (req) => {
    const b = (req.body ?? {}) as { accounts?: unknown; orgs?: unknown };
    const accounts = b.accounts === undefined ? [] : b.accounts;
    const orgs = b.orgs === undefined ? [] : b.orgs;
    if (!Array.isArray(accounts) || !Array.isArray(orgs) || accounts.length + orgs.length > 10_000) throw new HttpError(400, 'accounts and orgs must be lists');
    const acc = accounts.map((a: { userId?: unknown; sub?: unknown }) => {
      const userId = a?.userId;
      const sub = a?.sub ?? userId;
      if (typeof userId !== 'string' || typeof sub !== 'string' || !UUIDISH.test(userId) || !UUIDISH.test(sub)) throw new HttpError(400, 'Each account needs userId (and optionally sub)');
      return { userId, sub };
    });
    const org = orgs.map((o: { workspaceId?: unknown; orgId?: unknown; name?: unknown }) => {
      const workspaceId = o?.workspaceId;
      const orgId = o?.orgId ?? workspaceId;
      if (typeof workspaceId !== 'string' || typeof orgId !== 'string' || !UUIDISH.test(workspaceId) || !UUIDISH.test(orgId)) throw new HttpError(400, 'Each org needs workspaceId (and optionally orgId)');
      return { workspaceId, orgId, name: typeof o.name === 'string' ? o.name.slice(0, 200) : null };
    });
    const ts = now();
    const out = await withSystemScope('core import', (db) =>
      inTx(db, async (tx) => {
        const r = { linked: 0, already: 0, conflicts: [] as string[], missingUsers: [] as string[], orgsMapped: 0, missingWorkspaces: [] as string[] };
        for (const a of acc) {
          const res = await identityRepo.importLink(tx, a.userId, a.sub, ts);
          if (res === 'linked') r.linked++;
          else if (res === 'already') r.already++;
          else if (res === 'conflict') r.conflicts.push(a.userId);
          else r.missingUsers.push(a.userId);
        }
        for (const o of org) {
          if (!(await identityRepo.workspaceExists(tx, o.workspaceId))) {
            r.missingWorkspaces.push(o.workspaceId);
            continue;
          }
          await identityRepo.upsertOrgWorkspace(tx, o.orgId, o.workspaceId, o.name, ts);
          r.orgsMapped++;
        }
        return r;
      }),
    );
    log.info('core links imported', { by: req.user.id, linked: out.linked, already: out.already, conflicts: out.conflicts.length, orgs: out.orgsMapped });
    return out;
  }),
);
