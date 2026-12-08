// Entitlements gate (docs/design/core-auth-migration.md §5.7). The core puts a compact `ent` claim in its access
// tokens: the plan codes of the active org (e.g. ["notivelo.pro"]). A feature lists the plans that include it.
//
// Default allow:
//   - no `ent` claim at all (our own tokens, a core that doesn't send it) → allowed;
//   - ENTITLEMENTS_ENFORCE unset → allowed, the miss is logged (to size the impact before enforcing);
//   - ENTITLEMENTS_ENFORCE=1 and none of the feature's plans in `ent` → 403 { code: 'entitlement_required' }.
import type { NextFunction, Request, Response } from 'express';
import { log } from '../log.ts';

/** Feature → plan codes that include it. A feature not listed here is open to everyone. Product decides the table. */
export const FEATURE_PLANS: Record<string, string[]> = {
  // Examples, not wired to routes yet:
  'flow': ['notivelo.pro', 'notivelo.team', 'notivelo.church'],
  'api.v1': ['notivelo.team', 'notivelo.church'],
  'webhooks': ['notivelo.team', 'notivelo.church'],
};

export const ENTITLEMENT_REQUIRED = 'entitlement_required';

export function enforceEntitlements(env = process.env): boolean {
  return env.ENTITLEMENTS_ENFORCE === '1';
}

/** Whether `ent` (undefined = no claim) allows `feature`. */
export function entitled(feature: string, ent: string[] | undefined, plans = FEATURE_PLANS): boolean {
  const need = plans[feature];
  if (!need || ent === undefined) return true;
  return need.some((p) => ent.includes(p));
}

/** Express middleware: mount after requireAuth. */
export function requireEntitlement(feature: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ent = req.identity?.claims?.ent;
    if (entitled(feature, ent)) return next();
    if (!enforceEntitlements()) {
      log.info('entitlement missing (not enforced)', { feature, userId: req.user?.id });
      return next();
    }
    res.status(403).json({ error: 'Your plan does not include this feature.', code: ENTITLEMENT_REQUIRED, entitlement: feature });
  };
}
