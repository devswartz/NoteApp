// Workspaces: membership and invites. Only what the ported domains need so far; server/workspaces.ts and
// server/routes/workspaces.ts still hold the rest of this domain's SQL.
import { all, column, first, run, value } from '../../platform/db/index.ts';
import type { Role } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

export async function isMember(exec: Db, workspaceId: string, userId: string): Promise<boolean> {
  return !!(await exec
    .selectFrom('workspace_members')
    .select('user_id')
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', userId)
    .executeTakeFirst());
}

export async function workspaceIdsOf(exec: Db, userId: string): Promise<string[]> {
  return (await exec.selectFrom('workspace_members').select('workspace_id').where('user_id', '=', userId).execute()).map((r) => r.workspace_id);
}

/** Add a member unless already one. True when added. */
export async function addMemberIfAbsent(exec: Db, m: { workspaceId: string; userId: string; role: string; joinedAt: string }): Promise<boolean> {
  const r = await exec
    .insertInto('workspace_members')
    .values({ workspace_id: m.workspaceId, user_id: m.userId, role: m.role, joined_at: m.joinedAt })
    .onConflict((oc) => oc.doNothing())
    .executeTakeFirst();
  return Number(r.numInsertedOrUpdatedRows ?? 0n) > 0;
}

export interface LiveInvite {
  workspace_id: string;
  role: string;
  grants: string | null;
  invited_by: string;
}

/** Unexpired workspace invites for an email (NOCASE column: case-insensitive). */
export async function liveInvitesFor(exec: Db, email: string, ts: string): Promise<LiveInvite[]> {
  return exec
    .selectFrom('workspace_invites')
    .select(['workspace_id', 'role', 'grants', 'invited_by'])
    .where('email', '=', email)
    .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', ts)]))
    .execute();
}

export async function hasLiveInvite(exec: Db, email: string, ts: string): Promise<boolean> {
  return !!(await exec
    .selectFrom('workspace_invites')
    .select('workspace_id')
    .where('email', '=', email)
    .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', ts)]))
    .executeTakeFirst());
}

export async function deleteLiveInvitesFor(exec: Db, email: string, ts: string): Promise<void> {
  await exec
    .deleteFrom('workspace_invites')
    .where('email', '=', email)
    .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', ts)]))
    .execute();
}

/** A live single-page invite (#98) for this email that a workspace owner or admin sent. */
export async function hasLiveAdminPageInvite(exec: Db, email: string, ts: string): Promise<boolean> {
  return !!(await exec
    .selectFrom('page_invites as i')
    .innerJoin('pages as p', 'p.id', 'i.page_id')
    .innerJoin('sections as s', 's.id', 'p.section_id')
    .innerJoin('notebooks as n', 'n.id', 's.notebook_id')
    .innerJoin('workspace_members as m', (j) =>
      j.onRef('m.workspace_id', '=', 'n.workspace_id').onRef('m.user_id', '=', 'i.invited_by').on('m.role', 'in', ['owner', 'admin']),
    )
    .select('i.page_id')
    .where('i.email', '=', email)
    .where((eb) => eb.or([eb('i.expires_at', 'is', null), eb('i.expires_at', '>', ts)]))
    .executeTakeFirst());
}

// ── Domain 3b: workspaces, members, invites, page shares (SQL from server/workspaces.ts and routes/workspaces.ts) ──


export const userName = async (exec: Db, id: string) => (await value<string>(exec, 'SELECT name FROM users WHERE id = ?', [id])) ?? 'Someone';
export const workspaceName = async (exec: Db, id: string) => (await value<string>(exec, 'SELECT name FROM workspaces WHERE id = ?', [id]))!;
export const memberIds = (exec: Db, workspaceId: string) => column<string>(exec, 'SELECT user_id FROM workspace_members WHERE workspace_id = ?', [workspaceId]);
export const defaultWorkspaceOf = (exec: Db, userId: string) => value<string | null>(exec, 'SELECT default_workspace_id FROM users WHERE id = ?', [userId]);

/** The user's workspaces with their role, oldest first. */
export const myWorkspaceRows = (exec: Db, userId: string) =>
  all<{ id: string; name: string; role: Role; createdAt: string; icon: string | null; iconColor: string | null }>(
    exec,
    `SELECT w.id, w.name, m.role, w.created_at AS createdAt, w.icon, w.icon_color AS iconColor FROM workspaces w
     JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at, w.id`,
    [userId],
  );

/** Set the given columns of a workspace (name, icon, icon_color). */
export async function setWorkspaceFields(exec: Db, wsId: string, f: { name?: string; icon?: string | null; icon_color?: string | null }) {
  const cols = Object.keys(f) as (keyof typeof f)[];
  if (cols.length) await run(exec, `UPDATE workspaces SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`, { ...f, id: wsId });
}

export const templateIdsIn = (exec: Db, wsId: string) => column<string>(exec, 'SELECT id FROM templates WHERE workspace_id = ?', [wsId]);
export const uploadsIn = (exec: Db, wsId: string) => all<{ id: string; ext: string }>(exec, 'SELECT id, ext FROM files WHERE workspace_id = ?', [wsId]);
export const deleteWorkspace = (exec: Db, wsId: string) => run(exec, 'DELETE FROM workspaces WHERE id = ?', [wsId]);

export const membersOf = (exec: Db, wsId: string) =>
  all<{ id: string; email: string; name: string; color: string; role: Role; sub: string | null; membershipVersion: number | null }>(
    exec,
    `SELECT u.id, u.email, u.name, u.color, m.role, u.external_sub AS sub, m.membership_version AS membershipVersion FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ? ORDER BY u.name COLLATE NOCASE, u.id`,
    [wsId],
  );

export const invitesOf = (exec: Db, wsId: string) =>
  all<{ email: string; role: Role; invitedBy: string; createdAt: string; expiresAt: string | null }>(
    exec,
    `SELECT email, role, invited_by AS invitedBy, created_at AS createdAt, expires_at AS expiresAt
     FROM workspace_invites WHERE workspace_id = ? ORDER BY created_at, email`,
    [wsId],
  );

export const verifiedUserByEmail = (exec: Db, email: string) =>
  first<{ id: string; email: string }>(exec, 'SELECT id, email FROM users WHERE email = ? AND email_verified_at IS NOT NULL', [email]);
export const verifiedUserById = (exec: Db, id: string) =>
  first<{ id: string; email: string }>(exec, 'SELECT id, email FROM users WHERE id = ? AND email_verified_at IS NOT NULL', [id]);

export const insertMember = (exec: Db, wsId: string, userId: string, role: Role, ts: string) =>
  run(exec, 'INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)', [wsId, userId, role, ts]);
export const deleteInvite = (exec: Db, wsId: string, email: string) => run(exec, 'DELETE FROM workspace_invites WHERE workspace_id = ? AND email = ?', [wsId, email]);
export const inviteRole = (exec: Db, wsId: string, email: string) => value<Role>(exec, 'SELECT role FROM workspace_invites WHERE workspace_id = ? AND email = ?', [wsId, email]);
export const inviteGrantsRow = (exec: Db, wsId: string, email: string) =>
  first<{ grants: string | null; invited_by: string }>(exec, 'SELECT grants, invited_by FROM workspace_invites WHERE workspace_id = ? AND email = ?', [wsId, email]);

export const teamInWorkspace = async (exec: Db, teamId: string, wsId: string) => !!(await first(exec, 'SELECT 1 AS x FROM teams WHERE id = ? AND workspace_id = ?', [teamId, wsId]));
export const ownerCount = async (exec: Db, wsId: string) => (await value<number>(exec, "SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role = 'owner'", [wsId]))!;
export const setMemberRole = (exec: Db, wsId: string, userId: string, role: Role) =>
  run(exec, 'UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?', [role, wsId, userId]);

/** Remove a member and what hangs on the membership (open assignments, teams, old shares, page shares). Call in a transaction, with grants.memberLeft. */
export async function removeMemberRows(exec: Db, wsId: string, userId: string) {
  await run(exec, 'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [wsId, userId]);
  await run(exec, "UPDATE tasks SET assignee_id = NULL, assigned_by = NULL WHERE workspace_id = ? AND assignee_id = ? AND status = 'open'", [wsId, userId]);
  await run(exec, 'DELETE FROM team_members WHERE user_id = ? AND team_id IN (SELECT id FROM teams WHERE workspace_id = ?)', [userId, wsId]);
  await run(exec, 'DELETE FROM notebook_shares WHERE user_id = ? AND notebook_id IN (SELECT id FROM notebooks WHERE workspace_id = ?)', [userId, wsId]);
}
export async function removeMemberPageShares(exec: Db, wsId: string, userId: string) {
  await run(
    exec,
    `DELETE FROM page_shares WHERE user_id = ? AND page_id IN
       (SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ?)`,
    [userId, wsId],
  );
}

export const notebookShareInfo = (exec: Db, id: string) =>
  first<{ visibility: string; createdBy: string }>(exec, 'SELECT visibility, created_by AS createdBy FROM notebooks WHERE id = ?', [id]);

// ── Invites (token scheme in server/workspaces.ts) ──

export async function upsertInvite(
  exec: Db,
  i: { workspaceId: string; email: string; role: Role; invitedBy: string; ts: string; tokenHash: string; expiresAt: string; grants: string | null; setGrants: boolean },
) {
  await run(
    exec,
    `INSERT INTO workspace_invites (workspace_id, email, role, invited_by, created_at, token_hash, expires_at, grants)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (workspace_id, email) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by,
       created_at = excluded.created_at, token_hash = excluded.token_hash, expires_at = excluded.expires_at,
       grants = CASE WHEN ? THEN excluded.grants ELSE workspace_invites.grants END`,
    [i.workspaceId, i.email, i.role, i.invitedBy, i.ts, i.tokenHash, i.expiresAt, i.grants, i.setGrants ? 1 : 0],
  );
}

/** The newest unexpired workspace invite for an email, with who sent it (for the confirmation email's wording). */
export const latestLiveInviteFor = (exec: Db, email: string, ts: string) =>
  first<{ workspace_id: string; workspace_name: string; inviter_name: string; inviter_email: string }>(
    exec,
    `SELECT i.workspace_id, w.name AS workspace_name, u.name AS inviter_name, u.email AS inviter_email
     FROM workspace_invites i JOIN workspaces w ON w.id = i.workspace_id JOIN users u ON u.id = i.invited_by
     WHERE i.email = ? AND (i.expires_at IS NULL OR i.expires_at > ?)
     ORDER BY i.created_at DESC LIMIT 1`,
    [email, ts],
  );

export const inviteByTokenHash = (exec: Db, tokenHash: string) =>
  first<{ workspace_id: string; email: string; role: Role; expires_at: string | null; workspace_name: string; inviter_name: string }>(
    exec,
    `SELECT i.workspace_id, i.email, i.role, i.expires_at, w.name AS workspace_name, u.name AS inviter_name
     FROM workspace_invites i JOIN workspaces w ON w.id = i.workspace_id JOIN users u ON u.id = i.invited_by
     WHERE i.token_hash = ?`,
    [tokenHash],
  );

export async function upsertPageInvite(exec: Db, i: { pageId: string; email: string; canEdit: boolean; invitedBy: string; tokenHash: string; expiresAt: string; ts: string }) {
  await run(
    exec,
    `INSERT INTO page_invites (page_id, email, can_edit, invited_by, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (page_id, email) DO UPDATE SET can_edit = excluded.can_edit, invited_by = excluded.invited_by,
       token_hash = excluded.token_hash, expires_at = excluded.expires_at, created_at = excluded.created_at`,
    [i.pageId, i.email, i.canEdit ? 1 : 0, i.invitedBy, i.tokenHash, i.expiresAt, i.ts],
  );
}

export const pageInviteByTokenHash = (exec: Db, tokenHash: string) =>
  first<{ page_id: string; email: string; can_edit: number; expires_at: string | null; invited_by: string; title: string; workspace_id: string; workspace_name: string; inviter_name: string }>(
    exec,
    `SELECT i.page_id, i.email, i.can_edit, i.expires_at, i.invited_by, p.title, n.workspace_id, w.name AS workspace_name, u.name AS inviter_name
     FROM page_invites i JOIN pages p ON p.id = i.page_id JOIN sections s ON s.id = p.section_id
     JOIN notebooks n ON n.id = s.notebook_id JOIN workspaces w ON w.id = n.workspace_id JOIN users u ON u.id = i.invited_by
     WHERE i.token_hash = ? AND p.deleted_at IS NULL AND p.locked_by IS NULL`, // a locked page can't be joined (server/locks.ts)
    [tokenHash],
  );

// ── Page shares (#98, migration 013) ──

/** Grant (or update) a page share. */
export async function grantPageShare(exec: Db, pageId: string, userId: string, canEdit: boolean, by: string | null, ts: string) {
  await run(
    exec,
    `INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (page_id, user_id) DO UPDATE SET can_edit = excluded.can_edit`,
    [pageId, userId, canEdit ? 1 : 0, by, ts],
  );
}

/** Turn every live page invite for `email` into a page share for `userId`. Returns how many. Call inside a transaction. */
export async function acceptPendingPageInvites(exec: Db, userId: string, email: string, ts: string): Promise<number> {
  const live = '(expires_at IS NULL OR expires_at > ?)';
  const rows = await all<{ page_id: string; can_edit: number; invited_by: string }>(
    exec,
    `SELECT page_id, can_edit, invited_by FROM page_invites WHERE email = ? AND ${live}`,
    [email, ts],
  );
  for (const r of rows)
    // With the rights the invite asked for: outsiders may hold edit shares too (#98 follow-up).
    await run(exec, 'INSERT INTO page_shares (page_id, user_id, can_edit, created_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', [
      r.page_id, userId, r.can_edit ? 1 : 0, r.invited_by, ts,
    ]);
  await run(exec, `DELETE FROM page_invites WHERE email = ? AND ${live}`, [email, ts]);
  return rows.length;
}

export const pageSharesOf = (exec: Db, pageId: string, workspaceId: string) =>
  all<{ userId: string; name: string; email: string; color: string; canEdit: number; member: number }>(
    exec,
    `SELECT u.id AS userId, u.name, u.email, u.color, ps.can_edit AS canEdit,
       EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ? AND m.user_id = u.id) AS member
     FROM page_shares ps JOIN users u ON u.id = ps.user_id WHERE ps.page_id = ? ORDER BY ps.created_at, u.name, u.id`,
    [workspaceId, pageId],
  );

export const pageInvitesOf = (exec: Db, pageId: string) =>
  all<{ email: string; canEdit: number; expiresAt: string | null; createdAt: string }>(
    exec,
    'SELECT email, can_edit AS canEdit, expires_at AS expiresAt, created_at AS createdAt FROM page_invites WHERE page_id = ? ORDER BY created_at, email',
    [pageId],
  );

export const pageTitle = async (exec: Db, id: string) => (await value<string>(exec, 'SELECT title FROM pages WHERE id = ?', [id])) || 'Untitled';
export const tasksOnPage = <R>(exec: Db, pageId: string) => all<R>(exec, 'SELECT * FROM tasks WHERE page_id = ?', [pageId]);
export const shareCount = async (exec: Db, pageId: string) =>
  (await value<number>(exec, 'SELECT (SELECT COUNT(*) FROM page_shares WHERE page_id = ?) + (SELECT COUNT(*) FROM page_invites WHERE page_id = ?) AS n', [pageId, pageId]))!;
export const shareCanEdit = (exec: Db, pageId: string, userId: string) =>
  first<{ can_edit: number }>(exec, 'SELECT can_edit FROM page_shares WHERE page_id = ? AND user_id = ?', [pageId, userId]);
export const deletePageInvite = (exec: Db, pageId: string, email: string) => run(exec, 'DELETE FROM page_invites WHERE page_id = ? AND email = ?', [pageId, email]);
export const setShareCanEdit = (exec: Db, pageId: string, userId: string, canEdit: boolean) =>
  run(exec, 'UPDATE page_shares SET can_edit = ? WHERE page_id = ? AND user_id = ?', [canEdit ? 1 : 0, pageId, userId]);
export const deletePageShare = (exec: Db, pageId: string, userId: string) => run(exec, 'DELETE FROM page_shares WHERE page_id = ? AND user_id = ?', [pageId, userId]);
