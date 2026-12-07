// Notebook grants (migration 029): the writes. Reads live in access.ts (NOTEBOOK_VISIBLE, notebookGrant, ...).
// docs/design/unified-workspaces-server-notes.md explains the model and the compatibility layer.
//
// The compatibility layer for clients from before unified workspaces (web app, TestFlight 1.99.x, Rust core):
//   notebooks.visibility  is a stored flag they still read and set. 'shared' means "has a grant to the whole
//                         workspace, or was shared before migration 029". Access never reads it; it only decides
//                         what old clients show and what the old "Make private" / "Share with workspace" do.
//   notebook_shares       old "shared with" list, kept as a mirror of the personal grants made through
//                         PUT /notebooks/:id/shares, so a rollback to an older server stays narrow.
import { db, now } from './db.ts';
import type { GrantRole } from './access.ts';

export type PrincipalKind = 'user' | 'group' | 'workspace';

export interface GrantRow {
  principalKind: PrincipalKind;
  principalId: string;
  role: GrantRole;
}

export function grantsOf(notebookId: string): GrantRow[] {
  return db
    .prepare(
      `SELECT principal_kind AS principalKind, principal_id AS principalId, role FROM notebook_grants WHERE notebook_id = ?
       ORDER BY principal_kind, created_at, principal_id`,
    )
    .all(notebookId) as GrantRow[];
}

/** Add or replace one grant. */
export function putGrant(notebookId: string, kind: PrincipalKind, principalId: string, role: GrantRole, by: string | null) {
  db.prepare(
    `INSERT INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (notebook_id, principal_kind, principal_id) DO UPDATE SET role = excluded.role`,
  ).run(notebookId, kind, principalId, role, by, now());
}

export function dropGrant(notebookId: string, kind: PrincipalKind, principalId: string) {
  db.prepare('DELETE FROM notebook_grants WHERE notebook_id = ? AND principal_kind = ? AND principal_id = ?').run(notebookId, kind, principalId);
}

// ── Old clients: visibility and the "shared with" list ──

/** Old clients' "Share with workspace": a grant (edit) to the whole workspace. */
export function shareWithWorkspace(notebookId: string, by: string) {
  const nb = db.prepare('SELECT workspace_id FROM notebooks WHERE id = ?').get(notebookId) as { workspace_id: string };
  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, 'workspace', ?, 'edit', ?, ?)`,
    ).run(notebookId, nb.workspace_id, by, now());
    db.prepare("UPDATE notebooks SET visibility = 'shared' WHERE id = ?").run(notebookId);
  })();
}

/**
 * Old clients' "Make private": as before migration 029, only the creator and the people on its "shared with" list
 * (notebook_shares) keep it. Workspace and group grants go, and so do the personal grants migration 029 gave every
 * member of a shared notebook. The creator keeps (or gets back) Manage.
 */
export function makePrivate(notebookId: string) {
  const nb = db.prepare('SELECT created_by FROM notebooks WHERE id = ?').get(notebookId) as { created_by: string };
  db.transaction(() => {
    db.prepare(
      `DELETE FROM notebook_grants WHERE notebook_id = @nb AND NOT (principal_kind = 'user' AND (principal_id = @creator
         OR principal_id IN (SELECT user_id FROM notebook_shares WHERE notebook_id = @nb)))`,
    ).run({ nb: notebookId, creator: nb.created_by });
    putGrant(notebookId, 'user', nb.created_by, 'manage', nb.created_by);
    db.prepare("UPDATE notebooks SET visibility = 'private' WHERE id = ?").run(notebookId);
  })();
}

/**
 * What GET /notebooks/:id/shares lists (old clients' "shared with"): for a private notebook everyone but the creator
 * holding a personal grant; for a shared one the old list (notebook_shares) where they still hold a grant, which is
 * what such clients prefill when the notebook is made private.
 */
export function legacyShareIds(notebookId: string): string[] {
  const nb = db.prepare('SELECT visibility, created_by FROM notebooks WHERE id = ?').get(notebookId) as { visibility: string; created_by: string };
  const rows =
    nb.visibility === 'private'
      ? db
          .prepare("SELECT principal_id AS id FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'user' AND principal_id != ? ORDER BY created_at, principal_id")
          .all(notebookId, nb.created_by)
      : db
          .prepare(
            `SELECT ns.user_id AS id FROM notebook_shares ns WHERE ns.notebook_id = ? AND EXISTS (SELECT 1 FROM notebook_grants g
               WHERE g.notebook_id = ns.notebook_id AND g.principal_kind = 'user' AND g.principal_id = ns.user_id) ORDER BY ns.created_at`,
          )
          .all(notebookId);
  return (rows as { id: string }[]).map((r) => r.id);
}

/**
 * PUT /notebooks/:id/shares: make the "shared with" list `wanted`. Newcomers get Edit (as old shares did); people
 * taken off lose their personal grant. `keep` (the caller) is never taken off. Mirrored into notebook_shares.
 * Returns who was added and removed.
 */
export function setLegacyShares(notebookId: string, wanted: Set<string>, by: string, keep: string) {
  const before = new Set(legacyShareIds(notebookId));
  const removed = [...before].filter((u) => !wanted.has(u) && u !== keep);
  const added = [...wanted].filter((u) => !before.has(u));
  db.transaction(() => {
    for (const u of removed) {
      dropGrant(notebookId, 'user', u);
      db.prepare('DELETE FROM notebook_shares WHERE notebook_id = ? AND user_id = ?').run(notebookId, u);
    }
    for (const u of added) {
      db.prepare(
        `INSERT OR IGNORE INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, 'user', ?, 'edit', ?, ?)`,
      ).run(notebookId, u, by, now());
      db.prepare('INSERT OR IGNORE INTO notebook_shares (notebook_id, user_id, created_by, created_at) VALUES (?, ?, ?, ?)').run(notebookId, u, by, now());
    }
  })();
  return { added, removed };
}

// ── Membership changes ──

/**
 * `userId` left workspace `workspaceId`: their personal grants there go, except on notebooks they created (inert while
 * they are not a member; rejoining gives them back, as before migration 029). Then ensureManagers.
 */
export function memberLeft(workspaceId: string, userId: string) {
  db.prepare(
    `DELETE FROM notebook_grants WHERE principal_kind = 'user' AND principal_id = @userId
       AND notebook_id IN (SELECT id FROM notebooks WHERE workspace_id = @ws AND created_by != @userId)`,
  ).run({ ws: workspaceId, userId });
  ensureManagers(workspaceId);
}

/**
 * A notebook keeps a Manage holder among the workspace's members. When the last one has left, the remaining members
 * with a personal Edit grant get Manage: they already see its content. Owners and admins are not given it (decision 3:
 * they see names, not content); a notebook left with no such person waits for an admin "take over" (phase 2).
 * A notebook granted to the whole workspace always has one: its owners and admins manage it (access.ts).
 * Returns the notebooks that got a new manager.
 */
export function ensureManagers(workspaceId: string): string[] {
  const orphans = (
    db
      .prepare(
        `SELECT n.id FROM notebooks n WHERE n.workspace_id = @ws
           AND NOT EXISTS (SELECT 1 FROM notebook_grants g JOIN workspace_members m ON m.workspace_id = n.workspace_id AND m.user_id = g.principal_id
                           WHERE g.notebook_id = n.id AND g.principal_kind = 'user' AND g.role = 'manage')
           AND NOT EXISTS (SELECT 1 FROM notebook_grants g WHERE g.notebook_id = n.id AND g.principal_kind = 'workspace')`,
      )
      .all({ ws: workspaceId }) as { id: string }[]
  ).map((r) => r.id);
  const promoted: string[] = [];
  for (const id of orphans) {
    const r = db
      .prepare(
        `UPDATE notebook_grants SET role = 'manage' WHERE notebook_id = @id AND principal_kind = 'user' AND role = 'edit'
           AND principal_id IN (SELECT user_id FROM workspace_members WHERE workspace_id = @ws AND role != 'viewer')`,
      )
      .run({ id, ws: workspaceId });
    if (r.changes) promoted.push(id);
  }
  return promoted;
}

// ── Admins: names, not content ──

export interface AdminNotebook {
  id: string;
  name: string;
  color: string;
  createdBy: string;
  /** Has the caller access to its content (a grant)? */
  mine: boolean;
  inTrash: boolean;
  grants: GrantRow[];
}

/**
 * Every notebook of a workspace with its creator and who has access: what owners and admins see (decision 3:
 * names and owners, never content). Content still goes only through the grant-based access checks.
 */
export function adminNotebookList(workspaceId: string, userId: string, visibleSql: string): AdminNotebook[] {
  const rows = db
    .prepare(
      `SELECT n.id, n.name, n.color, n.created_by AS createdBy, n.deleted_at IS NOT NULL AS inTrash, ${visibleSql} AS mine
       FROM notebooks n WHERE n.workspace_id = @ws ORDER BY n.position, n.id`,
    )
    .all({ ws: workspaceId, userId }) as (Omit<AdminNotebook, 'grants' | 'mine' | 'inTrash'> & { mine: number; inTrash: number })[];
  return rows.map((r) => ({ ...r, mine: !!r.mine, inTrash: !!r.inTrash, grants: grantsOf(r.id) }));
}
