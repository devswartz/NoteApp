// Sign-up, sign-in and the current user. Owner: Foundation.
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, newId, now, pickColor } from '../db.ts';
import {
  getUser,
  issueSession,
  revokeAllForUser,
  revokeRefreshToken,
  rotateRefreshToken,
  signResetToken,
  verifyResetToken,
} from '../auth.ts';
import { escapeHtml, sendMail } from '../mail.ts';
import { PUBLIC_URL, signupMode } from '../config.ts';
import { APP_NAME } from '../../shared/config.ts';
import { publish } from '../events.ts';
import { createWorkspace } from '../workspaces.ts';
import { HttpError, h, str } from '../http.ts';
import type { AuthSession } from '../../shared/types.ts';
import { adminEmails } from '../admin.ts';
import { authMode, localEnabled, oidcSettings } from '../identity/config.ts';
import { oidcPublicConfig } from '../identity/routes.ts';
import { refuse, takeAccountDelete, takeResend } from '../ratelimit.ts';
import { deleteAccount, deletionPreview } from '../accounts.ts';
import { acceptPendingInvites, consumeVerificationToken, markVerifiedByReset, sendVerificationEmail, startsVerified } from '../verification.ts';

/** bcrypt only uses the first 72 bytes; anything longer would be silently truncated. */
export const MAX_PASSWORD_BYTES = 72;

function validPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES)
    throw new HttpError(400, `Password is too long (at most ${MAX_PASSWORD_BYTES} characters, fewer with accents or emoji)`);
  return password;
}

// bcrypt runs asynchronously (off the event loop) everywhere.
const BCRYPT_ROUNDS = 10;
const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);

/**
 * Login compares against this when the email is unknown, so the response takes
 * as long as for a real account and timing doesn't reveal who has one.
 */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-just-for-timing', BCRYPT_ROUNDS);

/** Set a new password and end every existing sign-in. */
async function setPassword(userId: string, password: string) {
  const hash = await hashPassword(password);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
    revokeAllForUser(userId);
  })();
}

const SIGNUP_CLOSED = 'Sign-up is by invitation only. Ask a workspace admin to invite you, then use the link in the email.';

/**
 * In invite mode an account can be created only with a pending, unexpired
 * invite for that email, or to bootstrap the server: the very first account,
 * or an email listed in ADMIN_EMAILS.
 */
function maySignUp(email: string): boolean {
  if (signupMode() === 'open') return true;
  if (!db.prepare("SELECT 1 FROM users WHERE id <> 'deleted-user' LIMIT 1").get()) return true;
  if (adminEmails().includes(email)) return true;
  const live = '(expires_at IS NULL OR expires_at > ?)';
  if (db.prepare(`SELECT 1 FROM workspace_invites WHERE email = ? AND ${live}`).get(email, now())) return true;
  // A single-page invite (#98) counts only when a workspace owner or admin sent it.
  return !!db
    .prepare(
      `SELECT 1 FROM page_invites i JOIN pages p ON p.id = i.page_id JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id
       JOIN workspace_members m ON m.workspace_id = n.workspace_id AND m.user_id = i.invited_by AND m.role IN ('owner', 'admin')
       WHERE i.email = ? AND (i.expires_at IS NULL OR i.expires_at > ?)`,
    )
    .get(email, now());
}

/** Routes that work without a token. */
export const publicAuthRoutes = Router();
/** Routes for the signed-in user. */
export const authRoutes = Router();

// AUTH_MODE=oidc: the Universal Core is the only way in. Creating or using a password is refused; existing
// sessions (refresh, sign-out) keep working until they end (docs/design/core-auth-migration.md §4).
const PASSWORD_ROUTES = new Set(['POST /auth/register', 'POST /auth/login', 'POST /auth/forgot', 'POST /auth/reset', 'POST /me/password']);
const refuseLocal = (req: import('express').Request, res: import('express').Response, next: () => void) => {
  if (localEnabled() || !PASSWORD_ROUTES.has(`${req.method} ${req.path.replace(/\/+$/, '')}`)) return next();
  res.status(403).json({ error: `Sign in with ${oidcSettings()?.providerName ?? 'your organisation'}.`, code: 'local_auth_disabled' });
};
publicAuthRoutes.use(refuseLocal);
authRoutes.use(refuseLocal);

publicAuthRoutes.post(
  '/auth/register',
  h(async (req) => {
    const email = str(req.body.email, 'Email', 200).toLowerCase();
    const name = str(req.body.name, 'Name', 100);
    const password = req.body.password;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
    validPassword(password);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'An account with that email already exists');
    if (!maySignUp(email)) throw new HttpError(403, SIGNUP_CLOSED); // fail fast, before the slow hash
    const id = newId();
    const ts = now();
    const color = pickColor();
    const hash = await hashPassword(password);
    let verified = false;
    db.transaction(() => {
      // Re-check: another sign-up with this email may have landed while hashing.
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'An account with that email already exists');
      // And re-check permission here, atomically with the insert: two concurrent sign-ups on an
      // empty server must not both count as "the first account", and an invite revoked or
      // expired while hashing must not still work. The invite is consumed below, in this transaction.
      if (!maySignUp(email)) throw new HttpError(403, SIGNUP_CLOSED);
      // Bootstrap accounts, and every account when no mail can be sent, start verified (server/verification.ts).
      verified = startsVerified(email);
      db.prepare('INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        id, email, name, hash, color, ts, verified ? ts : null,
      );
      // Pending, unexpired invitations for this email are accepted only for a verified account (expired ones
      // stay listed for admins to resend). An unverified account gets them when it confirms its email.
      if (verified) acceptPendingInvites(id, email, ts);
      createWorkspace(id, `${name.split(' ')[0]}'s Space`, true);
    })();
    // Not awaited: SMTP latency shouldn't slow sign-up, and a failure just means the user taps "Resend".
    if (!verified) void sendVerificationEmail({ id, email, name });
    return { ...issueSession(id, req.get('user-agent') ?? null), user: { id, email, name, color, emailVerified: verified } } satisfies AuthSession;
  }),
);

// Confirm an email address with the token from the emailed link. Public: it works whether or not the user
// is signed in (here or on another device). Every failure looks the same.
publicAuthRoutes.post(
  '/auth/verify-email',
  h((req) => {
    const userId = consumeVerificationToken(req.body?.token);
    if (!userId) throw new HttpError(400, 'This confirmation link is invalid or has expired. Sign in to get a new one.');
    return { ok: true, emailVerified: true };
  }),
);

publicAuthRoutes.post(
  '/auth/login',
  h(async (req) => {
    const email = String(req.body.email ?? '').trim();
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as
      | { id: string; email: string; name: string; color: string; password_hash: string; email_verified_at: string | null }
      | undefined;
    const password = String(req.body.password ?? '').slice(0, 1024);
    // Always run exactly one bcrypt comparison, real or dummy, so timing is the same either way.
    const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) throw new HttpError(401, 'Incorrect email or password');
    return {
      ...issueSession(row.id, req.get('user-agent') ?? null),
      user: { id: row.id, email: row.email, name: row.name, color: row.color, emailVerified: !!row.email_verified_at },
    } satisfies AuthSession;
  }),
);

// Exchange a refresh token for a new access + refresh pair (the old refresh token is retired).
publicAuthRoutes.post(
  '/auth/refresh',
  h((req) => {
    const r = rotateRefreshToken(req.body.refreshToken, req.get('user-agent') ?? null);
    if (!r) throw new HttpError(401, 'Session expired, please sign in again');
    const { userId, ...tokens } = r;
    return { ...tokens, user: getUser(userId)! } satisfies AuthSession;
  }),
);

// Sign out: revokes this sign-in's refresh tokens. Works with an expired access token.
publicAuthRoutes.post(
  '/auth/logout',
  h((req) => {
    revokeRefreshToken(req.body.refreshToken);
    return { ok: true };
  }),
);

// ── Password reset ──
// Always answers the same way, so it can't be used to find out who has an account.
const lastResetMail = new Map<string, number>(); // email -> time, simple flood guard
publicAuthRoutes.post(
  '/auth/forgot',
  h((req) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    const row = db.prepare('SELECT id, name, password_hash FROM users WHERE email = ?').get(email) as
      | { id: string; name: string; password_hash: string }
      | undefined;
    const last = lastResetMail.get(email) ?? 0;
    if (row && row.id !== 'deleted-user' && Date.now() - last > 60_000) {
      lastResetMail.set(email, Date.now());
      const link = `${PUBLIC_URL}/reset?token=${encodeURIComponent(signResetToken(row.id, row.password_hash))}`;
      // Not awaited: waiting for SMTP only when the account exists would reveal it by timing.
      void sendMail({
        to: email,
        subject: `Reset your ${APP_NAME} password`,
        text: `Hi ${row.name},\n\nUse this link within an hour to choose a new password:\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
        html: `<p>Hi ${escapeHtml(row.name)},</p><p><a href="${escapeHtml(link)}">Choose a new password</a> (the link works for an hour).</p><p>If you didn't ask for this, you can ignore this email.</p>`,
      });
    }
    return { ok: true };
  }),
);

publicAuthRoutes.post(
  '/auth/reset',
  h(async (req) => {
    const invalid = () => new HttpError(400, 'This reset link is invalid or has expired. Ask for a new one.');
    const userId = verifyResetToken(req.body.token);
    if (!userId) throw invalid();
    const hash = await hashPassword(validPassword(req.body.password));
    db.transaction(() => {
      // Check again after the (async) hash, so two submissions of one link can't both succeed.
      if (verifyResetToken(req.body.token) !== userId) throw invalid();
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
      revokeAllForUser(userId);
      markVerifiedByReset(userId); // the link was emailed to the address, so using it proves the mailbox
    })();
    return { ok: true };
  }),
);

// What the sign-in page should offer. `signupOpen` is true when anyone may
// create an account (open mode, or nobody has signed up yet).
publicAuthRoutes.get(
  '/auth/config',
  h((req) => ({
    ...oidcPublicConfig(req),
    /** Only with the core on (AUTH_MODE oidc/both): false = hide the password form, sign-up and reset. Absent in local mode. */
    ...(authMode() !== 'local' ? { localPasswords: localEnabled() } : {}),
    signupMode: signupMode(),
    signupOpen: signupMode() === 'open' || !db.prepare("SELECT 1 FROM users WHERE id <> 'deleted-user' LIMIT 1").get(),
    // Optional overrides for the /privacy and /terms pages (defaults live in src/pages/Legal.tsx).
    ...(process.env.LEGAL_CONTACT_EMAIL ? { legalContactEmail: process.env.LEGAL_CONTACT_EMAIL } : {}),
    ...(process.env.LEGAL_OPERATOR_NAME ? { legalOperatorName: process.env.LEGAL_OPERATOR_NAME } : {}),
  })),
);

authRoutes.get('/me', h((req) => req.user));

// Send a new confirmation email (the older link stops working). One a minute and five an hour per user.
authRoutes.post(
  '/auth/resend-verification',
  h((req, res) => {
    if (req.user.emailVerified) return { ok: true, alreadyVerified: true };
    const wait = takeResend(req, req.user.id);
    if (wait) return void refuse(res, wait);
    void sendVerificationEmail(req.user);
    return { ok: true, alreadyVerified: false };
  }),
);

// Change password: signs out every other device and returns a fresh session for this one.
authRoutes.post(
  '/me/password',
  h(async (req) => {
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id) as { password_hash: string };
    const newPassword = validPassword(req.body.newPassword);
    if (!(await bcrypt.compare(String(req.body.currentPassword ?? '').slice(0, 1024), row.password_hash)))
      throw new HttpError(400, 'Your current password is incorrect');
    await setPassword(req.user.id, newPassword);
    return { ...issueSession(req.user.id, req.get('user-agent') ?? null), user: req.user } satisfies AuthSession;
  }),
);

authRoutes.patch(
  '/me',
  h((req) => {
    if (req.body.name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(str(req.body.name, 'Name', 100), req.user.id);
    if (req.body.color !== undefined && /^#[0-9a-f]{6}$/i.test(req.body.color))
      db.prepare('UPDATE users SET color = ? WHERE id = ?').run(req.body.color, req.user.id);
    // Unified workspaces: where new notebooks and standalone tasks land (one of the user's workspaces).
    if (req.body.defaultWorkspaceId !== undefined) {
      const ws = req.body.defaultWorkspaceId;
      if (typeof ws !== 'string' || !db.prepare('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, req.user.id))
        throw new HttpError(404, 'Workspace not found');
      db.prepare('UPDATE users SET default_workspace_id = ? WHERE id = ?').run(ws, req.user.id);
      publish({ type: 'workspaces' }, { userIds: [req.user.id] });
    }
    const wss = db.prepare('SELECT workspace_id FROM workspace_members WHERE user_id = ?').all(req.user.id) as { workspace_id: string }[];
    for (const w of wss) publish({ type: 'members', workspaceId: w.workspace_id });
    return getUser(req.user.id);
  }),
);

// ── Delete account ──
// What would happen to the user's workspaces (read-only; shown in Settings before they confirm).
authRoutes.get('/auth/account/deletion-preview', h((req) => deletionPreview(req.user.id)));

// Delete the signed-in account after re-entering the password. Same 401 as login for a wrong password, and
// rate limited like a password check. Behind the verified-email gate like every other signed-in route: an
// unverified account can't reach it (and is removed automatically instead). Sends no email.
authRoutes.delete(
  '/auth/account',
  h(async (req, res) => {
    const wait = takeAccountDelete(req, req.user.id);
    if (wait) return void refuse(res, wait);
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id) as { password_hash: string };
    const password = String(req.body?.password ?? '').slice(0, 1024);
    if (!(await bcrypt.compare(password, row.password_hash))) throw new HttpError(401, 'Incorrect password');
    deleteAccount(req.user.id);
    return { ok: true };
  }),
);
