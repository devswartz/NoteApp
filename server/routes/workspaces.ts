// Workspaces, members and invites. Owner: Collaboration & Access.
import path from 'node:path';
import { Router } from 'express';
import { FILES_DIR } from '../config.ts';
import { now } from '../db.ts';
import { all, inTx } from '../platform/db/index.ts';
import { withAccountScope, withOrgScope, withSystemScope, type Db } from '../data/db.ts';
import { accessChanged } from '../access.ts';
import {
  NOTEBOOK_VISIBLE_ANY,
  TASK_VISIBLE,
  atLeast,
  canSharePage,
  mustAccess,
  mustManage,
  notebookAccess,
  pageAccess,
  pagePeople,
  requireRole,
  roleIn,
} from '../data/access/repo.ts';
import * as repo from '../data/workspaces/repo.ts';
import * as grants from '../data/grants/repo.ts';
import * as locks from '../data/locks/repo.ts';
import { refreshTasksForNotebook } from '../data/tree/repo.ts';
import { publish } from '../events.ts';
import * as taskRepo from '../data/tasks/repo.ts';
import type { TaskRow } from '../data/tasks/core.ts';
import { removeFiles } from '../templates.ts';
import { templateFilePaths } from '../data/templates/repo.ts';
import { holdWorkspaceFiles, settleHeldFiles } from '../data/files/workspaceFiles.ts';
import {
  createWorkspace,
  findInvite,
  findPageInvite,
  grantPageShare,
  sendPageSharedEmail,
  upsertPageInvite,
  memberIds,
  publicUrl,
  sendAddedEmail,
  sendInviteEmail,
  emailedInviteLink,
  upsertInvite,
} from '../workspaces.ts';
import { HttpError, ROLES, h, param, str } from '../http.ts';
import { membershipEndedEffects, removeMembershipRows } from '../identity/membershipEnded.ts';
import { workspaceAuthority } from '../identity/authority.ts';
import { roleFromCore } from '../identity/coreDirectory.ts';
import * as authorityRepo from '../data/coreAuthority/repo.ts';
import { coreWritesActive } from '../identity/authority.ts';
import * as core from './workspacesCore.ts';
import { isIconColor, isWorkspaceIcon } from '../../shared/workspaceIcons.ts';
import type { CoreOnlyMember, InviteInfo, Member, PageShare, PageShares, PendingInvite, Role, SharedPage, TeamMember, Workspace } from '../../shared/types.ts';
import { sweepSoon } from '../storage/files.ts';

export const workspaceRoutes = Router();
/** Routes that work without a token (the invite landing page). */
export const publicWorkspaceRoutes = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

workspaceRoutes.get(
  '/workspaces',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      // isDefault (unified workspaces): where new notebooks and standalone tasks land. Old clients ignore it.
      const def = await repo.defaultWorkspaceOf(db, req.user.id);
      const rows = (await repo.myWorkspaceRows(db, req.user.id)) as Workspace[];
      // Native apps writing to the core directly (ADR-081): the core org id, its version and the kind, when mapped.
      const maps = new Map((await authorityRepo.orgMapsOfWorkspaces(db, rows.map((w) => w.id))).map((m) => [m.workspace_id, m]));
      return rows.map((w) => {
        const m = maps.get(w.id);
        const org = m ? { orgId: m.org_id, orgVersion: m.org_version === null ? null : Number(m.org_version), kind: (m.kind === 'personal' ? 'personal' : 'team') as 'team' | 'personal' } : {};
        return { ...w, isDefault: w.id === def, ...org };
      });
    }),
  ),
);

/**
 * The icon fields of a create/update body (docs/design/workspace-icons.md): `icon` (a preset id or "emoji:<emoji>";
 * null = the default folder) and `iconColor` ("#rrggbb"; null = no colour). Absent fields are left out.
 */
function iconFields(body: Record<string, unknown>): { icon?: string | null; icon_color?: string | null } {
  const out: { icon?: string | null; icon_color?: string | null } = {};
  if (body.icon !== undefined) {
    if (body.icon !== null && !isWorkspaceIcon(body.icon)) throw new HttpError(400, 'Icon must be one of the preset icons or a single emoji');
    out.icon = body.icon;
  }
  if (body.iconColor !== undefined) {
    if (body.iconColor !== null && !isIconColor(body.iconColor)) throw new HttpError(400, 'Icon colour must be a #rrggbb colour');
    out.icon_color = body.iconColor === null ? null : (body.iconColor as string).toLowerCase();
  }
  return out;
}

workspaceRoutes.post(
  '/workspaces',
  h(async (req) => {
    const name = str(req.body.name, 'Name', 100);
    const icon = iconFields(req.body ?? {});
    if (coreWritesActive()) return core.createWorkspace(req, name, icon); // POST /v1/orgs first (docs/design/core-org-authority.md)
    const id = await withAccountScope(req.user.id, (db) =>
      inTx(db, async (tx) => {
        const id = await createWorkspace(req.user.id, name, false, tx);
        await repo.setWorkspaceFields(tx, id, icon);
        return id;
      }),
    );
    return { id };
  }),
);

workspaceRoutes.patch(
  '/workspaces/:id',
  h((req) => {
    const wsId = param(req, 'id');
    if (coreWritesActive()) {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const icon = iconFields(body);
      const name = body.name !== undefined || !Object.keys(icon).length ? str(body.name, 'Name', 100) : undefined;
      return core.renameWorkspace(req, wsId, name, icon);
    }
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'admin'); // owners and admins only (name, icon and colour alike)
      const body = (req.body ?? {}) as Record<string, unknown>;
      const icon = iconFields(body);
      const name = body.name !== undefined || !Object.keys(icon).length ? str(body.name, 'Name', 100) : undefined;
      await inTx(db, async (tx) => {
        if (name !== undefined) await repo.setWorkspaceFields(tx, wsId, { name });
        await repo.setWorkspaceFields(tx, wsId, icon);
      });
      publish({ type: 'workspaces' }, { userIds: await memberIds(wsId, db) });
      return { ok: true };
    });
  }),
);

workspaceRoutes.delete(
  '/workspaces/:id',
  h((req) => {
    const wsId = param(req, 'id');
    if (coreWritesActive()) return core.deleteWorkspace(req, wsId); // 409 manage_at_core (Q9)
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'owner');
      // One transaction: the same reads and the delete ran as one uninterrupted run before.
      const { members, files } = await inTx(db, async (tx) => {
        const members = await memberIds(wsId, tx);
        const templateFiles = await templateFilePaths(tx, await repo.templateIdsIn(tx, wsId));
        // Uploads of the workspace (page attachments and images) go with it, except one that a page in another
        // workspace still shows (a picture copied there): that one stays (server/data/files/workspaceFiles.ts).
        const held = await holdWorkspaceFiles(tx, [wsId]);
        await repo.deleteWorkspace(tx, wsId);
        const gone = [...held.templateFiles, ...(await settleHeldFiles(tx, held.files, held.pageIds, 'workspace deletion', held.budget)).removed];
        return { members, files: [...templateFiles, ...gone.map((f) => path.join(FILES_DIR, f.id + f.ext))] };
      });
      removeFiles(files); // template attachment copies and uploads don't outlive their workspace
      void sweepSoon(); // ...nor do stored objects nobody else references (server/storage/files.ts)
      accessChanged();
      publish({ type: 'workspaces' }, { userIds: members });
      return { ok: true };
    });
  }),
);

workspaceRoutes.get(
  '/workspaces/:id/members',
  h((req) => {
    const wsId = param(req, 'id');
    return withOrgScope(wsId, async (db) => {
      const role = await requireRole(db, wsId, req.user.id, 'viewer');
      // sub and membershipVersion (additive): native apps write memberships at the core directly (ADR-081, If-Match).
      const members = (await repo.membersOf(db, wsId)).map(({ membershipVersion, sub, ...m }) => ({ ...m, sub: sub ?? null, membershipVersion: membershipVersion === null || membershipVersion === undefined ? null : Number(membershipVersion) })) as Member[];
      const manager = role === 'owner' || role === 'admin';
      const writes = coreWritesActive();
      const invites = manager && !writes ? ((await repo.invitesOf(db, wsId)) as PendingInvite[]) : [];
      const map = workspaceAuthority() !== 'local' ? await authorityRepo.orgMapOfWorkspace(db, wsId) : undefined;
      // Core authority (Q13): core members who never signed in to Notivelo, by display name; id and email null.
      if (workspaceAuthority() === 'core' && map)
        for (const c of await authorityRepo.coreOnlyMembers(db, map.org_id))
          (members as unknown as CoreOnlyMember[]).push({ id: null, email: null, name: c.display_name || 'Member', displayName: c.display_name ?? null, color: '#9ca3af', role: roleFromCore(c.org_role), coreOnly: true, sub: c.sub, membershipVersion: c.membership_version === null ? null : Number(c.membership_version) });
      return { members, invites, role, map: map ? { orgId: map.org_id, kind: map.kind === 'personal' ? 'personal' : 'team' } : null };
    }).then(async ({ members, invites, role, map }) => {
      // Core-first writes: pending invitations live at the core (owners and admins; read through, not cached).
      const extra: { invites: PendingInvite[]; invitesUnavailable?: boolean } = { invites };
      if (coreWritesActive() && (role === 'owner' || role === 'admin')) {
        const p = await core.pendingInvites(req, wsId);
        extra.invites = p.invites;
        if (p.unavailable) extra.invitesUnavailable = true;
      }
      return { members, ...extra, ...(map ? { orgId: map.orgId, kind: map.kind, coreWrites: coreWritesActive() } : {}) };
    });
  }),
);

// Invite by email. An existing user is added straight away (and told by email);
// anyone else gets an invite link by email. Returns the link so an admin can
// copy it when SMTP isn't configured.
workspaceRoutes.post(
  '/workspaces/:id/members',
  h(async (req) => {
    const wsId = param(req, 'id');
    if (coreWritesActive()) return core.invite(req, wsId, (db) => inviteGrants(db, wsId, req.user.id, req.body)); // the core invites and emails
    const step = await withOrgScope(wsId, async (db) => {
      const myRole = await requireRole(db, wsId, req.user.id, 'admin');
      await locks.assertWorkspaceMayGrow(db, wsId); // a locked page in a one-person space would become visible to the newcomer
      const email = str(req.body.email, 'Email', 200).toLowerCase();
      if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
      const role: Role = ROLES.includes(req.body.role) ? req.body.role : 'member';
      if (role === 'owner' && myRole !== 'owner') throw new HttpError(403, 'Only owners can add owners');
      const grantsJson = await inviteGrants(db, wsId, req.user.id, req.body); // teams and notebooks to give on joining (unified workspaces)
      const mail = { to: email, workspaceName: await repo.workspaceName(db, wsId), inviterName: await repo.userName(db, req.user.id), inviterEmail: req.user.email, role };
      // An account that hasn't confirmed its email can't be added directly (its owner may not own the address):
      // it gets a pending invite, which is applied when the email is confirmed.
      const user = await repo.verifiedUserByEmail(db, email);
      if (user) {
        if (await roleIn(db, wsId, user.id)) throw new HttpError(409, 'That person is already a member');
        await inTx(db, async (tx) => {
          await repo.insertMember(tx, wsId, user.id, role, now());
          await repo.deleteInvite(tx, wsId, email);
          await grants.applyInviteGrants(tx, wsId, user.id, grantsJson, req.user.id);
        });
        publish({ type: 'workspaces' }, { userIds: [user.id] });
        publish({ type: 'members', workspaceId: wsId });
      }
      return { user, email, role, grantsJson, mail };
    });
    const { user, email, role, grantsJson, mail } = step;
    const base = publicUrl(req.get('origin'));
    if (user) {
      const r = await sendAddedEmail({ ...mail, link: `${base}/w/${wsId}` });
      return { status: 'added', emailed: r.sent };
    }
    const token = await upsertInvite(wsId, email, role, req.user.id, grantsJson);
    publish({ type: 'members', workspaceId: wsId });
    const inviteUrl = `${base}/invite/${token}`; // the copyable link: proves nothing about the mailbox
    const r = await sendInviteEmail({ ...mail, link: emailedInviteLink(inviteUrl, token) }); // the emailed one also carries the proof
    return { status: 'invited', emailed: r.sent, inviteUrl };
  }),
);

// Re-send a pending invite with a fresh link (the old link stops working).
workspaceRoutes.post(
  '/workspaces/:id/invites/:email/resend',
  h(async (req) => {
    const wsId = param(req, 'id');
    if (coreWritesActive()) return core.resendInvite(req, wsId); // DELETE + POST at the core (Q3)
    const email = param(req, 'email').toLowerCase();
    const { invRole, wsName, inviterName } = await withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'admin');
      const invRole = await repo.inviteRole(db, wsId, email);
      if (!invRole) throw new HttpError(404, 'Invite not found');
      return { invRole, wsName: await repo.workspaceName(db, wsId), inviterName: await repo.userName(db, req.user.id) };
    });
    const token = await upsertInvite(wsId, email, invRole, req.user.id);
    publish({ type: 'members', workspaceId: wsId });
    const inviteUrl = `${publicUrl(req.get('origin'))}/invite/${token}`;
    const r = await sendInviteEmail({ to: email, link: emailedInviteLink(inviteUrl, token), workspaceName: wsName, inviterName, inviterEmail: req.user.email, role: invRole });
    return { status: 'invited', emailed: r.sent, inviteUrl };
  }),
);

// What an invite link is for (shown on the landing page before signing in).
publicWorkspaceRoutes.get(
  '/invites/:token',
  h(async (req) => {
    const token = param(req, 'token');
    const inv = await findInvite(token);
    if (inv && coreWritesActive()) core.legacyInviteGone(); // "check your email for the new invitation"
    if (inv) {
      const { expiresAt: _e, ...info } = inv;
      return info;
    }
    const pinv = await findPageInvite(token);
    if (!pinv) throw new HttpError(404, 'This invite link is no longer valid');
    return {
      workspaceId: pinv.workspaceId,
      workspaceName: pinv.workspaceName,
      invitedByName: pinv.invitedByName,
      email: pinv.email,
      role: 'viewer',
      expired: pinv.expired,
      page: { id: pinv.pageId, title: pinv.pageTitle, canEdit: pinv.canEdit },
    } satisfies InviteInfo;
  }),
);

// Accept an invite link as the signed-in user. The link alone isn't enough:
// the account's email must be the one that was invited.
workspaceRoutes.post(
  '/invites/:token/accept',
  h(async (req) => {
    const token = param(req, 'token');
    const inv = await findInvite(token);
    if (!inv) return acceptPageInvite(req.user.id, req.user.email, token);
    if (coreWritesActive()) core.legacyInviteGone();
    if (inv.expired) throw new HttpError(410, 'This invite has expired. Ask for a new one.');
    if (req.user.email.toLowerCase() !== inv.email.toLowerCase())
      throw new HttpError(403, `This invite was sent to ${inv.email}. Sign in with that email address to accept it.`);
    await withOrgScope(inv.workspaceId, (db) =>
      inTx(db, async (tx) => {
        if (!(await roleIn(tx, inv.workspaceId, req.user.id))) {
          await repo.insertMember(tx, inv.workspaceId, req.user.id, inv.role, now());
          const row = await repo.inviteGrantsRow(tx, inv.workspaceId, inv.email);
          await grants.applyInviteGrants(tx, inv.workspaceId, req.user.id, row?.grants ?? null, row?.invited_by ?? null); // teams and notebooks the invite named
        }
        await repo.deleteInvite(tx, inv.workspaceId, inv.email);
      }),
    );
    publish({ type: 'workspaces' }, { userIds: [req.user.id] });
    publish({ type: 'members', workspaceId: inv.workspaceId });
    return { workspaceId: inv.workspaceId };
  }),
);

/**
 * Unified workspaces: an invite (or a direct add) may name teams to join and notebooks to give, e.g. "join Work, in
 * team Machine shop, with notebook Jobs". Body: `teamIds?: string[]`, `notebooks?: [{ id, role }]`. Teams must be the
 * workspace's; each notebook must be one the inviter manages and that holds no locked page. Returns the JSON stored in
 * workspace_invites.grants, or null when the body names nothing.
 */
async function inviteGrants(db: Db, wsId: string, userId: string, body: Record<string, unknown>): Promise<string | null> {
  const teamIds = body.teamIds ?? [];
  const notebooks = body.notebooks ?? [];
  if (!Array.isArray(teamIds) || teamIds.length > 100 || teamIds.some((t) => typeof t !== 'string')) throw new HttpError(400, 'teamIds must be a list of team ids');
  if (!Array.isArray(notebooks) || notebooks.length > 200) throw new HttpError(400, 'notebooks must be a list of { id, role }');
  for (const t of teamIds as string[]) if (!(await repo.teamInWorkspace(db, t, wsId))) throw new HttpError(400, 'That team is not in this workspace');
  const nbs: { id: string; role: 'view' | 'edit' | 'manage' }[] = [];
  for (const raw of notebooks as unknown[]) {
    const n = raw as { id?: unknown; role?: unknown } | null;
    if (!n || typeof n.id !== 'string' || !['view', 'edit', 'manage'].includes(n.role as string)) throw new HttpError(400, 'notebooks must be a list of { id, role }');
    const a = await notebookAccess(db, n.id, userId);
    if (!a || a.workspaceId !== wsId) throw new HttpError(400, 'That notebook is not in this workspace');
    if (!a.manage) throw new HttpError(403, 'You can only give notebooks you manage');
    await locks.assertNoLockedPages(db, n.id);
    nbs.push({ id: n.id, role: n.role as 'view' | 'edit' | 'manage' });
  }
  return teamIds.length || nbs.length ? JSON.stringify({ teamIds, notebooks: nbs }) : null;
}

workspaceRoutes.patch(
  '/workspaces/:id/members/:userId',
  h(async (req) => {
    const wsId = param(req, 'id');
    if (coreWritesActive()) return core.changeRole(req, wsId); // PATCH at the core, If-Match membership_version
    const target = param(req, 'userId');
    await withOrgScope(wsId, async (db) => {
      const myRole = await requireRole(db, wsId, req.user.id, 'admin');
      const role = req.body.role as Role;
      if (!ROLES.includes(role)) throw new HttpError(400, 'Invalid role');
      // Check and change in one transaction: "the last owner" must not be demoted by two requests at once.
      await inTx(db, async (tx) => {
        const current = await roleIn(tx, wsId, target);
        if (!current) throw new HttpError(404, 'Member not found');
        if ((role === 'owner' || current === 'owner') && myRole !== 'owner') throw new HttpError(403, 'Only owners can change owners');
        // Core authority (owner decision Q7, core §4.1): only owners promote to or demote from admin (and owner).
        if (workspaceAuthority() === 'core' && (role === 'admin' || current === 'admin') && role !== current && myRole !== 'owner')
          throw new HttpError(403, 'Only owners can make or unmake admins', 'forbidden_role');
        if (current === 'owner' && role !== 'owner' && (await repo.ownerCount(tx, wsId)) === 1) throw new HttpError(400, 'A workspace needs at least one owner');
        await repo.setMemberRole(tx, wsId, target, role);
      });
    });
    accessChanged(); // e.g. demoted to viewer: open editors go read-only
    publish({ type: 'members', workspaceId: wsId });
    publish({ type: 'workspaces' }, { userIds: [target] });
    return { ok: true };
  }),
);

workspaceRoutes.delete(
  '/workspaces/:id/members/:userId',
  h(async (req) => {
    const wsId = param(req, 'id');
    if (coreWritesActive()) return core.removeMember(req, wsId); // DELETE at the core (members/{sub} or members/me)
    const target = param(req, 'userId');
    const self = target === req.user.id;
    await withOrgScope(wsId, async (db) => {
      const myRole = await requireRole(db, wsId, req.user.id, self ? 'viewer' : 'admin');
      // Checks and removal in one transaction: "the last owner" must not leave twice at once.
      await inTx(db, async (tx) => {
        const current = await roleIn(tx, wsId, target);
        if (!current) throw new HttpError(404, 'Member not found');
        if (current === 'owner' && !self && myRole !== 'owner') throw new HttpError(403, 'Only owners can remove owners');
        if (current === 'owner' && (await repo.ownerCount(tx, wsId)) === 1) throw new HttpError(400, 'A workspace needs at least one owner');
        await removeMembershipRows(tx, wsId, target); // the one removal (server/identity/membershipEnded.ts)
      });
    });
    membershipEndedEffects(wsId, target);
    return { ok: true };
  }),
);

workspaceRoutes.delete(
  '/workspaces/:id/invites/:email',
  h((req) => {
    const wsId = param(req, 'id');
    if (coreWritesActive()) return core.revokeInvite(req, wsId); // DELETE the core invitation
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'admin');
      await repo.deleteInvite(db, wsId, param(req, 'email').toLowerCase());
      publish({ type: 'members', workspaceId: wsId });
      return { ok: true };
    });
  }),
);

// Hand ownership to another member (core-first writes only: POST /v1/orgs/{org}/transfer-ownership). Several owners
// are also possible with PATCH …/members/:userId {role: "owner"}.
workspaceRoutes.post(
  '/workspaces/:id/transfer-ownership',
  h((req) => {
    const wsId = param(req, 'id');
    if (!coreWritesActive()) throw new HttpError(404, 'Not found');
    return core.transferOwnership(req, wsId);
  }),
);

// ───────────── Sharing a private notebook with specific people ─────────────

// Old clients' view of notebook grants (migration 029; server/grants.ts): `userIds` are the personal grants on a
// private notebook (everyone but the creator), and the old notebook_shares list on a shared one.
const notebookShares = grants.legacyShareIds;

workspaceRoutes.get(
  '/notebooks/:id/shares',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      mustAccess(await notebookAccess(db, id, req.user.id));
      const nb = (await repo.notebookShareInfo(db, id))!;
      return { ...nb, userIds: await notebookShares(db, id) };
    }),
  ),
);

// Replace the list of people a private notebook is shared with: Manage holders (before migration 029: the creator).
// Newcomers get an Edit grant; people taken off lose their personal grant.
workspaceRoutes.put(
  '/notebooks/:id/shares',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => notebookAccess(db, id, req.user.id)));
    if (!a.manage) throw new HttpError(403, 'Only the notebook’s creator can change who it’s shared with');
    const raw: unknown = req.body.userIds;
    if (!Array.isArray(raw) || raw.some((u) => typeof u !== 'string') || raw.length > 500) throw new HttpError(400, 'userIds must be a list of user ids');
    const wanted = new Set((raw as string[]).filter((u) => u !== req.user.id));
    if (wanted.size) await withOrgScope(a.workspaceId, (db) => locks.assertNoLockedPages(db, id)); // a notebook holding a locked page is shared with nobody
    return withOrgScope(a.workspaceId, async (db) => {
      for (const u of wanted) if (!(await roleIn(db, a.workspaceId, u))) throw new HttpError(400, 'You can only share with members of this workspace');
      const { added, removed } = await grants.setLegacyShares(db, id, wanted, req.user.id, req.user.id);
      if (removed.length || added.length) {
        if (removed.length) accessChanged(); // unshared people are disconnected from its pages
        publish({ type: 'tree', workspaceId: a.workspaceId });
        await refreshTasksForNotebook(db, id);
      }
      return { userIds: await notebookShares(db, id) };
    });
  }),
);

// ───────────── Admins: every notebook's name, creator and grants (decision 3: never content) ─────────────

workspaceRoutes.get(
  '/workspaces/:id/notebooks/all',
  h((req) => {
    const wsId = param(req, 'id');
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'admin');
      return { notebooks: await grants.adminNotebookList(db, wsId, req.user.id, NOTEBOOK_VISIBLE_ANY) };
    });
  }),
);

// ───────────── Sharing a single page (#98, migration 013) ─────────────
// A page share reaches one page only (see pageAccess in server/access.ts).
// Who may share: Manage holders on its notebook (canSharePage, migration 029). Members share with members only; sharing with
// anyone outside the workspace (an account that isn't a member, or an email
// invite) is for workspace owners and admins. A share stores what was asked
// for (can_edit), for members and outsiders alike: an outsider with an edit
// share co-edits that one page and nothing else, a member's rights are
// min(share, role) (a viewer stays view-only); see pageAccess.

const MAX_PAGE_SHARES = 200;

/** The page's access for a would-be sharer, or a 403/404. */
async function mustShare(db: Db, pageId: string, userId: string) {
  const a = mustManage(await pageAccess(db, pageId, userId));
  if (!canSharePage(a)) throw new HttpError(403, 'Only people who can manage this notebook can share its pages');
  return a;
}

async function pageShares(db: Db, pageId: string, workspaceId: string): Promise<PageShares> {
  const shares = (await repo.pageSharesOf(db, pageId, workspaceId)).map((r) => ({ ...r, canEdit: !!r.canEdit, member: !!r.member })) as PageShare[];
  const invites = (await repo.pageInvitesOf(db, pageId)).map((r) => ({ ...r, canEdit: !!r.canEdit }));
  return { shares, invites };
}

/** Link to a shared page in emails: the app opens it from "Shared with me". */
const pageLink = (base: string, pageId: string) => `${base}/shared/${pageId}`;

async function sharesChanged(db: Db, pageId: string, userIds: string[], revoked: boolean) {
  if (revoked) accessChanged(); // revoked or downgraded: open editors close (4403) or go read-only
  // Unshared: they're unassigned from the page's tasks (#98 follow-up). A downgrade to view keeps it.
  await taskRepo.unassignOutsiders(db, 't.page_id = ?', pageId);
  publish({ type: 'shared-pages' }, { userIds });
  await refreshPageTasks(db, pageId); // its tasks appear for (or vanish from) the people affected
}

async function refreshPageTasks(db: Db, pageId: string) {
  const rows = await repo.tasksOnPage<TaskRow>(db, pageId);
  for (const r of rows) publish({ type: 'task', task: await taskRepo.rowToTask(db, r) });
}

workspaceRoutes.get(
  '/pages/:id/shares',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      const a = await mustShare(db, id, req.user.id);
      return pageShares(db, id, a.workspaceId);
    }),
  ),
);

// Share with one person: { userId } (a workspace member) or { email } (anyone), and { canEdit }.
// An existing, verified account gets the share straight away (and an email); anyone else gets an
// invite link by email, applied when they sign up and confirm that address or open the link.
workspaceRoutes.post(
  '/pages/:id/shares',
  h(async (req) => {
    const id = param(req, 'id');
    const base = publicUrl(req.get('origin'));
    // The checks, the cap and the write ran as one uninterrupted run before: one transaction now.
    const step = await withAccountScope(req.user.id, (db) =>
      inTx(db, async (tx) => {
        const a = await mustShare(tx, id, req.user.id);
        const b = req.body ?? {};
        const canEdit = b.canEdit === true;
        let target: { id: string; email: string } | undefined;
        let email: string | null = null;
        if (typeof b.userId === 'string') {
          target = await repo.verifiedUserById(tx, b.userId);
          if (!target || !(await roleIn(tx, a.workspaceId, target.id))) throw new HttpError(400, 'Pick a member of this workspace, or share by email');
        } else {
          email = str(b.email, 'Email', 200).toLowerCase();
          if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
          target = await repo.verifiedUserByEmail(tx, email);
        }
        if (target?.id === req.user.id) throw new HttpError(400, 'You already have access to this page');
        const targetIsMember = !!target && !!(await roleIn(tx, a.workspaceId, target.id));
        if (!targetIsMember && !atLeast(await roleIn(tx, a.workspaceId, req.user.id), 'admin'))
          throw new HttpError(403, 'Only workspace owners and admins can share with people outside the workspace');
        if ((await repo.shareCount(tx, id)) >= MAX_PAGE_SHARES) throw new HttpError(400, `A page can be shared with at most ${MAX_PAGE_SHARES} people`);
        const mail = { pageTitle: await repo.pageTitle(tx, id), inviterName: await repo.userName(tx, req.user.id), canEdit };
        if (target) {
          const before = await repo.shareCanEdit(tx, id, target.id);
          await grantPageShare(tx, id, target.id, canEdit, req.user.id);
          if (email) await repo.deletePageInvite(tx, id, email);
          return { a, mail, target, before, canEdit, email, token: null };
        }
        const token = await upsertPageInvite(id, email!, canEdit, req.user.id, tx); // applied as a share with this can_edit on sign-up
        return { a, mail, target, before: undefined, canEdit, email, token };
      }),
    );
    const { a, mail, target } = step;
    return withAccountScope(req.user.id, async (db) => {
      if (target) {
        await sharesChanged(db, id, [target.id], !!step.before?.can_edit && !step.canEdit);
        const r = step.before
          ? { sent: false }
          : await sendPageSharedEmail({ ...mail, canEdit: !!(await pageAccess(db, id, target.id))?.canEdit, to: target.email, link: pageLink(base, id), invite: false });
        return { status: 'shared', emailed: r.sent, ...(await pageShares(db, id, a.workspaceId)) };
      }
      const inviteUrl = `${base}/invite/${step.token}`;
      const r = await sendPageSharedEmail({ ...mail, to: step.email!, link: inviteUrl, invite: true });
      return { status: 'invited', emailed: r.sent, inviteUrl, ...(await pageShares(db, id, a.workspaceId)) };
    });
  }),
);

// Change what a share grants: { canEdit }.
workspaceRoutes.patch(
  '/pages/:id/shares/:userId',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      const target = param(req, 'userId');
      const a = await mustShare(db, id, req.user.id);
      const want = req.body?.canEdit === true; // a member's role still caps it (pageAccess)
      if (!(await repo.setShareCanEdit(db, id, target, want))) throw new HttpError(404, 'Share not found');
      await sharesChanged(db, id, [target], !want);
      return pageShares(db, id, a.workspaceId);
    }),
  ),
);

// Stop sharing with someone. Their open editor on the page is closed (4403). Anyone holding a
// share may also remove their own (“Remove from Shared with me”).
workspaceRoutes.delete(
  '/pages/:id/shares/:userId',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      const target = param(req, 'userId');
      const a = target === req.user.id ? mustAccess(await pageAccess(db, id, req.user.id)) : await mustShare(db, id, req.user.id);
      if (!(await repo.deletePageShare(db, id, target))) throw new HttpError(404, 'Share not found');
      await sharesChanged(db, id, [target], true);
      return pageShares(db, id, a.workspaceId);
    }),
  ),
);

workspaceRoutes.delete(
  '/pages/:id/invites/:email',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      const a = await mustShare(db, id, req.user.id);
      await repo.deletePageInvite(db, id, param(req, 'email').toLowerCase());
      return pageShares(db, id, a.workspaceId);
    }),
  ),
);

// Pages shared with me, newest first, across workspaces (the sidebar's "Shared with me").
workspaceRoutes.get(
  '/shared-pages',
  h(async (req) => {
    const rows = await withAccountScope(req.user.id, (db) =>
      all<Omit<SharedPage, 'canEdit' | 'member'> & { canEdit: number; role: Role | null }>(
        db,
        `SELECT p.id, p.title, p.icon, n.workspace_id AS workspaceId, w.name AS workspaceName, ps.can_edit AS canEdit,
           (SELECT m.role FROM workspace_members m WHERE m.workspace_id = n.workspace_id AND m.user_id = ps.user_id) AS role,
           u.name AS sharedByName, ps.created_at AS sharedAt
         FROM page_shares ps JOIN pages p ON p.id = ps.page_id JOIN sections s ON s.id = p.section_id
         JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id
         LEFT JOIN users u ON u.id = ps.created_by
         WHERE ps.user_id = ? AND p.deleted_at IS NULL AND (p.locked_by IS NULL OR p.locked_by = ps.user_id) ORDER BY ps.created_at DESC, p.id`,
        [req.user.id],
      ),
    );
    // canEdit is what the user can actually do (pageAccess): the share, capped by a member's role.
    return rows.map(({ role, ...r }) => ({ ...r, member: !!role, canEdit: !!r.canEdit && (!role || atLeast(role, 'member')) })) satisfies SharedPage[];
  }),
);

// The tasks that live on a page, as the caller may see them (TASK_VISIBLE): what the page's task
// references render from. Workspace members already have these from GET /workspaces/:id/tasks; this is
// for someone holding a page share from outside the workspace.
workspaceRoutes.get(
  '/pages/:id/tasks',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      mustAccess(await pageAccess(db, id, req.user.id));
      const rows = await all<TaskRow>(
        db,
        `SELECT * FROM tasks t WHERE t.page_id = @id AND t.occurrence_of IS NULL AND ${TASK_VISIBLE} ORDER BY t.created_at, t.id LIMIT 1000`,
        { id, userId: req.user.id },
      );
      const out = [];
      for (const r of rows) out.push(await taskRepo.rowToTask(db, r));
      return out;
    }),
  ),
);

// Who can open a page: its tasks' assignee picker (#98 follow-up). Workspace members who can see it
// plus the people it is shared with; names and colours only. For a share holder from outside the
// workspace, this is the only view of who is in it.
workspaceRoutes.get(
  '/pages/:id/people',
  h((req) =>
    withAccountScope(req.user.id, async (db) => {
      const id = param(req, 'id');
      mustAccess(await pageAccess(db, id, req.user.id));
      return pagePeople(db, id);
    }),
  ),
);

// Tasks assigned to me on pages shared with me from workspaces I'm not a member of: they show in my
// own task views, under their page (#98 follow-up). Members get theirs from GET /workspaces/:id/tasks.
workspaceRoutes.get(
  '/shared-tasks',
  h(async (req) => {
    const rows = await withAccountScope(req.user.id, (db) =>
      all<TaskRow>(
        db,
        `SELECT * FROM tasks t WHERE t.assignee_id = @userId AND t.page_id IS NOT NULL AND t.occurrence_of IS NULL
           AND (t.status = 'open' OR t.completed_at > @since)
           AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = t.workspace_id AND m.user_id = @userId)
           AND ${TASK_VISIBLE}
         ORDER BY t.created_at, t.id LIMIT 1000`,
        { userId: req.user.id, since: new Date(Date.now() - 30 * 864e5).toISOString() },
      ),
    );
    return withAccountScope(req.user.id, async (db) => {
      const out = [];
      for (const r of rows) out.push(await taskRepo.rowToTask(db, r));
      return out;
    });
  }),
);

/** POST /invites/:token/accept for a page invite: the account's email must be the invited one. */
async function acceptPageInvite(userId: string, email: string, token: string) {
  const inv = await findPageInvite(token);
  if (!inv) throw new HttpError(404, 'This invite link is no longer valid');
  if (inv.expired) throw new HttpError(410, 'This invite has expired. Ask for a new one.');
  if (email.toLowerCase() !== inv.email.toLowerCase())
    throw new HttpError(403, `This invite was sent to ${inv.email}. Sign in with that email address to accept it.`);
  await withSystemScope('page invite', (db) =>
    inTx(db, async (tx) => {
      if (!(await repo.shareCanEdit(tx, inv.pageId, userId))) await grantPageShare(tx, inv.pageId, userId, inv.canEdit, inv.invitedBy);
      await repo.deletePageInvite(tx, inv.pageId, inv.email);
    }),
  );
  publish({ type: 'shared-pages' }, { userIds: [userId] });
  await withAccountScope(userId, (db) => refreshPageTasks(db, inv.pageId));
  return { workspaceId: inv.workspaceId, pageId: inv.pageId };
}

// ───────────── Team view ─────────────
// Members plus their open task load, for the Tasks dashboard's Team view.
// Counts only tasks the caller can see (private notebooks stay private).
// `?today=YYYY-MM-DD` is the caller's local date (defaults to the server's UTC date).
workspaceRoutes.get(
  '/workspaces/:id/team',
  h((req) => {
    const wsId = param(req, 'id');
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'viewer');
      const q = String(req.query.today ?? '');
      const today = /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : new Date().toISOString().slice(0, 10);
      return all<TeamMember>(
        db,
        `SELECT u.id, u.email, u.name, u.color, m.role,
           COUNT(t.id) AS openTasks,
           COALESCE(SUM(t.due_date < @today), 0) AS overdueTasks,
           COALESCE(SUM(t.due_date = @today), 0) AS dueTodayTasks
         FROM workspace_members m JOIN users u ON u.id = m.user_id
         LEFT JOIN tasks t ON t.workspace_id = m.workspace_id AND t.assignee_id = m.user_id AND t.status = 'open'
           AND ${TASK_VISIBLE}
         WHERE m.workspace_id = @wsId
         GROUP BY u.id, m.role ORDER BY u.name COLLATE NOCASE, u.id`,
        { wsId, today, userId: req.user.id },
      );
    });
  }),
);
