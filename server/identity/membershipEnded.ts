// The one removal function (spec §3.1, docs/design/core-org-authority.md): a person's membership of a workspace ends.
// Called by the member route (remove / leave), and in shadow/core by the webhook worker, the delta sweep, the point
// lookup and the sign-in reconcile. Same effect everywhere:
//   rows      workspace_members, open assignments, team memberships, old notebook shares (removeMemberRows); their
//             notebook grants there, with notebooks nobody can manage handed to owners and admins (grants.memberLeft);
//             their page shares in the workspace (removeMemberPageShares)
//   live      shadow/core: their collab sockets on the workspace's pages close with 4403; every mode: open pages are
//             re-checked (accessChanged), and members/workspaces/shared-pages events are published.
import { first, inTx } from '../platform/db/index.ts';
import { withOrgScope, type Db } from '../data/db.ts';
import * as repo from '../data/workspaces/repo.ts';
import * as grants from '../data/grants/repo.ts';
import { accessChanged } from '../access.ts';
import { publish } from '../events.ts';
import { closeUserWorkspaceCollab } from '../collab.ts';
import { workspaceAuthority } from './authority.ts';

/** The database part. Call inside the caller's transaction (the member route checks "last owner" in the same one). */
export async function removeMembershipRows(tx: Db, workspaceId: string, userId: string): Promise<void> {
  await repo.removeMemberRows(tx, workspaceId, userId);
  await grants.memberLeft(tx, workspaceId, userId); // their grants there go; notebooks nobody left can manage go to owners and admins
  await repo.removeMemberPageShares(tx, workspaceId, userId);
}

/** The live part, after the transaction committed. */
export function membershipEndedEffects(workspaceId: string, userId: string): void {
  if (workspaceAuthority() !== 'local') closeUserWorkspaceCollab(userId, workspaceId);
  publish({ type: 'shared-pages' }, { userIds: [userId] });
  accessChanged(); // drop them from pages they have open
  publish({ type: 'members', workspaceId });
  publish({ type: 'workspaces' }, { userIds: [userId] });
}

/**
 * End `userId`'s membership of `workspaceId`: rows in one transaction (the caller's, when given), then the live
 * effects. A no-op (false) when they weren't a member. Effects run after commit only when this opened the transaction;
 * with `exec`, the caller runs membershipEndedEffects after its own commit.
 */
export async function applyMembershipEnded(workspaceId: string, userId: string, exec?: Db): Promise<boolean> {
  const run = async (tx: Db) => {
    if (!(await first(tx, 'SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, userId]))) return false;
    await removeMembershipRows(tx, workspaceId, userId);
    return true;
  };
  if (exec) return run(exec);
  const removed = await withOrgScope(workspaceId, (db) => inTx(db, run));
  if (removed) membershipEndedEffects(workspaceId, userId);
  return removed;
}
