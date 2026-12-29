// Universal Core identity (migration 035, docs/design/core-auth-migration.md): linked accounts (users.external_sub),
// web BFF sessions, core revocations, OIDC login states, the core's memberships/entitlements projection, org →
// workspace mapping and inbound core webhook de-duplication. Callers: server/identity/*.ts.
import type { Db } from '../db.ts';
import { all, first, run, value } from '../../platform/db/raw.ts';
import type { BffSessionsTable } from '../schema.ts';
import type { Role } from '../../../shared/types.ts';

// ── Linked accounts ──

export async function userIdForSub(exec: Db, sub: string): Promise<string | null> {
  return (await value<string>(exec, 'SELECT id FROM users WHERE external_sub = ?', [sub])) ?? null;
}

/**
 * How an account relates to the core, for account deletion's confirmation method (server/identity/accountDelete.ts):
 * an account created by a core sign-in (resolveCoreUser) is linked in the same insert, so external_linked_at equals
 * created_at; an existing password account linked later has a later external_linked_at. An account that was never
 * verified before it was linked lost its password then: linkUser sets email_verified_at to external_linked_at.
 */
export async function coreLinkOf(
  exec: Db,
  userId: string,
): Promise<{ external_sub: string | null; external_linked_at: string | null; created_at: string; email_verified_at: string | null } | undefined> {
  return first(exec, 'SELECT external_sub, external_linked_at, created_at, email_verified_at FROM users WHERE id = ?', [userId]);
}

/** By email (users.email is COLLATE NOCASE: case-insensitive on SQLite; citext on Postgres). */
export async function userLinkByEmail(exec: Db, email: string): Promise<{ id: string; external_sub: string | null; email_verified_at: string | null } | undefined> {
  return first(exec, 'SELECT id, external_sub, email_verified_at FROM users WHERE email = ?', [email]);
}

/** The account's address follows the core's (server/identity/users.ts applyCoreEmail). The core verified it. */
export async function setCoreEmail(exec: Db, userId: string, email: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE users SET email = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', [email, ts, userId]);
}

/** Link `sub` to an unlinked account. True when it linked (false: someone linked it meanwhile). */
export async function linkUser(exec: Db, userId: string, sub: string, ts: string): Promise<boolean> {
  const n = await run(exec, 'UPDATE users SET external_sub = ?, external_linked_at = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND external_sub IS NULL', [
    sub,
    ts,
    ts,
    userId,
  ]);
  return n > 0;
}

export async function insertLinkedUser(
  exec: Db,
  u: { id: string; email: string; name: string; passwordHash: string; color: string; ts: string; verified: boolean; sub: string },
): Promise<void> {
  await run(exec, 'INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at, external_sub, external_linked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    u.id,
    u.email,
    u.name,
    u.passwordHash,
    u.color,
    u.ts,
    u.verified ? u.ts : null,
    u.sub,
    u.ts,
  ]);
}

/** Linked accounts whose memberships are oldest (the hourly sweep). */
export async function staleMembershipSyncs(exec: Db, before: string, limit: number): Promise<{ id: string; sub: string }[]> {
  return all(
    exec,
    `SELECT u.id, u.external_sub AS sub FROM users u LEFT JOIN core_membership_syncs s ON s.sub = u.external_sub
     WHERE u.external_sub IS NOT NULL AND (s.synced_at IS NULL OR s.synced_at < ?) ORDER BY s.synced_at LIMIT ?`,
    [before, limit],
  );
}

/** Import: link `sub` to user `userId`. 'linked' | 'already' (same sub) | 'conflict' (user or sub taken) | 'missing'. */
export async function importLink(exec: Db, userId: string, sub: string, ts: string): Promise<'linked' | 'already' | 'conflict' | 'missing'> {
  const u = await first<{ external_sub: string | null }>(exec, "SELECT external_sub FROM users WHERE id = ? AND id <> 'deleted-user'", [userId]);
  if (!u) return 'missing';
  if (u.external_sub === sub) return 'already';
  if (u.external_sub) return 'conflict';
  if (await first(exec, 'SELECT 1 AS x FROM users WHERE external_sub = ?', [sub])) return 'conflict';
  await run(exec, 'UPDATE users SET external_sub = ?, external_linked_at = ? WHERE id = ? AND external_sub IS NULL', [sub, ts, userId]);
  return 'linked';
}

export async function workspaceExists(exec: Db, workspaceId: string): Promise<boolean> {
  return !!(await first(exec, 'SELECT 1 AS x FROM workspaces WHERE id = ?', [workspaceId]));
}

// ── Orgs → workspaces ──

export async function workspaceForOrg(exec: Db, orgId: string): Promise<string | null> {
  return (await value<string>(exec, 'SELECT workspace_id FROM org_workspaces WHERE org_id = ?', [orgId])) ?? null;
}

export async function insertOrgWorkspace(exec: Db, orgId: string, workspaceId: string, orgName: string | null, ts: string): Promise<void> {
  await run(exec, 'INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at) VALUES (?, ?, ?, ?)', [orgId, workspaceId, orgName, ts]);
}

/**
 * Map an org to a workspace (POST /admin/core-links). Re-runnable: the same pair again changes nothing but the name.
 * When the org is pointed at ANOTHER workspace, what the row said about the old one does not carry over: `mapped_by`
 * (how the old mapping came about, and the erasure's `personal_erased` mark, which is the closed-org retention's proof
 * to delete) and the stored status with its clock (`org_status`, `closed_at`) are cleared. The org's status comes back
 * with the next read at the core, with a clock from then; until then the retention job does not see the row. `kind`
 * and `org_version` stay (they are about the org): a read with a lower version than the stored one is still ignored.
 */
export async function upsertOrgWorkspace(exec: Db, orgId: string, workspaceId: string, orgName: string | null, ts: string): Promise<void> {
  const moved = 'org_workspaces.workspace_id <> excluded.workspace_id';
  await run(
    exec,
    `INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(org_id) DO UPDATE SET
       mapped_by = CASE WHEN ${moved} THEN NULL ELSE org_workspaces.mapped_by END,
       org_status = CASE WHEN ${moved} THEN NULL ELSE org_workspaces.org_status END,
       closed_at = CASE WHEN ${moved} THEN NULL ELSE org_workspaces.closed_at END,
       workspace_id = excluded.workspace_id, org_name = excluded.org_name`,
    [orgId, workspaceId, orgName, ts],
  );
}

export async function orgMembership(exec: Db, workspaceId: string, userId: string): Promise<{ role: Role; via_org: string | null } | undefined> {
  return first(exec, 'SELECT role, via_org FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, userId]);
}

export async function setMemberViaOrg(exec: Db, workspaceId: string, userId: string, orgId: string): Promise<void> {
  await run(exec, 'UPDATE workspace_members SET via_org = ? WHERE workspace_id = ? AND user_id = ?', [orgId, workspaceId, userId]);
}

export async function insertOrgMember(exec: Db, workspaceId: string, userId: string, role: Role, ts: string, orgId: string): Promise<void> {
  await run(exec, 'INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, via_org) VALUES (?, ?, ?, ?, ?)', [workspaceId, userId, role, ts, orgId]);
}

export async function setMemberRole(exec: Db, workspaceId: string, userId: string, role: Role): Promise<void> {
  await run(exec, 'UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?', [role, workspaceId, userId]);
}

export async function orgDerivedMemberships(exec: Db, userId: string): Promise<{ workspace_id: string; role: Role }[]> {
  return all(exec, 'SELECT workspace_id, role FROM workspace_members WHERE user_id = ? AND via_org IS NOT NULL', [userId]);
}

export async function deleteMember(exec: Db, workspaceId: string, userId: string): Promise<void> {
  await run(exec, 'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, userId]);
}

// ── Memberships / entitlements projection ──

export interface MembershipProjection {
  org: string;
  org_kind: string | null;
  org_name: string | null;
  status: string;
  org_role: string;
  roles: string[];
  membership_version: number;
}

/** Replace the stored memberships of `sub` (call inside a transaction). */
export async function replaceMemberships(exec: Db, sub: string, memberships: MembershipProjection[], ts: string): Promise<void> {
  await run(exec, 'DELETE FROM core_memberships WHERE sub = ?', [sub]);
  for (const m of memberships)
    await run(
      exec,
      'INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [sub, m.org, m.org_kind, m.org_name, m.status, m.org_role, JSON.stringify(m.roles), m.membership_version, ts],
    );
  await run(exec, 'INSERT INTO core_membership_syncs (sub, synced_at) VALUES (?, ?) ON CONFLICT(sub) DO UPDATE SET synced_at = excluded.synced_at', [sub, ts]);
}

export async function membershipVersion(exec: Db, sub: string, org: string): Promise<number> {
  return (await value<number>(exec, 'SELECT membership_version FROM core_memberships WHERE sub = ? AND org_id = ?', [sub, org])) ?? -1;
}

/** Mapped orgs (org_workspaces) among `orgs` whose entitlements aren't cached yet. */
export async function mappedOrgsWithoutEntitlements(exec: Db, orgs: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const org of orgs)
    if ((await first(exec, 'SELECT 1 AS x FROM org_workspaces WHERE org_id = ?', [org])) && !(await first(exec, 'SELECT 1 AS x FROM core_entitlements WHERE org_id = ?', [org])))
      out.push(org);
  return out;
}

/** Store one org's entitlements unless the stored version is the same or newer. */
export async function upsertEntitlements(exec: Db, e: { org: string; plan: string | null; version: number; values: unknown }, ts: string): Promise<void> {
  await run(
    exec,
    `INSERT INTO core_entitlements (org_id, plan, version, ent_values, synced_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(org_id) DO UPDATE SET plan = excluded.plan, version = excluded.version, ent_values = excluded.ent_values, synced_at = excluded.synced_at
     WHERE excluded.version > core_entitlements.version`,
    [e.org, e.plan, e.version, JSON.stringify(e.values), ts],
  );
}

export async function entitlementVersion(exec: Db, org: string): Promise<number> {
  return (await value<number>(exec, 'SELECT version FROM core_entitlements WHERE org_id = ?', [org])) ?? -1;
}

export async function workspaceEntitlementValues(exec: Db, workspaceId: string): Promise<string | undefined> {
  return value<string>(exec, 'SELECT e.ent_values FROM org_workspaces o JOIN core_entitlements e ON e.org_id = o.org_id WHERE o.workspace_id = ?', [workspaceId]);
}

// ── OIDC login states (web sign-in in progress) ──

export interface LoginStateRow {
  state_hash: string;
  browser_hash: string;
  verifier: string;
  nonce: string;
  return_to: string;
  expires_at: string;
}

export async function insertLoginState(exec: Db, s: LoginStateRow & { created_at: string }): Promise<void> {
  await run(exec, 'INSERT INTO oidc_login_states (state_hash, browser_hash, verifier, nonce, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    s.state_hash,
    s.browser_hash,
    s.verifier,
    s.nonce,
    s.return_to,
    s.created_at,
    s.expires_at,
  ]);
}

/** Read and delete a login state (single use). */
export async function takeLoginState(exec: Db, stateHash: string): Promise<LoginStateRow | undefined> {
  const row = await first<LoginStateRow>(exec, 'SELECT * FROM oidc_login_states WHERE state_hash = ?', [stateHash]);
  if (row) await run(exec, 'DELETE FROM oidc_login_states WHERE state_hash = ?', [row.state_hash]);
  return row;
}

// ── Web (BFF) sessions ──

export type BffSessionRow = Omit<BffSessionsTable, 'token_hash' | 'user_agent'>;

export async function insertBffSession(exec: Db, s: BffSessionsTable): Promise<void> {
  await run(
    exec,
    `INSERT INTO bff_sessions (id, token_hash, user_id, core_sub, core_sid, refresh_enc, id_token_enc, access_expires_at, claims, user_agent, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [s.id, s.token_hash, s.user_id, s.core_sub, s.core_sid, s.refresh_enc, s.id_token_enc, s.access_expires_at, s.claims, s.user_agent, s.created_at, s.last_seen_at, s.expires_at],
  );
}

/**
 * Keep at most `max` live (not revoked, not expired) sessions for `userId`: delete the ones used longest ago
 * (last_seen_at, then created_at), so the newest `max` survive. Returns how many were deleted.
 */
export async function evictExcessBffSessions(exec: Db, userId: string, max: number, nowIso: string): Promise<number> {
  const live = await all<{ id: string }>(
    exec,
    'SELECT id FROM bff_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC, created_at DESC, id DESC',
    [userId, nowIso],
  );
  const doomed = live.slice(Math.max(1, max)).map((r) => r.id);
  for (const id of doomed) {
    await run(exec, 'DELETE FROM bff_sessions WHERE id = ?', [id]);
    await run(exec, 'DELETE FROM lock_unlocks WHERE family_id = ?', [`bff:${id}`]);
  }
  return doomed.length;
}

export async function bffSessionByHash(exec: Db, tokenHash: string): Promise<BffSessionRow | undefined> {
  return first(exec, 'SELECT * FROM bff_sessions WHERE token_hash = ?', [tokenHash]);
}

export async function bffSession(exec: Db, id: string): Promise<BffSessionRow | undefined> {
  return first(exec, 'SELECT * FROM bff_sessions WHERE id = ?', [id]);
}

/** After a refresh: the rotated refresh token and the new access expiry (only while the session is live). */
export async function setBffRefreshed(exec: Db, id: string, refreshEnc: string | null, accessExpiresAt: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE bff_sessions SET refresh_enc = ?, access_expires_at = ?, last_seen_at = ? WHERE id = ? AND revoked_at IS NULL', [refreshEnc, accessExpiresAt, ts, id]);
}

export async function setBffClaims(exec: Db, id: string, claims: string): Promise<void> {
  await run(exec, 'UPDATE bff_sessions SET claims = ? WHERE id = ?', [claims, id]);
}

export async function touchBffSession(exec: Db, id: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE bff_sessions SET last_seen_at = ? WHERE id = ?', [ts, id]);
}

/** Revoke one live session and forget its locked-page unlocks. True when it was live. */
export async function revokeBffSession(exec: Db, id: string, ts: string): Promise<boolean> {
  const n = await run(exec, 'UPDATE bff_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [ts, id]);
  await run(exec, 'DELETE FROM lock_unlocks WHERE family_id = ?', [`bff:${id}`]);
  return n > 0;
}

/** The live web sessions of `sub` (and `sid`, when given: that sign-in, or sessions that don't know theirs). */
export async function liveBffSessionIds(exec: Db, sub: string, sid: string | null): Promise<string[]> {
  const rows = sid
    ? await all<{ id: string }>(exec, 'SELECT id FROM bff_sessions WHERE core_sub = ? AND (core_sid = ? OR core_sid IS NULL) AND revoked_at IS NULL', [sub, sid])
    : await all<{ id: string }>(exec, 'SELECT id FROM bff_sessions WHERE core_sub = ? AND revoked_at IS NULL', [sub]);
  return rows.map((r) => r.id);
}

export async function subForCoreSid(exec: Db, sid: string): Promise<string | null> {
  return (await value<string>(exec, 'SELECT core_sub FROM bff_sessions WHERE core_sid = ? LIMIT 1', [sid])) ?? null;
}

// ── Revocations ──

export async function insertRevocation(exec: Db, sub: string, sid: string | null, ts: string): Promise<void> {
  await run(exec, 'INSERT INTO core_revocations (sub, sid, revoked_at) VALUES (?, ?, ?)', [sub, sid, ts]);
}

/** A revocation of `sub` at or after `iat`: of `sid` or account-wide (sid given), or any / account-wide only. */
export async function revokedSince(exec: Db, sub: string, iat: string, opts: { sid?: string; anySid?: boolean }): Promise<boolean> {
  if (opts.sid) return !!(await first(exec, 'SELECT 1 AS x FROM core_revocations WHERE sub = ? AND (sid IS NULL OR sid = ?) AND revoked_at >= ? LIMIT 1', [sub, opts.sid, iat]));
  return !!(await first(exec, `SELECT 1 AS x FROM core_revocations WHERE sub = ? ${opts.anySid ? '' : 'AND sid IS NULL '}AND revoked_at >= ? LIMIT 1`, [sub, iat]));
}

// ── Inbound core webhooks ──

export async function coreWebhookSeen(exec: Db, id: string): Promise<boolean> {
  return !!(await first(exec, 'SELECT 1 AS x FROM core_webhook_events WHERE id = ?', [id]));
}

export async function recordCoreWebhook(exec: Db, id: string, type: string, ts: string): Promise<void> {
  await run(exec, 'INSERT INTO core_webhook_events (id, type, received_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [id, type, ts]);
}

// ── Housekeeping ──

export async function pruneIdentity(exec: Db, p: { nowIso: string; hourAgo: string; weekAgo: string; webhookCutoff: string }): Promise<void> {
  await run(exec, 'DELETE FROM core_revocations WHERE revoked_at < ?', [p.hourAgo]);
  await run(exec, 'DELETE FROM oidc_login_states WHERE expires_at < ?', [p.nowIso]);
  await run(exec, 'DELETE FROM bff_sessions WHERE expires_at < ? OR revoked_at < ?', [p.nowIso, p.weekAgo]);
  await run(exec, 'DELETE FROM core_webhook_events WHERE received_at < ?', [p.webhookCutoff]);
}
