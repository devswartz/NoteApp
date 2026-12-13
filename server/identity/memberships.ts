// Our projection of the Universal Core's memberships and entitlements (core contract v0 §1 Q1, §5, §6).
//
// Notivelo's core tokens carry no org, role or ent claims. The core's app API is the source instead:
//   GET /v1/memberships?sub=   every org where Notivelo is installed and the account is a member
//   GET /v1/entitlements?org=  per-org plan and entitlement values
//   GET /v1/accounts/{sub}     email + name for a sub we have never seen (access tokens carry no email)
// fetched with a client_credentials service token (server/identity/core.ts). We keep a projection
// (core_memberships, core_entitlements) and reconcile workspace memberships from it on every sign-in, on every
// membership webhook and in an hourly sweep, so a lost webhook heals within the hour.
import { now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/identity/repo.ts';
import { log } from '../log.ts';
import { accessChanged } from '../access.ts';
import { oidcHonoured, oidcSettings } from './config.ts';
import { CoreError, fetchAccount, fetchEntitlements, fetchMemberships, type CoreMembership } from './core.ts';
import { closeUserSockets } from './sessions.ts';
import { resolveCoreUser, syncOrgMemberships, userIdForSub, membershipCounts } from './users.ts';
import { storeEntitlements } from './entitlements.ts';
import { workspaceAuthority } from './authority.ts';
import { applySubMemberships } from './orgSync.ts';
import { alert } from './serviceToken.ts';

/** Store what the core said about `sub`, replacing the previous rows. */
function storeProjection(sub: string, memberships: CoreMembership[]): Promise<void> {
  const ts = now();
  return withSystemScope('core sync', (db) => inTx(db, (tx) => repo.replaceMemberships(tx, sub, memberships, ts)));
}

/** The stored membership_version for (sub, org), or -1. */
export function storedMembershipVersion(sub: string, org: string): Promise<number> {
  return withSystemScope('core sync', (db) => repo.membershipVersion(db, sub, org));
}

/**
 * Fetch `sub`'s memberships from the core, store the projection and reconcile the user's workspaces. Removals close
 * the user's sockets (they reconnect and see only what they still may) and re-check open pages (4403).
 * Throws CoreError when the core can't be asked: the old projection stays (degraded mode, ADR-063).
 */
export async function syncMembershipsForSub(sub: string, knownUserId?: string | null): Promise<{ added: string[]; removed: string[] }> {
  // No /v1 at the core (CORE_API_URL=off): memberships stay Notivelo's own; nothing to fetch or reconcile.
  if (!coreApiEnabled()) return { added: [], removed: [] };
  const userId = knownUserId === undefined ? await userIdForSub(sub) : knownUserId;
  const authority = workspaceAuthority();
  let memberships: CoreMembership[];
  try {
    ({ memberships } = await fetchMemberships(sub));
  } catch (err) {
    // ?sub= never answers 404 for a sub (unknown subs get an empty list): 404 means the core's /v1 is switched off.
    if (authority !== 'local' && err instanceof CoreError && err.status === 404) alert('core_api_off', { path: '/memberships' });
    throw err;
  }
  // shadow/core (docs/design/core-org-authority.md): the sync module stores the cache with the new role mapping and,
  // in core mode, rebuilds the user's workspaces from it. local: today's projection + via_org reconcile, unchanged.
  if (authority !== 'local') {
    const r = await applySubMemberships(sub, userId, memberships);
    if (r.removed.length && userId) closeUserSockets(userId, 'Membership removed');
    return r;
  }
  await storeProjection(sub, memberships);
  if (!userId) return { added: [], removed: [] };
  const r = await syncOrgMemberships(userId, memberships);
  if (r.removed.length) {
    closeUserSockets(userId, 'Membership removed');
    accessChanged();
  }
  // Entitlements for mapped orgs we haven't cached yet (best effort; entitlement.changed keeps them current).
  const orgs = memberships.filter(membershipCounts).map((m) => m.org);
  const mapped = await withSystemScope('core sync', (db) => repo.mappedOrgsWithoutEntitlements(db, orgs));
  if (mapped.length) {
    try {
      await storeEntitlements(await fetchEntitlements(mapped));
    } catch (err) {
      log.warn('core entitlements fetch failed', { err: err instanceof Error ? err.message : String(err) });
    }
  }
  return r;
}

/** As syncMembershipsForSub, but never throws (sign-in must not fail because /v1 is down). */
export async function trySyncMemberships(sub: string, userId: string) {
  try {
    await syncMembershipsForSub(sub, userId);
  } catch (err) {
    log.warn('core memberships sync failed', { err: err instanceof Error ? err.message : String(err) });
  }
}

/** Re-fetch one or more orgs' entitlements (entitlement.changed webhook). */
export async function refreshEntitlements(orgs: string[]) {
  if (!coreApiEnabled()) return;
  await storeEntitlements(await fetchEntitlements(orgs));
}

/** Whether the core has a /v1 app API to ask (false with `CORE_API_URL=off`). */
const coreApiEnabled = () => oidcSettings()?.coreApiEnabled ?? false;

// ── Unknown subs (MCP tokens, a native token before /link) ──

const unknownMisses = new Map<string, number>();
const MISS_TTL_MS = 5 * 60_000;

/**
 * The user for a `sub` we have never linked: ask GET /v1/accounts/{sub} for its email (no access token carries it,
 * and userinfo refuses audience-bound tokens) and link or create the account by the usual rules (users.ts: a
 * verified email links; an unverified one never takes over an account). Misses are remembered for 5 minutes so a
 * connector retrying in a loop doesn't hammer the core. Null when the sub can't be resolved.
 */
export async function resolveUnknownSub(sub: string): Promise<string | null> {
  const known = await userIdForSub(sub);
  if (known || !coreApiEnabled()) return known;
  const miss = unknownMisses.get(sub);
  if (miss && Date.now() - miss < MISS_TTL_MS) return null;
  try {
    const a = await fetchAccount(sub);
    if (!a || a.status !== 'active' || !a.email || !a.email_verified) {
      unknownMisses.set(sub, Date.now());
      return null;
    }
    const { userId } = await resolveCoreUser({ sub, email: a.email, emailVerified: a.email_verified, name: a.name });
    void trySyncMemberships(sub, userId);
    return userId;
  } catch (err) {
    unknownMisses.set(sub, Date.now());
    log.warn('core account lookup failed', { err: err instanceof Error ? err.message : String(err), status: err instanceof CoreError ? err.status : undefined });
    return null;
  }
}

/** Tests: forget remembered misses. */
export const resetUnknownSubCache = () => unknownMisses.clear();

// ── Hourly sweep ──

const SWEEP_BATCH = 100;

/** Re-sync the linked accounts whose memberships are oldest (at most 100 per run). Lost webhooks heal here. */
export async function sweepMemberships(maxAgeMs = 3600_000): Promise<number> {
  // shadow/core use the delta sweep instead (server/identity/orgSync.ts runDeltaSweep, every 15 minutes).
  if (!oidcHonoured() || !coreApiEnabled() || workspaceAuthority() !== 'local') return 0;
  const before = new Date(Date.now() - maxAgeMs).toISOString();
  const rows = await withSystemScope('housekeeping', (db) => repo.staleMembershipSyncs(db, before, SWEEP_BATCH));
  let done = 0;
  for (const r of rows) {
    try {
      await syncMembershipsForSub(r.sub, r.id);
      done++;
    } catch (err) {
      log.warn('membership sweep stopped: core unreachable', { err: err instanceof Error ? err.message : String(err) });
      break;
    }
  }
  return done;
}

/** Start the hourly sweep. Returns a stop function. */
export function startMembershipSweep(everyMs = 3600_000): () => void {
  const t = setInterval(() => void sweepMemberships().catch(() => undefined), everyMs);
  t.unref();
  return () => clearInterval(t);
}
