// Workspaces, members and invites. Owner: Collaboration & Access.
import path from 'node:path';
import { Router } from 'express';
import { FILES_DIR } from '../config.ts';
import { db, now } from '../db.ts';
import { NOTEBOOK_VISIBLE_ANY, TASK_VISIBLE, accessChanged, atLeast, canSharePage, mustAccess, mustManage, notebookAccess, pageAccess, pagePeople, requireRole, roleIn } from '../access.ts';
import { assertNoLockedPages, assertWorkspaceMayGrow } from '../locks.ts';
import { adminNotebookList, applyInviteGrants, legacyShareIds, memberLeft, setLegacyShares } from '../grants.ts';
import { refreshTasksForNotebook } from '../tree.ts';
import { publish } from '../events.ts';
import { rowToTask, unassignOutsiders } from '../tasks.ts';
import { removeFiles, templateFilePaths } from '../templates.ts';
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
  upsertInvite,
} from '../workspaces.ts';
import { HttpError, ROLES, h, param, str } from '../http.ts';
import { isIconColor, isWorkspaceIcon } from '../../shared/workspaceIcons.ts';
import type { InviteInfo, Member, PageShare, PageShares, PendingInvite, Role, SharedPage, TeamMember, Workspace } from '../../shared/types.ts';

export const workspaceRoutes = Router();
/** Routes that work without a token (the invite landing page). */
export const publicWorkspaceRoutes = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const userName = (id: string) => (db.prepare('SELECT name FROM users WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? 'Someone';
const workspaceName = (id: string) => (db.prepare('SELECT name FROM workspaces WHERE id = ?').get(id) as { name: string }).name;

workspaceRoutes.get(
  '/workspaces',
  h((req) => {
    // isDefault (unified workspaces): where new notebooks and standalone tasks land. Old clients ignore it.
    const def = db.prepare('SELECT default_workspace_id FROM users WHERE id = ?').pluck().get(req.user.id) as string | null;
    return (
      db
        .prepare(
          `SELECT w.id, w.name, m.role, w.created_at AS createdAt, w.icon, w.icon_color AS iconColor FROM workspaces w
           JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at`,
        )
        .all(req.user.id) as Workspace[]
    ).map((w) => ({ ...w, isDefault: w.id === def }));
  }),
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

function setIconFields(wsId: string, f: { icon?: string | null; icon_color?: string | null }) {
  const cols = Object.keys(f);
  if (cols.length) db.prepare(`UPDATE workspaces SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...f, id: wsId });
}

workspaceRoutes.post(
  '/workspaces',
  h((req) => {
    const name = str(req.body.name, 'Name', 100);
    const icon = iconFields(req.body ?? {});
    const id = db.transaction(() => {
      const id = createWorkspace(req.user.id, name, false);
      setIconFields(id, icon);
      return id;
    })();
    return { id };
  }),
);

workspaceRoutes.patch(
  '/workspaces/:id',
  h((req) => {
    const wsId = param(req, 'id');
    requireRole(wsId, req.user.id, 'admin'); // owners and admins only (name, icon and colour alike)
    const body = (req.body ?? {}) as Record<string, unknown>;
    const icon = iconFields(body);
    const name = body.name !== undefined || !Object.keys(icon).length ? str(body.name, 'Name', 100) : undefined;
    db.transaction(() => {
      if (name !== undefined) db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name, wsId);
      setIconFields(wsId, icon);
    })();
    publish({ type: 'workspaces' }, { userIds: memberIds(wsId) });
    return { ok: true };
  }),
);

workspaceRoutes.delete(
  '/workspaces/:id',
  h((req) => {
    const wsId = param(req, 'id');
    requireRole(wsId, req.user.id, 'owner');
    const members = memberIds(wsId);
    const templateFiles = templateFilePaths((db.prepare('SELECT id FROM templates WHERE workspace_id = ?').all(wsId) as { id: string }[]).map((t) => t.id));
    // Uploads of the workspace (page attachments and images): their rows go with it (ON DELETE CASCADE), so the bytes would be orphaned on disk for good.
    const uploads = (db.prepare('SELECT id, ext FROM files WHERE workspace_id = ?').all(wsId) as { id: string; ext: string }[]).map((f) => path.join(FILES_DIR, f.id + f.ext));
    db.prepare('DELETE FROM workspaces WHERE id = ?').run(wsId);
    removeFiles([...templateFiles, ...uploads]); // template attachment copies and uploads don't outlive their workspace
    accessChanged();
    publish({ type: 'workspaces' }, { userIds: members });
    return { ok: true };
  }),
);

workspaceRoutes.get(
  '/workspaces/:id/members',
  h((req) => {
    const wsId = param(req, 'id');
    const role = requireRole(wsId, req.user.id, 'viewer');
    const members = db
      .prepare(
        `SELECT u.id, u.email, u.name, u.color, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ? ORDER BY u.name COLLATE NOCASE`,
      )
      .all(wsId) as Member[];
    const invites =
      role === 'owner' || role === 'admin'
        ? (db
            .prepare(
              `SELECT email, role, invited_by AS invitedBy, created_at AS createdAt, expires_at AS expiresAt
               FROM workspace_invites WHERE workspace_id = ? ORDER BY created_at`,
            )
            .all(wsId) as PendingInvite[])
        : [];
    return { members, invites };
  }),
);

// Invite by email. An existing user is added straight away (and told by email);
// anyone else gets an invite link by email. Returns the link so an admin can
// copy it when SMTP isn't configured.
workspaceRoutes.post(
  '/workspaces/:id/members',
  h(async (req) => {
    const wsId = param(req, 'id');
    const myRole = requireRole(wsId, req.user.id, 'admin');
    assertWorkspaceMayGrow(wsId); // a locked page in a one-person space would become visible to the newcomer
    const email = str(req.body.email, 'Email', 200).toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
    const role: Role = ROLES.includes(req.body.role) ? req.body.role : 'member';
    if (role === 'owner' && myRole !== 'owner') throw new HttpError(403, 'Only owners can add owners');
    const grants = inviteGrants(wsId, req.user.id, req.body); // teams and notebooks to give on joining (unified workspaces)
    const base = publicUrl(req.get('origin'));
    const mail = { to: email, workspaceName: workspaceName(wsId), inviterName: userName(req.user.id), role };
    // An account that hasn't confirmed its email can't be added directly (its owner may not own the address):
    // it gets a pending invite, which is applied when the email is confirmed.
    const user = db.prepare('SELECT id FROM users WHERE email = ? AND email_verified_at IS NOT NULL').get(email) as { id: string } | undefined;
    if (user) {
      if (roleIn(wsId, user.id)) throw new HttpError(409, 'That person is already a member');
      db.transaction(() => {
        db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(wsId, user.id, role, now());
        db.prepare('DELETE FROM workspace_invites WHERE workspace_id = ? AND email = ?').run(wsId, email);
        applyInviteGrants(wsId, user.id, grants, req.user.id);
      })();
      publish({ type: 'workspaces' }, { userIds: [user.id] });
      publish({ type: 'members', workspaceId: wsId });
      const r = await sendAddedEmail({ ...mail, link: `${base}/w/${wsId}` });
      return { status: 'added', emailed: r.sent };
    }
    const token = upsertInvite(wsId, email, role, req.user.id, grants);
    publish({ type: 'members', workspaceId: wsId });
    const inviteUrl = `${base}/invite/${token}`;
    const r = await sendInviteEmail({ ...mail, link: inviteUrl });
    return { status: 'invited', emailed: r.sent, inviteUrl };
  }),
);

// Re-send a pending invite with a fresh link (the old link stops working).
workspaceRoutes.post(
  '/workspaces/:id/invites/:email/resend',
  h(async (req) => {
    const wsId = param(req, 'id');
    requireRole(wsId, req.user.id, 'admin');
    const email = param(req, 'email').toLowerCase();
    const inv = db.prepare('SELECT role FROM workspace_invites WHERE workspace_id = ? AND email = ?').get(wsId, email) as
      | { role: Role }
      | undefined;
    if (!inv) throw new HttpError(404, 'Invite not found');
    const token = upsertInvite(wsId, email, inv.role, req.user.id);
    publish({ type: 'members', workspaceId: wsId });
    const inviteUrl = `${publicUrl(req.get('origin'))}/invite/${token}`;
    const r = await sendInviteEmail({ to: email, link: inviteUrl, workspaceName: workspaceName(wsId), inviterName: userName(req.user.id), role: inv.role });
    return { status: 'invited', emailed: r.sent, inviteUrl };
  }),
);

// What an invite link is for (shown on the landing page before signing in).
publicWorkspaceRoutes.get(
  '/invites/:token',
  h((req) => {
    const token = param(req, 'token');
    const inv = findInvite(token);
    if (inv) {
      const { expiresAt: _e, ...info } = inv;
      return info;
    }
    const pinv = findPageInvite(token);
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
  h((req) => {
    const token = param(req, 'token');
    const inv = findInvite(token);
    if (!inv) return acceptPageInvite(req.user.id, req.user.email, token);
    if (inv.expired) throw new HttpError(410, 'This invite has expired. Ask for a new one.');
    if (req.user.email.toLowerCase() !== inv.email.toLowerCase())
      throw new HttpError(403, `This invite was sent to ${inv.email}. Sign in with that email address to accept it.`);
    db.transaction(() => {
      if (!roleIn(inv.workspaceId, req.user.id)) {
        db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
          inv.workspaceId,
          req.user.id,
          inv.role,
          now(),
        );
        const row = db.prepare('SELECT grants, invited_by FROM workspace_invites WHERE workspace_id = ? AND email = ?').get(inv.workspaceId, inv.email) as
          | { grants: string | null; invited_by: string }
          | undefined;
        applyInviteGrants(inv.workspaceId, req.user.id, row?.grants ?? null, row?.invited_by ?? null); // teams and notebooks the invite named
      }
      db.prepare('DELETE FROM workspace_invites WHERE workspace_id = ? AND email = ?').run(inv.workspaceId, inv.email);
    })();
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
function inviteGrants(wsId: string, userId: string, body: Record<string, unknown>): string | null {
  const teamIds = body.teamIds ?? [];
  const notebooks = body.notebooks ?? [];
  if (!Array.isArray(teamIds) || teamIds.length > 100 || teamIds.some((t) => typeof t !== 'string')) throw new HttpError(400, 'teamIds must be a list of team ids');
  if (!Array.isArray(notebooks) || notebooks.length > 200) throw new HttpError(400, 'notebooks must be a list of { id, role }');
  for (const t of teamIds as string[])
    if (!db.prepare('SELECT 1 FROM teams WHERE id = ? AND workspace_id = ?').get(t, wsId)) throw new HttpError(400, 'That team is not in this workspace');
  const nbs = (notebooks as unknown[]).map((raw) => {
    const n = raw as { id?: unknown; role?: unknown } | null;
    if (!n || typeof n.id !== 'string' || !['view', 'edit', 'manage'].includes(n.role as string)) throw new HttpError(400, 'notebooks must be a list of { id, role }');
    const a = notebookAccess(n.id, userId);
    if (!a || a.workspaceId !== wsId) throw new HttpError(400, 'That notebook is not in this workspace');
    if (!a.manage) throw new HttpError(403, 'You can only give notebooks you manage');
    assertNoLockedPages(n.id);
    return { id: n.id, role: n.role as 'view' | 'edit' | 'manage' };
  });
  return teamIds.length || nbs.length ? JSON.stringify({ teamIds, notebooks: nbs }) : null;
}

function ownerCount(wsId: string) {
  return (db.prepare("SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role = 'owner'").get(wsId) as { n: number }).n;
}

workspaceRoutes.patch(
  '/workspaces/:id/members/:userId',
  h((req) => {
    const wsId = param(req, 'id');
    const target = param(req, 'userId');
    const myRole = requireRole(wsId, req.user.id, 'admin');
    const role = req.body.role as Role;
    if (!ROLES.includes(role)) throw new HttpError(400, 'Invalid role');
    const current = roleIn(wsId, target);
    if (!current) throw new HttpError(404, 'Member not found');
    if ((role === 'owner' || current === 'owner') && myRole !== 'owner') throw new HttpError(403, 'Only owners can change owners');
    if (current === 'owner' && role !== 'owner' && ownerCount(wsId) === 1) throw new HttpError(400, 'A workspace needs at least one owner');
    db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, wsId, target);
    accessChanged(); // e.g. demoted to viewer: open editors go read-only
    publish({ type: 'members', workspaceId: wsId });
    publish({ type: 'workspaces' }, { userIds: [target] });
    return { ok: true };
  }),
);

workspaceRoutes.delete(
  '/workspaces/:id/members/:userId',
  h((req) => {
    const wsId = param(req, 'id');
    const target = param(req, 'userId');
    const self = target === req.user.id;
    const myRole = requireRole(wsId, req.user.id, self ? 'viewer' : 'admin');
    const current = roleIn(wsId, target);
    if (!current) throw new HttpError(404, 'Member not found');
    if (current === 'owner' && !self && myRole !== 'owner') throw new HttpError(403, 'Only owners can remove owners');
    if (current === 'owner' && ownerCount(wsId) === 1) throw new HttpError(400, 'A workspace needs at least one owner');
    db.transaction(() => {
      db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(wsId, target);
      db.prepare("UPDATE tasks SET assignee_id = NULL, assigned_by = NULL WHERE workspace_id = ? AND assignee_id = ? AND status = 'open'").run(wsId, target);
      db.prepare('DELETE FROM team_members WHERE user_id = ? AND team_id IN (SELECT id FROM teams WHERE workspace_id = ?)').run(target, wsId);
      db.prepare('DELETE FROM notebook_shares WHERE user_id = ? AND notebook_id IN (SELECT id FROM notebooks WHERE workspace_id = ?)').run(target, wsId);
      memberLeft(wsId, target); // their grants there go; notebooks nobody left can manage go to owners and admins
      db.prepare(
        `DELETE FROM page_shares WHERE user_id = ? AND page_id IN
           (SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ?)`,
      ).run(target, wsId);
    })();
    publish({ type: 'shared-pages' }, { userIds: [target] });
    accessChanged(); // drop them from pages they have open
    publish({ type: 'members', workspaceId: wsId });
    publish({ type: 'workspaces' }, { userIds: [target] });
    return { ok: true };
  }),
);

workspaceRoutes.delete(
  '/workspaces/:id/invites/:email',
  h((req) => {
    const wsId = param(req, 'id');
    requireRole(wsId, req.user.id, 'admin');
    db.prepare('DELETE FROM workspace_invites WHERE workspace_id = ? AND email = ?').run(wsId, param(req, 'email').toLowerCase());
    publish({ type: 'members', workspaceId: wsId });
    return { ok: true };
  }),
);

// ───────────── Sharing a private notebook with specific people ─────────────

// Old clients' view of notebook grants (migration 029; server/grants.ts): `userIds` are the personal grants on a
// private notebook (everyone but the creator), and the old notebook_shares list on a shared one.
const notebookShares = legacyShareIds;

workspaceRoutes.get(
  '/notebooks/:id/shares',
  h((req) => {
    const id = param(req, 'id');
    mustAccess(notebookAccess(id, req.user.id));
    const nb = db.prepare('SELECT visibility, created_by AS createdBy FROM notebooks WHERE id = ?').get(id) as {
      visibility: string;
      createdBy: string;
    };
    return { ...nb, userIds: notebookShares(id) };
  }),
);

// Replace the list of people a private notebook is shared with: Manage holders (before migration 029: the creator).
// Newcomers get an Edit grant; people taken off lose their personal grant.
workspaceRoutes.put(
  '/notebooks/:id/shares',
  h((req) => {
    const id = param(req, 'id');
    const a = mustAccess(notebookAccess(id, req.user.id));
    if (!a.manage) throw new HttpError(403, 'Only the notebook’s creator can change who it’s shared with');
    const raw: unknown = req.body.userIds;
    if (!Array.isArray(raw) || raw.some((u) => typeof u !== 'string') || raw.length > 500) throw new HttpError(400, 'userIds must be a list of user ids');
    const wanted = new Set((raw as string[]).filter((u) => u !== req.user.id));
    if (wanted.size) assertNoLockedPages(id); // a notebook holding a locked page is shared with nobody
    for (const u of wanted) if (!roleIn(a.workspaceId, u)) throw new HttpError(400, 'You can only share with members of this workspace');
    const { added, removed } = setLegacyShares(id, wanted, req.user.id, req.user.id);
    if (removed.length || added.length) {
      if (removed.length) accessChanged(); // unshared people are disconnected from its pages
      publish({ type: 'tree', workspaceId: a.workspaceId });
      refreshTasksForNotebook(id);
    }
    return { userIds: notebookShares(id) };
  }),
);

// ───────────── Admins: every notebook's name, creator and grants (decision 3: never content) ─────────────

workspaceRoutes.get(
  '/workspaces/:id/notebooks/all',
  h((req) => {
    const wsId = param(req, 'id');
    requireRole(wsId, req.user.id, 'admin');
    return { notebooks: adminNotebookList(wsId, req.user.id, NOTEBOOK_VISIBLE_ANY) };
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
function mustShare(pageId: string, userId: string) {
  const a = mustManage(pageAccess(pageId, userId));
  if (!canSharePage(a)) throw new HttpError(403, 'Only people who can manage this notebook can share its pages');
  return a;
}

function pageShares(pageId: string, workspaceId: string): PageShares {
  const shares = (
    db
      .prepare(
        `SELECT u.id AS userId, u.name, u.email, u.color, ps.can_edit AS canEdit,
           EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ? AND m.user_id = u.id) AS member
         FROM page_shares ps JOIN users u ON u.id = ps.user_id WHERE ps.page_id = ? ORDER BY ps.created_at, u.name`,
      )
      .all(workspaceId, pageId) as (Omit<PageShare, 'canEdit' | 'member'> & { canEdit: number; member: number })[]
  ).map((r) => ({ ...r, canEdit: !!r.canEdit, member: !!r.member }));
  const invites = (
    db
      .prepare('SELECT email, can_edit AS canEdit, expires_at AS expiresAt, created_at AS createdAt FROM page_invites WHERE page_id = ? ORDER BY created_at')
      .all(pageId) as { email: string; canEdit: number; expiresAt: string | null; createdAt: string }[]
  ).map((r) => ({ ...r, canEdit: !!r.canEdit }));
  return { shares, invites };
}

const pageTitle = (id: string) => (db.prepare('SELECT title FROM pages WHERE id = ?').get(id) as { title: string }).title || 'Untitled';

/** Link to a shared page in emails: the app opens it from "Shared with me". */
const pageLink = (base: string, pageId: string) => `${base}/shared/${pageId}`;

function sharesChanged(pageId: string, userIds: string[], revoked: boolean) {
  if (revoked) accessChanged(); // revoked or downgraded: open editors close (4403) or go read-only
  // Unshared: they're unassigned from the page's tasks (#98 follow-up). A downgrade to view keeps it.
  unassignOutsiders('t.page_id = ?', pageId);
  publish({ type: 'shared-pages' }, { userIds });
  refreshPageTasks(pageId); // its tasks appear for (or vanish from) the people affected
}

function refreshPageTasks(pageId: string) {
  const rows = db.prepare('SELECT * FROM tasks WHERE page_id = ?').all(pageId) as Parameters<typeof rowToTask>[0][];
  for (const r of rows) publish({ type: 'task', task: rowToTask(r) });
}

workspaceRoutes.get(
  '/pages/:id/shares',
  h((req) => {
    const id = param(req, 'id');
    const a = mustShare(id, req.user.id);
    return pageShares(id, a.workspaceId);
  }),
);

// Share with one person: { userId } (a workspace member) or { email } (anyone), and { canEdit }.
// An existing, verified account gets the share straight away (and an email); anyone else gets an
// invite link by email, applied when they sign up and confirm that address or open the link.
workspaceRoutes.post(
  '/pages/:id/shares',
  h(async (req) => {
    const id = param(req, 'id');
    const a = mustShare(id, req.user.id);
    const b = req.body ?? {};
    const canEdit = b.canEdit === true;
    let target: { id: string; email: string } | undefined;
    let email: string | null = null;
    if (typeof b.userId === 'string') {
      target = db.prepare('SELECT id, email FROM users WHERE id = ? AND email_verified_at IS NOT NULL').get(b.userId) as typeof target;
      if (!target || !roleIn(a.workspaceId, target.id)) throw new HttpError(400, 'Pick a member of this workspace, or share by email');
    } else {
      email = str(b.email, 'Email', 200).toLowerCase();
      if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
      target = db.prepare('SELECT id, email FROM users WHERE email = ? AND email_verified_at IS NOT NULL').get(email) as typeof target;
    }
    if (target?.id === req.user.id) throw new HttpError(400, 'You already have access to this page');
    const targetIsMember = !!target && !!roleIn(a.workspaceId, target.id);
    if (!targetIsMember && !atLeast(roleIn(a.workspaceId, req.user.id), 'admin'))
      throw new HttpError(403, 'Only workspace owners and admins can share with people outside the workspace');
    const count = (db.prepare('SELECT (SELECT COUNT(*) FROM page_shares WHERE page_id = ?) + (SELECT COUNT(*) FROM page_invites WHERE page_id = ?) AS n').get(id, id) as { n: number }).n;
    if (count >= MAX_PAGE_SHARES) throw new HttpError(400, `A page can be shared with at most ${MAX_PAGE_SHARES} people`);
    const base = publicUrl(req.get('origin'));
    const mail = { pageTitle: pageTitle(id), inviterName: userName(req.user.id), canEdit };
    if (target) {
      const before = db.prepare('SELECT can_edit FROM page_shares WHERE page_id = ? AND user_id = ?').get(id, target.id) as { can_edit: number } | undefined;
      grantPageShare(id, target.id, canEdit, req.user.id);
      if (email) db.prepare('DELETE FROM page_invites WHERE page_id = ? AND email = ?').run(id, email);
      sharesChanged(id, [target.id], !!before?.can_edit && !canEdit);
      const r = before ? { sent: false } : await sendPageSharedEmail({ ...mail, canEdit: !!pageAccess(id, target.id)?.canEdit, to: target.email, link: pageLink(base, id), invite: false });
      return { status: 'shared', emailed: r.sent, ...pageShares(id, a.workspaceId) };
    }
    const token = upsertPageInvite(id, email!, canEdit, req.user.id); // applied as a share with this can_edit on sign-up
    const inviteUrl = `${base}/invite/${token}`;
    const r = await sendPageSharedEmail({ ...mail, to: email!, link: inviteUrl, invite: true });
    return { status: 'invited', emailed: r.sent, inviteUrl, ...pageShares(id, a.workspaceId) };
  }),
);

// Change what a share grants: { canEdit }.
workspaceRoutes.patch(
  '/pages/:id/shares/:userId',
  h((req) => {
    const id = param(req, 'id');
    const target = param(req, 'userId');
    const a = mustShare(id, req.user.id);
    const want = req.body?.canEdit === true; // a member's role still caps it (pageAccess)
    const r = db.prepare('UPDATE page_shares SET can_edit = ? WHERE page_id = ? AND user_id = ?').run(want ? 1 : 0, id, target);
    if (!r.changes) throw new HttpError(404, 'Share not found');
    sharesChanged(id, [target], !want);
    return pageShares(id, a.workspaceId);
  }),
);

// Stop sharing with someone. Their open editor on the page is closed (4403). Anyone holding a
// share may also remove their own (“Remove from Shared with me”).
workspaceRoutes.delete(
  '/pages/:id/shares/:userId',
  h((req) => {
    const id = param(req, 'id');
    const target = param(req, 'userId');
    const a = target === req.user.id ? mustAccess(pageAccess(id, req.user.id)) : mustShare(id, req.user.id);
    const r = db.prepare('DELETE FROM page_shares WHERE page_id = ? AND user_id = ?').run(id, target);
    if (!r.changes) throw new HttpError(404, 'Share not found');
    sharesChanged(id, [target], true);
    return pageShares(id, a.workspaceId);
  }),
);

workspaceRoutes.delete(
  '/pages/:id/invites/:email',
  h((req) => {
    const id = param(req, 'id');
    const a = mustShare(id, req.user.id);
    db.prepare('DELETE FROM page_invites WHERE page_id = ? AND email = ?').run(id, param(req, 'email').toLowerCase());
    return pageShares(id, a.workspaceId);
  }),
);

// Pages shared with me, newest first, across workspaces (the sidebar's "Shared with me").
workspaceRoutes.get(
  '/shared-pages',
  h((req) => {
    const rows = db
      .prepare(
        `SELECT p.id, p.title, p.icon, n.workspace_id AS workspaceId, w.name AS workspaceName, ps.can_edit AS canEdit,
           (SELECT m.role FROM workspace_members m WHERE m.workspace_id = n.workspace_id AND m.user_id = ps.user_id) AS role,
           u.name AS sharedByName, ps.created_at AS sharedAt
         FROM page_shares ps JOIN pages p ON p.id = ps.page_id JOIN sections s ON s.id = p.section_id
         JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id
         LEFT JOIN users u ON u.id = ps.created_by
         WHERE ps.user_id = ? AND p.deleted_at IS NULL AND (p.locked_by IS NULL OR p.locked_by = ps.user_id) ORDER BY ps.created_at DESC`,
      )
      .all(req.user.id) as (Omit<SharedPage, 'canEdit' | 'member'> & { canEdit: number; role: Role | null })[];
    // canEdit is what the user can actually do (pageAccess): the share, capped by a member's role.
    return rows.map(({ role, ...r }) => ({ ...r, member: !!role, canEdit: !!r.canEdit && (!role || atLeast(role, 'member')) })) satisfies SharedPage[];
  }),
);

// The tasks that live on a page, as the caller may see them (TASK_VISIBLE): what the page's task
// references render from. Workspace members already have these from GET /workspaces/:id/tasks; this is
// for someone holding a page share from outside the workspace.
workspaceRoutes.get(
  '/pages/:id/tasks',
  h((req) => {
    const id = param(req, 'id');
    mustAccess(pageAccess(id, req.user.id));
    const rows = db
      .prepare(`SELECT * FROM tasks t WHERE t.page_id = @id AND t.occurrence_of IS NULL AND ${TASK_VISIBLE} ORDER BY t.created_at LIMIT 1000`)
      .all({ id, userId: req.user.id }) as Parameters<typeof rowToTask>[0][];
    return rows.map((r) => rowToTask(r));
  }),
);

// Who can open a page: its tasks' assignee picker (#98 follow-up). Workspace members who can see it
// plus the people it is shared with; names and colours only. For a share holder from outside the
// workspace, this is the only view of who is in it.
workspaceRoutes.get(
  '/pages/:id/people',
  h((req) => {
    const id = param(req, 'id');
    mustAccess(pageAccess(id, req.user.id));
    return pagePeople(id);
  }),
);

// Tasks assigned to me on pages shared with me from workspaces I'm not a member of: they show in my
// own task views, under their page (#98 follow-up). Members get theirs from GET /workspaces/:id/tasks.
workspaceRoutes.get(
  '/shared-tasks',
  h((req) => {
    const rows = db
      .prepare(
        `SELECT * FROM tasks t WHERE t.assignee_id = @userId AND t.page_id IS NOT NULL AND t.occurrence_of IS NULL
           AND (t.status = 'open' OR t.completed_at > @since)
           AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = t.workspace_id AND m.user_id = @userId)
           AND ${TASK_VISIBLE}
         ORDER BY t.created_at LIMIT 1000`,
      )
      .all({ userId: req.user.id, since: new Date(Date.now() - 30 * 864e5).toISOString() }) as Parameters<typeof rowToTask>[0][];
    return rows.map((r) => rowToTask(r));
  }),
);

/** POST /invites/:token/accept for a page invite: the account's email must be the invited one. */
function acceptPageInvite(userId: string, email: string, token: string) {
  const inv = findPageInvite(token);
  if (!inv) throw new HttpError(404, 'This invite link is no longer valid');
  if (inv.expired) throw new HttpError(410, 'This invite has expired. Ask for a new one.');
  if (email.toLowerCase() !== inv.email.toLowerCase())
    throw new HttpError(403, `This invite was sent to ${inv.email}. Sign in with that email address to accept it.`);
  db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM page_shares WHERE page_id = ? AND user_id = ?').get(inv.pageId, userId))
      grantPageShare(inv.pageId, userId, inv.canEdit, inv.invitedBy);
    db.prepare('DELETE FROM page_invites WHERE page_id = ? AND email = ?').run(inv.pageId, inv.email);
  })();
  publish({ type: 'shared-pages' }, { userIds: [userId] });
  refreshPageTasks(inv.pageId);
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
    requireRole(wsId, req.user.id, 'viewer');
    const q = String(req.query.today ?? '');
    const today = /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : new Date().toISOString().slice(0, 10);
    return db
      .prepare(
        `SELECT u.id, u.email, u.name, u.color, m.role,
           COUNT(t.id) AS openTasks,
           COALESCE(SUM(t.due_date < @today), 0) AS overdueTasks,
           COALESCE(SUM(t.due_date = @today), 0) AS dueTodayTasks
         FROM workspace_members m JOIN users u ON u.id = m.user_id
         LEFT JOIN tasks t ON t.workspace_id = m.workspace_id AND t.assignee_id = m.user_id AND t.status = 'open'
           AND ${TASK_VISIBLE}
         WHERE m.workspace_id = @wsId
         GROUP BY u.id ORDER BY u.name COLLATE NOCASE`,
      )
      .all({ wsId, today, userId: req.user.id }) as TeamMember[];
  }),
);
