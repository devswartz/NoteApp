// Notebook grants (migration 029): the writes and the compatibility layer for old clients. The model is explained
// at the top of server/grants.ts, which keeps synchronous copies of grantsOf, putGrant, shareWithWorkspace and
// makePrivate for code not ported yet. Same SQL and order as before; call the multi-statement functions inside a
// transaction (`inTx`) where the old code had one.
import { all, column, first, inTx, run, value } from '../../platform/db/index.ts';
import { HttpError, type GrantRole } from '../../access.ts';
import { now } from '../../db.ts';
import type { Db } from '../db.ts';
import type { GrantInput, GrantRow, InviteGrants, PrincipalKind } from '../../grants.ts';

const RANK_OF: Record<GrantRole, number> = { view: 1, edit: 2, manage: 3 };
const key = (g: { principalKind: string; principalId: string }) => `${g.principalKind}:${g.principalId}`;

export async function grantsOf(exec: Db, notebookId: string): Promise<GrantRow[]> {
  return all<GrantRow>(
    exec,
    `SELECT principal_kind AS principalKind, principal_id AS principalId, role FROM notebook_grants WHERE notebook_id = ?
     ORDER BY principal_kind, created_at, principal_id`,
    [notebookId],
  );
}

/** Add or replace one grant. */
export async function putGrant(exec: Db, notebookId: string, kind: PrincipalKind, principalId: string, role: GrantRole, by: string | null) {
  await run(
    exec,
    `INSERT INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (notebook_id, principal_kind, principal_id) DO UPDATE SET role = excluded.role`,
    [notebookId, kind, principalId, role, by, now()],
  );
}

export async function dropGrant(exec: Db, notebookId: string, kind: PrincipalKind, principalId: string) {
  await run(exec, 'DELETE FROM notebook_grants WHERE notebook_id = ? AND principal_kind = ? AND principal_id = ?', [notebookId, kind, principalId]);
}

/** Old clients' "shared with" list (see server/grants.ts legacyShareIds). */
export async function legacyShareIds(exec: Db, notebookId: string): Promise<string[]> {
  const nb = (await first<{ visibility: string; created_by: string }>(exec, 'SELECT visibility, created_by FROM notebooks WHERE id = ?', [notebookId]))!;
  return nb.visibility === 'private'
    ? column<string>(
        exec,
        "SELECT principal_id AS id FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'user' AND principal_id != ? ORDER BY created_at, principal_id",
        [notebookId, nb.created_by],
      )
    : column<string>(
        exec,
        `SELECT ns.user_id AS id FROM notebook_shares ns WHERE ns.notebook_id = ? AND EXISTS (SELECT 1 FROM notebook_grants g
           WHERE g.notebook_id = ns.notebook_id AND g.principal_kind = 'user' AND g.principal_id = ns.user_id) ORDER BY ns.created_at, ns.notebook_id, ns.user_id`,
        [notebookId],
      );
}

/** PUT /notebooks/:id/shares (see server/grants.ts setLegacyShares). */
export async function setLegacyShares(exec: Db, notebookId: string, wanted: Set<string>, by: string, keep: string) {
  const before = new Set(await legacyShareIds(exec, notebookId));
  const removed = [...before].filter((u) => !wanted.has(u) && u !== keep);
  const added = [...wanted].filter((u) => !before.has(u));
  await inTx(exec, async (tx) => {
    for (const u of removed) {
      await dropGrant(tx, notebookId, 'user', u);
      await run(tx, 'DELETE FROM notebook_shares WHERE notebook_id = ? AND user_id = ?', [notebookId, u]);
    }
    for (const u of added) {
      await run(
        tx,
        `INSERT INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, 'user', ?, 'edit', ?, ?)
         ON CONFLICT DO NOTHING`,
        [notebookId, u, by, now()],
      );
      await run(tx, 'INSERT INTO notebook_shares (notebook_id, user_id, created_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [notebookId, u, by, now()]);
    }
  });
  return { added, removed };
}

/** `userId` left workspace `workspaceId` (see server/grants.ts memberLeft). Call in the transaction that removes them. */
export async function memberLeft(exec: Db, workspaceId: string, userId: string) {
  await run(
    exec,
    `DELETE FROM notebook_grants WHERE principal_kind = 'user' AND principal_id = @userId
       AND notebook_id IN (SELECT id FROM notebooks WHERE workspace_id = @ws AND created_by != @userId)`,
    { ws: workspaceId, userId },
  );
  await ensureManagers(exec, workspaceId);
}

/**
 * A notebook keeps a Manage holder among the members (see server/grants.ts ensureManagers). `only`: look at these
 * notebooks alone (an account deletion: the notebooks that stay behind it, not every notebook of the workspace).
 */
export async function ensureManagers(exec: Db, workspaceId: string, only?: string[]): Promise<string[]> {
  const found = await column<string>(
    exec,
    `SELECT n.id FROM notebooks n WHERE n.workspace_id = @ws
       AND NOT EXISTS (SELECT 1 FROM notebook_grants g JOIN workspace_members m ON m.workspace_id = n.workspace_id AND m.user_id = g.principal_id
                       WHERE g.notebook_id = n.id AND g.principal_kind = 'user' AND g.role = 'manage')
       AND NOT EXISTS (SELECT 1 FROM notebook_grants g WHERE g.notebook_id = n.id AND g.principal_kind = 'workspace')`,
    { ws: workspaceId },
  );
  const orphans = only ? found.filter((id) => only.includes(id)) : found;
  const promoted: string[] = [];
  for (const id of orphans) {
    const n = await run(
      exec,
      `UPDATE notebook_grants SET role = 'manage' WHERE notebook_id = @id AND principal_kind = 'user' AND role = 'edit'
         AND principal_id IN (SELECT user_id FROM workspace_members WHERE workspace_id = @ws AND role != 'viewer')`,
      { id, ws: workspaceId },
    );
    if (n) promoted.push(id);
  }
  return promoted;
}

export interface AdminNotebook {
  id: string;
  name: string;
  color: string;
  createdBy: string;
  mine: boolean;
  inTrash: boolean;
  grants: GrantRow[];
}

/** Every notebook of a workspace with its creator and grants: what owners and admins see (names, never content). */
export async function adminNotebookList(exec: Db, workspaceId: string, userId: string, visibleSql: string): Promise<AdminNotebook[]> {
  const rows = await all<Omit<AdminNotebook, 'grants' | 'mine' | 'inTrash'> & { mine: number; inTrash: number }>(
    exec,
    `SELECT n.id, n.name, n.color, n.created_by AS createdBy, n.deleted_at IS NOT NULL AS inTrash, ${visibleSql} AS mine
     FROM notebooks n WHERE n.workspace_id = @ws ORDER BY n.position, n.id`,
    { ws: workspaceId, userId },
  );
  const out: AdminNotebook[] = [];
  for (const r of rows) out.push({ ...r, mine: !!r.mine, inTrash: !!r.inTrash, grants: await grantsOf(exec, r.id) });
  return out;
}

/** Every principal belongs to the notebook's workspace (see server/grants.ts assertPrincipalsIn). Throws 400. */
export async function assertPrincipalsIn(exec: Db, workspaceId: string, grants: GrantInput[]) {
  for (const g of grants) {
    const ok =
      g.principalKind === 'workspace'
        ? g.principalId === workspaceId
        : g.principalKind === 'team'
          ? !!(await first(exec, 'SELECT 1 AS x FROM teams WHERE id = ? AND workspace_id = ?', [g.principalId, workspaceId]))
          : !!(await first(exec, 'SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, g.principalId]));
    if (!ok) throw new HttpError(400, 'You can only give access to members and teams of this notebook’s workspace, or to the whole workspace');
  }
}

/** Does this set of grants keep a Manage holder: a personal Manage grant of a workspace member who isn't a viewer? */
export async function keepsManager(exec: Db, workspaceId: string, grants: GrantInput[]): Promise<boolean> {
  for (const g of grants)
    if (
      g.principalKind === 'user' &&
      g.role === 'manage' &&
      (await first(exec, "SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role != 'viewer'", [workspaceId, g.principalId]))
    )
      return true;
  return false;
}

/** The stored compatibility flag old clients read (see server/grants.ts syncVisibility). */
export async function syncVisibility(exec: Db, notebookId: string, workspaceGrantRemoved = false) {
  const nb = await first<{ visibility: string; created_by: string }>(exec, 'SELECT visibility, created_by FROM notebooks WHERE id = ?', [notebookId]);
  if (!nb) return;
  const grants = await grantsOf(exec, notebookId);
  const shared =
    grants.some((g) => g.principalKind === 'workspace') ||
    (!workspaceGrantRemoved && nb.visibility === 'shared' && grants.some((g) => !(g.principalKind === 'user' && g.principalId === nb.created_by)));
  const v = shared ? 'shared' : 'private';
  if (v !== nb.visibility) await run(exec, 'UPDATE notebooks SET visibility = ? WHERE id = ?', [v, notebookId]);
}

/** Make a notebook's grants exactly `wanted` (see server/grants.ts replaceGrants). One transaction, as before. */
export async function replaceGrants(exec: Db, notebookId: string, workspaceId: string, wanted: GrantInput[], by: string) {
  const dedup = new Map<string, GrantInput>();
  for (const g of wanted) dedup.set(key(g), g);
  const next = [...dedup.values()];
  if (!(await keepsManager(exec, workspaceId, next)))
    throw new HttpError(400, 'A notebook needs at least one person who can manage it. Give someone else Manage first.', 'last_manager');
  const before = new Map((await grantsOf(exec, notebookId)).map((g) => [key(g), g] as const));
  let changed = false;
  let narrowed = false;
  await inTx(exec, async (tx) => {
    for (const [k, g] of before) {
      const n = dedup.get(k);
      if (!n) {
        await dropGrant(tx, notebookId, g.principalKind, g.principalId);
        if (g.principalKind === 'user') await run(tx, 'DELETE FROM notebook_shares WHERE notebook_id = ? AND user_id = ?', [notebookId, g.principalId]);
        changed = narrowed = true;
      } else if (n.role !== g.role) {
        if (RANK_OF[n.role] < RANK_OF[g.role]) narrowed = true;
        changed = true;
      }
    }
    for (const g of next) {
      const b = before.get(key(g));
      if (!b || b.role !== g.role) {
        await putGrant(tx, notebookId, g.principalKind, g.principalId, g.role, by);
        changed = true;
      }
    }
    await syncVisibility(tx, notebookId, [...before.values()].some((g) => g.principalKind === 'workspace' && !dedup.has(key(g))));
  });
  return { changed, narrowed };
}

/** Grants with display names (users, teams, the workspace), for GET /notebooks/:id/grants. */
export async function namedGrants(exec: Db, notebookId: string) {
  const out = [];
  for (const g of await grantsOf(exec, notebookId)) {
    const table = g.principalKind === 'user' ? 'users' : g.principalKind === 'team' ? 'teams' : 'workspaces';
    const name = await value<string>(exec, `SELECT name FROM ${table} WHERE id = ?`, [g.principalId]);
    out.push({ ...g, name: name ?? null });
  }
  return out;
}

/** A notebook nobody in the workspace can manage any more (admin "take over"). */
export async function orphaned(exec: Db, notebookId: string, workspaceId: string): Promise<boolean> {
  if (await first(exec, "SELECT 1 AS x FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'workspace'", [notebookId])) return false;
  return !(await keepsManager(exec, workspaceId, await grantsOf(exec, notebookId)));
}

/** Apply an invite's teams and notebooks to someone who just joined `workspaceId`. Skips what no longer exists. */
export async function applyInviteGrants(exec: Db, workspaceId: string, userId: string, json: string | null, by: string | null) {
  if (!json) return;
  let g: InviteGrants;
  try {
    g = JSON.parse(json) as InviteGrants;
  } catch {
    return;
  }
  for (const t of g.teamIds ?? []) {
    if (await first(exec, 'SELECT 1 AS x FROM teams WHERE id = ? AND workspace_id = ?', [t, workspaceId]))
      await run(exec, 'INSERT INTO team_members (team_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [t, userId]);
  }
  for (const nb of g.notebooks ?? []) {
    if (!(await first(exec, 'SELECT 1 AS x FROM notebooks WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL', [nb.id, workspaceId]))) continue;
    // A notebook holding a locked page is shared with nobody (server/locks.ts), whatever the invite said.
    if (await first(exec, 'SELECT 1 AS x FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ? AND p.locked_by IS NOT NULL', [nb.id])) continue;
    const cur = await value<GrantRole>(exec, "SELECT role FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'user' AND principal_id = ?", [nb.id, userId]);
    if (!cur || RANK_OF[cur] < RANK_OF[nb.role]) await putGrant(exec, nb.id, 'user', userId, nb.role, by);
    await syncVisibility(exec, nb.id);
  }
}

// ── Old clients' visibility toggle (PATCH /notebooks/:id {visibility}) ──

/** Old clients' "Share with workspace": a grant (edit) to the whole workspace. */
export async function shareWithWorkspace(exec: Db, notebookId: string, by: string) {
  const ws = (await value<string>(exec, 'SELECT workspace_id FROM notebooks WHERE id = ?', [notebookId]))!;
  await inTx(exec, async (tx) => {
    await run(
      tx,
      `INSERT INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, 'workspace', ?, 'edit', ?, ?)
       ON CONFLICT DO NOTHING`,
      [notebookId, ws, by, now()],
    );
    await run(tx, "UPDATE notebooks SET visibility = 'shared' WHERE id = ?", [notebookId]);
  });
}

/** Old clients' "Make private" (see server/grants.ts makePrivate before domain 4). */
export async function makePrivate(exec: Db, notebookId: string) {
  const creator = (await value<string>(exec, 'SELECT created_by FROM notebooks WHERE id = ?', [notebookId]))!;
  await inTx(exec, async (tx) => {
    await run(
      tx,
      `DELETE FROM notebook_grants WHERE notebook_id = @nb AND NOT (principal_kind = 'user' AND (principal_id = @creator
         OR principal_id IN (SELECT user_id FROM notebook_shares WHERE notebook_id = @nb)))`,
      { nb: notebookId, creator },
    );
    await putGrant(tx, notebookId, 'user', creator, 'manage', creator);
    await run(tx, "UPDATE notebooks SET visibility = 'private' WHERE id = ?", [notebookId]);
  });
}
