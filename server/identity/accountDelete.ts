// How deleting an account is confirmed (docs/design/account-deletion-reauth.md). Owner: Foundation.
//
//   password  the account has a password the user knows and password sign-in is on (AUTH_MODE local|both): the
//             password in the body, checked with bcrypt, exactly as before.
//   reauth    otherwise (an account created by a Notivelo ID sign-in, whose local password is random and unusable;
//             or AUTH_MODE=oidc, where nobody uses a password): a recent authentication at the core, read on the
//             server from the credential of the request, never from a client flag:
//               - web (BFF cookie session): the `auth_time` of the ID token of the sign-in that made the session
//                 (`/api/auth/oidc/login?reauth=1` asks the core for max_age=0 + prompt=login);
//               - a web page still on a password-made bearer session: the browser's core session cookie, when it
//                 belongs to the same user;
//               - native (core access token): the token's `auth_time`, or a fresh core ID token in the body
//                 (`reauthIdToken`) for the same `sub`.
//             It must be at most DELETE_REAUTH_MAX_AGE_S seconds old (default 300).
//   shared    an account on the shared login (linked to a core account), once CORE_ACCOUNT_DELETE_APP is set
//             (docs/design/shared-account-delete.md): Notivelo does not delete it. The person deletes the whole
//             account on the core's page (`sharedDeleteUrl`), and Notivelo erases its part when the core says so
//             (server/identity/accountErasure.ts). DELETE /auth/account answers 409 delete_at_core.
import type { Request } from 'express';
import { withAccountScope } from '../data/db.ts';
import * as repo from '../data/identity/repo.ts';
import { HttpError } from '../http.ts';
import { PUBLIC_URL } from '../config.ts';
import { coreAccountDeleteUrl, localEnabled, oidcEnabled, oidcSettings, type OidcSettings } from './config.ts';
import { verifyCoreJwt } from './core.ts';
import { sessionClaims, sessionFromCookieHeader } from './sessions.ts';

export type DeleteConfirm = 'password' | 'reauth' | 'shared';

/** The machine-readable code of "delete the whole account at the core" (409). */
export const DELETE_AT_CORE = 'delete_at_core';

/** The machine-readable code of "confirm with the core first" (403). */
export const DELETE_REAUTH_REQUIRED = 'delete_reauth_required';

/** How recent the core authentication must be, in seconds (DELETE_REAUTH_MAX_AGE_S, 30…3600; default 300). */
export function reauthMaxAgeS(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.DELETE_REAUTH_MAX_AGE_S);
  return Number.isFinite(n) && n >= 30 ? Math.min(Math.floor(n), 3600) : 300;
}

/** The web route that starts the re-authentication; the caller adds `&return=<same-site path>`. */
export const REAUTH_LOGIN_PATH = '/api/auth/oidc/login?reauth=1';

/**
 * The confirmation method for `userId` (see the header). Without new core sign-ins (AUTH_MODE local, or OIDC not
 * configured) it is always the password: a re-authentication could not be started.
 */
export async function deleteConfirmMethod(userId: string): Promise<DeleteConfirm> {
  if (!oidcEnabled()) return 'password';
  const u = await withAccountScope(userId, (db) => repo.coreLinkOf(db, userId));
  // On the shared login: the whole account is deleted at the core, whatever password it may also have here.
  if (u?.external_sub && coreAccountDeleteUrl()) return 'shared';
  if (!localEnabled()) return 'reauth';
  // Created by a core sign-in: linked in the same insert as the account (server/identity/users.ts resolveCoreUser).
  // Or never verified before it was linked: the link replaced its password with an unusable one.
  return u?.external_sub && u.external_linked_at && (u.external_linked_at === u.created_at || u.external_linked_at === u.email_verified_at) ? 'reauth' : 'password';
}

const nowS = () => Math.floor(Date.now() / 1000);

/** The time (s) of the most recent core authentication bound to this request's credential, or null. */
export async function reauthTime(req: Request): Promise<number | null> {
  const id = req.identity;
  if (!id) return null;
  if (id.kind === 'bff' || id.kind === 'core') return id.claims?.authTime ?? null;
  // An app (password-made) token: the browser may also carry a core session cookie from the re-authentication.
  const sess = await sessionFromCookieHeader(req.headers.cookie);
  if (!sess || sess.user_id !== req.user.id) return null;
  return sessionClaims(sess).authTime ?? null;
}

const fresh = (t: number | null, maxAge: number) => t !== null && t <= nowS() + 60 && nowS() - t <= maxAge;

/** A fresh core ID token from a native app's re-authentication (body `reauthIdToken`): its auth_time, or null. */
async function idTokenAuthTime(req: Request, s: OidcSettings): Promise<number | null> {
  const raw = (req.body as { reauthIdToken?: unknown } | undefined)?.reauthIdToken;
  if (typeof raw !== 'string' || !raw || raw.length > 8000) return null;
  const natives = Object.values(s.nativeClients).filter((x): x is string => !!x);
  const auds = [...new Set([s.clientId, ...(s.nativeClientId ? [s.nativeClientId] : []), ...natives])];
  const v = await verifyCoreJwt(raw, { audience: auds, typ: 'id' });
  if (!v.ok) return null;
  const u = await withAccountScope(req.user.id, (db) => repo.coreLinkOf(db, req.user.id));
  if (!u?.external_sub || v.claims.sub !== u.external_sub) return null;
  return typeof v.claims.auth_time === 'number' ? v.claims.auth_time : null;
}

/** When this request's re-authentication stops counting (ISO), or null when it has none that counts now. */
export async function reauthValidUntil(req: Request): Promise<string | null> {
  const t = await reauthTime(req);
  const max = reauthMaxAgeS();
  return fresh(t, max) ? new Date((t! + max) * 1000).toISOString() : null;
}

const appHost = () => {
  try {
    return new URL(PUBLIC_URL).host || 'app.notiveloapp.com';
  } catch {
    return 'app.notiveloapp.com';
  }
};

/**
 * Throws 403 delete_reauth_required unless the request carries a recent core authentication. An older app that sends a
 * password gets a sentence telling where to delete instead of a misleading "wrong password".
 */
export async function requireRecentReauth(req: Request): Promise<void> {
  const s = oidcSettings();
  const max = reauthMaxAgeS();
  if (s && oidcEnabled()) {
    if (fresh(await reauthTime(req), max)) return;
    if (fresh(await idTokenAuthTime(req, s), max)) return;
  }
  const provider = s?.providerName ?? 'Notivelo ID';
  const sentPassword = typeof (req.body as { password?: unknown } | undefined)?.password === 'string' && !!(req.body as { password: string }).password;
  const message = sentPassword
    ? `This account is confirmed with your ${provider}, not a password. Delete it in the web app at ${appHost()}: Settings → Delete account.`
    : `Confirm with your ${provider} first (sign in again), then delete within ${Math.round(max / 60)} minutes.`;
  throw new HttpError(403, message, DELETE_REAUTH_REQUIRED, {
    extra: { deleteConfirm: 'reauth', reauthMaxAgeS: max, reauthUrl: REAUTH_LOGIN_PATH, ...(sentPassword ? { passwordNotUsed: true } : {}) },
  });
}

/** The core's "delete your account" page for accounts on the shared login, or null when that is off. */
export const sharedDeleteUrl = () => (oidcEnabled() ? coreAccountDeleteUrl() : null);

/** Throws 409 delete_at_core: this account is deleted as a whole at the core, never here. */
export function refuseSharedDelete(): never {
  const s = oidcSettings();
  const provider = s?.providerName ?? 'Notivelo ID';
  throw new HttpError(
    409,
    `This account is your ${provider}. Deleting it deletes the whole account, in every app that uses it, and is done on your ${provider} page. In the web app at ${appHost()}: Settings → Delete account.`,
    DELETE_AT_CORE,
    { extra: { deleteConfirm: 'shared', sharedDeleteUrl: sharedDeleteUrl() } },
  );
}
