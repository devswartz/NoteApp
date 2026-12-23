// Email verification for new accounts.
//
// - A new account is unverified (users.email_verified_at NULL) unless it is a
//   bootstrap account (the very first one on the server) or the server can't
//   send mail at all (no SMTP_HOST: dev, tests, a bare install), where
//   verification would be impossible. An email in ADMIN_EMAILS may always sign
//   up but must prove its mailbox like any other, the first account included:
//   anyone can type an address, and this one makes an instance admin
//   (server/admin.ts). Accounts that existed before migration 012 are
//   backfilled as verified.
// - The token is 32 random bytes; only its SHA-256 is stored (like refresh and
//   invite tokens). One live token per user: a new request replaces the old one.
//   Single use, valid for 24 hours.
// - Pending workspace invites for the account's email are applied at the moment
//   of verification, in the same transaction, never at sign-up (an unverified
//   address proves nothing about who owns the mailbox).
// - The email also carries a 6-digit code, typed on the "Check your email" screen (POST /auth/verify-code, signed in).
//   The code is not stored: it is HMAC(server secret, the stored token hash), so it changes with every new token.
//   It works for CODE_TTL_S (30 minutes) after the email was sent, and CODE_MAX_ATTEMPTS (5) wrong tries delete the
//   token (link and code), so a new email is needed. Wrong tries are counted in memory (one server process, like
//   server/ratelimit.ts); the per-IP verifyIp limit and the resend limits bound guessing further.
// - The confirmation page (/verify-email) asks for a click on "Confirm" before it POSTs the token: link scanners
//   that open (GET) links in mail can't use it up.
// - Copyable workspace invite links do NOT verify an email: the link's token is also
//   returned to the inviting admin (inviteUrl), so it doesn't prove the mailbox. The link in the invite EMAIL carries
//   a second secret (server/workspaces.ts inviteEmailProof), and signing up (or confirming while signed in) with it,
//   for the invited address only, verifies the account and joins the workspace in one step (verifyByInviteProof).
// - A successful password reset also verifies the account (markVerifiedByReset): the reset link was
//   emailed to the address, so using it proves the mailbox.
// - Accounts that stay unverified for UNVERIFIED_ACCOUNT_DAYS (default 7) are deleted by
//   pruneUnverifiedAccounts, called from the housekeeping in server/index.ts.
import { applyInviteGrants } from './data/grants/repo.ts';
import crypto from 'node:crypto';
import { now } from './db.ts';
import { inTx } from './platform/db/index.ts';
import { withSystemScope, type Db } from './data/db.ts';
import * as users from './data/users/repo.ts';
import * as tokens from './data/verification/repo.ts';
import * as workspaces from './data/workspaces/repo.ts';
import { escapeHtml, mailConfigured, sendMail, viaName } from './mail.ts';
import { APP_NAME } from '../shared/config.ts';
import { publish } from './events.ts';
import { acceptPendingPageInvites, hashInviteToken, inviteEmailProofMatches, publicUrl } from './workspaces.ts';
import { secretTag } from './auth.ts';
import { adminEmails } from './admin.ts';
import { log } from './log.ts';
import { deleteAccount } from './accounts.ts';
import type { Role } from '../shared/types.ts';
import { coreWritesActive } from './identity/authority.ts';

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
  if (adminEmails().includes(email.toLowerCase())) return false; // an instance admin always proves the mailbox
  return !(await users.anyRealUser(exec)); // the very first account bootstraps the server
}

/** How long the emailed 6-digit code works, from the moment the email was sent. */
export const CODE_TTL_S = 30 * 60;
/** Wrong codes allowed per email; the next wrong one deletes the token (a new email is needed). */
export const CODE_MAX_ATTEMPTS = 5;
/**
 * Wrong codes allowed per account per day, across new emails: resending gives a fresh CODE_MAX_ATTEMPTS, so without
 * this an account could keep guessing (5 per email, 5 emails an hour) for the whole UNVERIFIED_ACCOUNT_DAYS. Once
 * reached, codes are refused until the day is over; the emailed link still works.
 */
export const CODE_MAX_ATTEMPTS_PER_DAY = 15;

/** The 6-digit code for a stored token hash (derived, never stored). */
export function confirmationCode(tokenHash: string): string {
  return String(parseInt(secretTag('email-code', tokenHash).slice(0, 12), 16) % 1_000_000).padStart(6, '0');
}

/** Create (or replace) the user's verification token. Returns the raw token for the link (its code is confirmationCode(hash)). */
export async function issueVerificationToken(userId: string, email: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const ts = new Date();
  const row = { userId, email, tokenHash: hashToken(token), createdAt: ts.toISOString(), expiresAt: new Date(ts.getTime() + VERIFY_TTL_S * 1000).toISOString() };
  await withSystemScope('email verification', (db) => tokens.upsertToken(db, row));
  return token;
}

/** Who invited this address, if anyone (the newest live workspace invite): the confirmation email names them. */
async function inviteContext(email: string) {
  try {
    return (await withSystemScope('email verification', (db) => workspaces.latestLiveInviteFor(db, email.toLowerCase(), now()))) ?? null;
  } catch (err) {
    log.warn('invite context for confirmation email not read', { err });
    return null;
  }
}

/**
 * Issue a fresh token and email the link and code. Never throws; failures are logged (the user can resend).
 * For an invitee the email reads as a note from the inviter: the subject names them and the workspace, From is
 * "<Inviter> via Notivelo" (MAIL_FROM's address) and Reply-To is the inviter. Plain text + HTML, one link.
 */
export async function sendVerificationEmail(user: { id: string; email: string; name: string }): Promise<boolean> {
  let token: string;
  try {
    token = await issueVerificationToken(user.id, user.email);
  } catch (err) {
    // Callers don't await this ("never throws"); before the port a failure here threw synchronously instead.
    log.error('verification token not issued', { userId: user.id, err });
    return false;
  }
  const code = confirmationCode(hashToken(token));
  const link = `${publicUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  const inv = await inviteContext(user.email);
  const mins = CODE_TTL_S / 60;
  const subject = inv ? `${inv.inviter_name} invited you to ${inv.workspace_name} on ${APP_NAME}: confirm your email` : `Confirm your email for ${APP_NAME}`;
  const intro = inv
    ? `${inv.inviter_name} invited you to the workspace "${inv.workspace_name}" on ${APP_NAME}. To finish setting up your account, confirm your email address.`
    : `To finish setting up your ${APP_NAME} account, confirm your email address.`;
  const introHtml = inv
    ? `${escapeHtml(inv.inviter_name)} invited you to the workspace <strong>${escapeHtml(inv.workspace_name)}</strong> on ${escapeHtml(APP_NAME)}. To finish setting up your account, confirm your email address.`
    : `To finish setting up your ${escapeHtml(APP_NAME)} account, confirm your email address.`;
  const r = await sendMail({
    to: user.email,
    subject,
    text: `Hi ${user.name},

${intro}

Your confirmation code: ${code}

Type it on the "Check your email" screen. It works for ${mins} minutes.

Or open this page and press Confirm (it works for 24 hours):
${link}

If you didn't create an account, you can ignore this email.`,
    html: `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#222">
<p>Hi ${escapeHtml(user.name)},</p>
<p>${introHtml}</p>
<p>Your confirmation code:</p>
<p style="font-size:28px;font-weight:600;letter-spacing:6px;margin:8px 0">${code}</p>
<p>Type it on the &ldquo;Check your email&rdquo; screen. It works for ${mins} minutes. Or confirm here (works for 24 hours):</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#4f46e5;color:#fff;border-radius:6px;text-decoration:none">Confirm my email</a></p>
<p style="color:#666;font-size:13px">If you didn't create an account, you can ignore this email.</p>
</body></html>`,
    ...(inv ? { fromName: viaName(inv.inviter_name), replyTo: inv.inviter_email } : {}),
  });
  if (!r.sent && mailConfigured()) log.warn('verification email not sent', { userId: user.id, error: r.error });
  return r.sent;
}

/** Add the account to every workspace it has a live invite for, and consume those invites. Call inside a transaction. */
export async function acceptPendingInvites(tx: Db, userId: string, email: string, ts = now()) {
  // Core-first writes (docs/design/core-org-authority.md): workspace invitations live at the core, which accepts them
  // at sign-in; only single-page invites (local page shares) are applied here.
  const invites = coreWritesActive() ? [] : await workspaces.liveInvitesFor(tx, email, ts);
  for (const inv of invites) {
    const added = await workspaces.addMemberIfAbsent(tx, { workspaceId: inv.workspace_id, userId, role: inv.role as Role, joinedAt: ts });
    if (added) await applyInviteGrants(tx, inv.workspace_id, userId, inv.grants, inv.invited_by); // teams and notebooks the invite named

    publish({ type: 'members', workspaceId: inv.workspace_id });
  }
  if (!coreWritesActive()) await workspaces.deleteLiveInvitesFor(tx, email, ts);
  if (await acceptPendingPageInvites(tx, userId, email, ts)) publish({ type: 'shared-pages' }, { userIds: [userId] }); // single pages shared with this address (#98)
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
  const cutoff = Date.now() - CODE_TTL_S * 1000;
  for (const [k, v] of codeFailures) if (v.at < cutoff) codeFailures.delete(k);
  const dayAgo = Date.now() - DAY_MS;
  for (const [k, v] of userCodeFailures) if (v.since < dayAgo) userCodeFailures.delete(k);
}

/** Wrong confirmation codes per token hash (in memory; see the header). */
const codeFailures = new Map<string, { n: number; at: number }>();
/** Wrong confirmation codes per user in the current day window (CODE_MAX_ATTEMPTS_PER_DAY; in memory, like codeFailures). */
const userCodeFailures = new Map<string, { n: number; since: number }>();
const userFailuresToday = (userId: string) => {
  const v = userCodeFailures.get(userId);
  return v && v.since >= Date.now() - DAY_MS ? v.n : 0;
};

export type CodeResult = 'ok' | 'wrong' | 'expired' | 'too_many';

/** Mark verified and apply invites, in the caller's transaction (shared by the link, the code and the invite proof). */
async function verifyInTx(tx: Db, userId: string, email: string, ts: string) {
  await users.markVerified(tx, userId, ts);
  await tokens.deleteForUser(tx, userId);
  await acceptPendingInvites(tx, userId, email.toLowerCase(), ts);
}

/**
 * Check a 6-digit code typed by the signed-in user. 'ok' = verified (and invites applied, atomically).
 * 'expired' = no live code (none sent, older than CODE_TTL_S, or already used up); 'too_many' = this was the
 * CODE_MAX_ATTEMPTS-th wrong code (or more), the token is gone and a new email is needed; also once the account has
 * CODE_MAX_ATTEMPTS_PER_DAY wrong codes today (codes refused until the day is over, the link keeps working).
 * Constant-time compare.
 */
export async function consumeVerificationCode(userId: string, email: string, code: unknown): Promise<CodeResult> {
  const typed = typeof code === 'string' ? code.replace(/\s+/g, '') : '';
  return withSystemScope('email verification', (db) => inTx(db, async (tx): Promise<CodeResult> => {
    const row = await tokens.findForUser(tx, userId);
    if (!row || row.email.toLowerCase() !== email.toLowerCase()) return 'expired';
    const ts = now();
    if (row.expires_at < ts || Date.parse(row.created_at) + CODE_TTL_S * 1000 < Date.parse(ts)) return 'expired';
    const fails = codeFailures.get(row.token_hash)?.n ?? 0;
    if (fails >= CODE_MAX_ATTEMPTS) {
      await tokens.deleteForUser(tx, userId);
      return 'too_many';
    }
    if (userFailuresToday(userId) >= CODE_MAX_ATTEMPTS_PER_DAY) return 'too_many'; // codes off for today; the link still works
    const want = Buffer.from(confirmationCode(row.token_hash), 'utf8');
    const got = Buffer.from(/^\d{6}$/.test(typed) ? typed : '------', 'utf8');
    if (!crypto.timingSafeEqual(want, got) || !/^\d{6}$/.test(typed)) {
      const n = fails + 1;
      codeFailures.set(row.token_hash, { n, at: Date.now() });
      const today = userFailuresToday(userId);
      userCodeFailures.set(userId, { n: today + 1, since: today ? userCodeFailures.get(userId)!.since : Date.now() });
      if (n >= CODE_MAX_ATTEMPTS) {
        await tokens.deleteForUser(tx, userId); // link and code both end: "send a new email"
        codeFailures.delete(row.token_hash);
        return 'too_many';
      }
      return 'wrong';
    }
    codeFailures.delete(row.token_hash);
    await verifyInTx(tx, userId, email, ts);
    return 'ok';
  }));
}

/**
 * The emailed invite link's proof (server/workspaces.ts inviteEmailProof), checked inside the caller's transaction.
 * Returns the invite's workspace id when `token` is a live workspace invite for exactly `email` and `proof` matches
 * (constant time); otherwise null. Grants nothing by itself: the caller verifies the account and applies the invites,
 * which deletes the invite row, so a proof works once.
 */
export async function inviteProofFor(tx: Db, email: string, token: unknown, proof: unknown): Promise<string | null> {
  if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null;
  const hash = hashInviteToken(token);
  const inv = await workspaces.inviteByTokenHash(tx, hash);
  if (!inv) return null;
  if (inv.expires_at && inv.expires_at < now()) return null;
  if (inv.email.toLowerCase() !== email.toLowerCase()) return null;
  return inviteEmailProofMatches(hash, proof) ? inv.workspace_id : null;
}

/**
 * A signed-in, unconfirmed user opened the emailed invite link: if the proof is good for their address, verify the
 * account and join, atomically. Returns the workspace id, or null (nothing changed).
 */
export async function verifyByInviteProof(userId: string, email: string, token: unknown, proof: unknown): Promise<string | null> {
  return withSystemScope('email verification', (db) => inTx(db, async (tx) => {
    const u = await users.findUser(tx, userId);
    if (!u || u.email.toLowerCase() !== email.toLowerCase()) return null;
    const wsId = await inviteProofFor(tx, u.email, token, proof);
    if (!wsId) return null;
    await verifyInTx(tx, userId, u.email, now());
    return wsId;
  }));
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
 * (this covers bootstrap and no-SMTP accounts, which start verified), the stand-in user, or an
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
