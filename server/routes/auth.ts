// Sign-up, sign-in and the current user. Owner: Foundation.
import { Router, type Request } from 'express';
import bcrypt from 'bcryptjs';
import { newId, now, pickColor } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withAccountScope, withSystemScope, type Db } from '../data/db.ts';
import * as users from '../data/users/repo.ts';
import { isFirstDayOfWeek, isSupportedLocale, isTimeFormat } from '../../shared/locales.ts';
import * as workspaceRepo from '../data/workspaces/repo.ts';
import {
  forkRefreshToken,
  getUser,
  issueSession,
  revokeAllForUser,
  revokeRefreshToken,
  rotateRefreshToken,
  signResetToken,
  toUser,
  verifyResetToken,
} from '../auth.ts';
import { escapeHtml, sendMail } from '../mail.ts';
import { PUBLIC_URL, signupMode } from '../config.ts';
import { APP_NAME } from '../../shared/config.ts';
import { publish } from '../events.ts';
import { createWorkspace } from '../workspaces.ts';
import { HttpError, h, str } from '../http.ts';
import type { AccountDeletionPreview, AuthSession } from '../../shared/types.ts';
import { adminEmails } from '../admin.ts';
import { clientKind, kindOfTag, logLegacyClient, sessionClient } from '../clientKind.ts';
import { log } from '../log.ts';
import { authMode, coreSignup, corePasswordResetUrl, localEnabled, oidcEnabled, oidcSettings } from '../identity/config.ts';
import { promptCreateKnown } from '../identity/core.ts';
import { authorityCapabilities, oidcPublicConfig } from '../identity/routes.ts';
import { connectorReconnect } from '../oauth/routes.ts';
import { sessionRef } from '../identity/sessions.ts';
import { refuse, takeAccountDelete, takeFork, takeResend } from '../ratelimit.ts';
import { deleteAccount, deletionPreview } from '../accounts.ts';
import { REAUTH_LOGIN_PATH, deleteConfirmMethod, reauthMaxAgeS, reauthValidUntil, refuseSharedDelete, requireRecentReauth, sharedDeleteUrl } from '../identity/accountDelete.ts';
import {
  acceptPendingInvites,
  consumeVerificationCode,
  consumeVerificationToken,
  inviteProofFor,
  markVerifiedByReset,
  sendVerificationEmail,
  startsVerified,
  verifyByInviteProof,
} from '../verification.ts';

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
  await withAccountScope(userId, (db) =>
    inTx(db, async (tx) => {
      await users.setPasswordHash(tx, userId, hash);
      await revokeAllForUser(tx, userId);
    }),
  );
}

const SIGNUP_CLOSED = 'Sign-up is by invitation only. Ask a workspace admin to invite you, then use the link in the email.';

/**
 * In invite mode an account can be created only with a pending, unexpired
 * invite for that email, or to bootstrap the server: the very first account,
 * or an email listed in ADMIN_EMAILS.
 */
async function maySignUp(exec: Db, email: string): Promise<boolean> {
  if (signupMode() === 'open') return true;
  if (!(await users.anyRealUser(exec))) return true;
  if (adminEmails().includes(email)) return true;
  if (await workspaceRepo.hasLiveInvite(exec, email, now())) return true;
  // A single-page invite (#98) counts only when a workspace owner or admin sent it.
  return workspaceRepo.hasLiveAdminPageInvite(exec, email, now());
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
  // Only old app builds still post a password here (the web hides the form): the sentence tells them what to do. Newer
  // native builds act on the code, so it stays.
  res.status(403).json({ error: `Update the ${APP_NAME} app, then sign in with your ${oidcSettings()?.providerName ?? 'organisation account'}.`, code: 'local_auth_disabled' });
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
    await withSystemScope('sign-up', async (db) => {
      if (await users.emailTaken(db, email)) throw new HttpError(409, 'An account with that email already exists');
      if (!(await maySignUp(db, email))) throw new HttpError(403, SIGNUP_CLOSED); // fail fast, before the slow hash
    });
    const id = newId();
    const ts = now();
    const color = pickColor();
    const hash = await hashPassword(password);
    let verified = false;
    await withSystemScope('sign-up', (db) => inTx(db, async (tx) => {
      // Re-check: another sign-up with this email may have landed while hashing.
      if (await users.emailTaken(tx, email)) throw new HttpError(409, 'An account with that email already exists');
      // And re-check permission here, atomically with the insert: two concurrent sign-ups on an
      // empty server must not both count as "the first account", and an invite revoked or
      // expired while hashing must not still work. The invite is consumed below, in this transaction.
      if (!(await maySignUp(tx, email))) throw new HttpError(403, SIGNUP_CLOSED);
      // Bootstrap accounts, and every account when no mail can be sent, start verified (server/verification.ts).
      verified = await startsVerified(tx, email);
      // Signing up through the emailed invite link (body.invite = { token, proof }) for the invited address proves the
      // mailbox: start verified and join now. Any other address, or a copied link without the proof, changes nothing.
      if (!verified && (await inviteProofFor(tx, email, req.body?.invite?.token, req.body?.invite?.proof))) verified = true;
      await users.insertUser(tx, { id, email, name, passwordHash: hash, color, createdAt: ts, verifiedAt: verified ? ts : null });
      // Pending, unexpired invitations for this email are accepted only for a verified account (expired ones
      // stay listed for admins to resend). An unverified account gets them when it confirms its email.
      if (verified) await acceptPendingInvites(tx, id, email, ts);
      await createWorkspace(id, `${name.split(' ')[0]}'s Space`, true, tx);
    }));
    // Not awaited: SMTP latency shouldn't slow sign-up, and a failure just means the user taps "Resend".
    if (!verified) void sendVerificationEmail({ id, email, name });
    return { ...(await issueSession(id, sessionClient(req))), user: { id, email, name, color, emailVerified: verified } } satisfies AuthSession;
  }),
);

// Confirm an email address with the token from the emailed link. Public: it works whether or not the user
// is signed in (here or on another device). Every failure looks the same.
publicAuthRoutes.post(
  '/auth/verify-email',
  h(async (req) => {
    const userId = await consumeVerificationToken(req.body?.token);
    if (!userId) throw new HttpError(400, 'This confirmation link is invalid or has expired. Sign in to get a new one.');
    return { ok: true, emailVerified: true };
  }),
);

publicAuthRoutes.post(
  '/auth/login',
  h(async (req) => {
    const email = String(req.body.email ?? '').trim();
    const row = await withSystemScope('sign-in', (db) => users.findUserByEmail(db, email));
    const password = String(req.body.password ?? '').slice(0, 1024);
    // Always run exactly one bcrypt comparison, real or dummy, so timing is the same either way.
    const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) throw new HttpError(401, 'Incorrect email or password');
    logLegacyClient(req, 'sign-in', row.id);
    return {
      ...(await issueSession(row.id, sessionClient(req))),
      user: toUser(row),
    } satisfies AuthSession;
  }),
);

/**
 * AUTH_MODE=oidc: a browser on our own site that still refreshes a local (pre-cutover) sign-in. It keeps working, but it
 * has no web session cookie, so the suite modules' session-verify answers "inactive" for it. The refresh answer then
 * carries `migrate: 'oidc'`, and the web client moves onto a web session (src/api.ts migrateToWebSession): a silent
 * core sign-in at a safe moment, then it drops the local token. Native apps (User-Agent notivelo-core), the Capacitor
 * and old Tauri shells (other origins, no cookies) never get it: tokens stay their way in.
 * docs/combined-app/session-verify.md "Local sign-ins after the cutover".
 */
export const OIDC_MIGRATE = 'oidc';
export function wantsWebMigration(req: Request): boolean {
  return !localEnabled() && oidcEnabled() && clientKind(req.get('origin'), req.get('user-agent')) === 'web';
}

// Exchange a refresh token for a new access + refresh pair (the old refresh token is retired).
publicAuthRoutes.post(
  '/auth/refresh',
  h(async (req) => {
    const r = await rotateRefreshToken(req.body.refreshToken, sessionClient(req));
    if (!r) throw new HttpError(401, 'Session expired, please sign in again');
    const { userId, ...tokens } = r;
    logLegacyClient(req, 'refresh', userId);
    const migrate = wantsWebMigration(req);
    if (migrate) log.info('local web sign-in refreshed in oidc mode', { userId });
    return { ...tokens, user: (await getUser(userId))!, ...(migrate ? { migrate: OIDC_MIGRATE } : {}) } satisfies AuthSession & { migrate?: string };
  }),
);

// Fork a sign-in for another app on this device (docs/rewrite/final-release-plan.md §5.4): the native app imports
// the old app's refresh token and gets a NEW, independent sign-in, while the old app's sign-in is left untouched and
// keeps refreshing. Body { refreshToken }; answers like /auth/refresh (AuthSession). The new sign-in is tagged with
// this request's client kind (server/clientKind.ts), so GET /admin/stats clients7d shows the move. Every AUTH_MODE:
// like refresh, it only continues a sign-in that already exists. Never logs tokens.
publicAuthRoutes.post(
  '/auth/fork',
  h(async (req, res) => {
    const r = await forkRefreshToken(req.body?.refreshToken, sessionClient(req), takeFork);
    if (!r) throw new HttpError(401, 'Session expired, please sign in again');
    if ('wait' in r) return void refuse(res, r.wait);
    const { userId, fromClient, ...tokens } = r;
    log.info('session forked', { userId, from: kindOfTag(fromClient), to: clientKind(req.get('origin'), req.get('user-agent')) });
    return { ...tokens, user: (await getUser(userId))! } satisfies AuthSession;
  }),
);

// Sign out: revokes this sign-in's refresh tokens. Works with an expired access token.
publicAuthRoutes.post(
  '/auth/logout',
  h(async (req) => {
    await revokeRefreshToken(req.body.refreshToken);
    return { ok: true };
  }),
);

// ── Password reset ──
// Always answers the same way, so it can't be used to find out who has an account.
const lastResetMail = new Map<string, number>(); // email -> time, simple flood guard
publicAuthRoutes.post(
  '/auth/forgot',
  h(async (req) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    const row = await withSystemScope('password reset', (db) => users.findUserByEmail(db, email));
    const last = lastResetMail.get(email) ?? 0;
    if (row && row.id !== 'deleted-user' && Date.now() - last > 60_000) {
      lastResetMail.set(email, Date.now());
      const link = `${PUBLIC_URL}/reset?token=${encodeURIComponent(signResetToken(row.id, row.password_hash, row.email))}`;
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
    const userId = await verifyResetToken(req.body.token);
    if (!userId) throw invalid();
    const hash = await hashPassword(validPassword(req.body.password));
    await withSystemScope('password reset', (db) =>
      inTx(db, async (tx) => {
        // Check again after the (async) hash, so two submissions of one link can't both succeed.
        if ((await verifyResetToken(req.body.token, tx)) !== userId) throw invalid();
        await users.setPasswordHash(tx, userId, hash);
        await revokeAllForUser(tx, userId);
        await markVerifiedByReset(tx, userId); // the link was emailed to the address, so using it proves the mailbox
      }),
    );
    return { ok: true };
  }),
);

/**
 * AUTH_MODE=oidc (the core is the only way in): the core's hosted reset page the web's forgot-password page links to
 * instead of the password form (CORE_PASSWORD_RESET_URL; server/identity/config.ts), absent when off. Nothing in local
 * or both mode, so those answers stay as they were. Sign-up has no link: it starts an authorization, and the core's
 * login page offers "Create an account" (only when `signup` is "open"; with "invite" the core's invitation email does it).
 * `signupDirect: true` (only with `signup: "open"`): the core understands `prompt=create`, so "Create account" opens
 * its sign-up page at once (`/auth/oidc/login?signup=1`; native apps send the prompt themselves). Absent otherwise.
 */
function oidcOnlyPages(): { passwordResetUrl?: string; signup?: 'invite' | 'open'; signupDirect?: true } {
  if (localEnabled() || !oidcEnabled()) return {};
  const reset = corePasswordResetUrl();
  const signup = coreSignup();
  // `signup`: CORE_SIGNUP, whether the core lets strangers create an account (open by default).
  return { ...(reset ? { passwordResetUrl: reset } : {}), signup, ...(signup === 'open' && promptCreateKnown() ? { signupDirect: true as const } : {}) };
}

// What the sign-in page should offer. `signupOpen` is true when anyone may
// create an account (open mode, or nobody has signed up yet).
publicAuthRoutes.get(
  '/auth/config',
  h(async (req) => ({
    ...oidcPublicConfig(req),
    // AUTH_MODE=oidc only: what the web's reset page offers instead of the password forms.
    ...oidcOnlyPages(),
    // Workspace authority (docs/design/core-org-authority.md): membershipAuthority (always; the native contract),
    // and with the core on also workspaceAuthority, coreApiUrl, coreWrites. A local-only install is always `local`.
    ...(authMode() !== 'local' ? authorityCapabilities() : { membershipAuthority: 'local' as const }),
    /** Only with the core on (AUTH_MODE oidc/both): false = hide the password form, sign-up and reset. Absent in local mode. */
    ...(authMode() !== 'local' ? { localPasswords: localEnabled() } : {}),
    signupMode: signupMode(),
    signupOpen: signupMode() === 'open' || !(await withSystemScope('sign-up', users.anyRealUser)),
    // Optional overrides for the /privacy and /terms pages (defaults live in src/pages/Legal.tsx).
    ...(process.env.LEGAL_CONTACT_EMAIL ? { legalContactEmail: process.env.LEGAL_CONTACT_EMAIL } : {}),
    ...(process.env.LEGAL_OPERATOR_NAME ? { legalOperatorName: process.env.LEGAL_OPERATOR_NAME } : {}),
  })),
);

// + connectorReconnect (ADR-082, server/oauth/routes.ts): whether to ask this user to reconnect their AI connectors.
// + sessionRef (web sessions only, server/identity/sessions.ts): the name of this session, which the web app sends back
// with its sign-out so that a late one cannot end a newer session.
authRoutes.get(
  '/me',
  h(async (req) => ({
    ...req.user,
    connectorReconnect: await connectorReconnect(req),
    ...(req.identity?.kind === 'bff' && req.identity.bffSessionId ? { sessionRef: sessionRef(req.identity.bffSessionId) } : {}),
  })),
);

// Confirm with the 6-digit code from the email (signed in, unverified). Wrong codes count; after CODE_MAX_ATTEMPTS
// the code and link end and a new email is needed (server/verification.ts). Per-IP limited like /auth/verify-email.
authRoutes.post(
  '/auth/verify-code',
  h(async (req) => {
    if (req.user.emailVerified) return { ok: true, emailVerified: true };
    const r = await consumeVerificationCode(req.user.id, req.user.email, req.body?.code);
    if (r === 'ok') return { ok: true, emailVerified: true };
    if (r === 'wrong') throw new HttpError(400, 'That code is not right. Check it and try again.', 'code_wrong');
    if (r === 'too_many') throw new HttpError(400, 'Too many wrong codes. Send a new email to get a new code.', 'code_too_many');
    throw new HttpError(400, 'This code has expired. Send a new email to get a new code.', 'code_expired');
  }),
);

// A signed-in, unconfirmed user opened the emailed invite link (/invite/<token>#e=<proof>): when the proof is good for
// their own address, confirm it and join in one step. Anything else: 400, nothing changes.
authRoutes.post(
  '/auth/verify-invite',
  h(async (req) => {
    if (req.user.emailVerified) return { ok: true, emailVerified: true };
    const workspaceId = await verifyByInviteProof(req.user.id, req.user.email, req.body?.token, req.body?.proof);
    if (!workspaceId) throw new HttpError(400, "This invite link can't confirm your email. Use the code or link in the confirmation email.");
    publish({ type: 'workspaces' }, { userIds: [req.user.id] });
    publish({ type: 'members', workspaceId });
    return { ok: true, emailVerified: true, workspaceId };
  }),
);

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
    const pwHash = (await withAccountScope(req.user.id, (db) => users.passwordHash(db, req.user.id)))!;
    const newPassword = validPassword(req.body.newPassword);
    if (!(await bcrypt.compare(String(req.body.currentPassword ?? '').slice(0, 1024), pwHash)))
      throw new HttpError(400, 'Your current password is incorrect');
    await setPassword(req.user.id, newPassword);
    return { ...(await issueSession(req.user.id, sessionClient(req))), user: req.user } satisfies AuthSession;
  }),
);

authRoutes.patch(
  '/me',
  h(async (req) => {
    await withAccountScope(req.user.id, (exec) => updateProfile(exec, req));
    return getUser(req.user.id);
  }),
);

/** PATCH /me: name, colour, default workspace, language and display preferences (null clears one back to "follow the device"). */
async function updateProfile(exec: Db, req: Request) {
  const b = req.body;
  if (b.locale !== undefined && b.locale !== null && !isSupportedLocale(b.locale)) throw new HttpError(400, 'Unsupported language');
  if (b.firstDayOfWeek !== undefined && b.firstDayOfWeek !== null && !isFirstDayOfWeek(b.firstDayOfWeek)) throw new HttpError(400, 'First day of the week must be 0 (Sunday) to 6');
  if (b.timeFormat !== undefined && b.timeFormat !== null && !isTimeFormat(b.timeFormat)) throw new HttpError(400, "Time format must be '12' or '24'");
  await users.setDisplayPrefs(exec, req.user.id, { locale: b.locale, firstDayOfWeek: b.firstDayOfWeek, timeFormat: b.timeFormat });
  if (req.body.name !== undefined) await users.setProfile(exec, req.user.id, { name: str(req.body.name, 'Name', 100) });
  if (req.body.color !== undefined && /^#[0-9a-f]{6}$/i.test(req.body.color)) await users.setProfile(exec, req.user.id, { color: req.body.color });
  // Unified workspaces: where new notebooks and standalone tasks land (one of the user's workspaces).
  if (req.body.defaultWorkspaceId !== undefined) {
    const ws = req.body.defaultWorkspaceId;
    if (typeof ws !== 'string' || !(await workspaceRepo.isMember(exec, ws, req.user.id))) throw new HttpError(404, 'Workspace not found');
    await users.setProfile(exec, req.user.id, { defaultWorkspaceId: ws });
    publish({ type: 'workspaces' }, { userIds: [req.user.id] });
  }
  for (const w of await workspaceRepo.workspaceIdsOf(exec, req.user.id)) publish({ type: 'members', workspaceId: w });
}

// ── Delete account ──
// What would happen to the user's workspaces (read-only; shown in Settings before they confirm).
// Also says how the deletion is confirmed (deleteConfirm: password | reauth, server/identity/accountDelete.ts) and, for
// reauth, until when this sign-in's re-authentication counts (reauthValidUntil, null when it doesn't).
authRoutes.get(
  '/auth/account/deletion-preview',
  h(async (req) => {
    const deleteConfirm = await deleteConfirmMethod(req.user.id);
    // shared: the lists follow the core erasure's rule, not the local one (server/accounts.ts coreErasurePlan).
    const preview = await deletionPreview(req.user.id, { coreErasure: deleteConfirm === 'shared' });
    if (deleteConfirm === 'password') return { ...preview, deleteConfirm } satisfies AccountDeletionPreview;
    if (deleteConfirm === 'shared') return { ...preview, deleteConfirm, sharedDeleteUrl: sharedDeleteUrl()! } satisfies AccountDeletionPreview;
    return {
      ...preview,
      deleteConfirm,
      reauthUrl: REAUTH_LOGIN_PATH,
      reauthMaxAgeS: reauthMaxAgeS(),
      reauthValidUntil: await reauthValidUntil(req),
    } satisfies AccountDeletionPreview;
  }),
);

// Delete the signed-in account after confirming it. Password accounts re-enter the password: same 401 as login for a
// wrong one, and rate limited like a password check. Accounts without a usable password (created by a Notivelo ID
// sign-in) and every account in AUTH_MODE=oidc need a recent re-authentication at the core instead: 403
// delete_reauth_required without one (server/identity/accountDelete.ts; docs/design/account-deletion-reauth.md).
// Accounts on the shared login (deleteConfirm `shared`, once CORE_ACCOUNT_DELETE_APP is set) are never deleted here:
// 409 delete_at_core with the core's page (docs/design/shared-account-delete.md).
// Behind the verified-email gate like every other signed-in route: an unverified account can't reach it (and is
// removed automatically instead). Sends no email.
authRoutes.delete(
  '/auth/account',
  h(async (req, res) => {
    const wait = takeAccountDelete(req, req.user.id);
    if (wait) return void refuse(res, wait);
    const method = await deleteConfirmMethod(req.user.id);
    // On the shared login the whole account is deleted at the core; Notivelo erases its part on the core's event.
    if (method === 'shared') refuseSharedDelete();
    if (method === 'password') {
      const pwHash = (await withAccountScope(req.user.id, (db) => users.passwordHash(db, req.user.id)))!;
      const password = String(req.body?.password ?? '').slice(0, 1024);
      if (!(await bcrypt.compare(password, pwHash))) throw new HttpError(401, 'Incorrect password');
    } else {
      await requireRecentReauth(req);
      log.info('account deletion confirmed by re-authentication', { userId: req.user.id, kind: req.identity?.kind });
    }
    await deleteAccount(req.user.id);
    return { ok: true };
  }),
);
