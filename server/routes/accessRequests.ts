// Request access to a notebook (migration 033). Owner: Collaboration & Access.
//
//   POST   /access-requests {notebookId | pageId, role?, message?}   ask to open a notebook (workspace members only)
//   GET    /access-requests                         { incoming: requests I can decide, outgoing: my own (recent) }
//   GET    /access-requests/:id                     one request (its requester, or someone who can decide it)
//   POST   /access-requests/:id/approve {role}      Manage holders: creates the grant (view / edit / manage)
//   POST   /access-requests/:id/decline             Manage holders
//   DELETE /access-requests/:id                     the requester withdraws a pending request
//   PUT    /me/workspace-order {order: [ids]}       the user's own order of their workspaces (GET /tree sends it back)
//
// Who may ask: a member of the notebook's workspace (any role; a viewer is still capped at View) who cannot open the
// notebook. Anyone else gets 404, as if the notebook didn't exist: grants only go to workspace members, and nobody
// learns about notebooks in workspaces they are not in. A page id works too (a link to a page you can't open).
//
// Who decides: the notebook's owner (creator) and everyone holding Manage on it. They get an in-app notification and,
// with email notifications on, an email; the link opens the request (src/pages/AccessRequestPage.tsx). The requester
// is told the outcome the same way.
//
// Deduplication: one pending request per (notebook, requester); asking again returns it (`deduped: true`) without
// notifying anyone again. Rate limits: at most REQUESTS_PER_HOUR new requests per requester per hour, and no new
// request for a notebook within DECLINE_COOLDOWN_MS of a decline there (429 with Retry-After).
import { Router, type Request, type Response } from 'express';
import { db, newId, now } from '../db.ts';
import { GRANT_RANK, notebookAccess, notebookAccessAny, roleIn, type GrantRole } from '../access.ts';
import { grantsOf } from '../grants.ts';
import { notify, userName } from '../notifications.ts';
import { getSettings } from '../reminders/settings.ts';
import { escapeHtml, sendMail } from '../mail.ts';
import { publicUrl } from '../workspaces.ts';
import { APP_NAME } from '../../shared/config.ts';
import { publish } from '../events.ts';
import { applyGrants, asInput } from './unified.ts';
import { HttpError, h, param } from '../http.ts';
import type { AccessRequest, AccessRequestStatus } from '../../shared/types.ts';

export const accessRequestRoutes = Router();

export const REQUESTS_PER_HOUR = 10;
export const DECLINE_COOLDOWN_MS = 24 * 3_600_000;
const ROLES: GrantRole[] = ['view', 'edit', 'manage'];

interface Row {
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

const getRow = (id: string) => db.prepare('SELECT * FROM access_requests WHERE id = ?').get(id) as Row | undefined;
const nbInfo = (id: string) =>
  db.prepare('SELECT n.name, n.color, n.created_by AS createdBy, n.deleted_at AS deletedAt, w.name AS wsName FROM notebooks n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = ?').get(id) as
    | { name: string; color: string; createdBy: string; deletedAt: string | null; wsName: string }
    | undefined;

/** The people who may decide requests for a notebook: its owner (while a member who can manage) and every Manage holder. */
export function deciders(notebookId: string, workspaceId: string): string[] {
  const members = db.prepare('SELECT user_id FROM workspace_members WHERE workspace_id = ?').pluck().all(workspaceId) as string[];
  return members.filter((u) => notebookAccess(notebookId, u)?.manage);
}

const canDecide = (r: Row, userId: string) => !!notebookAccess(r.notebook_id, userId)?.manage;

function view(r: Row, userId: string): AccessRequest {
  const nb = nbInfo(r.notebook_id);
  return {
    id: r.id,
    notebookId: r.notebook_id,
    notebookName: nb?.name ?? '',
    notebookColor: nb?.color ?? null,
    workspaceId: r.workspace_id,
    workspaceName: nb?.wsName ?? '',
    requesterId: r.requester_id,
    requesterName: userName(r.requester_id),
    requesterEmail: r.requester_id === userId ? undefined : ((db.prepare('SELECT email FROM users WHERE id = ?').pluck().get(r.requester_id) as string | undefined) ?? undefined),
    role: r.role,
    message: r.message,
    status: r.status,
    decidedBy: r.decided_by,
    decidedByName: r.decided_by ? userName(r.decided_by) : null,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    canDecide: r.status === 'pending' && canDecide(r, userId),
    mine: r.requester_id === userId,
  };
}

/** The request, for its requester or someone who can decide it; 404 for everyone else. */
function visible(req: Request): Row {
  const r = getRow(param(req, 'id'));
  if (!r || (r.requester_id !== req.user.id && !canDecide(r, req.user.id))) throw new HttpError(404, 'Not found');
  return r;
}

const requestLink = (r: Pick<Row, 'id' | 'workspace_id'>) => `/w/${r.workspace_id}/requests/${r.id}`;
const notebookLink = (r: Pick<Row, 'notebook_id' | 'workspace_id'>) => `/w/${r.workspace_id}/notes?nb=${r.notebook_id}`;

/** An email to `userId` when they have email notifications on (and a confirmed address). Never throws. */
function emailIfWanted(userId: string, origin: string | undefined, subject: string, text: string, link: string, linkLabel: string) {
  try {
    if (!getSettings(userId).emailEnabled) return;
    const u = db.prepare('SELECT email, email_verified_at AS verified FROM users WHERE id = ?').get(userId) as { email: string; verified: string | null } | undefined;
    if (!u?.verified) return;
    const base = publicUrl(origin);
    const url = `${base}${link}`;
    void sendMail({
      to: u.email,
      subject,
      text: `${text}\n\n${linkLabel}: ${url}\n`,
      html: `<p>${escapeHtml(text)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(linkLabel)}</a></p><p style="color:#666;font-size:13px">You get this email because email notifications are on in ${escapeHtml(APP_NAME)} (Settings → Notifications).</p>`,
    });
  } catch {
    /* mail is best effort */
  }
}

function parseRole(raw: unknown, required: boolean): GrantRole | null {
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw new HttpError(400, 'Pick View, Edit or Manage');
    return null;
  }
  if (typeof raw !== 'string' || !ROLES.includes(raw as GrantRole)) throw new HttpError(400, 'role must be view, edit or manage');
  return raw as GrantRole;
}

/** The notebook a request names: by notebookId, or the notebook of pageId. */
function targetNotebook(body: Record<string, unknown>): { notebookId: string; workspaceId: string } | null {
  if (typeof body.notebookId === 'string' && body.notebookId) {
    const r = db.prepare('SELECT id, workspace_id FROM notebooks WHERE id = ? AND deleted_at IS NULL').get(body.notebookId) as { id: string; workspace_id: string } | undefined;
    return r ? { notebookId: r.id, workspaceId: r.workspace_id } : null;
  }
  if (typeof body.pageId === 'string' && body.pageId) {
    const r = db
      .prepare(
        `SELECT n.id, n.workspace_id, p.locked_by FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id
         WHERE p.id = ? AND p.deleted_at IS NULL AND n.deleted_at IS NULL`,
      )
      .get(body.pageId) as { id: string; workspace_id: string; locked_by: string | null } | undefined;
    // A locked page exists only for whoever locked it (server/locks.ts): nobody can ask for it.
    return r && !r.locked_by ? { notebookId: r.id, workspaceId: r.workspace_id } : null;
  }
  throw new HttpError(400, 'notebookId or pageId is required');
}

function tooMany(res: Response, retryMs: number, message: string, code: string): never {
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryMs / 1000))));
  throw new HttpError(429, message, code);
}

accessRequestRoutes.post(
  '/access-requests',
  h((req, res) => {
    const me = req.user.id;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const role = parseRole(body.role, false);
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 500) : '';
    const t = targetNotebook(body);
    if (!t || !roleIn(t.workspaceId, me)) throw new HttpError(404, 'Not found');
    if (notebookAccess(t.notebookId, me)) throw new HttpError(409, 'You can already open this notebook', 'has_access');

    const existing = db.prepare("SELECT * FROM access_requests WHERE notebook_id = ? AND requester_id = ? AND status = 'pending'").get(t.notebookId, me) as Row | undefined;
    if (existing) return { ...view(existing, me), deduped: true };

    const declined = db
      .prepare("SELECT decided_at FROM access_requests WHERE notebook_id = ? AND requester_id = ? AND status = 'declined' ORDER BY decided_at DESC LIMIT 1")
      .pluck()
      .get(t.notebookId, me) as string | undefined;
    if (declined) {
      const left = Date.parse(declined) + DECLINE_COOLDOWN_MS - Date.now();
      if (left > 0) tooMany(res, left, 'Your last request for this notebook was declined. You can ask again tomorrow.', 'recently_declined');
    }
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const recent = db.prepare('SELECT created_at FROM access_requests WHERE requester_id = ? AND created_at > ? ORDER BY created_at').pluck().all(me, hourAgo) as string[];
    if (recent.length >= REQUESTS_PER_HOUR) tooMany(res, Date.parse(recent[0]) + 3_600_000 - Date.now(), 'Too many access requests. Try again later.', 'rate_limited');

    const row: Row = {
      id: newId(),
      notebook_id: t.notebookId,
      workspace_id: t.workspaceId,
      requester_id: me,
      role,
      message,
      status: 'pending',
      decided_by: null,
      created_at: now(),
      decided_at: null,
    };
    try {
      db.prepare(
        `INSERT INTO access_requests (id, notebook_id, workspace_id, requester_id, role, message, status, created_at)
         VALUES (@id, @notebook_id, @workspace_id, @requester_id, @role, @message, @status, @created_at)`,
      ).run(row);
    } catch (e) {
      // Two requests at once: the unique index keeps one pending; return it.
      const again = db.prepare("SELECT * FROM access_requests WHERE notebook_id = ? AND requester_id = ? AND status = 'pending'").get(t.notebookId, me) as Row | undefined;
      if (again) return { ...view(again, me), deduped: true };
      throw e;
    }

    const nb = nbInfo(t.notebookId)!;
    const who = userName(me);
    const asked = role ? ` (${role === 'view' ? 'View' : role === 'edit' ? 'Edit' : 'Manage'})` : '';
    const title = `${who} asks to open “${nb.name}”${asked}`;
    for (const uid of deciders(t.notebookId, t.workspaceId)) {
      notify(uid, { kind: 'access_request', workspaceId: t.workspaceId, actorId: me, title, body: message, link: requestLink(row), data: { requestId: row.id, notebookId: t.notebookId } });
      emailIfWanted(uid, req.get('origin'), `${who} asks to open “${nb.name}”`, `${title} in ${nb.wsName}.${message ? ` “${message}”` : ''}`, requestLink(row), 'Approve or decline');
    }
    return view(row, me);
  }),
);

accessRequestRoutes.get(
  '/access-requests',
  h((req) => {
    const me = req.user.id;
    const outgoing = db.prepare('SELECT * FROM access_requests WHERE requester_id = ? ORDER BY created_at DESC LIMIT 100').all(me) as Row[];
    // Pending requests for notebooks in my workspaces that I can manage.
    const pending = db
      .prepare(
        `SELECT r.* FROM access_requests r JOIN workspace_members m ON m.workspace_id = r.workspace_id AND m.user_id = ?
         WHERE r.status = 'pending' AND r.requester_id != ? ORDER BY r.created_at DESC LIMIT 500`,
      )
      .all(me, me) as Row[];
    return { incoming: pending.filter((r) => canDecide(r, me)).map((r) => view(r, me)), outgoing: outgoing.map((r) => view(r, me)) };
  }),
);

accessRequestRoutes.get(
  '/access-requests/:id',
  h((req) => view(visible(req), req.user.id)),
);

/** The pending request, for someone who can decide it (404 for others, 409 once decided). */
function decidable(req: Request): Row {
  const r = getRow(param(req, 'id'));
  if (!r || !canDecide(r, req.user.id)) throw new HttpError(404, 'Not found');
  if (r.status !== 'pending') throw new HttpError(409, `This request was already ${r.status}`, 'already_decided');
  return r;
}

function settle(r: Row, status: AccessRequestStatus, by: string | null, role: GrantRole | null) {
  db.prepare("UPDATE access_requests SET status = ?, decided_by = ?, decided_at = ?, role = COALESCE(?, role) WHERE id = ? AND status = 'pending'").run(status, by, now(), role, r.id);
  // Everyone who could decide it sees it settled (their open request pages and inbox refresh).
  publish({ type: 'access-request', id: r.id, status }, { userIds: [...new Set([r.requester_id, ...deciders(r.notebook_id, r.workspace_id)])] });
}

accessRequestRoutes.post(
  '/access-requests/:id/approve',
  h((req) => {
    const r = decidable(req);
    const role = parseRole(req.body?.role, true)!;
    const me = req.user.id;
    if (!roleIn(r.workspace_id, r.requester_id)) {
      settle(r, 'cancelled', null, null);
      throw new HttpError(409, `${userName(r.requester_id)} is no longer in this workspace`, 'not_member');
    }
    const nb = nbInfo(r.notebook_id)!;
    // Keep a better personal grant they may have been given meanwhile.
    const cur = grantsOf(r.notebook_id);
    const had = cur.find((g) => g.principalKind === 'user' && g.principalId === r.requester_id);
    const give: GrantRole = had && GRANT_RANK[had.role] > GRANT_RANK[role] ? had.role : role;
    const next = [...cur.filter((g) => !(g.principalKind === 'user' && g.principalId === r.requester_id)).map(asInput), { principalKind: 'user' as const, principalId: r.requester_id, role: give }];
    applyGrants(req, r.notebook_id, r.workspace_id, next, `gave ${userName(r.requester_id)} access to notebook “${nb.name}” (requested)`);
    settle(r, 'approved', me, give);
    const effective = notebookAccessAny(r.notebook_id, r.requester_id)?.notebookRole ?? give;
    const can = effective === 'view' ? 'view' : effective === 'edit' ? 'edit' : 'manage';
    const title = `${userName(me)} approved your request: you can now ${can} “${nb.name}”`;
    notify(r.requester_id, { kind: 'access_request', workspaceId: r.workspace_id, actorId: me, title, link: notebookLink(r), data: { requestId: r.id, notebookId: r.notebook_id, status: 'approved' } });
    emailIfWanted(r.requester_id, req.get('origin'), `You can now open “${nb.name}”`, `${title}.`, notebookLink(r), `Open ${nb.name}`);
    return view(getRow(r.id)!, me);
  }),
);

accessRequestRoutes.post(
  '/access-requests/:id/decline',
  h((req) => {
    const r = decidable(req);
    const me = req.user.id;
    const nb = nbInfo(r.notebook_id)!;
    settle(r, 'declined', me, null);
    const title = `${userName(me)} declined your request to open “${nb.name}”`;
    notify(r.requester_id, { kind: 'access_request', workspaceId: r.workspace_id, actorId: me, title, link: requestLink(r), data: { requestId: r.id, notebookId: r.notebook_id, status: 'declined' } });
    emailIfWanted(r.requester_id, req.get('origin'), `Your request to open “${nb.name}”`, `${title}.`, requestLink(r), 'See the request');
    return view(getRow(r.id)!, me);
  }),
);

accessRequestRoutes.delete(
  '/access-requests/:id',
  h((req) => {
    const r = getRow(param(req, 'id'));
    if (!r || r.requester_id !== req.user.id) throw new HttpError(404, 'Not found');
    if (r.status !== 'pending') throw new HttpError(409, `This request was already ${r.status}`, 'already_decided');
    settle(r, 'cancelled', null, null);
    return { ok: true };
  }),
);

// ── The user's workspace order (stored with the account; GET /tree returns it as `workspaceOrder`) ──

accessRequestRoutes.put(
  '/me/workspace-order',
  h((req) => {
    const order = req.body?.order;
    if (!Array.isArray(order) || order.length > 500 || !order.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64))
      throw new HttpError(400, 'order must be a list of workspace ids');
    const ids = [...new Set(order as string[])];
    db.prepare('UPDATE users SET workspace_order = ? WHERE id = ?').run(JSON.stringify(ids), req.user.id);
    publish({ type: 'workspace-order', order: ids }, { userIds: [req.user.id] });
    return { order: ids };
  }),
);
