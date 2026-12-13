// Shadow compare (N2, spec §7; docs/design/core-org-authority.md). In `shadow` mode every access check on a workspace
// also computes the core's answer from the cache (core_memberships x org_workspaces x users.external_sub) and logs a
// difference to workspace_authority_mismatches (one open row per kind, workspace and user; closed when they agree).
// Plus the request middleware that serves both shadow (compare) and core (TTL point lookup, sensitive actions).
import type { NextFunction, Request, Response } from 'express';
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import { log } from '../log.ts';
import { workspaceAuthority } from './authority.ts';
import { ensureFreshMembership, logMismatchRow, roleForCached } from './orgSync.ts';
import type { Role } from '../../shared/types.ts';

export interface AccessAnswer {
  workspaceId: string;
  userId: string;
  local: Role | null;
  core: Role | null;
  /** Why the core can't answer: the workspace has no org, or the user no sub. */
  unanswerable: 'unmapped_workspace' | 'user_not_linked' | null;
  orgId: string | null;
  sub: string | null;
}

/** The local and the core answer for (workspace, user), from the tables alone (no network). */
export async function compareAccess(workspaceId: string, userId: string): Promise<AccessAnswer> {
  return withSystemScope('core shadow', async (db) => {
    const local = (await repo.memberRow(db, workspaceId, userId))?.role ?? null;
    const map = await repo.orgMapOfWorkspace(db, workspaceId);
    const sub = (await repo.userSub(db, userId)) ?? null;
    const base = { workspaceId, userId, local, orgId: map?.org_id ?? null, sub };
    if (!map) return { ...base, core: null, unanswerable: 'unmapped_workspace' as const };
    if (!sub) return { ...base, core: null, unanswerable: 'user_not_linked' as const };
    const row = await repo.membershipRow(db, sub, map.org_id);
    return { ...base, core: roleForCached(row, map.org_status), unanswerable: null };
  });
}

/** The mismatch kind for an answer, or null when local and core agree. */
export function mismatchKind(a: AccessAnswer): string | null {
  if (a.unanswerable) return a.local ? a.unanswerable : null;
  if (a.local === a.core) return null;
  if (a.local && !a.core) return 'local_only';
  if (!a.local && a.core) return 'core_only';
  return 'role';
}

const recent = new Map<string, number>();
const COMPARE_EVERY_MS = 60_000;

/** shadow: compare one access check and log or resolve. At most once a minute per (workspace, user). Never throws. */
export async function shadowCompare(workspaceId: string, userId: string, source = 'access_check'): Promise<string | null> {
  const key = `${workspaceId}|${userId}`;
  const last = recent.get(key);
  if (last && Date.now() - last < COMPARE_EVERY_MS) return null;
  recent.set(key, Date.now());
  if (recent.size > 50_000) recent.clear();
  try {
    const a = await compareAccess(workspaceId, userId);
    const kind = mismatchKind(a);
    if (!kind) {
      await withSystemScope('core shadow', (db) => repo.resolveMismatches(db, workspaceId, userId, now()));
      return null;
    }
    await logMismatchRow({ source, kind, workspace_id: workspaceId, org_id: a.orgId, user_id: userId, sub: a.sub, local: a.local, core: a.core });
    return kind;
  } catch (err) {
    log.warn('shadow compare failed', { err: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Tests: forget the per-pair throttle. */
export const resetShadowThrottle = () => recent.clear();

const WS_IN_PATH = /^\/workspaces\/([0-9a-fA-F-]{36})(?:\/|$)/;
/** Sensitive actions: always a §3.5 lookup in core mode (membership and sharing changes, exports). */
const SENSITIVE = /^\/workspaces\/[^/]+\/(members|invites|notebook-access|export)|\/share/;

/**
 * After requireAuth. local: nothing. shadow: compare the caller's access to the workspace in the path (in the
 * background). core: a suspended org answers 403; a stale or missing access row is refreshed by a point lookup
 * first (always, for sensitive non-GET requests).
 */
export function workspaceAuthorityMiddleware(req: Request, res: Response, next: NextFunction) {
  const mode = workspaceAuthority();
  if (mode === 'local' || !req.user) return next();
  const m = WS_IN_PATH.exec(req.path);
  if (!m) return next();
  const ws = m[1].toLowerCase();
  if (mode === 'shadow') {
    void shadowCompare(ws, req.user.id);
    return next();
  }
  const force = req.method !== 'GET' && SENSITIVE.test(req.path);
  void (async () => {
    const status = await withSystemScope('core sync', async (db) => (await repo.orgMapOfWorkspace(db, ws))?.org_status ?? null);
    if (status === 'suspended') return void res.status(403).json({ error: 'This workspace is suspended.', code: 'org_suspended' });
    await ensureFreshMembership(ws, req.user!.id, force);
    next();
  })().catch(next);
}
