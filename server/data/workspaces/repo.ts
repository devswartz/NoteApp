// Workspaces: membership and invites. Only what the ported domains need so far; server/workspaces.ts and
// server/routes/workspaces.ts still hold the rest of this domain's SQL.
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
