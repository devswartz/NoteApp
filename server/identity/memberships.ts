// Our projection of the Universal Core's memberships and entitlements (core contract v0 §1 Q1, §5, §6).
//
// Notivelo's core tokens carry no org, role or ent claims. The core's app API is the source instead:
//   GET /v1/memberships?sub=   every org where Notivelo is installed and the account is a member
//   GET /v1/entitlements?org=  per-org plan and entitlement values
//   GET /v1/accounts/{sub}     email + name for a sub we have never seen (access tokens carry no email)
// fetched with a client_credentials service token (server/identity/core.ts). We keep a projection
// (core_memberships, core_entitlements) and reconcile workspace memberships from it on every sign-in, on every
// membership webhook and in an hourly sweep, so a lost webhook heals within the hour.
import { db, now } from '../db.ts';
import { log } from '../log.ts';
import { accessChanged } from '../access.ts';
import { oidcHonoured } from './config.ts';
import { CoreError, fetchAccount, fetchEntitlements, fetchMemberships, type CoreMembership } from './core.ts';
import { closeUserSockets } from './sessions.ts';
import { resolveCoreUser, syncOrgMemberships, userIdForSub, membershipCounts } from './users.ts';
import { storeEntitlements } from './entitlements.ts';

/** Store what the core said about `sub`, replacing the previous rows. */
function storeProjection(sub: string, memberships: CoreMembership[]) {
  const ts = now();
  db.transaction(() => {
    db.prepare('DELETE FROM core_memberships WHERE sub = ?').run(sub);
    const ins = db.prepare(
      'INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const m of memberships) ins.run(sub, m.org, m.org_kind, m.org_name, m.status, m.org_role, JSON.stringify(m.roles), m.membership_version, ts);
    db.prepare('INSERT INTO core_membership_syncs (sub, synced_at) VALUES (?, ?) ON CONFLICT(sub) DO UPDATE SET synced_at = excluded.synced_at').run(sub, ts);
  })();
}

/** The stored membership_version for (sub, org), or -1. */
export function storedMembershipVersion(sub: string, org: string): number {
  const r = db.prepare('SELECT membership_version FROM core_memberships WHERE sub = ? AND org_id = ?').get(sub, org) as { membership_version: number } | undefined;
  return r?.membership_version ?? -1;
}

/**
 * Fetch `sub`'s memberships from the core, store the projection and reconcile the user's workspaces. Removals close
 * the user's sockets (they reconnect and see only what they still may) and re-check open pages (4403).
 * Throws CoreError when the core can't be asked: the old projection stays (degraded mode, ADR-063).
 */
export async function syncMembershipsForSub(sub: string, userId: string | null = userIdForSub(sub)): Promise<{ added: string[]; removed: string[] }> {
  const { memberships } = await fetchMemberships(sub);
  storeProjection(sub, memberships);
  if (!userId) return { added: [], removed: [] };
  const r = syncOrgMemberships(userId, memberships);
  if (r.removed.length) {
    closeUserSockets(userId, 'Membership removed');
    accessChanged();
  }
  // Entitlements for mapped orgs we haven't cached yet (best effort; entitlement.changed keeps them current).
  const mapped = memberships
    .filter(membershipCounts)
    .map((m) => m.org)
    .filter((org) => db.prepare('SELECT 1 FROM org_workspaces WHERE org_id = ?').get(org) && !db.prepare('SELECT 1 FROM core_entitlements WHERE org_id = ?').get(org));
  if (mapped.length) {
    try {
      storeEntitlements(await fetchEntitlements(mapped));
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
  storeEntitlements(await fetchEntitlements(orgs));
}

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
  const known = userIdForSub(sub);
  if (known) return known;
  const miss = unknownMisses.get(sub);
  if (miss && Date.now() - miss < MISS_TTL_MS) return null;
  try {
    const a = await fetchAccount(sub);
    if (!a || a.status !== 'active' || !a.email) {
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
  if (!oidcHonoured()) return 0;
  const before = new Date(Date.now() - maxAgeMs).toISOString();
  const rows = db
    .prepare(
      `SELECT u.id, u.external_sub AS sub FROM users u LEFT JOIN core_membership_syncs s ON s.sub = u.external_sub
       WHERE u.external_sub IS NOT NULL AND (s.synced_at IS NULL OR s.synced_at < ?) ORDER BY s.synced_at LIMIT ?`,
    )
    .all(before, SWEEP_BATCH) as { id: string; sub: string }[];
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
