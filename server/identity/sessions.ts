// Web BFF sessions (HttpOnly cookie ↔ core tokens held server-side) and core-side revocations (back-channel
// logout, webhooks). docs/design/core-auth-migration.md §5.3, §5.6.
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import jwt from 'jsonwebtoken';
import { db, newId, now } from '../db.ts';
import { PUBLIC_URL } from '../config.ts';
import { log } from '../log.ts';
import { openSecret, sealSecret } from '../auth.ts';
import { closeUserEvents } from '../events.ts';
import { closeUserCollab } from '../collab.ts';
import { CoreError, revokeAtCore, tokenRequest, verifyCoreJwt, type CoreClaims, type CoreTokenSet } from './core.ts';
import { oidcSettings } from './config.ts';

/** Absolute limit of a web session; the core's refresh token usually ends it first (60 d sliding / 90 d absolute). */
export const BFF_SESSION_DAYS = 90;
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
}

export function claimsOf(c: Partial<CoreClaims>): SessionClaims {
  return { acr: c.acr, amr: Array.isArray(c.amr) ? c.amr : undefined, ...(typeof c.sid === 'string' ? { sid: c.sid } : {}) };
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
  const claims = (await accessClaims(p.tokens)) ?? claimsOf(p.idClaims);
  db.prepare(
    `INSERT INTO bff_sessions (id, token_hash, user_id, core_sub, core_sid, refresh_enc, id_token_enc, access_expires_at, claims, user_agent, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId(),
    sha(cookie),
    p.userId,
    p.sub,
    p.sid,
    p.tokens.refresh_token ? sealSecret(SEAL_REFRESH, p.tokens.refresh_token) : null,
    p.tokens.id_token ? sealSecret(SEAL_ID, p.tokens.id_token) : null,
    new Date(ts.getTime() + (p.tokens.expires_in ?? DEFAULT_ACCESS_S) * 1000).toISOString(),
    JSON.stringify(claims),
    p.userAgent?.slice(0, 200) ?? null,
    ts.toISOString(),
    ts.toISOString(),
    new Date(ts.getTime() + BFF_SESSION_DAYS * 864e5).toISOString(),
  );
  return cookie;
}

/** The live session behind a cookie value (not revoked, not past its absolute end). No refresh. */
export function sessionByCookie(value: string | undefined | null): BffSession | null {
  if (!value || value.length > 200) return null;
  const r = db.prepare('SELECT * FROM bff_sessions WHERE token_hash = ?').get(sha(value)) as BffSession | undefined;
  if (!r || r.revoked_at || r.expires_at <= now()) return null;
  return r;
}

export function sessionFromCookieHeader(header: string | undefined): BffSession | null {
  return sessionByCookie(parseCookies(header)[sessionCookieName()]);
}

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

const refreshing = new Map<string, Promise<BffSession | null>>();

/**
 * Make sure the session's core tokens are current: refresh them at the core when the access token (5 min) has
 * lapsed. A refusal (revoked, user disabled, refresh expired) ends the session. Null = the session is over.
 */
export function ensureFresh(s: BffSession): Promise<BffSession | null> {
  if (s.access_expires_at > now()) return Promise.resolve(s);
  let p = refreshing.get(s.id);
  if (!p) {
    p = doRefresh(s).finally(() => refreshing.delete(s.id));
    refreshing.set(s.id, p);
  }
  return p;
}

async function doRefresh(s: BffSession): Promise<BffSession | null> {
  const rt = openSecret(SEAL_REFRESH, s.refresh_enc);
  if (!rt) {
    endSession(s.id, 'no refresh token');
    return null;
  }
  try {
    const aud = oidcSettings()?.audience;
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: rt, ...(aud ? { resource: aud } : {}) });
    // Persist the rotated refresh token before anything else can fail or wait: the core has no reuse grace, so
    // presenting the old one again would revoke the whole grant (docs/design/core-contract-review.md, R1).
    const ts = new Date();
    db.prepare('UPDATE bff_sessions SET refresh_enc = ?, access_expires_at = ?, last_seen_at = ? WHERE id = ? AND revoked_at IS NULL').run(
      t.refresh_token ? sealSecret(SEAL_REFRESH, t.refresh_token) : s.refresh_enc,
      new Date(ts.getTime() + (t.expires_in ?? DEFAULT_ACCESS_S) * 1000).toISOString(),
      ts.toISOString(),
      s.id,
    );
    const claims = await accessClaims(t);
    if (claims) db.prepare('UPDATE bff_sessions SET claims = ? WHERE id = ?').run(JSON.stringify(claims), s.id);
    const fresh = db.prepare('SELECT * FROM bff_sessions WHERE id = ?').get(s.id) as BffSession | undefined;
    return fresh && !fresh.revoked_at ? fresh : null;
  } catch (err) {
    if (err instanceof CoreError && err.status >= 400 && err.status < 500) {
      endSession(s.id, 'core refused refresh');
      return null;
    }
    // The core is unreachable: don't sign everyone out because of an outage, for a while.
    const stale = Date.now() - Date.parse(s.access_expires_at);
    log.warn('bff refresh failed', { err: err instanceof Error ? err.message : String(err), staleMs: stale });
    return stale < OUTAGE_GRACE_MS ? s : (endSession(s.id, 'core unreachable'), null);
  }
}

/** End one web session (sign-out, refused refresh) and close its user's sockets so they re-check. */
export function endSession(id: string, reason: string) {
  const r = db.prepare('UPDATE bff_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), id);
  db.prepare('DELETE FROM lock_unlocks WHERE family_id = ?').run(`bff:${id}`);
  if (r.changes) {
    const row = db.prepare('SELECT user_id FROM bff_sessions WHERE id = ?').get(id) as { user_id: string } | undefined;
    log.info('bff session ended', { reason });
    if (row) closeUserSockets(row.user_id, 'Signed out');
  }
}

/** Sign out of the web: end the session and tell the core (best effort). Returns the id token for RP-initiated logout. */
export async function signOutSession(s: BffSession): Promise<string | null> {
  const rt = openSecret(SEAL_REFRESH, s.refresh_enc);
  const idToken = openSecret(SEAL_ID, s.id_token_enc);
  endSession(s.id, 'sign-out');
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

export function touchSession(s: BffSession) {
  if (Date.now() - Date.parse(s.last_seen_at) > 60_000) db.prepare('UPDATE bff_sessions SET last_seen_at = ? WHERE id = ?').run(now(), s.id);
}

// ── Revocations (back-channel logout, webhooks, kills) ──

/** Close every socket of a user (4401: the client re-authenticates and reconnects if it still can). */
export function closeUserSockets(userId: string, reason: string) {
  closeUserEvents(userId, reason);
  closeUserCollab(userId, reason);
}

/**
 * The core ended a sign-in (`sid`) or every sign-in of `sub`: refuse core access tokens issued until now, end the
 * matching web sessions, and close the user's sockets.
 */
export function revokeCore(sub: string, sid: string | null, reason: string): { userId: string | null; sessions: number } {
  const ts = now();
  db.prepare('INSERT INTO core_revocations (sub, sid, revoked_at) VALUES (?, ?, ?)').run(sub, sid, ts);
  const rows = (
    sid
      ? db.prepare('SELECT id FROM bff_sessions WHERE core_sub = ? AND (core_sid = ? OR core_sid IS NULL) AND revoked_at IS NULL').all(sub, sid)
      : db.prepare('SELECT id FROM bff_sessions WHERE core_sub = ? AND revoked_at IS NULL').all(sub)
  ) as { id: string }[];
  for (const r of rows) {
    db.prepare('UPDATE bff_sessions SET revoked_at = ? WHERE id = ?').run(ts, r.id);
    db.prepare('DELETE FROM lock_unlocks WHERE family_id = ?').run(`bff:${r.id}`);
  }
  const user = db.prepare('SELECT id FROM users WHERE external_sub = ?').get(sub) as { id: string } | undefined;
  if (user) closeUserSockets(user.id, 'Signed out');
  log.info('core revocation', { reason, sessions: rows.length, hasSid: !!sid });
  return { userId: user?.id ?? null, sessions: rows.length };
}

/**
 * Whether a core access token was revoked after it was issued: an account-wide revocation of its `sub`, or a
 * back-channel logout of its `sid`. MCP tokens carry no `sid` (contract §1 Q4) and so outlive a browser sign-out, as
 * agreed. A web/native token that lacks a `sid` (the core's glue didn't add it) is treated as part of every sign-in
 * of its `sub`, so a sid-scoped logout still reaches it.
 */
export function coreTokenRevoked(c: Pick<CoreClaims, 'sub' | 'sid' | 'iat' | 'client_id'>): boolean {
  const iat = new Date((Number(c.iat) || 0) * 1000).toISOString();
  if (c.sid) return !!db.prepare('SELECT 1 FROM core_revocations WHERE sub = ? AND (sid IS NULL OR sid = ?) AND revoked_at >= ? LIMIT 1').get(c.sub, c.sid, iat);
  const s = oidcSettings();
  const firstParty = !!s && !!c.client_id && (c.client_id === s.clientId || c.client_id === s.nativeClientId);
  return !!db.prepare(`SELECT 1 FROM core_revocations WHERE sub = ? ${firstParty ? '' : 'AND sid IS NULL '}AND revoked_at >= ? LIMIT 1`).get(c.sub, iat);
}

/** Housekeeping: revocations outlive the longest core access token (15 min) by a margin; login states 10 min. */
export function pruneIdentity() {
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  db.prepare('DELETE FROM core_revocations WHERE revoked_at < ?').run(hourAgo);
  db.prepare('DELETE FROM oidc_login_states WHERE expires_at < ?').run(now());
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  db.prepare('DELETE FROM bff_sessions WHERE expires_at < ? OR revoked_at < ?').run(now(), weekAgo);
  // Webhook ids are kept 72 h: longer than the core's ~24 h retry window (contract §6: at least 48 h).
  db.prepare('DELETE FROM core_webhook_events WHERE received_at < ?').run(new Date(Date.now() - 72 * 3600_000).toISOString());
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
    const row = db.prepare('SELECT * FROM bff_sessions WHERE id = ?').get(sessionId) as BffSession | undefined;
    const live = row && !row.revoked_at && row.expires_at > now() ? await ensureFresh(row) : null;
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
