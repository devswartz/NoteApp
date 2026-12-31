// Web BFF sessions (HttpOnly cookie ↔ core tokens held server-side) and core-side revocations (back-channel
// logout, webhooks). docs/design/core-auth-migration.md §5.3, §5.6.
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import jwt from 'jsonwebtoken';
import { newId, now } from '../db.ts';
import { withAccountScope, withSystemScope } from '../data/db.ts';
import * as repo from '../data/identity/repo.ts';
import * as oauthRepo from '../data/oauth/repo.ts';
import { PUBLIC_URL } from '../config.ts';
import { log } from '../log.ts';
import { openSecret, sealSecret } from '../auth.ts';
import { closeUserEvents } from '../events.ts';
import { closeUserCollab } from '../collab.ts';
import { CoreError, revokeAtCore, tokenRequest, verifyCoreJwt, type CoreClaims, type CoreTokenSet } from './core.ts';
import { oidcSettings } from './config.ts';
import { inTx } from '../platform/db/index.ts';
import { HttpError } from '../http.ts';
import { dropGrantsForSub } from '../mcpGateway/tokens.ts';

/** Absolute limit of a web session; the core's refresh token usually ends it first (60 d sliding / 90 d absolute). */
export const BFF_SESSION_DAYS = 90;

/** Live web sessions kept per user (BFF_SESSIONS_MAX_PER_USER, default 20); a new sign-in past it evicts the least recently used. */
export const bffSessionsMaxPerUser = (): number => {
  const n = Number(process.env.BFF_SESSIONS_MAX_PER_USER);
  return Number.isInteger(n) && n >= 1 ? n : 20;
};
/** The core's BFF access tokens live 5 min; assume that if it doesn't say. */
const DEFAULT_ACCESS_S = 300;
/** While the core can't be reached, a session whose tokens can't be refreshed keeps working this long. */
const OUTAGE_GRACE_MS = 60 * 60_000;
const SEAL_REFRESH = 'bff-refresh';
const SEAL_ID = 'bff-id-token';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function secureCookies(): boolean {
  return PUBLIC_URL.startsWith('https://');
}
export function sessionCookieName(): string {
  return process.env.BFF_COOKIE_NAME || (secureCookies() ? '__Host-nv_session' : 'nv_session');
}
export function cookieAttrs(maxAgeS: number): string {
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${secureCookies() ? '; Secure' : ''}`;
}

/** Parse a Cookie header. */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!(k in out)) {
      try {
        out[k] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        /* ignore a bad escape */
      }
    }
  }
  return out;
}

export interface BffSession {
  id: string;
  user_id: string;
  core_sub: string;
  core_sid: string | null;
  refresh_enc: string | null;
  id_token_enc: string | null;
  access_expires_at: string;
  claims: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
}

/**
 * The claims we keep from the latest core token: how the user signed in (for step-up later). Notivelo tokens carry
 * no org, role or ent (core contract v0 §1 Q1): memberships and entitlements come from server/identity/memberships.ts.
 */
export interface SessionClaims {
  acr?: string;
  amr?: string[];
  /** The core sign-in (`sid`); absent from MCP tokens. */
  sid?: string;
  /**
   * When the user last actually authenticated at the core (`auth_time`, seconds). For a web session it comes from the
   * ID token of the sign-in that made the session and is never moved forward by a token refresh (a refresh is not an
   * authentication); account deletion's re-authentication check reads it (server/identity/accountDelete.ts).
   */
  authTime?: number;
}

export function claimsOf(c: Partial<CoreClaims>): SessionClaims {
  return {
    acr: c.acr,
    amr: Array.isArray(c.amr) ? c.amr : undefined,
    ...(typeof c.sid === 'string' ? { sid: c.sid } : {}),
    ...(typeof c.auth_time === 'number' && Number.isFinite(c.auth_time) ? { authTime: c.auth_time } : {}),
  };
}

async function accessClaims(tokens: CoreTokenSet): Promise<SessionClaims | null> {
  const s = oidcSettings();
  if (!s || !tokens.access_token.includes('.')) return null;
  const v = await verifyCoreJwt(tokens.access_token, { audience: s.audience, typ: 'access' });
  return v.ok ? claimsOf(v.claims) : null;
}

/** Start a web session after a successful core login. Returns the cookie value (only its hash is stored). */
export async function createBffSession(p: { userId: string; sub: string; sid: string | null; tokens: CoreTokenSet; idClaims: CoreClaims; userAgent: string | null }): Promise<string> {
  const cookie = crypto.randomBytes(32).toString('base64url');
  const ts = new Date();
  const fromAccess = await accessClaims(p.tokens);
  // auth_time: the ID token's (OIDC Core §2; present when max_age was asked) before the access token's.
  const idAuthTime = claimsOf(p.idClaims).authTime;
  const claims = fromAccess ? { ...fromAccess, ...(idAuthTime !== undefined ? { authTime: idAuthTime } : {}) } : claimsOf(p.idClaims);
  const row = {
    id: newId(),
    token_hash: sha(cookie),
    user_id: p.userId,
    core_sub: p.sub,
    core_sid: p.sid,
    refresh_enc: p.tokens.refresh_token ? sealSecret(SEAL_REFRESH, p.tokens.refresh_token) : null,
    id_token_enc: p.tokens.id_token ? sealSecret(SEAL_ID, p.tokens.id_token) : null,
    access_expires_at: new Date(ts.getTime() + (p.tokens.expires_in ?? DEFAULT_ACCESS_S) * 1000).toISOString(),
    claims: JSON.stringify(claims),
    user_agent: p.userAgent?.slice(0, 200) ?? null,
    created_at: ts.toISOString(),
    last_seen_at: ts.toISOString(),
    expires_at: new Date(ts.getTime() + BFF_SESSION_DAYS * 864e5).toISOString(),
    revoked_at: null,
  };
  const evicted = await withAccountScope(p.userId, async (db) => {
    await repo.insertBffSession(db, row);
    return repo.evictExcessBffSessions(db, p.userId, bffSessionsMaxPerUser(), row.created_at);
  });
  if (evicted > 0) log.info('web sessions evicted over the per-user cap', { count: evicted, user: sha(p.userId).slice(0, 12), max: bffSessionsMaxPerUser() });
  return cookie;
}

/** The live session behind a cookie value (not revoked, not past its absolute end). No refresh. */
export async function sessionByCookie(value: string | undefined | null): Promise<BffSession | null> {
  if (!value || value.length > 200) return null;
  const r = await withSystemScope('sign-in', (db) => repo.bffSessionByHash(db, sha(value)));
  if (!r || r.revoked_at || r.expires_at <= now()) return null;
  return r;
}

export function sessionFromCookieHeader(header: string | undefined): Promise<BffSession | null> {
  return sessionByCookie(parseCookies(header)[sessionCookieName()]);
}

/**
 * A name for one web session that the browser may keep: it says which session a sign-out was meant for
 * (POST /api/auth/oidc/logout `for`), so a sign-out that arrives late can never end a newer one. Stable for the
 * session's whole life (unlike the CSRF token, which can be reissued) and no secret: it opens nothing, and neither the
 * session id nor the cookie can be worked out from it.
 */
export const sessionRef = (sessionId: string): string => sha(`nv-session-ref:${sessionId}`).slice(0, 32);

/** The session behind a cookie value that is over already (revoked or past its end), or null. */
export async function endedSessionByCookie(value: string | undefined | null): Promise<BffSession | null> {
  if (!value || value.length > 200) return null;
  const r = await withSystemScope('sign-out', (db) => repo.bffSessionByHash(db, sha(value)));
  return r && (r.revoked_at || r.expires_at <= now()) ? r : null;
}

/** The ID token of a session, for the core's own sign-out (RP-initiated logout). */
export const idTokenOf = (s: BffSession): string | null => openSecret(SEAL_ID, s.id_token_enc);

/**
 * Cookie-authenticated requests that change something must come from our own origin (CSRF). The cookie is
 * SameSite=Lax as well; this covers same-site subdomains and old browsers.
 */
export function originAllowed(req: IncomingMessage, own: string): boolean {
  const origin = req.headers.origin ?? (req.headers.referer ? safeOrigin(String(req.headers.referer)) : null);
  return !!origin && origin === own;
}
const safeOrigin = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/**
 * Single flight per web session (one session = one core grant): at most one refresh_token call per session at a
 * time, and every concurrent caller (parallel REST calls, several tabs sharing the cookie, the socket keeper) waits
 * for it. The core revokes the whole grant when a refresh token is presented twice (core v1.5 reuse detection),
 * so this is a correctness rule, not an optimisation. In-process is enough because prod runs one container; with
 * several replicas this would need a row lock (SELECT … FOR UPDATE) instead.
 */
const refreshing = new Map<string, Promise<BffSession | null>>();

/**
 * Every refresh of one web session runs through this lock, one after the other: the app-API refresh (ensureFresh) and
 * the core /v1 token refresh (coreUserToken, ADR-080 option A) present the same rotating refresh token, and web clients
 * have no refresh-reuse grace at the core, so two at once would revoke the grant and sign the user out.
 */
const sessionLocks = new Map<string, Promise<unknown>>();
export function withSessionRefreshLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const prev = sessionLocks.get(sessionId) ?? Promise.resolve();
  const p = prev.then(fn, fn);
  const tail = p.then(
    () => undefined,
    () => undefined,
  );
  sessionLocks.set(sessionId, tail);
  void tail.then(() => {
    if (sessionLocks.get(sessionId) === tail) sessionLocks.delete(sessionId);
  });
  return p;
}

/**
 * Make sure the session's core tokens are current: refresh them at the core when the access token (5 min) has
 * lapsed. A refusal (revoked, user disabled, refresh expired) ends the session. Null = the session is over.
 */
export function ensureFresh(s: BffSession): Promise<BffSession | null> {
  if (s.access_expires_at > now()) return Promise.resolve(s);
  let p = refreshing.get(s.id);
  if (!p) {
    p = withSessionRefreshLock(s.id, () => doRefresh(s)).finally(() => refreshing.delete(s.id));
    refreshing.set(s.id, p);
  }
  return p;
}

/**
 * Wait (up to `ms`) for refreshes in flight, so a shutdown doesn't close the database between the core rotating a
 * refresh token and us storing the new one. A hard kill in that window still loses it: the next refresh presents
 * the old token, the core refuses (invalid_grant) and the session ends cleanly, so the user signs in again.
 */
export async function settleRefreshes(ms: number): Promise<void> {
  if (!refreshing.size && !sessionLocks.size) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled([...refreshing.values(), ...sessionLocks.values()]), new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
  clearTimeout(timer);
}

async function doRefresh(stale: BffSession): Promise<BffSession | null> {
  // Re-read the row inside the single flight: the caller may hold a row read before a refresh that has just
  // finished (its map entry already gone), whose refresh token the core has rotated away. Presenting that one
  // would be a reuse and revoke the grant.
  const s = await withAccountScope(stale.user_id, (db) => repo.bffSession(db, stale.id));
  if (!s || s.revoked_at || s.expires_at <= now()) return null;
  if (s.access_expires_at > now()) return s;
  const rt = openSecret(SEAL_REFRESH, s.refresh_enc);
  if (!rt) {
    await endSession(s.id, 'no refresh token');
    return null;
  }
  try {
    const aud = oidcSettings()?.audience;
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: rt, ...(aud ? { resource: aud } : {}) });
    // Persist the rotated refresh token before anything else can fail or wait: the core has no reuse grace, so
    // presenting the old one again would revoke the whole grant (docs/design/core-contract-review.md, R1).
    const ts = new Date();
    await withAccountScope(s.user_id, (db) =>
      repo.setBffRefreshed(
        db,
        s.id,
        t.refresh_token ? sealSecret(SEAL_REFRESH, t.refresh_token) : s.refresh_enc,
        new Date(ts.getTime() + (t.expires_in ?? DEFAULT_ACCESS_S) * 1000).toISOString(),
        ts.toISOString(),
      ),
    );
    const fromAccess = await accessClaims(t);
    // A refresh is not an authentication: the session keeps the auth_time of its sign-in.
    const prevAuthTime = sessionClaims(s).authTime;
    const claims = fromAccess && prevAuthTime !== undefined ? { ...fromAccess, authTime: prevAuthTime } : fromAccess;
    const fresh = await withAccountScope(s.user_id, async (db) => {
      if (claims) await repo.setBffClaims(db, s.id, JSON.stringify(claims));
      return repo.bffSession(db, s.id);
    });
    return fresh && !fresh.revoked_at ? fresh : null;
  } catch (err) {
    if (err instanceof CoreError && err.status >= 400 && err.status < 500) {
      await endSession(s.id, 'core refused refresh');
      return null;
    }
    // The core is unreachable: don't sign everyone out because of an outage, for a while.
    const stale = Date.now() - Date.parse(s.access_expires_at);
    log.warn('bff refresh failed', { err: err instanceof Error ? err.message : String(err), staleMs: stale });
    if (stale < OUTAGE_GRACE_MS) return s;
    await endSession(s.id, 'core unreachable');
    return null;
  }
}

/** End one web session (sign-out, refused refresh) and close its user's sockets so they re-check. */
export async function endSession(id: string, reason: string): Promise<void> {
  const row = await withSystemScope('sign-out', async (db) => ((await repo.revokeBffSession(db, id, now())) ? repo.bffSession(db, id) : undefined));
  if (row) {
    log.info('bff session ended', { reason });
    if (row) closeUserSockets(row.user_id, 'Signed out');
  }
}

/**
 * A re-authorisation in the same browser replaced this session: mark it revoked, nothing else. Its refresh token is not
 * revoked at the core (the new sign-in may share the grant) and the user's sockets stay (the new cookie serves them).
 */
export async function replaceSession(id: string): Promise<void> {
  await withSystemScope('sign-in', (db) => repo.revokeBffSession(db, id, now()));
  coreTokens.delete(id);
}

/** Sign out of the web: end the session and tell the core (best effort). Returns the id token for RP-initiated logout. */
export async function signOutSession(s: BffSession): Promise<string | null> {
  const rt = openSecret(SEAL_REFRESH, s.refresh_enc);
  const idToken = openSecret(SEAL_ID, s.id_token_enc);
  await endSession(s.id, 'sign-out');
  if (rt) await revokeAtCore(rt);
  return idToken;
}

export function sessionClaims(s: BffSession): SessionClaims {
  try {
    return s.claims ? (JSON.parse(s.claims) as SessionClaims) : {};
  } catch {
    return {};
  }
}

export async function touchSession(s: BffSession): Promise<void> {
  if (Date.now() - Date.parse(s.last_seen_at) > 60_000) await withAccountScope(s.user_id, (db) => repo.touchBffSession(db, s.id, now()));
}

// ── The user-bound core /v1 token (ADR-080 option A; docs/design/core-org-authority.md "User-bound core token") ──
//
// The sign-in asked for both resources (the app API and <core>/v1) with scope core:orgs.manage; the code exchange took
// the app API. A refresh with resource=<core>/v1 returns the core token. It is cached in memory per web session until
// exp - 30 s and never stored or logged. Every refresh runs under the session's refresh lock (above), and the rotated
// refresh token is stored before anything else.

const coreTokens = new Map<string, { token: string; exp: number }>();
const coreTokenFlights = new Map<string, Promise<string>>();

/** The core refused the refresh with invalid_target / invalid_scope (a session from before core writes): re-authorise. */
export const REAUTH_REQUIRED = 'reauth_required';
const reauth = () => new HttpError(401, 'Sign in again to change members: your session needs a new permission.', REAUTH_REQUIRED);

/** Forget a session's core token (a 401 invalid_token from /v1 gets one fresh token). */
export function dropCoreUserToken(sessionId: string): void {
  coreTokens.delete(sessionId);
}

/** A user-bound /v1 access token for the web session (HttpError 401 reauth_required / session_revoked, 503 when the core is down). */
export function coreUserToken(sessionId: string): Promise<string> {
  const c = coreTokens.get(sessionId);
  if (c && c.exp - 30_000 > Date.now()) return Promise.resolve(c.token);
  let p = coreTokenFlights.get(sessionId);
  if (!p) {
    p = withSessionRefreshLock(sessionId, () => refreshCoreToken(sessionId)).finally(() => coreTokenFlights.delete(sessionId));
    coreTokenFlights.set(sessionId, p);
  }
  return p;
}

async function refreshCoreToken(sessionId: string): Promise<string> {
  const c = coreTokens.get(sessionId);
  if (c && c.exp - 30_000 > Date.now()) return c.token;
  const settings = oidcSettings();
  if (!settings || !settings.coreApiEnabled) throw new HttpError(503, 'Membership changes are unavailable, try again.', 'core_unavailable');
  const s = await withSystemScope('session refresh', (db) => repo.bffSession(db, sessionId));
  if (!s || s.revoked_at || s.expires_at <= now()) throw new HttpError(401, 'Your session has ended. Sign in again.', 'session_revoked');
  const rt = openSecret(SEAL_REFRESH, s.refresh_enc);
  if (!rt) throw reauth();
  let t: CoreTokenSet;
  try {
    t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: rt, resource: settings.coreApi });
  } catch (err) {
    if (err instanceof CoreError && err.status >= 400 && err.status < 500) {
      const code = (err.body as { error?: unknown } | null)?.error;
      if (code === 'invalid_target' || code === 'invalid_scope') throw reauth();
      // invalid_grant: the grant is gone (revoked, expired, reused): the session is over.
      await endSession(s.id, 'core refused refresh');
      throw new HttpError(401, 'Your session has ended. Sign in again.', 'session_revoked');
    }
    log.warn('core user token refresh failed', { err: err instanceof Error ? err.message : String(err) });
    throw new HttpError(503, 'Membership changes are unavailable, try again.', 'core_unavailable', { headers: { 'Retry-After': '30' } });
  }
  // Persist the rotated refresh token first (no reuse grace); the app token's expiry is unchanged.
  await withAccountScope(s.user_id, (db) => repo.setBffRefreshed(db, s.id, t.refresh_token ? sealSecret(SEAL_REFRESH, t.refresh_token) : s.refresh_enc, s.access_expires_at, new Date().toISOString()));
  const scope = typeof t.scope === 'string' ? t.scope.split(/\s+/) : null;
  if (scope && !scope.includes('core:orgs.manage')) throw reauth();
  coreTokens.set(sessionId, { token: t.access_token, exp: Date.now() + (t.expires_in ?? DEFAULT_ACCESS_S) * 1000 });
  return t.access_token;
}

// ── Revocations (back-channel logout, webhooks, kills) ──

/** Close every socket of a user (4401: the client re-authenticates and reconnects if it still can). */
export function closeUserSockets(userId: string, reason: string) {
  closeUserEvents(userId, reason);
  closeUserCollab(userId, reason);
}

/**
 * The core ended a sign-in (`sid`) or every sign-in of `sub`: refuse core access tokens issued until now, end the
 * matching web sessions, and close the user's sockets. Account-wide (`sid` null: account.suspended, account.deleted)
 * it also revokes every connection the user made with Notivelo's own OAuth server (server/oauth/: AI connectors via
 * DCR or CIMD): grants, access and refresh tokens, in the same transaction. Those tokens are opaque and looked up on
 * every /mcp call (server/oauth/verify.ts), so an access token already issued is refused (401) at once and refresh
 * answers invalid_grant. Revoked connections never come back: after a reactivation the connector must reconnect.
 */
export async function revokeCore(sub: string, sid: string | null, reason: string): Promise<{ userId: string | null; sessions: number }> {
  const ts = now();
  const { ids, userId } = await withSystemScope('core revocation', (db) =>
    inTx(db, async (tx) => {
      await repo.insertRevocation(tx, sub, sid, ts);
      const ids = await repo.liveBffSessionIds(tx, sub, sid);
      for (const id of ids) await repo.revokeBffSession(tx, id, ts);
      const userId = await repo.userIdForSub(tx, sub);
      if (sid === null && userId) await oauthRepo.revokeAllGrantsOfUser(tx, userId, ts);
      return { ids, userId };
    }),
  );
  if (userId) closeUserSockets(userId, 'Signed out');
  // Account-wide (account.suspended): the MCP gateway's grant for the Suite apps goes too (docs/design/mcp-gateway.md).
  if (sid === null) await dropGrantsForSub(sub).catch((err) => log.error('mcp gateway grant drop failed', { err }));
  log.info('core revocation', { reason, sessions: ids.length, hasSid: !!sid });
  return { userId, sessions: ids.length };
}

/**
 * Whether a core access token was revoked after it was issued: an account-wide revocation of its `sub`, or a
 * back-channel logout of its `sid`. MCP tokens carry no `sid` (contract §1 Q4) and so outlive a browser sign-out, as
 * agreed. A web/native token that lacks a `sid` (the core's glue didn't add it) is treated as part of every sign-in
 * of its `sub`, so a sid-scoped logout still reaches it.
 */
export function coreTokenRevoked(c: Pick<CoreClaims, 'sub' | 'sid' | 'iat' | 'client_id'>): Promise<boolean> {
  const iat = new Date((Number(c.iat) || 0) * 1000).toISOString();
  const s = oidcSettings();
  const firstParty = !!s && !!c.client_id && (c.client_id === s.clientId || c.client_id === s.nativeClientId);
  return withSystemScope('sign-in', (db) => repo.revokedSince(db, c.sub, iat, c.sid ? { sid: c.sid } : { anySid: firstParty }));
}

/** Housekeeping: revocations outlive the longest core access token (15 min) by a margin; login states 10 min. */
export function pruneIdentity(): Promise<void> {
  return withSystemScope('housekeeping', (db) =>
    repo.pruneIdentity(db, {
      nowIso: now(),
      hourAgo: new Date(Date.now() - 3600_000).toISOString(),
      weekAgo: new Date(Date.now() - 7 * 864e5).toISOString(),
      // Webhook ids are kept 72 h: longer than the core's ~24 h retry window (contract §6: at least 48 h).
      webhookCutoff: new Date(Date.now() - 72 * 3600_000).toISOString(),
    }),
  );
}

/** Decode (not verify) a JWT's payload: only for tokens we just received from the core over TLS. */
export const peek = (t: string) => jwt.decode(t) as Record<string, unknown> | null;

/** How often a socket on a web session re-checks it (and refreshes its core tokens when due). */
export const SOCKET_SESSION_CHECK_MS = 60_000;

/**
 * Keep a web-session socket honest: every minute, make sure its session is live and its core tokens refresh.
 * `onEnd` runs once when it isn't (the caller closes the socket with 4401). Returns a stop function.
 */
export function watchSocketSession(sessionId: string, onEnd: () => void, everyMs = SOCKET_SESSION_CHECK_MS): () => void {
  let done = false;
  const t = setInterval(async () => {
    let live: BffSession | null = null;
    try {
      const row = await withSystemScope('session refresh', (db) => repo.bffSession(db, sessionId));
      live = row && !row.revoked_at && row.expires_at > now() ? await ensureFresh(row) : null;
    } catch (err) {
      log.warn('web session check failed', { err: err instanceof Error ? err.message : String(err) });
      return; // try again next time
    }
    if (!live && !done) {
      done = true;
      clearInterval(t);
      onEnd();
    }
  }, everyMs);
  t.unref();
  return () => {
    done = true;
    clearInterval(t);
  };
}

/** Milliseconds until `at`, clamped for setTimeout (at most ~24 days; web sessions last longer and are watched). */
export const untilMs = (at: number) => Math.min(2 ** 31 - 1, Math.max(0, at - Date.now()));
