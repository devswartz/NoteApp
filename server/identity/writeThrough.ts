// The sync module's write-through half (docs/design/core-org-authority.md "Writes"): after the core answered 2xx to a
// membership write (server/identity/coreWrites.ts), this is the only code that changes the local tables, using the
// core's answer (versions included).
//
//   core    the local write is the cache update: core_memberships, then workspace_members / workspaces.name / org_workspaces
//           through the same reconcile as the sweep and the webhooks (orgSync.ts applyChanges, endNow).
//   shadow  (CORE_WRITES=1) local stays the truth: the cache is updated as above AND the local row is written the way the
//           local route did (role, removal through applyMembershipEnded, name), so a rollback to `local` loses nothing.
//
// Routes (server/routes/workspacesCore.ts) never write workspace_members, workspace_invites or workspaces.name
// themselves (pinned in tests/core-org-writes.test.ts).
import crypto from 'node:crypto';
import { now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withOrgScope, withSystemScope } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import * as wsRepo from '../data/workspaces/repo.ts';
import * as grants from '../data/grants/repo.ts';
import { publish } from '../events.ts';
import { accessChanged } from '../access.ts';
import { log } from '../log.ts';
import { createWorkspace } from '../workspaces.ts';
import { workspaceAuthority } from './authority.ts';
import { roleFromCore } from './coreDirectory.ts';
import { applyChanges, endNow } from './orgSync.ts';
import { applyMembershipEnded } from './membershipEnded.ts';

const SYNC = 'core sync';
const shadow = () => workspaceAuthority() === 'shadow';

export interface WrittenOrg {
  id: string;
  name: string | null;
  status: string;
  version: number;
}

/** Parse an Organization answer (POST /v1/orgs, PATCH /v1/orgs/{id}). */
export function parseOrgAnswer(body: unknown): WrittenOrg | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.id !== 'string' || !b.id) return null;
  return { id: b.id, name: typeof b.name === 'string' ? b.name : null, status: typeof b.status === 'string' ? b.status : 'active', version: Number(b.version) || 0 };
}

/**
 * POST /v1/orgs answered: create the workspace with id = the org id, seed it, map it (mapped_by created). Idempotent: a
 * retry (same key, the core replays the same org) finds the workspace and returns it.
 */
export async function createMappedWorkspace(o: WrittenOrg, ownerUserId: string, ownerSub: string, name: string, kind: 'team' | 'personal', icon: { icon?: string | null; icon_color?: string | null } = {}): Promise<string> {
  const ts = now();
  const created = await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      if (await repo.orgMap(tx, o.id)) return false;
      if (await repo.workspaceIdTaken(tx, o.id)) throw new Error('workspace id taken by an unmapped workspace');
      await createWorkspace(ownerUserId, name, kind === 'personal', tx, o.id);
      await wsRepo.setWorkspaceFields(tx, o.id, icon);
      await repo.insertCreatedMapping(tx, { org: o.id, workspaceId: o.id, kind, name: o.name ?? name, version: o.version, status: o.status, mappedBy: kind === 'personal' ? 'personal_new' : 'created' }, ts);
      // The owner membership the core made (version unknown here: 0, the sweep or a lookup brings the real one).
      await repo.storeMembership(tx, { sub: ownerSub, org: o.id, status: 'active', org_role: 'owner', membership_version: 0, org_kind: kind, org_name: o.name ?? name }, ts, false);
      return true;
    }),
  );
  if (created) {
    publish({ type: 'workspaces' }, { userIds: [ownerUserId] });
    log.info('workspace created for core org', { workspaceId: o.id, kind });
  }
  return o.id;
}

/** An imported workspace (POST /workspaces/import) was created with id = the new org's id: map it. */
export async function mapImportedWorkspace(x: { org: WrittenOrg; ownerSub: string; name: string }): Promise<void> {
  const ts = now();
  await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      if (await repo.orgMap(tx, x.org.id)) return;
      await repo.insertCreatedMapping(tx, { org: x.org.id, workspaceId: x.org.id, kind: 'team', name: x.org.name ?? x.name, version: x.org.version, status: x.org.status, mappedBy: 'created' }, ts);
      await repo.storeMembership(tx, { sub: x.ownerSub, org: x.org.id, status: 'active', org_role: 'owner', membership_version: 0, org_kind: 'team', org_name: x.org.name ?? x.name }, ts, false);
    }),
  );
}

/** PATCH /v1/orgs/{id} answered: the org cache, and the name (core: through applyChanges; shadow: also the local name). */
export async function applyWrittenOrg(workspaceId: string, o: WrittenOrg): Promise<void> {
  await applyChanges([], [o]);
  if (shadow() && o.name) {
    await withOrgScope(workspaceId, (db) => wsRepo.setWorkspaceFields(db, workspaceId, { name: o.name! }));
    publish({ type: 'workspaces' }, { userIds: await withOrgScope(workspaceId, (db) => wsRepo.memberIds(db, workspaceId)) });
  }
}

export interface WrittenMember {
  sub: string;
  status: string;
  org_role: string;
  membership_version: number;
  display_name: string | null;
}

/** Parse a Member answer (PATCH …/members/{sub}) or a Membership (accept). */
export function parseMemberAnswer(body: unknown, sub: string): WrittenMember | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  return {
    sub: typeof b.sub === 'string' ? b.sub : sub,
    status: typeof b.status === 'string' ? b.status : 'active',
    org_role: typeof b.org_role === 'string' ? b.org_role : 'member',
    membership_version: Number(b.membership_version) || 0,
    display_name: typeof b.display_name === 'string' ? b.display_name : null,
  };
}

/** A role change answered: cache (and in core mode workspace_members); shadow also sets the local role. */
export async function applyWrittenMember(workspaceId: string, org: string, m: WrittenMember): Promise<void> {
  await applyChanges([{ org, sub: m.sub, status: m.status, org_role: m.org_role, membership_version: m.membership_version, reason: null, display_name: m.display_name }], [], { fresh: true });
  if (!shadow()) return;
  const userId = await withSystemScope(SYNC, (db) => repo.userForSub(db, m.sub));
  if (!userId) return;
  const role = roleFromCore(m.org_role);
  const changed = await withOrgScope(workspaceId, (db) =>
    inTx(db, async (tx) => {
      const cur = await repo.memberRow(tx, workspaceId, userId);
      if (!cur) return false;
      await wsRepo.setMemberRole(tx, workspaceId, userId, role);
      return cur.role !== role;
    }),
  );
  if (changed) accessChanged();
  publish({ type: 'members', workspaceId });
  publish({ type: 'workspaces' }, { userIds: [userId] });
}

/** A removal or a leave answered (204): the membership ends now (version = the If-Match one + 1, as the core bumps it). */
export async function applyWrittenRemoval(workspaceId: string, org: string, sub: string, version: number): Promise<void> {
  await endNow(sub, org, version);
  if (!shadow()) return;
  const userId = await withSystemScope(SYNC, (db) => repo.userForSub(db, sub));
  if (userId) await applyMembershipEnded(workspaceId, userId);
  else publish({ type: 'members', workspaceId });
}

/** Ownership transferred: re-read both memberships later (the sweep); now: the new owner, the old one kept as `keepAs`. */
export async function applyWrittenTransfer(workspaceId: string, org: string, from: WrittenMember, to: WrittenMember): Promise<void> {
  await applyWrittenMember(workspaceId, org, to);
  await applyWrittenMember(workspaceId, org, from);
}

// ── Invite extras (core_invite_grants, Q4): teams and notebooks handed out when the invitee joins ──

export const emailHash = (email: string) => crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

export async function storeInviteGrants(invitationId: string, workspaceId: string, email: string, grantsJson: string, expiresAt: string | null): Promise<void> {
  await withSystemScope(SYNC, (db) => repo.storeInviteGrants(db, { invitationId, workspaceId, emailHash: emailHash(email), grants: grantsJson, expiresAt }, now()));
}

/** A resend made a new invitation: its extras move to the new id. */
export async function moveInviteGrants(fromId: string, toId: string, expiresAt: string | null): Promise<void> {
  await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      const g = await repo.inviteGrantsById(tx, fromId);
      if (!g) return;
      await repo.deleteInviteGrants(tx, fromId);
      await repo.storeInviteGrants(tx, { invitationId: toId, workspaceId: g.workspace_id, emailHash: g.email_hash, grants: g.grants, expiresAt }, now());
    }),
  );
}

export async function dropInviteGrants(invitationId: string): Promise<void> {
  await withSystemScope(SYNC, (db) => repo.deleteInviteGrants(db, invitationId));
}

/**
 * After a sign-in (and its accept-pending call and ?sub= reconcile): hand out the extras of every invitation addressed to
 * the user's email (local users.email, normalized) for workspaces they are now a member of. Expired rows are pruned.
 */
export async function applyInviteGrantsFor(userId: string): Promise<number> {
  const ts = now();
  const email = await withSystemScope(SYNC, (db) => repo.userEmail(db, userId));
  if (!email) return 0;
  const rows = await withSystemScope(SYNC, async (db) => {
    await repo.pruneInviteGrants(db, ts);
    return repo.inviteGrantsForEmail(db, emailHash(email));
  });
  let applied = 0;
  for (const r of rows) {
    const done = await withOrgScope(r.workspace_id, (db) =>
      inTx(db, async (tx) => {
        if (!(await repo.memberRow(tx, r.workspace_id, userId))) return false;
        await grants.applyInviteGrants(tx, r.workspace_id, userId, r.grants, null);
        await repo.deleteInviteGrants(tx, r.invitation_id);
        return true;
      }),
    );
    if (done) {
      applied++;
      publish({ type: 'tree', workspaceId: r.workspace_id });
      publish({ type: 'members', workspaceId: r.workspace_id });
    }
  }
  return applied;
}

/**
 * shadow + CORE_WRITES: an invitation sent through the core is accepted at the core (its sign-in auto-accept or the
 * accept-pending call); local stays the truth in shadow, so the user's live core memberships of mapped orgs that have
 * no local row are added here (mapped role) at their next web sign-in. core mode: nothing (the reconcile did it).
 */
export async function writeThroughJoins(userId: string, sub: string): Promise<number> {
  if (!shadow()) return 0;
  const rows = await withSystemScope(SYNC, (db) => repo.membershipsOfSub(db, sub));
  let added = 0;
  for (const r of rows) {
    if (r.status !== 'active') continue;
    const map = await withSystemScope(SYNC, (db) => repo.orgMap(db, r.org_id));
    if (!map || map.org_status === 'closed' || map.org_status === 'suspended') continue;
    const ok = await withOrgScope(map.workspace_id, (db) =>
      wsRepo.addMemberIfAbsent(db, { workspaceId: map.workspace_id, userId, role: roleFromCore(r.org_role), joinedAt: now() }),
    );
    if (ok) {
      added++;
      publish({ type: 'members', workspaceId: map.workspace_id });
    }
  }
  if (added) publish({ type: 'workspaces' }, { userIds: [userId] });
  return added;
}
