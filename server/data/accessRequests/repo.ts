// Access requests (migration 033) and the user's workspace order. Rules live in server/routes/accessRequests.ts.
import { all, column, first, run, value } from '../../platform/db/index.ts';
import type { GrantRole } from '../../access.ts';
import type { AccessRequestStatus } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

export interface Row {
  id: string;
  notebook_id: string;
  workspace_id: string;
  requester_id: string;
  role: GrantRole | null;
  message: string;
  status: AccessRequestStatus;
  decided_by: string | null;
  created_at: string;
  decided_at: string | null;
}

export const getRow = (exec: Db, id: string) => first<Row>(exec, 'SELECT * FROM access_requests WHERE id = ?', [id]);

export const nbInfo = (exec: Db, id: string) =>
  first<{ name: string; color: string; createdBy: string; deletedAt: string | null; wsName: string }>(
    exec,
    'SELECT n.name, n.color, n.created_by AS createdBy, n.deleted_at AS deletedAt, w.name AS wsName FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = ?',
    [id],
  );

export const memberIds = (exec: Db, workspaceId: string) => column<string>(exec, 'SELECT user_id FROM workspace_members WHERE workspace_id = ?', [workspaceId]);
export const userEmail = (exec: Db, id: string) => value<string>(exec, 'SELECT email FROM users WHERE id = ?', [id]);
export const userEmailVerified = (exec: Db, id: string) =>
  first<{ email: string; verified: string | null }>(exec, 'SELECT email, email_verified_at AS verified FROM users WHERE id = ?', [id]);

export const liveNotebook = (exec: Db, id: string) =>
  first<{ id: string; workspace_id: string }>(exec, 'SELECT id, workspace_id FROM notebooks WHERE id = ? AND deleted_at IS NULL', [id]);

export const livePageNotebook = (exec: Db, pageId: string) =>
  first<{ id: string; workspace_id: string; locked_by: string | null }>(
    exec,
    `SELECT n.id, n.workspace_id, p.locked_by FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id
     WHERE p.id = ? AND p.deleted_at IS NULL AND n.deleted_at IS NULL`,
    [pageId],
  );

export const pendingFor = (exec: Db, notebookId: string, requesterId: string) =>
  first<Row>(exec, "SELECT * FROM access_requests WHERE notebook_id = ? AND requester_id = ? AND status = 'pending'", [notebookId, requesterId]);

export const lastDeclinedAt = (exec: Db, notebookId: string, requesterId: string) =>
  value<string>(exec, "SELECT decided_at FROM access_requests WHERE notebook_id = ? AND requester_id = ? AND status = 'declined' ORDER BY decided_at DESC LIMIT 1", [
    notebookId,
    requesterId,
  ]);

export const createdSince = (exec: Db, requesterId: string, since: string) =>
  column<string>(exec, 'SELECT created_at FROM access_requests WHERE requester_id = ? AND created_at > ? ORDER BY created_at', [requesterId, since]);

export async function insertRow(exec: Db, row: Row): Promise<void> {
  await run(
    exec,
    `INSERT INTO access_requests (id, notebook_id, workspace_id, requester_id, role, message, status, created_at)
     VALUES (@id, @notebook_id, @workspace_id, @requester_id, @role, @message, @status, @created_at)`,
    { id: row.id, notebook_id: row.notebook_id, workspace_id: row.workspace_id, requester_id: row.requester_id, role: row.role, message: row.message, status: row.status, created_at: row.created_at },
  );
}

export const outgoing = (exec: Db, me: string) => all<Row>(exec, 'SELECT * FROM access_requests WHERE requester_id = ? ORDER BY created_at DESC, id DESC LIMIT 100', [me]);

export const pendingInMyWorkspaces = (exec: Db, me: string) =>
  all<Row>(
    exec,
    `SELECT r.* FROM access_requests r JOIN workspace_members m ON m.workspace_id = r.workspace_id AND m.user_id = ?
     WHERE r.status = 'pending' AND r.requester_id != ? ORDER BY r.created_at DESC, r.id DESC LIMIT 500`,
    [me, me],
  );

export async function settle(exec: Db, id: string, status: AccessRequestStatus, by: string | null, ts: string, role: GrantRole | null): Promise<void> {
  await run(exec, "UPDATE access_requests SET status = ?, decided_by = ?, decided_at = ?, role = COALESCE(?, role) WHERE id = ? AND status = 'pending'", [
    status, by, ts, role, id,
  ]);
}

export async function setWorkspaceOrder(exec: Db, userId: string, json: string): Promise<void> {
  await run(exec, 'UPDATE users SET workspace_order = ? WHERE id = ?', [json, userId]);
}
