// Workspace and membership writes when the identity core is the authority (docs/design/core-org-authority.md
// "Writes"; Church Platform change spec §4). server/routes/workspaces.ts dispatches here first thing in each write route
// when coreWritesActive() (`core`, or `shadow` with CORE_WRITES=1). Every change goes to the core first
// (server/identity/coreWrites.ts, logged in core_write_log); only after a 2xx does the sync module
// (server/identity/writeThrough.ts, orgSync.ts) change local tables, from the core's answer. This file never writes
// workspace_members, workspace_invites or workspaces.name itself (tests/core-org-writes.test.ts checks it). Workspace
// icon and colour stay local; teams and notebook grants of an invitation are kept in core_invite_grants until the
// invitee joins. Notivelo's own invite mailer is not used here.
import type { Request } from 'express';
import { withAccountScope, withOrgScope, withSystemScope, type Db } from '../data/db.ts';
import { requireRole } from '../data/access/repo.ts';
import * as repo from '../data/workspaces/repo.ts';
import * as authorityRepo from '../data/coreAuthority/repo.ts';
import * as locks from '../data/locks/repo.ts';
import { HttpError, param, str } from '../http.ts';
import { publish } from '../events.ts';
import { publicUrl } from '../workspaces.ts';
import { actionKey, coreOrgPageUrl, coreUserGet, coreWrite, requireWebSession } from '../identity/coreWrites.ts';
import { coreRoleOf, fetchMember, fetchOrg, roleFromCore } from '../identity/coreDirectory.ts';
import { ensureFreshMembership, refreshOrg } from '../identity/orgSync.ts';
import {
  applyWrittenMember,
  applyWrittenOrg,
  applyWrittenRemoval,
  createMappedWorkspace,
  dropInviteGrants,
  moveInviteGrants,
  parseMemberAnswer,
  parseOrgAnswer,
  storeInviteGrants,
} from '../identity/writeThrough.ts';
import type { PendingInvite, Role } from '../../shared/types.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const enc = encodeURIComponent;

async function orgOf(db: Db, wsId: string): Promise<authorityRepo.OrgMapRow> {
  const map = await authorityRepo.orgMapOfWorkspace(db, wsId);
  if (!map) throw new HttpError(409, 'This workspace is not linked to an organisation yet. Ask support.', 'workspace_not_mapped');
  return map;
}

const subOf = async (db: Db, userId: string) => {
  const sub = await authorityRepo.userSub(db, userId);
  if (!sub) throw new HttpError(409, 'This account is not linked to its sign-in yet. Sign out and in again.', 'account_not_linked');
  return sub;
};

/** A member route's `:userId`: a local user id, or `sub:<sub>` for a member who never signed in to Notivelo (Q13). */
async function targetOf(db: Db, raw: string): Promise<{ sub: string; userId: string | null }> {
  if (raw.startsWith('sub:')) {
    const sub = raw.slice(4);
    if (!/^[0-9a-fA-F-]{36}$/.test(sub)) throw new HttpError(400, 'Invalid member');
    return { sub, userId: (await authorityRepo.userForSub(db, sub)) ?? null };
  }
  const sub = await authorityRepo.userSub(db, raw);
  if (!sub) throw new HttpError(404, 'Member not found');
  return { sub, userId: raw };
}

/** The membership version for If-Match: the cache, else a point lookup (service token). 404 when not a member. */
async function membershipVersion(org: string, sub: string): Promise<{ version: number; role: string }> {
  const row = await withSystemScope('core write', (db) => authorityRepo.membershipRow(db, sub, org));
  if (row && row.status === 'active' && Number(row.membership_version) > 0) return { version: Number(row.membership_version), role: row.org_role };
  const m = await fetchMember(org, sub);
  if (!m || m.status !== 'active') throw new HttpError(404, 'Member not found');
  return { version: m.membership_version, role: m.org_role };
}

/** The org version for If-Match: the cache, else GET /v1/orgs/{id}. */
async function orgVersion(map: authorityRepo.OrgMapRow): Promise<number> {
  if (map.org_version !== null && Number(map.org_version) > 0) return Number(map.org_version);
  const o = await fetchOrg(map.org_id);
  if (!o) throw new HttpError(404, 'Not found. Notivelo may not be enabled for this workspace.', 'not_found');
  return o.version;
}

const returnTo = (req: Request, wsId: string) => `${publicUrl(req.get('origin'))}/w/${wsId}`;

/** Drop the cached membership of the actor and the target after a core 404 (both re-read; a 404 ends them). */
const dropAfter404 = (wsId: string, userIds: (string | null)[]) => async () => {
  for (const u of userIds) if (u) await ensureFreshMembership(wsId, u, true);
};

// ── Workspaces ──

/** POST /workspaces: POST /v1/orgs (service token, core:orgs.write) → the workspace with id = the org id. */
export async function createWorkspace(req: Request, name: string, icon: { icon?: string | null; icon_color?: string | null }) {
  const ownerSub = await withAccountScope(req.user.id, (db) => subOf(db, req.user.id));
  const key = actionKey(req);
  const r = await coreWrite({
    action: 'create_workspace',
    workspaceId: null,
    actorUserId: req.user.id,
    targetSub: ownerSub,
    method: 'POST',
    path: '/orgs',
    body: { kind: 'team', name, owner_sub: ownerSub },
    token: 'service',
    key,
  });
  const o = parseOrgAnswer(r.body);
  if (!o) throw new HttpError(502, 'The membership service answered unexpectedly. Try again.');
  const id = await createMappedWorkspace(o, req.user.id, ownerSub, name, 'team', icon);
  await withSystemScope('core write', (db) => authorityRepo.setWriteLogWorkspace(db, key, id)).catch(() => undefined);
  return { id };
}

/** POST /workspaces/import: the org for the imported workspace (mapped after the import commits, mapImportedWorkspace). */
export async function createImportOrg(req: Request, name: string) {
  const ownerSub = await withAccountScope(req.user.id, (db) => subOf(db, req.user.id));
  const r = await coreWrite({
    action: 'create_workspace',
    workspaceId: null,
    actorUserId: req.user.id,
    targetSub: ownerSub,
    method: 'POST',
    path: '/orgs',
    body: { kind: 'team', name, owner_sub: ownerSub },
    token: 'service',
    key: actionKey(req),
  });
  const o = parseOrgAnswer(r.body);
  if (!o) throw new HttpError(502, 'The membership service answered unexpectedly. Try again.');
  return { org: o, ownerSub, name };
}

/** PATCH /workspaces/:id: a name change goes to the core (If-Match org_version); icon and colour stay local. */
export async function renameWorkspace(req: Request, wsId: string, name: string | undefined, icon: { icon?: string | null; icon_color?: string | null }) {
  const map = await withOrgScope(wsId, async (db) => {
    await requireRole(db, wsId, req.user.id, 'admin');
    return orgOf(db, wsId);
  });
  if (map.org_status === 'closing' || map.org_status === 'closed') throw new HttpError(409, 'This workspace is closing: it can’t be changed.', 'org_not_active');
  if (Object.keys(icon).length)
    await withOrgScope(wsId, async (db) => {
      await repo.setWorkspaceFields(db, wsId, icon); // icon and colour only: local
      publish({ type: 'workspaces' }, { userIds: await repo.memberIds(db, wsId) });
    });
  if (name === undefined) return { ok: true };
  const current = await withOrgScope(wsId, (db) => repo.workspaceName(db, wsId));
  if (current === name) return { ok: true };
  const sessionId = requireWebSession(req);
  const r = await coreWrite({
    action: 'rename',
    workspaceId: wsId,
    actorUserId: req.user.id,
    method: 'PATCH',
    path: `/orgs/${enc(map.org_id)}`,
    body: { name },
    ifMatch: await orgVersion(map),
    token: 'user',
    sessionId,
    key: actionKey(req),
    settle412: async () => {
      const o = await fetchOrg(map.org_id);
      if (!o || o.name !== name) return false;
      await applyWrittenOrg(wsId, { id: o.id, name: o.name, status: o.status, version: o.version });
      return true;
    },
    on404: async () => void (await refreshOrg(map.org_id)),
  });
  if (!r.settled) {
    const o = parseOrgAnswer(r.body);
    if (o) await applyWrittenOrg(wsId, o);
  }
  return { ok: true };
}

/** DELETE /workspaces/:id (Q9): closed by the owner on the core's org page; the data follows org.closed (Q10). */
export async function deleteWorkspace(req: Request, wsId: string): Promise<never> {
  const map = await withOrgScope(wsId, async (db) => {
    await requireRole(db, wsId, req.user.id, 'owner');
    return authorityRepo.orgMapOfWorkspace(db, wsId);
  });
  const url = map ? coreOrgPageUrl(map.org_id) : null;
  throw new HttpError(
    409,
    'Workspaces are closed on your organisation’s page: open it to close this workspace. Its content is deleted 30 days after it closes.',
    'manage_at_core',
    { extra: { url } },
  );
}

// ── Members and invitations ──

interface CoreInvitation {
  id: string;
  email: string;
  org_role: string;
  expires_at: string | null;
  created_at: string | null;
}

async function listInvitations(sessionId: string, org: string): Promise<CoreInvitation[]> {
  const b = (await coreUserGet(sessionId, `/orgs/${enc(org)}/invitations`)) as { invitations?: unknown } | null;
  const list = Array.isArray(b?.invitations) ? (b!.invitations as Record<string, unknown>[]) : [];
  return list.flatMap((i) =>
    typeof i.id === 'string' && typeof i.email === 'string'
      ? [{ id: i.id, email: i.email.toLowerCase(), org_role: String(i.org_role ?? 'member'), expires_at: typeof i.expires_at === 'string' ? i.expires_at : null, created_at: typeof i.created_at === 'string' ? i.created_at : null }]
      : [],
  );
}

/**
 * Pending invitations for GET /workspaces/:id/members (owners and admins): read from the core, not cached. A request
 * without a web session (native) or a core failure gives an empty list and `invitesUnavailable`.
 */
export async function pendingInvites(req: Request, wsId: string): Promise<{ invites: PendingInvite[]; unavailable: boolean }> {
  const sessionId = req.identity?.kind === 'bff' ? req.identity.bffSessionId : undefined;
  const map = await withOrgScope(wsId, (db) => authorityRepo.orgMapOfWorkspace(db, wsId));
  if (!map || map.kind === 'personal') return { invites: [], unavailable: false };
  if (!sessionId) return { invites: [], unavailable: true };
  try {
    const list = await listInvitations(sessionId, map.org_id);
    return { invites: list.map((i) => ({ email: i.email, role: roleFromCore(i.org_role), createdAt: i.created_at ?? undefined, expiresAt: i.expires_at })), unavailable: false };
  } catch {
    return { invites: [], unavailable: true };
  }
}

/**
 * Notivelo role → the core org_role of an invitation (owner/admin/member/guest; owners are made after joining). Q7:
 * only owners invite admins (the core enforces it too).
 */
function inviteRole(raw: unknown, myRole: Role): string {
  const role: Role = (['owner', 'admin', 'member', 'viewer'] as Role[]).includes(raw as Role) ? (raw as Role) : 'member';
  if (role === 'owner') throw new HttpError(400, 'Invite them as an admin, then make them an owner.', 'invalid_role');
  if (role === 'admin' && myRole !== 'owner') throw new HttpError(403, 'Only an owner can invite admins. Ask an owner.', 'forbidden_role');
  return coreRoleOf(role);
}

/** POST /workspaces/:id/members: POST /v1/orgs/{org}/invitations; the core sends the email. */
export async function invite(req: Request, wsId: string, inviteGrants: (db: Db) => Promise<string | null>) {
  const step = await withOrgScope(wsId, async (db) => {
    const myRole = await requireRole(db, wsId, req.user.id, 'admin');
    const map = await orgOf(db, wsId);
    if (map.kind === 'personal') throw new HttpError(409, 'A personal workspace has no other members. Create a team workspace to work with others.', 'personal_org');
    await locks.assertWorkspaceMayGrow(db, wsId);
    const email = str(req.body.email, 'Email', 200).toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
    const orgRole = inviteRole(req.body.role, myRole);
    return { map, email, orgRole, grantsJson: await inviteGrants(db) };
  });
  const sessionId = requireWebSession(req);
  const r = await coreWrite({
    action: 'invite',
    workspaceId: wsId,
    actorUserId: req.user.id,
    method: 'POST',
    path: `/orgs/${enc(step.map.org_id)}/invitations`,
    body: { email: step.email, org_role: step.orgRole, roles: [], return_to: returnTo(req, wsId) },
    token: 'user',
    sessionId,
    key: actionKey(req),
  });
  const inv = r.body as { id?: unknown; expires_at?: unknown } | null;
  if (step.grantsJson && typeof inv?.id === 'string') await storeInviteGrants(inv.id, wsId, step.email, step.grantsJson, typeof inv.expires_at === 'string' ? inv.expires_at : null);
  publish({ type: 'members', workspaceId: wsId });
  return { status: 'invited' as const, emailed: true };
}

async function findInvitation(req: Request, wsId: string, email: string) {
  const map = await withOrgScope(wsId, async (db) => {
    await requireRole(db, wsId, req.user.id, 'admin');
    return orgOf(db, wsId);
  });
  const sessionId = requireWebSession(req);
  const inv = (await listInvitations(sessionId, map.org_id)).find((i) => i.email === email);
  if (!inv) throw new HttpError(404, 'Invite not found');
  return { map, sessionId, inv };
}

/** POST /workspaces/:id/invites/:email/resend: DELETE the invitation, POST a new one (no resend call at the core, Q3). */
export async function resendInvite(req: Request, wsId: string) {
  const email = param(req, 'email').toLowerCase();
  const { map, sessionId, inv } = await findInvitation(req, wsId, email);
  const key = actionKey(req);
  await coreWrite({ action: 'invite_resend', workspaceId: wsId, actorUserId: req.user.id, method: 'DELETE', path: `/orgs/${enc(map.org_id)}/invitations/${enc(inv.id)}`, token: 'user', sessionId, key: `${key}:revoke` });
  const r = await coreWrite({
    action: 'invite_resend',
    workspaceId: wsId,
    actorUserId: req.user.id,
    method: 'POST',
    path: `/orgs/${enc(map.org_id)}/invitations`,
    body: { email, org_role: inv.org_role, roles: [], return_to: returnTo(req, wsId) },
    token: 'user',
    sessionId,
    key: `${key}:invite`,
  });
  const next = r.body as { id?: unknown; expires_at?: unknown } | null;
  if (typeof next?.id === 'string') await moveInviteGrants(inv.id, next.id, typeof next.expires_at === 'string' ? next.expires_at : null);
  publish({ type: 'members', workspaceId: wsId });
  return { status: 'invited' as const, emailed: true };
}

/** DELETE /workspaces/:id/invites/:email: DELETE /v1/orgs/{org}/invitations/{id}. */
export async function revokeInvite(req: Request, wsId: string) {
  const email = param(req, 'email').toLowerCase();
  const { map, sessionId, inv } = await findInvitation(req, wsId, email);
  await coreWrite({ action: 'invite_revoke', workspaceId: wsId, actorUserId: req.user.id, method: 'DELETE', path: `/orgs/${enc(map.org_id)}/invitations/${enc(inv.id)}`, token: 'user', sessionId, key: actionKey(req) });
  await dropInviteGrants(inv.id);
  publish({ type: 'members', workspaceId: wsId });
  return { ok: true };
}

/** PATCH /workspaces/:id/members/:userId {role}: PATCH /v1/orgs/{org}/members/{sub} (If-Match membership_version). */
export async function changeRole(req: Request, wsId: string) {
  const role = req.body?.role as Role;
  if (!(['owner', 'admin', 'member', 'viewer'] as Role[]).includes(role)) throw new HttpError(400, 'Invalid role');
  const step = await withOrgScope(wsId, async (db) => {
    const myRole = await requireRole(db, wsId, req.user.id, 'admin');
    const map = await orgOf(db, wsId);
    if (map.kind === 'personal') throw new HttpError(409, 'A personal workspace has no other members. Create a team workspace to work with others.', 'personal_org');
    return { myRole, map, target: await targetOf(db, param(req, 'userId')) };
  });
  const cur = await membershipVersion(step.map.org_id, step.target.sub);
  const currentRole = roleFromCore(cur.role);
  if (currentRole === role) return { ok: true };
  // Q7 (core §4.1): only owners make or unmake admins and owners.
  const elevated = (r: Role) => r === 'admin' || r === 'owner';
  if ((elevated(role) || elevated(currentRole)) && step.myRole !== 'owner') throw new HttpError(403, 'Only an owner can do this. Ask an owner.', 'forbidden_role');
  const sessionId = requireWebSession(req);
  const want = coreRoleOf(role);
  const r = await coreWrite({
    action: 'role',
    workspaceId: wsId,
    actorUserId: req.user.id,
    targetSub: step.target.sub,
    method: 'PATCH',
    path: `/orgs/${enc(step.map.org_id)}/members/${enc(step.target.sub)}`,
    body: { org_role: want, roles: [] },
    ifMatch: cur.version,
    token: 'user',
    sessionId,
    key: actionKey(req),
    settle412: async () => {
      const m = await fetchMember(step.map.org_id, step.target.sub);
      if (!m || m.org_role !== want) return false;
      await applyWrittenMember(wsId, step.map.org_id, { sub: m.sub, status: m.status, org_role: m.org_role, membership_version: m.membership_version, display_name: m.display_name });
      return true;
    },
    on404: dropAfter404(wsId, [req.user.id, step.target.userId]),
  });
  if (!r.settled) {
    const m = parseMemberAnswer(r.body, step.target.sub);
    if (m) await applyWrittenMember(wsId, step.map.org_id, m);
  }
  return { ok: true };
}

/** DELETE /workspaces/:id/members/:userId: remove (…/members/{sub}) or leave (…/members/me), If-Match membership_version. */
export async function removeMember(req: Request, wsId: string) {
  const step = await withOrgScope(wsId, async (db) => {
    const map = await orgOf(db, wsId);
    const target = await targetOf(db, param(req, 'userId'));
    const self = target.userId === req.user.id;
    const myRole = await requireRole(db, wsId, req.user.id, self ? 'viewer' : 'admin');
    if (map.kind === 'personal') throw new HttpError(409, 'You can’t leave your personal workspace.', 'personal_org');
    return { map, target, self, myRole };
  });
  const cur = await membershipVersion(step.map.org_id, step.target.sub);
  if (!step.self && (cur.role === 'admin' || cur.role === 'owner') && step.myRole !== 'owner') throw new HttpError(403, 'Only an owner can do this. Ask an owner.', 'forbidden_role');
  const sessionId = requireWebSession(req);
  await coreWrite({
    action: step.self ? 'leave' : 'remove',
    workspaceId: wsId,
    actorUserId: req.user.id,
    targetSub: step.target.sub,
    method: 'DELETE',
    path: `/orgs/${enc(step.map.org_id)}/members/${step.self ? 'me' : enc(step.target.sub)}`,
    ifMatch: cur.version,
    token: 'user',
    sessionId,
    key: actionKey(req),
    settle412: async () => !(await fetchMember(step.map.org_id, step.target.sub)),
    on404: dropAfter404(wsId, [req.user.id, step.target.userId]),
  });
  await applyWrittenRemoval(wsId, step.map.org_id, step.target.sub, cur.version + 1);
  return { ok: true };
}

/** POST /workspaces/:id/transfer-ownership {userId, keepAs?}: POST /v1/orgs/{org}/transfer-ownership (owners only). */
export async function transferOwnership(req: Request, wsId: string) {
  const keepAs: Role = (['admin', 'member', 'viewer'] as Role[]).includes(req.body?.keepAs) ? req.body.keepAs : 'admin';
  const step = await withOrgScope(wsId, async (db) => {
    await requireRole(db, wsId, req.user.id, 'owner');
    const map = await orgOf(db, wsId);
    if (map.kind === 'personal') throw new HttpError(409, 'A personal workspace has no other members. Create a team workspace to work with others.', 'personal_org');
    if (typeof req.body?.userId !== 'string') throw new HttpError(400, 'userId is required');
    return { map, me: await subOf(db, req.user.id), target: await targetOf(db, req.body.userId) };
  });
  const sessionId = requireWebSession(req);
  await coreWrite({
    action: 'transfer',
    workspaceId: wsId,
    actorUserId: req.user.id,
    targetSub: step.target.sub,
    method: 'POST',
    path: `/orgs/${enc(step.map.org_id)}/transfer-ownership`,
    body: { to_sub: step.target.sub, keep_as: coreRoleOf(keepAs) },
    token: 'user',
    sessionId,
    key: actionKey(req),
    on404: dropAfter404(wsId, [req.user.id, step.target.userId]),
  });
  // The answer names no versions: re-read both memberships (service token) and apply them.
  for (const sub of [step.target.sub, step.me]) {
    const m = await fetchMember(step.map.org_id, sub);
    if (m) await applyWrittenMember(wsId, step.map.org_id, { sub: m.sub, status: m.status, org_role: m.org_role, membership_version: m.membership_version, display_name: m.display_name });
  }
  return { ok: true };
}

/** GET /invites/:token and POST /invites/:token/accept for a legacy workspace invite link, once the core sends invitations. */
export function legacyInviteGone(): never {
  throw new HttpError(410, 'Invitations are now sent by your organisation’s sign-in service. Check your email for the new invitation.', 'invite_moved');
}
