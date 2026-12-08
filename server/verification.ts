// Email verification for new accounts.
//
// - A new account is unverified (users.email_verified_at NULL) unless it is a
//   bootstrap account (the very first one, or an email in ADMIN_EMAILS) or the
//   server can't send mail at all (no SMTP_HOST: dev, tests, a bare install),
//   where verification would be impossible. Accounts that existed before
//   migration 012 are backfilled as verified.
// - The token is 32 random bytes; only its SHA-256 is stored (like refresh and
//   invite tokens). One live token per user: a new request replaces the old one.
//   Single use, valid for 24 hours.
// - Pending workspace invites for the account's email are applied at the moment
//   of verification, in the same transaction, never at sign-up (an unverified
//   address proves nothing about who owns the mailbox).
// - Workspace invite links do NOT verify an email: the link's token is also
//   returned to the inviting admin (inviteUrl), so it doesn't prove the mailbox.
// - A successful password reset also verifies the account (markVerifiedByReset): the reset link was
//   emailed to the address, so using it proves the mailbox.
// - Accounts that stay unverified for UNVERIFIED_ACCOUNT_DAYS (default 7) are deleted by
//   pruneUnverifiedAccounts, called from the housekeeping in server/index.ts.
import { applyInviteGrants } from './grants.ts';
import crypto from 'node:crypto';
import { now } from './db.ts';
import { inTx } from './platform/db/index.ts';
import { withSystemScope, type Db } from './data/db.ts';
import * as users from './data/users/repo.ts';
import * as tokens from './data/verification/repo.ts';
import * as workspaces from './data/workspaces/repo.ts';
import { escapeHtml, mailConfigured, sendMail } from './mail.ts';
import { APP_NAME } from '../shared/config.ts';
import { publish } from './events.ts';
import { acceptPendingPageInvites, publicUrl } from './workspaces.ts';
import { adminEmails } from './admin.ts';
import { log } from './log.ts';
import { deleteAccount } from './accounts.ts';
import type { Role } from '../shared/types.ts';

export const VERIFY_TTL_S = 24 * 60 * 60;

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Test-only hooks (a mail outbox endpoint, and verification required even without SMTP) for the
 * e2e suite. Needs E2E_TEST_HOOKS=1 AND a non-production NODE_ENV: in production the variable is
 * ignored, so it can't be switched on there. Read on each call.
 */
export function testHooksEnabled(): boolean {
  return process.env.E2E_TEST_HOOKS === '1' && process.env.NODE_ENV !== 'production';
}

if (process.env.E2E_TEST_HOOKS && process.env.NODE_ENV === 'production')
  console.warn('[verification] E2E_TEST_HOOKS is ignored in production');

/** Whether new accounts must verify their email: only when mail can actually be delivered. */
export function verificationRequired(): boolean {
  return mailConfigured() || testHooksEnabled();
}

/** Should a brand-new account start verified? Call inside the registration transaction, before inserting the user. */
export async function startsVerified(exec: Db, email: string): Promise<boolean> {
  if (!verificationRequired()) return true;
  if (!(await users.anyRealUser(exec))) return true; // the very first account bootstraps the server
  return adminEmails().includes(email.toLowerCase());
}

/** Create (or replace) the user's verification token. Returns the raw token for the link. */
export async function issueVerificationToken(userId: string, email: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const ts = new Date();
  const row = { userId, email, tokenHash: hashToken(token), createdAt: ts.toISOString(), expiresAt: new Date(ts.getTime() + VERIFY_TTL_S * 1000).toISOString() };
  await withSystemScope('email verification', (db) => tokens.upsertToken(db, row));
  return token;
}

/** Issue a fresh token and email the link. Never throws; failures are logged (the user can resend). */
export async function sendVerificationEmail(user: { id: string; email: string; name: string }): Promise<boolean> {
  let token: string;
  try {
    token = await issueVerificationToken(user.id, user.email);
  } catch (err) {
    // Callers don't await this ("never throws"); before the port a failure here threw synchronously instead.
    log.error('verification token not issued', { userId: user.id, err });
    return false;
  }
  const link = `${publicUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  const r = await sendMail({
    to: user.email,
    subject: `Confirm your email for ${APP_NAME}`,
    text: `Hi ${user.name},\n\nConfirm your email address to start using ${APP_NAME}:\n${link}\n\nThe link works once, for 24 hours. If you didn't create an account, you can ignore this email.`,
    html: `<p>Hi ${escapeHtml(user.name)},</p><p><a href="${escapeHtml(link)}">Confirm your email for ${escapeHtml(APP_NAME)}</a></p><p style="color:#666;font-size:13px">Or open this link: ${escapeHtml(link)}<br>It works once, for 24 hours. If you didn't create an account, you can ignore this email.</p>`,
  });
  if (!r.sent && mailConfigured()) log.warn('verification email not sent', { userId: user.id, error: r.error });
  return r.sent;
}

/** Add the account to every workspace it has a live invite for, and consume those invites. Call inside a transaction. */
export async function acceptPendingInvites(tx: Db, userId: string, email: string, ts = now()) {
  const invites = await workspaces.liveInvitesFor(tx, email, ts);
  for (const inv of invites) {
    const added = await workspaces.addMemberIfAbsent(tx, { workspaceId: inv.workspace_id, userId, role: inv.role as Role, joinedAt: ts });
    // sync-in-tx: grants.ts is not ported yet; on SQLite it runs inside this transaction (same connection).
    if (added) applyInviteGrants(inv.workspace_id, userId, inv.grants, inv.invited_by); // teams and notebooks the invite named

    publish({ type: 'members', workspaceId: inv.workspace_id });
  }
  await workspaces.deleteLiveInvitesFor(tx, email, ts);
  // sync-in-tx: workspaces.ts is not ported yet.
  if (acceptPendingPageInvites(userId, email, ts)) publish({ type: 'shared-pages' }, { userIds: [userId] }); // single pages shared with this address (#98)
}

/**
 * Use a token: mark the account verified and apply its pending invites, atomically.
 * Returns the user id, or null if the token is unknown, used, expired or stale.
 */
export async function consumeVerificationToken(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null;
  return withSystemScope('email verification', (db) => inTx(db, async (tx) => {
    const row = await tokens.findByTokenHash(tx, hashToken(token));
    if (!row) return null;
    const ts = now();
    await tokens.deleteForUser(tx, row.user_id); // single use, even when expired
    if (row.expires_at < ts) return null;
    const u = await users.findUser(tx, row.user_id);
    if (!u || u.email.toLowerCase() !== row.email.toLowerCase()) return null;
    await users.markVerified(tx, row.user_id, ts);
    await acceptPendingInvites(tx, row.user_id, u.email.toLowerCase(), ts);
    return row.user_id;
  }));
}

/** Housekeeping: drop expired tokens (called with the refresh-token cleanup in server/index.ts). */
export async function pruneEmailVerifications() {
  await withSystemScope('housekeeping', (db) => tokens.pruneExpired(db, now()));
}

/**
 * A valid password-reset link proves mailbox ownership: mark the account verified (if it isn't),
 * accept its pending invites exactly as verification does, and drop any outstanding verification token.
 * Call inside the transaction that changes the password, only after the reset token was accepted.
 * Does nothing for an already verified account. Returns true when the account became verified.
 */
export async function markVerifiedByReset(tx: Db, userId: string, ts = now()): Promise<boolean> {
  const u = await users.findUser(tx, userId);
  if (!u || u.email_verified_at) return false;
  await users.markVerified(tx, userId, ts);
  await tokens.deleteForUser(tx, userId);
  await acceptPendingInvites(tx, userId, u.email.toLowerCase(), ts);
  return true;
}

const DAY_MS = 24 * 3600_000;
/** Most accounts removed per run; the rest wait for the next pass. */
export const UNVERIFIED_BATCH_CAP = 100;

/** How long an account may stay unconfirmed, in days: UNVERIFIED_ACCOUNT_DAYS, default 7, at least 1. Read on each call. */
export function unverifiedAccountDays(): number {
  const n = Number(process.env.UNVERIFIED_ACCOUNT_DAYS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 7;
}

/**
 * Housekeeping: delete accounts that never confirmed their email within unverifiedAccountDays() of sign-up,
 * through deleteAccount() (so workspaces, files, sockets etc. follow its rules). Never touches verified accounts
 * (this covers bootstrap, ADMIN_EMAILS and no-SMTP accounts, which start verified), the stand-in user, or an
 * address in ADMIN_EMAILS. Sends no mail. At most `cap` per run, oldest first; one failure is logged (ids only) and
 * doesn't stop the rest. Idempotent, so it runs on every housekeeping pass (no persisted "last run" marker needed).
 * `nowMs` and `remove` are injectable for tests.
 */
export async function pruneUnverifiedAccounts(opts: { nowMs?: number; cap?: number; remove?: (userId: string) => boolean | Promise<boolean> } = {}) {
  const { nowMs = Date.now(), cap = UNVERIFIED_BATCH_CAP, remove = deleteAccount } = opts;
  const days = unverifiedAccountDays();
  const cutoff = new Date(nowMs - days * DAY_MS).toISOString();
  const admins = adminEmails();
  const ids = await withSystemScope('housekeeping', (db) => users.unverifiedBefore(db, cutoff, admins, cap));
  let deleted = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      if (await remove(id)) deleted++;
    } catch (e) {
      failed++;
      log.error('unverified account cleanup failed', { userId: id, err: e });
    }
  }
  log.info('unverified account cleanup', { deleted, failed, days, cap });
  return { deleted, failed };
}
