// CSRF token for the web session cookie (combined-app plan §1.3 "CSRF", step N7).
//
// The app's subdomains (files., docs., … under notiveloapp.com) are same-site, so SameSite=Lax protects nothing between
// them, and once the session cookie is parent-scoped (N5) any of them could send it. Two checks on every
// cookie-authenticated state-changing request (server/identity/authenticate.ts):
//
//   1. Origin: exactly our own origin (PUBLIC_URL). A sibling subdomain is another origin and is refused.
//   2. Double-submit token: the `__Host-nv_csrf` cookie and the `X-CSRF-Token` header must carry the same value.
//      `__Host-` means host-only, Secure, Path=/: no sibling can set or overwrite it ("cookie tossing"). The value is
//      also bound to the web session it was issued for (`<random>.<HMAC(server secret, session id + random)>`), so a
//      session cookie tossed in from a sibling (the attacker's own session) cannot be used with the victim's token.
//
// The cookie is readable by our own scripts (not HttpOnly: that is how double-submit works; it is no secret on its own)
// and SameSite=Strict. It is issued at sign-in and, for sessions that have none or one for another session, on any
// cookie-authenticated API answer (server/auth.ts requireAuth), including the 403 that refuses a write without it, so
// the web app retries that write once (src/api.ts). Bearer-token clients (native apps, the MCP connector, the task API)
// never see or need it.
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { secretTag } from '../auth.ts';
import { parseCookies, secureCookies } from './sessions.ts';

export const CSRF_HEADER = 'x-csrf-token';
/** The refusal code for a missing or wrong token: the web app retries once with the cookie it was just given. */
export const CSRF_TOKEN_CODE = 'csrf_token';
const MAX_AGE_S = 90 * 86400;

export function csrfCookieName(secure = secureCookies()): string {
  return secure ? '__Host-nv_csrf' : 'nv_csrf';
}

const tagFor = (sessionId: string, nonce: string) => secretTag('csrf', `${sessionId}.${nonce}`).slice(0, 32);

/** A new token bound to the web session `sessionId`. */
export function newCsrfToken(sessionId: string): string {
  const nonce = crypto.randomBytes(18).toString('base64url');
  return `${nonce}.${tagFor(sessionId, nonce)}`;
}

/** Whether `token` was issued for `sessionId`. */
export function csrfTokenFor(token: string | undefined | null, sessionId: string): boolean {
  if (!token || token.length > 128) return false;
  const i = token.indexOf('.');
  if (i < 1) return false;
  const want = Buffer.from(tagFor(sessionId, token.slice(0, i)), 'utf8');
  const got = Buffer.from(token.slice(i + 1));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Set-Cookie value for the token (empty value + Max-Age=0 clears it). */
export function csrfSetCookie(token: string, secure = secureCookies()): string {
  return `${csrfCookieName(secure)}=${token}; Path=/; SameSite=Strict; Max-Age=${token ? MAX_AGE_S : 0}${secure ? '; Secure' : ''}`;
}

/** The token cookie of this request (our own `__Host-` name only; a same-named cookie without the prefix is ignored). */
export function csrfCookieOf(req: Pick<IncomingMessage, 'headers'>, secure = secureCookies()): string | null {
  return parseCookies(req.headers.cookie)[csrfCookieName(secure)] ?? null;
}

/**
 * Double-submit check for a cookie-authenticated write on session `sessionId`: the header equals the `__Host-` cookie
 * (constant time) and the value was issued for this session.
 */
export function csrfValid(req: Pick<IncomingMessage, 'headers'>, sessionId: string, secure = secureCookies()): boolean {
  const cookie = csrfCookieOf(req, secure);
  const raw = req.headers[CSRF_HEADER];
  const header = Array.isArray(raw) ? null : (raw ?? null);
  if (!cookie || !header) return false;
  const a = Buffer.from(cookie);
  const b = Buffer.from(header);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  return csrfTokenFor(cookie, sessionId);
}

/** A Set-Cookie for a fresh token when this request has none for `sessionId` (else null). */
export function csrfCookieIfNeeded(req: Pick<IncomingMessage, 'headers'>, sessionId: string, secure = secureCookies()): string | null {
  return csrfTokenFor(csrfCookieOf(req, secure), sessionId) ? null : csrfSetCookie(newCsrfToken(sessionId), secure);
}
