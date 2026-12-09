// Notebook grants (migration 029): the writes. Reads live in access.ts (NOTEBOOK_VISIBLE, notebookGrant, ...).
// docs/design/unified-workspaces-server-notes.md explains the model and the compatibility layer.
//
// The compatibility layer for clients from before unified workspaces (web app, TestFlight 1.99.x, Rust core):
//   notebooks.visibility  is a stored flag they still read and set. 'shared' means "has a grant to the whole
//                         workspace, or was shared before migration 029". Access never reads it; it only decides
//                         what old clients show and what the old "Make private" / "Share with workspace" do.
//   notebook_shares       old "shared with" list, kept as a mirror of the personal grants made through
//                         PUT /notebooks/:id/shares, so a rollback to an older server stays narrow.
//
// The repository versions of everything here, and of the rest of the grant writes, are in server/data/grants/repo.ts
// (Postgres migration, domain 3). The synchronous copies below stay only for code not ported yet: grantsOf and
// putGrant (tests). Delete them with their last caller.
import { db, now } from './db.ts';
import { HttpError, type GrantRole } from './access.ts';

export type PrincipalKind = 'user' | 'team' | 'workspace';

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

// ── Phase 2: the grants API (GET/PUT/POST/DELETE /notebooks/:id/grants) ──

export interface GrantInput {
  principalKind: PrincipalKind;
  principalId: string;
  role: GrantRole;
}

const KINDS: PrincipalKind[] = ['user', 'team', 'workspace'];
const ROLES_G: GrantRole[] = ['view', 'edit', 'manage'];

/** Parse and validate one grant from a request body. Throws 400. */
export function parseGrant(raw: unknown): GrantInput {
  const g = raw as Record<string, unknown> | null;
  if (!g || typeof g !== 'object') throw new HttpError(400, 'Each grant needs principalKind, principalId and role');
  if (!KINDS.includes(g.principalKind as PrincipalKind)) throw new HttpError(400, "principalKind must be 'user', 'team' or 'workspace'");
  if (typeof g.principalId !== 'string' || !g.principalId || g.principalId.length > 100) throw new HttpError(400, 'principalId must be an id');
  if (!ROLES_G.includes(g.role as GrantRole)) throw new HttpError(400, "role must be 'view', 'edit' or 'manage'");
  return { principalKind: g.principalKind as PrincipalKind, principalId: g.principalId, role: g.role as GrantRole };
}

// ── Invite grants (workspace_invites.grants, migration 029) ──

export interface InviteGrants {
  teamIds: string[];
  notebooks: { id: string; role: GrantRole }[];
}
