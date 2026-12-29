// The core org authority's tables (migration 039, docs/design/core-org-authority.md): the membership cache
// (core_memberships), the workspace <-> org map and org cache (org_workspaces), the delta token (core_sync_state), the
// webhook inbox (core_webhook_events), ignored orgs, the shadow mismatch log and the cutover snapshot.
// Callers: server/identity/orgSync.ts, webhookInbox.ts, shadow.ts, cutover.ts.
import type { Db } from '../db.ts';
import { all, column, first, run, value } from '../../platform/db/raw.ts';
import type { Role } from '../../../shared/types.ts';

export interface CacheMembership {
  sub: string;
  org: string;
  status: string;
  org_role: string;
  membership_version: number;
  org_kind?: string | null;
  org_name?: string | null;
  display_name?: string | null;
}

export interface CachedMembershipRow {
  sub: string;
  org_id: string;
  org_kind: string | null;
  status: string;
  org_role: string;
  membership_version: number;
  display_name: string | null;
  synced_at: string;
}

/**
 * Store one membership in the cache. `newer` (deltas, webhooks): only when its version is above the stored one
 * ("ignore <= stored"); otherwise (a fresh read: ?sub=, point lookup) also at the same version. True when written.
 */
export async function storeMembership(exec: Db, m: CacheMembership, ts: string, newer: boolean): Promise<boolean> {
  const n = await run(
    exec,
    `INSERT INTO core_memberships (sub, org_id, org_kind, org_name, status, org_role, roles, membership_version, synced_at, display_name)
     VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)
     ON CONFLICT(sub, org_id) DO UPDATE SET
       org_kind = COALESCE(excluded.org_kind, core_memberships.org_kind),
       org_name = COALESCE(excluded.org_name, core_memberships.org_name),
       status = excluded.status, org_role = excluded.org_role, roles = '[]',
       membership_version = excluded.membership_version, synced_at = excluded.synced_at,
       display_name = COALESCE(excluded.display_name, core_memberships.display_name)
     WHERE excluded.membership_version ${newer ? '>' : '>='} core_memberships.membership_version`,
    [m.sub, m.org, m.org_kind ?? null, m.org_name ?? null, m.status, m.org_role, m.membership_version, ts, m.display_name ?? null],
  );
  return n > 0;
}

/** Mark a cached membership ended (keeps the row and its version, so an older repeat can't revive it). */
export async function endMembership(exec: Db, sub: string, org: string, ts: string, version?: number): Promise<boolean> {
  const n = await run(
    exec,
    `UPDATE core_memberships SET status = 'ended', synced_at = ?, membership_version = MAX(membership_version, ?)
     WHERE sub = ? AND org_id = ? AND (status <> 'ended' OR membership_version < ?)`,
    [ts, version ?? 0, sub, org, version ?? 0],
  );
  return n > 0;
}

/** The role of an ended membership, as the core stated it or as it follows from the org's kind (orgSync endedRole). */
export async function setMembershipRole(exec: Db, sub: string, org: string, role: string): Promise<void> {
  await run(exec, "UPDATE core_memberships SET org_role = ? WHERE sub = ? AND org_id = ? AND status = 'ended'", [role, sub, org]);
}

/** A repeat of a known state: only mark it as seen now (a full read ends rows it did not list). */
export async function touchMembership(exec: Db, sub: string, org: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE core_memberships SET synced_at = ? WHERE sub = ? AND org_id = ?', [ts, sub, org]);
}

export const membershipRow = (exec: Db, sub: string, org: string) =>
  first<CachedMembershipRow>(exec, 'SELECT sub, org_id, org_kind, status, org_role, membership_version, display_name, synced_at FROM core_memberships WHERE sub = ? AND org_id = ?', [sub, org]);

export const membershipsOfSub = (exec: Db, sub: string) =>
  all<CachedMembershipRow>(exec, 'SELECT sub, org_id, org_kind, status, org_role, membership_version, display_name, synced_at FROM core_memberships WHERE sub = ?', [sub]);

export const membershipsOfOrg = (exec: Db, org: string) =>
  all<CachedMembershipRow>(exec, 'SELECT sub, org_id, org_kind, status, org_role, membership_version, display_name, synced_at FROM core_memberships WHERE org_id = ?', [org]);

/** Live rows not refreshed since `before` (a full read did not list them): they are no longer visible. */
export const membershipsNotSeenSince = (exec: Db, before: string) =>
  all<{ sub: string; org_id: string }>(exec, "SELECT sub, org_id FROM core_memberships WHERE status <> 'ended' AND synced_at < ?", [before]);

/**
 * Mapped orgs with active members who have no Notivelo account and no display name yet (deltas carry no names; the
 * member list does). '' marks "the core has none" so it is not asked again.
 */
export const orgsMissingDisplayNames = (exec: Db, limit: number) =>
  column<string>(
    exec,
    `SELECT DISTINCT c.org_id FROM core_memberships c JOIN org_workspaces o ON o.org_id = c.org_id
     WHERE c.status = 'active' AND c.display_name IS NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.external_sub = c.sub)
     ORDER BY c.org_id LIMIT ?`,
    [limit],
  );

export async function setDisplayName(exec: Db, sub: string, org: string, name: string): Promise<void> {
  await run(exec, 'UPDATE core_memberships SET display_name = ? WHERE sub = ? AND org_id = ?', [name, sub, org]);
}

/** Orgs with a live cached membership but no workspace (candidates for auto-create, Q12). */
export const unmappedLiveOrgs = (exec: Db, limit: number) =>
  column<string>(
    exec,
    `SELECT DISTINCT c.org_id FROM core_memberships c
     WHERE c.status = 'active' AND NOT EXISTS (SELECT 1 FROM org_workspaces o WHERE o.org_id = c.org_id)
       AND NOT EXISTS (SELECT 1 FROM core_ignored_orgs i WHERE i.org_id = c.org_id) ORDER BY c.org_id LIMIT ?`,
    [limit],
  );

// ── Orgs ↔ workspaces ──

export interface OrgMapRow {
  org_id: string;
  workspace_id: string;
  kind: string | null;
  org_version: number | null;
  org_status: string | null;
  closed_at?: string | null;
}

export const orgMap = (exec: Db, org: string) =>
  first<OrgMapRow>(exec, 'SELECT org_id, workspace_id, kind, org_version, org_status, closed_at FROM org_workspaces WHERE org_id = ?', [org]);

export const orgMapOfWorkspace = (exec: Db, workspaceId: string) =>
  first<OrgMapRow>(exec, 'SELECT org_id, workspace_id, kind, org_version, org_status, closed_at FROM org_workspaces WHERE workspace_id = ?', [workspaceId]);

/** Org map rows of several workspaces (GET /workspaces: orgId, orgVersion, kind). */
export const orgMapsOfWorkspaces = (exec: Db, workspaceIds: string[]) =>
  workspaceIds.length
    ? all<OrgMapRow>(exec, `SELECT org_id, workspace_id, kind, org_version, org_status, closed_at FROM org_workspaces WHERE workspace_id IN (${workspaceIds.map(() => '?').join(', ')})`, workspaceIds)
    : Promise.resolve([] as OrgMapRow[]);

export const mappedOrgIds = (exec: Db) => column<string>(exec, 'SELECT org_id FROM org_workspaces ORDER BY org_id', []);

/**
 * The retention clock (migration 040, server/identity/orgRetention.ts) lives only while the org is closed. One rule
 * for every write of org_status: entering `closed` starts it (the core's closed_at when it gave one, else now);
 * closed → closed keeps it (a repeat never restarts it); any other status clears it, so a later closing counts its own
 * 30 days. Parameters: the new status, then the start time twice.
 */
const CLOCK_SQL = "closed_at = CASE WHEN ? <> 'closed' THEN NULL WHEN org_status = 'closed' THEN COALESCE(closed_at, ?) ELSE ? END";

/** Where a clock starts: the core's closed_at, or now without one; a closed_at in the future counts as now. */
const clockStart = (closedAt: string | null | undefined, ts: string) => (closedAt && closedAt < ts ? closedAt : ts);

/**
 * Update the org cache when `version` is above the stored one (an older or repeated event changes nothing, the clock
 * included). `closedAt`: the core's closed_at for a closing, when it gave one. Returns the previous row when it changed.
 */
export async function applyOrgInfo(exec: Db, o: { id: string; name: string | null; status: string; version: number }, ts: string, closedAt?: string | null): Promise<OrgMapRow | null> {
  const cur = await orgMap(exec, o.id);
  if (!cur) return null;
  if (cur.org_version !== null && Number(cur.org_version) >= o.version) return null;
  const start = clockStart(closedAt, ts);
  await run(exec, `UPDATE org_workspaces SET org_version = ?, org_status = ?, org_name = COALESCE(?, org_name), synced_at = ?, ${CLOCK_SQL} WHERE org_id = ?`, [o.version, o.status, o.name, ts, o.status, start, start, o.id]);
  return cur;
}

/** Set the status without a version (a fresh read, or one of our own markers). The clock follows CLOCK_SQL. */
export async function setOrgStatus(exec: Db, org: string, status: string, ts: string, closedAt?: string | null): Promise<void> {
  await run(exec, ...setOrgStatusSql(org, status, ts, closedAt));
}
/** setOrgStatus as statement and parameters (also run as written by tests/closed-org-retention-race-pg.test.ts). */
export const setOrgStatusSql = (org: string, status: string, ts: string, closedAt?: string | null): [string, unknown[]] => {
  const start = clockStart(closedAt, ts);
  return [`UPDATE org_workspaces SET org_status = ?, synced_at = ?, ${CLOCK_SQL} WHERE org_id = ?`, [status, ts, status, start, start, org]];
};

/** Workspaces whose org closed before `cutoff` (the retention job; a deleted workspace takes its map row with it). */
export const closedDue = (exec: Db, cutoff: string, limit: number) =>
  all<{ org_id: string; workspace_id: string; closed_at: string; kind: string | null; org_version: number | null }>(
    exec,
    `SELECT org_id, workspace_id, closed_at, kind, org_version FROM org_workspaces
     WHERE org_status = 'closed' AND closed_at IS NOT NULL AND closed_at <= ? ORDER BY closed_at, org_id LIMIT ?`,
    [cutoff, limit],
  );

/**
 * The retention job, first statement of its deleting transaction: true only when the org is still closed, with the same
 * closed_at the job decided on, and still due. The write also takes the row's lock, so a reopening that commits first
 * makes this false and one that comes later waits for the deletion.
 */
export async function claimClosedDue(exec: Db, org: string, workspaceId: string, closedAt: string, cutoff: string): Promise<boolean> {
  return (await run(exec, ...claimClosedDueSql(org, workspaceId, closedAt, cutoff))) === 1;
}
/** claimClosedDue as statement and parameters (also run as written by tests/closed-org-retention-race-pg.test.ts). */
export const claimClosedDueSql = (org: string, workspaceId: string, closedAt: string, cutoff: string): [string, unknown[]] => [
  "UPDATE org_workspaces SET synced_at = synced_at WHERE org_id = ? AND workspace_id = ? AND org_status = 'closed' AND closed_at = ? AND closed_at <= ?",
  [org, workspaceId, closedAt, cutoff],
];

/** The core reports a later closed_at than the one held for a closed org: the clock runs from the later one. */
export async function moveClosedAtLater(exec: Db, org: string, from: string, to: string): Promise<boolean> {
  return (await run(exec, "UPDATE org_workspaces SET closed_at = ? WHERE org_id = ? AND org_status = 'closed' AND closed_at = ? AND closed_at < ?", [to, org, from, to])) === 1;
}

/** Closed orgs without a clock (rows written before the clock followed every way of closing): the job gives them one. */
export const closedWithoutClock = (exec: Db, limit: number) =>
  all<{ org_id: string; workspace_id: string; org_version: number | null }>(
    exec,
    "SELECT org_id, workspace_id, org_version FROM org_workspaces WHERE org_status = 'closed' AND closed_at IS NULL ORDER BY org_id LIMIT ?",
    [limit],
  );

/** The org ids of mapping rows that match `ids` without regard to case (the operator's hold, retentionHold.ts). `ids` in lower case. */
export const orgIdsMatching = async (exec: Db, ids: string[]) =>
  ids.length ? column<string>(exec, `SELECT org_id FROM org_workspaces WHERE lower(org_id) IN (${ids.map(() => '?').join(', ')})`, ids) : [];

/** Start the clock of a closed org that has none. Never replaces one. */
export async function startClosedClock(exec: Db, org: string, closedAt: string): Promise<boolean> {
  return (await run(exec, "UPDATE org_workspaces SET closed_at = ? WHERE org_id = ? AND org_status = 'closed' AND closed_at IS NULL", [closedAt, org])) === 1;
}

/** Never map or auto-create this org again (closed and deleted, or an operator's word). */
export async function ignoreOrg(exec: Db, org: string, reason: string, ts: string): Promise<void> {
  await run(exec, 'INSERT INTO core_ignored_orgs (org_id, reason, created_at) VALUES (?, ?, ?) ON CONFLICT (org_id) DO NOTHING', [org, reason, ts]);
}

/** A workspace Notivelo created at the core (POST /v1/orgs: mapped_by created) or for a personal org (kind personal). */
export async function insertCreatedMapping(exec: Db, m: { org: string; workspaceId: string; kind: 'team' | 'personal'; name: string | null; version: number; status: string; mappedBy: string }, ts: string): Promise<void> {
  await run(
    exec,
    'INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [m.org, m.workspaceId, m.name, ts, m.kind, m.version, m.status, m.mappedBy, ts],
  );
}

/** The workspace ids a user created (personal-workspace rule for new core users). */

// ── Invite extras (core_invite_grants, Q4) ──

export async function storeInviteGrants(exec: Db, g: { invitationId: string; workspaceId: string; emailHash: string; grants: string; expiresAt: string | null }, ts: string): Promise<void> {
  await run(
    exec,
    `INSERT INTO core_invite_grants (invitation_id, workspace_id, email_hash, grants, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (invitation_id) DO UPDATE SET grants = excluded.grants, expires_at = excluded.expires_at`,
    [g.invitationId, g.workspaceId, g.emailHash, g.grants, g.expiresAt, ts],
  );
}
export const inviteGrantsById = (exec: Db, invitationId: string) =>
  first<{ invitation_id: string; workspace_id: string; email_hash: string; grants: string; expires_at: string | null }>(exec, 'SELECT invitation_id, workspace_id, email_hash, grants, expires_at FROM core_invite_grants WHERE invitation_id = ?', [invitationId]);
export const inviteGrantsForEmail = (exec: Db, emailHash: string) =>
  all<{ invitation_id: string; workspace_id: string; grants: string; expires_at: string | null }>(exec, 'SELECT invitation_id, workspace_id, grants, expires_at FROM core_invite_grants WHERE email_hash = ? ORDER BY created_at', [emailHash]);
export async function deleteInviteGrants(exec: Db, invitationId: string): Promise<void> {
  await run(exec, 'DELETE FROM core_invite_grants WHERE invitation_id = ?', [invitationId]);
}
export async function pruneInviteGrants(exec: Db, ts: string): Promise<void> {
  await run(exec, 'DELETE FROM core_invite_grants WHERE expires_at IS NOT NULL AND expires_at < ?', [ts]);
}

export async function insertAutoMapping(exec: Db, org: string, workspaceId: string, kind: string, name: string | null, version: number, status: string, ts: string): Promise<void> {
  await run(
    exec,
    "INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, mapped_by, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'auto', ?)",
    [org, workspaceId, name, ts, kind, version, status, ts],
  );
}

export const orgIgnored = async (exec: Db, org: string) => !!(await first(exec, 'SELECT 1 AS x FROM core_ignored_orgs WHERE org_id = ?', [org]));
export const workspaceIdTaken = async (exec: Db, id: string) => !!(await first(exec, 'SELECT 1 AS x FROM workspaces WHERE id = ?', [id]));

export async function setWorkspaceName(exec: Db, workspaceId: string, name: string): Promise<boolean> {
  return (await run(exec, 'UPDATE workspaces SET name = ? WHERE id = ? AND name <> ?', [name, workspaceId, name])) > 0;
}

// ── The access read model (workspace_members) in core mode ──

export const memberRow = (exec: Db, workspaceId: string, userId: string) =>
  first<{ role: Role; via_org: string | null; membership_version: number | null; synced_at: string | null }>(
    exec,
    'SELECT role, via_org, membership_version, synced_at FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
    [workspaceId, userId],
  );

export async function upsertCoreMember(exec: Db, workspaceId: string, userId: string, role: Role, org: string, version: number, ts: string): Promise<'added' | 'changed' | 'same'> {
  const cur = await memberRow(exec, workspaceId, userId);
  if (!cur) {
    await run(exec, 'INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, via_org, membership_version, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      workspaceId,
      userId,
      role,
      ts,
      org,
      version,
      ts,
    ]);
    return 'added';
  }
  await run(exec, 'UPDATE workspace_members SET role = ?, via_org = ?, membership_version = ?, synced_at = ? WHERE workspace_id = ? AND user_id = ?', [role, org, version, ts, workspaceId, userId]);
  return cur.role === role ? 'same' : 'changed';
}

/** Confirmed fresh by a point lookup (same version as stored). */
export async function touchMember(exec: Db, workspaceId: string, userId: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE workspace_members SET synced_at = ? WHERE workspace_id = ? AND user_id = ?', [ts, workspaceId, userId]);
}

/** Only the access row (a suspended membership: no access, but grants and teams stay for when it is lifted). */
export async function deleteMemberOnly(exec: Db, workspaceId: string, userId: string): Promise<boolean> {
  return (await run(exec, 'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, userId])) > 0;
}

export const membersOfWorkspace = (exec: Db, workspaceId: string) =>
  all<{ user_id: string; role: Role }>(exec, 'SELECT user_id, role FROM workspace_members WHERE workspace_id = ?', [workspaceId]);

/** Core members of an org with no Notivelo account (no users.external_sub = sub), for member lists (Q13). */
export const coreOnlyMembers = (exec: Db, org: string) =>
  all<{ sub: string; display_name: string | null; org_role: string; membership_version: number | null }>(
    exec,
    `SELECT c.sub, c.display_name, c.org_role, c.membership_version FROM core_memberships c
     WHERE c.org_id = ? AND c.status = 'active' AND NOT EXISTS (SELECT 1 FROM users u WHERE u.external_sub = c.sub) ORDER BY c.display_name, c.sub`,
    [org],
  );

export const userSub = (exec: Db, userId: string) => value<string | null>(exec, 'SELECT external_sub FROM users WHERE id = ?', [userId]);
export const userForSub = (exec: Db, sub: string) => value<string>(exec, 'SELECT id FROM users WHERE external_sub = ?', [sub]);

// ── Sync state ──

export const syncToken = (exec: Db, name = 'memberships') => first<{ sync_token: string; updated_at: string; last_full_at: string | null }>(exec, 'SELECT sync_token, updated_at, last_full_at FROM core_sync_state WHERE name = ?', [name]);

export async function storeSyncToken(exec: Db, token: string, ts: string, full: boolean, name = 'memberships'): Promise<void> {
  await run(
    exec,
    `INSERT INTO core_sync_state (name, sync_token, updated_at, last_full_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET sync_token = excluded.sync_token, updated_at = excluded.updated_at, last_full_at = COALESCE(excluded.last_full_at, core_sync_state.last_full_at)`,
    [name, token, ts, full ? ts : null],
  );
}

// ── Webhook inbox ──

export interface InboxRow {
  id: string;
  type: string;
  payload: string;
  org_id: string | null;
  subject: string | null;
  attempts: number;
}

/** Insert a verified event. False when the id was already there (a duplicate delivery). */
export async function insertInbox(exec: Db, e: { id: string; type: string; payload: string; org: string | null; subject: string | null }, ts: string): Promise<boolean> {
  const n = await run(
    exec,
    "INSERT INTO core_webhook_events (id, type, received_at, payload, org_id, subject, status, attempts, next_attempt_at) VALUES (?, ?, ?, ?, ?, ?, 'received', 0, ?) ON CONFLICT DO NOTHING",
    [e.id, e.type, ts, e.payload, e.org, e.subject, ts],
  );
  return n > 0;
}

export const dueInbox = (exec: Db, ts: string, limit: number) =>
  all<InboxRow>(
    exec,
    "SELECT id, type, payload, org_id, subject, attempts FROM core_webhook_events WHERE status = 'received' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY received_at, id LIMIT ?",
    [ts, limit],
  );

export async function finishInbox(exec: Db, id: string, status: 'applied' | 'ignored' | 'failed', ts: string, error: string | null = null): Promise<void> {
  await run(exec, 'UPDATE core_webhook_events SET status = ?, processed_at = ?, error = ?, attempts = attempts + 1 WHERE id = ?', [status, ts, error, id]);
}

export async function retryInbox(exec: Db, id: string, next: string, error: string): Promise<void> {
  await run(exec, 'UPDATE core_webhook_events SET attempts = attempts + 1, next_attempt_at = ?, error = ? WHERE id = ?', [next, error, id]);
}

export const inboxCounts = (exec: Db) => all<{ status: string | null; n: number }>(exec, 'SELECT status, COUNT(*) AS n FROM core_webhook_events GROUP BY status', []);

// ── Shadow mismatches ──

export interface Mismatch {
  source: string;
  kind: string;
  workspace_id: string | null;
  org_id: string | null;
  user_id: string | null;
  sub: string | null;
  local: string | null;
  core: string | null;
}

/** Log a mismatch unless the same one (kind, workspace, user) is already open. True when a row was added. */
export async function logMismatch(exec: Db, id: string, m: Mismatch, ts: string): Promise<boolean> {
  const open = await first(
    exec,
    'SELECT 1 AS x FROM workspace_authority_mismatches WHERE kind = ? AND workspace_id IS ? AND user_id IS ? AND resolved_at IS NULL',
    [m.kind, m.workspace_id, m.user_id],
  );
  if (open) return false;
  await run(
    exec,
    'INSERT INTO workspace_authority_mismatches (id, detected_at, source, kind, workspace_id, org_id, user_id, sub, local, core) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, ts, m.source, m.kind, m.workspace_id, m.org_id, m.user_id, m.sub, m.local, m.core],
  );
  return true;
}

/** The (workspace, user) pair agrees now: close its open mismatches. */
export async function resolveMismatches(exec: Db, workspaceId: string, userId: string, ts: string): Promise<void> {
  await run(exec, 'UPDATE workspace_authority_mismatches SET resolved_at = ? WHERE workspace_id = ? AND user_id = ? AND resolved_at IS NULL', [ts, workspaceId, userId]);
}

export const openMismatchCounts = (exec: Db) =>
  all<{ kind: string; n: number }>(exec, 'SELECT kind, COUNT(*) AS n FROM workspace_authority_mismatches WHERE resolved_at IS NULL GROUP BY kind ORDER BY kind', []);

/** The local email of a user (core_invite_grants match by its normalized hash). */
export const userEmail = (exec: Db, userId: string) => value<string>(exec, 'SELECT email FROM users WHERE id = ?', [userId]);
export const userName = (exec: Db, userId: string) => value<string>(exec, 'SELECT name FROM users WHERE id = ?', [userId]);

/** core_write_log: the workspace a create_workspace made (its id is the new org id). */
export async function setWriteLogWorkspace(exec: Db, key: string, workspaceId: string): Promise<void> {
  await run(exec, 'UPDATE core_write_log SET workspace_id = ? WHERE idempotency_key = ?', [workspaceId, key]);
}
