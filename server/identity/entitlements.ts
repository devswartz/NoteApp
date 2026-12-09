// Entitlements gate (docs/design/core-auth-migration.md §5.7, core contract v0 §1 Q1, §5).
//
// Notivelo's core tokens carry no `ent` claim. Entitlements are per org, fetched from the core's
// GET /v1/entitlements and cached in core_entitlements (refreshed on the `entitlement.changed` webhook). A workspace
// that is mapped to a core org (org_workspaces) is gated by that org's entitlement values.
//
// Default allow:
//   - a workspace not mapped to an org, or an org whose entitlements we haven't fetched → allowed;
//   - ENTITLEMENTS_ENFORCE unset → allowed, the miss is logged (to size the impact before enforcing);
//   - ENTITLEMENTS_ENFORCE=1 and the feature's key not true in the org's values → 403 { code: 'entitlement_required' }.
import type { NextFunction, Request, Response } from 'express';
import { now } from '../db.ts';
import { withOrgScope, withSystemScope } from '../data/db.ts';
import * as repo from '../data/identity/repo.ts';
import { log } from '../log.ts';
import type { CoreEntitlements } from './core.ts';

/** Feature → entitlement key in the core's values. A feature not listed here is open to everyone. Product decides. */
export const FEATURE_KEYS: Record<string, string> = {
  // Examples, wired to the webhooks routes only (default allow):
  'flow': 'notivelo.flow',
  'api.v1': 'notivelo.api',
  'webhooks': 'notivelo.webhooks',
};

export const ENTITLEMENT_REQUIRED = 'entitlement_required';

export function enforceEntitlements(env = process.env): boolean {
  return env.ENTITLEMENTS_ENFORCE === '1';
}

export type EntitlementValues = Record<string, boolean | number | string>;

/** Whether `values` (undefined = nothing known) allow `feature`. A key missing from known values is false. */
export function entitled(feature: string, values: EntitlementValues | undefined, keys = FEATURE_KEYS): boolean {
  const key = keys[feature];
  if (!key || values === undefined) return true;
  const v = values[key];
  return v === true || (typeof v === 'number' && v > 0);
}

/** Store fetched entitlements, ignoring any whose version is at or below the stored one. */
export async function storeEntitlements(list: CoreEntitlements[]): Promise<void> {
  const ts = now();
  await withSystemScope('core sync', async (db) => {
    for (const e of list) await repo.upsertEntitlements(db, e, ts);
  });
}

export function storedEntitlementVersion(org: string): Promise<number> {
  return withSystemScope('core sync', (db) => repo.entitlementVersion(db, org));
}

/** The entitlement values of the org a workspace is mapped to; undefined when unmapped or not fetched yet. */
export async function workspaceEntitlements(workspaceId: string): Promise<EntitlementValues | undefined> {
  const r = await withOrgScope(workspaceId, (db) => repo.workspaceEntitlementValues(db, workspaceId));
  if (!r) return undefined;
  try {
    return JSON.parse(r) as EntitlementValues;
  } catch {
    return undefined;
  }
}

/** Which workspace a request is about: `:workspaceId`, `:wsId`, or `:id` on /workspaces/:id routes. */
export function defaultWorkspaceOf(req: Request): string | null {
  const p = req.params as Record<string, string | undefined>;
  if (p.workspaceId) return p.workspaceId;
  if (p.wsId) return p.wsId;
  if (p.id && /\/workspaces\/[^/]+/.test(req.path)) return p.id;
  return null;
}

/** Express middleware: mount after requireAuth. `workspaceOf` finds the workspace (null: not gated). */
export function requireEntitlement(feature: string, workspaceOf: (req: Request) => string | null = defaultWorkspaceOf) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const ws = workspaceOf(req);
    let values: EntitlementValues | undefined;
    try {
      values = ws ? await workspaceEntitlements(ws) : undefined;
    } catch (err) {
      return next(err);
    }
    if (!ws || entitled(feature, values)) return next();
    if (!enforceEntitlements()) {
      log.info('entitlement missing (not enforced)', { feature, userId: req.user?.id });
      return next();
    }
    res.status(403).json({ error: 'Your plan does not include this feature.', code: ENTITLEMENT_REQUIRED, entitlement: feature });
  };
}
