// Every way to be signed in, in one place (docs/design/core-auth-migration.md §5.6):
//
//   app    our own HS256 access JWT (password sign-in, today's clients). Accepted in every AUTH_MODE.
//   core   a core access token (ES256, aud = OIDC_AUDIENCE, sub a UUID): native apps once OIDC is on.
//   bff    the web's HttpOnly session cookie (server/identity/sessions.ts), OIDC only.
//
// REST (requireAuth) may wait for the core's JWKS or refresh a web session's tokens. Bearer tokens on sockets
// (upgrade and in-band re-auth) use cached core keys only (a miss starts a refresh, the client's retry then
// succeeds); a web-session socket is accepted as long as the session is live (the socket keeper in sessions.ts
// re-checks it with the core).
import type { IncomingMessage } from 'node:http';
import { getUser, tokenFromUpgrade, verifyAccessToken } from '../auth.ts';
import { HttpError } from '../http.ts';
import { PUBLIC_URL } from '../config.ts';
import type { User } from '../../shared/types.ts';
import { oidcHonoured, oidcSettings } from './config.ts';
import { looksLikeCoreJwt, verifyCoreJwt, verifyCoreJwtSync, type CoreClaims, type VerifyResult } from './core.ts';
import { claimsOf, coreTokenRevoked, ensureFresh, originAllowed, sessionClaims, sessionFromCookieHeader, touchSession, type SessionClaims } from './sessions.ts';
import { ACCOUNT_NOT_LINKED, userIdForSub } from './users.ts';
import { CSRF_TOKEN_CODE, csrfCookieIfNeeded, csrfValid } from './csrf.ts';

export type AuthKind = 'app' | 'core' | 'bff';

export interface AuthInfo {
  user: User;
  /** When this credential lapses (ms): sockets close then unless re-authenticated. */
  expiresAt: number;
  /** The sign-in, for locked-page unlocks: our refresh family, `core:<sid|sub>` or `bff:<session id>`. */
  sid: string | null;
  kind: AuthKind;
  /** org / role / ent of a core token or web session; undefined for app tokens. */
  claims?: SessionClaims;
  /** Core `sub` (core and bff kinds). */
  coreSub?: string;
  bffSessionId?: string;
}

export const NOT_SIGNED_IN = 'Not signed in';

const bearer = (h: string | undefined) => (h?.startsWith('Bearer ') ? h.slice(7).trim() : null);
const ownOrigin = (req: IncomingMessage) => PUBLIC_URL || `http://${req.headers.host ?? ''}`;

async function fromCoreResult(v: VerifyResult): Promise<AuthInfo | HttpError | null> {
  if (!v.ok) return null;
  const c = v.claims as CoreClaims;
  if (await coreTokenRevoked(c)) return new HttpError(401, 'Your sign-in has ended. Sign in again.', 'session_revoked');
  const userId = await userIdForSub(c.sub);
  const user = userId ? await getUser(userId) : null;
  if (!user) return new HttpError(401, 'Finish signing in on this device to link your account.', ACCOUNT_NOT_LINKED);
  return { user, expiresAt: c.exp * 1000, sid: `core:${c.sid ?? c.sub}`, kind: 'core', claims: claimsOf(c), coreSub: c.sub };
}

/** A socket's bearer token: ours first, then the core's. Core keys must be cached (no JWKS wait). */
export async function authenticateTokenSync(token: string | null): Promise<AuthInfo | null> {
  if (!token) return null;
  const app = await verifyAccessToken(token);
  if (app) return { ...app, kind: 'app' };
  const s = oidcSettings();
  if (!oidcHonoured() || !s || !looksLikeCoreJwt(token)) return null;
  const r = await fromCoreResult(verifyCoreJwtSync(token, { audience: s.audience, typ: 'access' }));
  return r instanceof HttpError ? null : r;
}

/**
 * CSRF for a state-changing request on web session `sessionId` (combined-app plan N7): our exact origin first (a
 * sibling subdomain such as files.notiveloapp.com is another origin and is refused), then the session-bound
 * double-submit token (server/identity/csrf.ts). Null when the request may go on. Bearer-token clients (native apps,
 * the MCP connector) never come here.
 */
export function csrfRefusal(req: IncomingMessage, sessionId: string): HttpError | null {
  if (!originAllowed(req, ownOrigin(req))) return new HttpError(403, 'Cross-site request refused', 'csrf');
  if (csrfValid(req, sessionId)) return null;
  // A session without a token for it (signed in before N7) gets one with the refusal; the web app retries once.
  const fresh = csrfCookieIfNeeded(req, sessionId);
  return new HttpError(403, 'Reload the page and try again.', CSRF_TOKEN_CODE, fresh ? { headers: { 'Set-Cookie': fresh } } : undefined);
}

/** Whether a request passes both CSRF checks for web session `sessionId` (no refusal, no new token). */
export const csrfPasses = (req: IncomingMessage, sessionId: string): boolean => originAllowed(req, ownOrigin(req)) && csrfValid(req, sessionId);

/** REST: Authorization header, else (OIDC on) the web session cookie. HttpError explains a refusal. */
export async function authenticateRequest(req: IncomingMessage & { method?: string }): Promise<AuthInfo | HttpError> {
  const token = bearer(req.headers.authorization);
  if (token) {
    const app = await verifyAccessToken(token);
    if (app) return { ...app, kind: 'app' };
    const s = oidcSettings();
    if (oidcHonoured() && s && looksLikeCoreJwt(token)) {
      const r = await fromCoreResult(await verifyCoreJwt(token, { audience: s.audience, typ: 'access' }));
      if (r) return r;
    }
    return new HttpError(401, NOT_SIGNED_IN);
  }
  if (!oidcHonoured()) return new HttpError(401, NOT_SIGNED_IN);
  const sess = await sessionFromCookieHeader(req.headers.cookie);
  if (!sess) return new HttpError(401, NOT_SIGNED_IN);
  const safe = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (!safe) {
    const refused = csrfRefusal(req, sess.id);
    if (refused) return refused;
  }
  const fresh = await ensureFresh(sess);
  if (!fresh) return new HttpError(401, 'Your session has ended. Sign in again.', 'session_revoked');
  const user = await getUser(fresh.user_id);
  if (!user) return new HttpError(401, NOT_SIGNED_IN);
  await touchSession(fresh);
  return { user, expiresAt: Date.parse(fresh.expires_at), sid: `bff:${fresh.id}`, kind: 'bff', claims: sessionClaims(fresh), coreSub: fresh.core_sub, bffSessionId: fresh.id };
}

/** WebSocket upgrade: subprotocol token (ours or the core's), else the web session cookie from our own origin. */
export async function authenticateUpgrade(req: IncomingMessage): Promise<AuthInfo | null> {
  const token = tokenFromUpgrade(req);
  if (token) return authenticateTokenSync(token);
  if (!oidcHonoured()) return null;
  if (!originAllowed(req, ownOrigin(req))) return null;
  const sess = await sessionFromCookieHeader(req.headers.cookie);
  if (!sess) return null;
  const user = await getUser(sess.user_id);
  if (!user) return null;
  // Kick a refresh if due; the socket keeper closes the socket if the core refuses it.
  void ensureFresh(sess).catch(() => undefined);
  return { user, expiresAt: Date.parse(sess.expires_at), sid: `bff:${sess.id}`, kind: 'bff', claims: sessionClaims(sess), coreSub: sess.core_sub, bffSessionId: sess.id };
}

/**
 * A socket's `{"type":"auth","token":…}` message: the fresh token must be valid and for the same user.
 * Returns the new expiry, or null (the caller closes the socket with 4401).
 */
export async function reauthenticate(current: { userId: string }, token: unknown): Promise<AuthInfo | null> {
  if (typeof token !== 'string' || token.length > 8192) return null;
  const a = await authenticateTokenSync(token);
  return a && a.user.id === current.userId ? a : null;
}
