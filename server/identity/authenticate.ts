// Every way to be signed in, in one place (docs/design/core-auth-migration.md §5.6):
//
//   app    our own HS256 access JWT (password sign-in, today's clients). Accepted in every AUTH_MODE.
//   core   a core access token (ES256, aud = OIDC_AUDIENCE, sub a UUID): native apps once OIDC is on.
//   bff    the web's HttpOnly session cookie (server/identity/sessions.ts), OIDC only.
//
// REST (requireAuth) uses the async variant, which may wait for the core's JWKS or refresh a web session's
// tokens. WebSocket upgrades use the sync variant: keys come from the cache (a miss starts a refresh, the
// client's retry then succeeds) and a web session is accepted as long as it is live (the socket keeper in
// sessions.ts re-checks it with the core).
import type { IncomingMessage } from 'node:http';
import { getUser, tokenFromUpgrade, verifyAccessToken } from '../auth.ts';
import { HttpError } from '../http.ts';
import { PUBLIC_URL } from '../config.ts';
import type { User } from '../../shared/types.ts';
import { oidcHonoured, oidcSettings } from './config.ts';
import { looksLikeCoreJwt, verifyCoreJwt, verifyCoreJwtSync, type CoreClaims, type VerifyResult } from './core.ts';
import { claimsOf, coreTokenRevoked, ensureFresh, originAllowed, sessionClaims, sessionFromCookieHeader, touchSession, type SessionClaims } from './sessions.ts';
import { ACCOUNT_NOT_LINKED, userIdForSub } from './users.ts';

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

function fromCoreResult(v: VerifyResult): AuthInfo | HttpError | null {
  if (!v.ok) return null;
  const c = v.claims as CoreClaims;
  if (coreTokenRevoked(c)) return new HttpError(401, 'Your sign-in has ended. Sign in again.', 'session_revoked');
  const userId = userIdForSub(c.sub);
  const user = userId ? getUser(userId) : null;
  if (!user) return new HttpError(401, 'Finish signing in on this device to link your account.', ACCOUNT_NOT_LINKED);
  return { user, expiresAt: c.exp * 1000, sid: `core:${c.sid ?? c.sub}`, kind: 'core', claims: claimsOf(c), coreSub: c.sub };
}

/** A bearer token (REST or socket): ours first, then the core's. Sync: core keys must be cached. */
export function authenticateTokenSync(token: string | null): AuthInfo | null {
  if (!token) return null;
  const app = verifyAccessToken(token);
  if (app) return { ...app, kind: 'app' };
  const s = oidcSettings();
  if (!oidcHonoured() || !s || !looksLikeCoreJwt(token)) return null;
  const r = fromCoreResult(verifyCoreJwtSync(token, { audience: s.audience, typ: 'access' }));
  return r instanceof HttpError ? null : r;
}

/** REST: Authorization header, else (OIDC on) the web session cookie. HttpError explains a refusal. */
export async function authenticateRequest(req: IncomingMessage & { method?: string }): Promise<AuthInfo | HttpError> {
  const token = bearer(req.headers.authorization);
  if (token) {
    const app = verifyAccessToken(token);
    if (app) return { ...app, kind: 'app' };
    const s = oidcSettings();
    if (oidcHonoured() && s && looksLikeCoreJwt(token)) {
      const r = fromCoreResult(await verifyCoreJwt(token, { audience: s.audience, typ: 'access' }));
      if (r) return r;
    }
    return new HttpError(401, NOT_SIGNED_IN);
  }
  if (!oidcHonoured()) return new HttpError(401, NOT_SIGNED_IN);
  const sess = sessionFromCookieHeader(req.headers.cookie);
  if (!sess) return new HttpError(401, NOT_SIGNED_IN);
  const safe = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (!safe && !originAllowed(req, ownOrigin(req))) return new HttpError(403, 'Cross-site request refused', 'csrf');
  const fresh = await ensureFresh(sess);
  if (!fresh) return new HttpError(401, 'Your session has ended. Sign in again.', 'session_revoked');
  const user = getUser(fresh.user_id);
  if (!user) return new HttpError(401, NOT_SIGNED_IN);
  touchSession(fresh);
  return { user, expiresAt: Date.parse(fresh.expires_at), sid: `bff:${fresh.id}`, kind: 'bff', claims: sessionClaims(fresh), coreSub: fresh.core_sub, bffSessionId: fresh.id };
}

/** WebSocket upgrade: subprotocol token (ours or the core's), else the web session cookie from our own origin. */
export function authenticateUpgrade(req: IncomingMessage): AuthInfo | null {
  const token = tokenFromUpgrade(req);
  if (token) return authenticateTokenSync(token);
  if (!oidcHonoured()) return null;
  const sess = sessionFromCookieHeader(req.headers.cookie);
  if (!sess || !originAllowed(req, ownOrigin(req))) return null;
  const user = getUser(sess.user_id);
  if (!user) return null;
  // Kick a refresh if due; the socket keeper closes the socket if the core refuses it.
  void ensureFresh(sess);
  return { user, expiresAt: Date.parse(sess.expires_at), sid: `bff:${sess.id}`, kind: 'bff', claims: sessionClaims(sess), coreSub: sess.core_sub, bffSessionId: sess.id };
}

/**
 * A socket's `{"type":"auth","token":…}` message: the fresh token must be valid and for the same user.
 * Returns the new expiry, or null (the caller closes the socket with 4401).
 */
export function reauthenticate(current: { userId: string }, token: unknown): AuthInfo | null {
  if (typeof token !== 'string' || token.length > 8192) return null;
  const a = authenticateTokenSync(token);
  return a && a.user.id === current.userId ? a : null;
}
