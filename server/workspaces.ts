// Workspace helpers used by more than one route module.
import { db, newId, now } from './db.ts';
import { seedWorkspace } from './seed.ts';
import { IS_PROD } from './config.ts';
import crypto from 'node:crypto';
import { escapeHtml, sendMail } from './mail.ts';
import { publish } from './events.ts';
import { unassignOutsiders } from './tasks.ts';
import { unassignOutsiders as unassignOutsidersIn } from './data/tasks/repo.ts';
import { APP_NAME } from '../shared/config.ts';
import type { InviteInfo, Role } from '../shared/types.ts';
import { withOrgScope, withSystemScope, type Db } from './data/db.ts';
import * as repo from './data/workspaces/repo.ts';
import { column, inTx, run } from './platform/db/index.ts';

/**
 * Create a workspace owned by `userId` and fill it with onboarding content. Pass the caller's transaction (sign-up,
 * POST /workspaces, the demo seed); without one it runs in its own, under a system scope (tests).
 */
export async function createWorkspace(userId: string, name: string, personal: boolean, exec?: Db): Promise<string> {
  const make = async (tx: Db) => {
    const id = newId();
    const ts = now();
    await run(tx, 'INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', [id, name, userId, ts]);
    await run(tx, "INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", [id, userId, ts]);
    await seedWorkspace(tx, id, userId, personal);
    return id;
  };
  return exec ? inTx(exec, make) : withSystemScope('workspace seed', (db) => inTx(db, make));
}

export function memberIds(workspaceId: string, exec?: Db): Promise<string[]> {
  return exec ? repo.memberIds(exec, workspaceId) : withOrgScope(workspaceId, (db) => repo.memberIds(db, workspaceId));
}

// ───────────── Invites ─────────────
// An invite is a row in workspace_invites keyed by (workspace, email). The
// emailed link carries a random token; only its SHA-256 is stored. A pending
// invite is also applied automatically when that email signs up.


export const INVITE_TTL_DAYS = 14;

export const hashInviteToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

if (IS_PROD && !process.env.PUBLIC_URL)
  console.warn('[invites] PUBLIC_URL is not set: invite emails will contain relative links. Set it (see docs/DEPLOY_CONTRACT.md).');

/**
 * The web app's origin for links in emails. Production uses PUBLIC_URL only:
 * the request's Origin header is caller-controlled, and trusting it would let a
 * forged request send the invite token to another host. In development the
 * caller's Origin (the Vite dev server) is used when PUBLIC_URL isn't set.
 */
export function publicUrl(origin?: string | null): string {
  const base = process.env.PUBLIC_URL || (IS_PROD ? '' : origin || 'http://localhost:5173');
  return base.replace(/\/+$/, '');
}

/** Create or refresh the invite for `email` with a new token. Returns the raw token (for the link). */
export async function upsertInvite(workspaceId: string, email: string, role: Role, invitedBy: string, grants?: string | null): Promise<string> {
  const token = crypto.randomBytes(24).toString('base64url');
  const ts = now();
  const expires = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000).toISOString();
  await withOrgScope(workspaceId, (db) =>
    repo.upsertInvite(db, {
      workspaceId, email, role, invitedBy, ts, tokenHash: hashInviteToken(token), expiresAt: expires, grants: grants ?? null, setGrants: grants !== undefined,
    }),
  );
  return token;
}

export async function findInvite(token: string): Promise<(InviteInfo & { expiresAt: string | null }) | null> {
  if (typeof token !== 'string' || token.length < 16) return null;
  const r = await withSystemScope('invite link', (db) => repo.inviteByTokenHash(db, hashInviteToken(token)));
  if (!r) return null;
  return {
    workspaceId: r.workspace_id,
    workspaceName: r.workspace_name,
    invitedByName: r.inviter_name,
    email: r.email,
    role: r.role,
    expired: !!r.expires_at && r.expires_at < now(),
    expiresAt: r.expires_at,
  };
}

/** Email an invite link. Never throws; resolves { sent } (false when SMTP isn't configured — the link is logged). */
export async function sendInviteEmail(opts: { to: string; link: string; workspaceName: string; inviterName: string; role: Role }) {
  const { to, link, workspaceName, inviterName, role } = opts;
  const subject = `${inviterName} invited you to ${workspaceName} on ${APP_NAME}`;
  const text = `${inviterName} invited you to join "${workspaceName}" on ${APP_NAME} as ${role === 'admin' ? 'an' : 'a'} ${role}.

Accept the invite: ${link}

The link works for ${INVITE_TTL_DAYS} days. If you weren't expecting this, you can ignore this email.`;
  const html = `<p>${escapeHtml(inviterName)} invited you to join <strong>${escapeHtml(workspaceName)}</strong> on ${escapeHtml(APP_NAME)} as ${role === 'admin' ? 'an' : 'a'} ${role}.</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 16px;background:#6366f1;color:#fff;border-radius:6px;text-decoration:none">Accept invite</a></p>
<p style="color:#666;font-size:13px">Or open this link: ${escapeHtml(link)}<br>It works for ${INVITE_TTL_DAYS} days. If you weren't expecting this, you can ignore this email.</p>`;
  return sendMail({ to, subject, text, html });
}

/** Tell an existing user they were added to a workspace. */
export async function sendAddedEmail(opts: { to: string; link: string; workspaceName: string; inviterName: string; role: Role }) {
  const { to, link, workspaceName, inviterName, role } = opts;
  return sendMail({
    to,
    subject: `${inviterName} added you to ${workspaceName} on ${APP_NAME}`,
    text: `${inviterName} added you to "${workspaceName}" on ${APP_NAME} as ${role === 'admin' ? 'an' : 'a'} ${role}.\n\nOpen it: ${link}`,
    html: `<p>${escapeHtml(inviterName)} added you to <strong>${escapeHtml(workspaceName)}</strong> on ${escapeHtml(APP_NAME)} as ${role === 'admin' ? 'an' : 'a'} ${role}.</p><p><a href="${escapeHtml(link)}">Open ${escapeHtml(workspaceName)}</a></p>`,
  });
}

// ───────────── Page invites (sharing one page, migration 013) ─────────────
// Same token scheme as workspace invites, but the invite grants a page share
// with the invite's can_edit (applied on sign-up), not membership.

/** Create or refresh the page invite for `email`. Returns the raw token. */
export async function upsertPageInvite(pageId: string, email: string, canEdit: boolean, invitedBy: string, exec?: Db): Promise<string> {
  const token = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000).toISOString();
  const row = { pageId, email, canEdit, invitedBy, tokenHash: hashInviteToken(token), expiresAt: expires, ts: now() };
  if (exec) await repo.upsertPageInvite(exec, row);
  else await withSystemScope('page invite', (db) => repo.upsertPageInvite(db, row));
  return token;
}

export interface PageInvite {
  pageId: string;
  pageTitle: string;
  workspaceId: string;
  workspaceName: string;
  invitedByName: string;
  email: string;
  canEdit: boolean;
  expired: boolean;
  /** Who sent it: recorded as the share's creator once accepted. */
  invitedBy: string;
}

export async function findPageInvite(token: string): Promise<PageInvite | null> {
  if (typeof token !== 'string' || token.length < 16) return null;
  const r = await withSystemScope('invite link', (db) => repo.pageInviteByTokenHash(db, hashInviteToken(token)));
  if (!r) return null;
  return {
    pageId: r.page_id,
    pageTitle: r.title || 'Untitled',
    workspaceId: r.workspace_id,
    workspaceName: r.workspace_name,
    invitedByName: r.inviter_name,
    email: r.email,
    canEdit: !!r.can_edit,
    expired: !!r.expires_at && r.expires_at < now(),
    invitedBy: r.invited_by,
  };
}

/** Grant (or update) a page share. */
export async function grantPageShare(exec: Db, pageId: string, userId: string, canEdit: boolean, by: string | null) {
  await repo.grantPageShare(exec, pageId, userId, canEdit, by, now());
}

/** Turn every live page invite for `email` into a page share for `userId`. Returns how many. Call inside a transaction. */
export function acceptPendingPageInvites(exec: Db, userId: string, email: string, ts = now()): Promise<number> {
  return repo.acceptPendingPageInvites(exec, userId, email, ts);
}

/** Tell someone a page was shared with them (with a link to it, or to the invite when they have no account yet). */
export async function sendPageSharedEmail(opts: { to: string; link: string; pageTitle: string; inviterName: string; canEdit: boolean; invite: boolean }) {
  const { to, link, pageTitle, inviterName, canEdit, invite } = opts;
  const what = canEdit ? 'edit' : 'view';
  const tail = invite ? `\n\nThe link works for ${INVITE_TTL_DAYS} days. If you weren't expecting this, you can ignore this email.` : '';
  return sendMail({
    to,
    subject: `${inviterName} shared “${pageTitle}” with you on ${APP_NAME}`,
    text: `${inviterName} shared the page "${pageTitle}" with you on ${APP_NAME}. You can ${what} it.\n\n${invite ? 'Accept and open it' : 'Open it'}: ${link}${tail}`,
    html: `<p>${escapeHtml(inviterName)} shared the page <strong>${escapeHtml(pageTitle)}</strong> with you on ${escapeHtml(APP_NAME)}. You can ${what} it.</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 16px;background:#6366f1;color:#fff;border-radius:6px;text-decoration:none">${invite ? 'Accept and open' : 'Open page'}</a></p>
<p style="color:#666;font-size:13px">Or open this link: ${escapeHtml(link)}${invite ? `<br>It works for ${INVITE_TTL_DAYS} days. If you weren't expecting this, you can ignore this email.` : ''}</p>`,
  });
}

/**
 * A notebook was made private: page shares on its pages that someone other than its creator
 * granted end (the creator's own stay). Also drops such pending page invites. Returns how many
 * shares were removed; the caller calls accessChanged(). Holders are told to refresh.
 */
export async function dropForeignPageShares(exec: Db, notebookId: string): Promise<number> {
  const pagesOf = `SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = @nb`;
  const creator = `(SELECT created_by FROM notebooks WHERE id = @nb)`;
  const users = await column<string>(exec, `SELECT DISTINCT user_id FROM page_shares WHERE page_id IN (${pagesOf}) AND created_by IS NOT ${creator}`, { nb: notebookId });
  const n = await run(exec, `DELETE FROM page_shares WHERE page_id IN (${pagesOf}) AND created_by IS NOT ${creator}`, { nb: notebookId });
  await run(exec, `DELETE FROM page_invites WHERE page_id IN (${pagesOf}) AND invited_by IS NOT ${creator}`, { nb: notebookId });
  if (n) await unassignOutsidersIn(exec, `t.page_id IN (${pagesOf.replace('@nb', '?')})`, notebookId);
  if (users.length) publish({ type: 'shared-pages' }, { userIds: users });
  return n;
}

/**
 * A page moved into a private notebook: its page shares (and pending invites) that the new
 * notebook's creator didn't grant end, as if that notebook had just been made private. Returns
 * how many shares were removed; the caller calls accessChanged().
 */
export function dropForeignSharesOnPage(pageId: string, notebookId: string): number {
  const creator = (db.prepare('SELECT created_by FROM notebooks WHERE id = ?').get(notebookId) as { created_by: string }).created_by;
  const users = (db.prepare('SELECT user_id FROM page_shares WHERE page_id = ? AND created_by IS NOT ?').all(pageId, creator) as { user_id: string }[]).map((r) => r.user_id);
  const n = db.prepare('DELETE FROM page_shares WHERE page_id = ? AND created_by IS NOT ?').run(pageId, creator).changes;
  db.prepare('DELETE FROM page_invites WHERE page_id = ? AND invited_by IS NOT ?').run(pageId, creator);
  if (n) unassignOutsiders('t.page_id = ?', pageId);
  if (users.length) publish({ type: 'shared-pages' }, { userIds: users });
  return n;
}
