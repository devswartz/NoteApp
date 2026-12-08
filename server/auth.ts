// Authentication: short-lived JWT access tokens plus rotating refresh tokens.
//
// - Access token: JWT {sub, typ:'access'}, ACCESS_TTL_S lifetime, sent as
//   `Authorization: Bearer …` (REST) or in the WebSocket subprotocol list (see
//   tokenFromUpgrade). Never stored server-side.
// - Refresh token: random opaque string, REFRESH_TTL_DAYS lifetime, stored as a
//   hash. Each use returns a new pair and retires the old token (rotation).
//   Presenting a retired token again within REUSE_GRACE_S (a lost response, a
//   retry, two windows racing) returns the *same* replacement token, so no
//   second chain is ever created. After that, reuse revokes the whole sign-in
//   (family), since the token may have been stolen.
// No cookies are used anywhere, so native shells and other origins work the same.
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, newId, now } from './db.ts';
import { DATA_DIR, IS_PROD } from './config.ts';
import type { AuthSession, User } from '../shared/types.ts';
import { EMAIL_UNVERIFIED } from '../shared/config.ts';
import { fileKeyExpiry, type FileKey } from '../shared/fileLinks.ts';
import { runAsViewer } from './viewer.ts';
import { HttpError } from './access.ts';
import { authenticateRequest, type AuthInfo } from './identity/authenticate.ts';

// ACCESS_TOKEN_TTL_S is a testing knob (e.g. short tokens to exercise refresh); not part of the deploy contract.
// Invalid, zero or negative values mean the default; production clamps it to 1–60 minutes.
export function accessTtlFromEnv(raw = process.env.ACCESS_TOKEN_TTL_S, prod = process.env.NODE_ENV === 'production'): number {
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n <= 0) return 15 * 60;
  return prod ? Math.min(3600, Math.max(60, Math.floor(n))) : Math.floor(n) || 1;
}
export const ACCESS_TTL_S = accessTtlFromEnv();
export const REFRESH_TTL_DAYS = 30;
const REUSE_GRACE_S = 60;
/** WebSocket subprotocol carrying the access token: `bearer.<jwt>`. */
export const WS_TOKEN_PREFIX = 'bearer.';
/** Subprotocol the server selects; clients offer it alongside the token. */
export const WS_PROTOCOL = 'noteapp.v1';

const MIN_SECRET_BYTES = 32;

function loadSecret(): string {
  const env = process.env.JWT_SECRET;
  if (IS_PROD && (!env || Buffer.byteLength(env) < MIN_SECRET_BYTES)) {
    console.error(`JWT_SECRET must be set to at least ${MIN_SECRET_BYTES} bytes in production`);
    process.exit(1);
  }
  if (env) return env;
  // Dev: persist a generated secret next to the database so sessions survive restarts.
  const file = path.join(DATA_DIR, '.jwt-secret');
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    const s = crypto.randomBytes(48).toString('hex');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  }
}
const SECRET = loadSecret();

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/** A key derived from the server secret for one purpose (e.g. sealing core refresh tokens at rest). */
const derivedKey = (label: string) => crypto.createHmac('sha256', SECRET).update(`noteapp-key:${label}`).digest();

/** AES-256-GCM with a key derived from the server secret: for secrets the server must read back (server/identity/). */
export function sealSecret(label: string, plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', derivedKey(label), iv);
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

/** Opens what sealSecret sealed with the same label; null if it was tampered with or the secret changed. */
export function openSecret(label: string, sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  try {
    const b = Buffer.from(sealed, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', derivedKey(label), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** `sid` is the sign-in (refresh-token family) the token belongs to: locked-page unlock grants are per sign-in (server/locks.ts). */
export function signAccessToken(userId: string, sid?: string): string {
  return jwt.sign(sid ? { sub: userId, typ: 'access', sid } : { sub: userId, typ: 'access' }, SECRET, { expiresIn: ACCESS_TTL_S });
}

function insertRefreshToken(userId: string, familyId: string, userAgent: string | null): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const ts = new Date();
  db.prepare(
    `INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(newId(), userId, familyId, hash(token), ts.toISOString(), new Date(ts.getTime() + REFRESH_TTL_DAYS * 864e5).toISOString(), userAgent?.slice(0, 200) ?? null);
  return token;
}

function session(userId: string, refreshToken: string, familyId: string): Omit<AuthSession, 'user'> {
  return { accessToken: signAccessToken(userId, familyId), refreshToken, expiresIn: ACCESS_TTL_S, fileKey: fileKeyFor(userId) };
}

/**
 * The key a user signs upload links with until `e` (shared/fileLinks.ts). Derived from the server
 * secret, the user and the expiry, so nothing is stored and the server can recompute it from a link.
 */
export function fileKeySecret(userId: string, e: number, lockTag?: string): string {
  return crypto.createHmac('sha256', SECRET).update(lockTag ? `files:${userId}:${lockTag}:${e}` : `files:${userId}:${e}`).digest('hex');
}

/** A FileKey for the current bucket (handed out with every session and by GET /api/files/key). */
export function fileKeyFor(userId: string, nowS = Math.floor(Date.now() / 1000), lockTag?: string): FileKey {
  const e = fileKeyExpiry(nowS);
  // `lockTag` names an unlocked sign-in (server/locks.ts lockFileTag): links signed with it also open files on that
  // user's locked pages, for as long as that sign-in stays unlocked.
  return lockTag ? { u: userId, e, k: fileKeySecret(userId, e, lockTag), l: lockTag } : { u: userId, e, k: fileKeySecret(userId, e) };
}

/** Start a new sign-in (new token family). */
export function issueSession(userId: string, userAgent: string | null = null): Omit<AuthSession, 'user'> {
  const familyId = newId();
  return session(userId, insertRefreshToken(userId, familyId, userAgent), familyId);
}

interface RefreshRow {
  id: string;
  user_id: string;
  family_id: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  replacement_enc: string | null;
}

// The replacement token is encrypted with a key only the holder of the old token can derive.
const replayKey = (oldToken: string) => crypto.createHash('sha256').update(`noteapp-refresh-replay:${oldToken}`).digest();

function sealReplacement(oldToken: string, replacement: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', replayKey(oldToken), iv);
  const ct = Buffer.concat([c.update(replacement, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

function openReplacement(oldToken: string, sealed: string): string | null {
  try {
    const b = Buffer.from(sealed, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', replayKey(oldToken), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Exchange a refresh token for a new pair. Returns null if it is invalid, expired, revoked or replayed. */
export function rotateRefreshToken(token: unknown, userAgent: string | null = null): (Omit<AuthSession, 'user'> & { userId: string }) | null {
  if (typeof token !== 'string' || !token) return null;
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(hash(token)) as RefreshRow | undefined;
    if (!row || row.revoked_at || row.expires_at < now()) return null;
    if (!getUser(row.user_id)) return null;
    if (row.used_at) {
      // Already rotated. Inside the grace window, hand back the current head of
      // the chain (no new chain); otherwise assume theft and end the sign-in.
      const inGrace = Date.now() - Date.parse(row.used_at) <= REUSE_GRACE_S * 1000;
      const head = inGrace ? chainHead(token, row) : null;
      if (!head) {
        revokeFamily(row.family_id);
        return null;
      }
      return { userId: row.user_id, ...session(row.user_id, head, row.family_id) };
    }
    const next = insertRefreshToken(row.user_id, row.family_id, userAgent);
    db.prepare('UPDATE refresh_tokens SET used_at = ?, replacement_enc = ? WHERE id = ?').run(now(), sealReplacement(token, next), row.id);
    return { userId: row.user_id, ...session(row.user_id, next, row.family_id) };
  })();
}

/**
 * Follow a rotated token's replacements to the newest one that hasn't been
 * used yet. Each replacement is sealed with the token before it, so only the
 * holder of the replayed token can walk the chain. Null if any link is
 * missing, revoked or expired.
 */
function chainHead(token: string, row: RefreshRow): string | null {
  let current = token;
  let r: RefreshRow | undefined = row;
  for (let i = 0; i < 20 && r; i++) {
    if (r.revoked_at || r.expires_at < now()) return null;
    if (!r.used_at) return current;
    const next = r.replacement_enc ? openReplacement(current, r.replacement_enc) : null;
    if (!next) return null;
    current = next;
    r = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(hash(current)) as RefreshRow | undefined;
  }
  return null;
}

export function revokeFamily(familyId: string) {
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL').run(now(), familyId);
  db.prepare('DELETE FROM lock_unlocks WHERE family_id = ?').run(familyId); // signing out locks that sign-in's locked pages
  db.prepare('DELETE FROM lock_devices WHERE family_id = ?').run(familyId); // ...and forgets its Face ID / Touch ID secret
}

/** Revoke every sign-in of a user (after a password change or reset), including connected AI apps (server/oauth/). */
export function revokeAllForUser(userId: string) {
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now(), userId);
  db.prepare('DELETE FROM lock_unlocks WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM lock_devices WHERE user_id = ?').run(userId);
  const ts = now();
  db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND grant_id IN (SELECT id FROM oauth_grants WHERE user_id = ?)').run(ts, userId);
  db.prepare('UPDATE oauth_grants SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(ts, userId);
}

// ── Password reset tokens ──
// Stateless: a JWT bound to a fingerprint of the user's current password hash.
// Resetting (or changing) the password changes the hash, so a token works once
// and every older token dies with it. No table needed.
export const RESET_TTL_S = 60 * 60;
const passwordFingerprint = (passwordHash: string) => crypto.createHash('sha256').update(passwordHash).digest('base64url').slice(0, 16);

export function signResetToken(userId: string, passwordHash: string): string {
  return jwt.sign({ sub: userId, typ: 'reset', pwf: passwordFingerprint(passwordHash) }, SECRET, { expiresIn: RESET_TTL_S });
}

/** The user id if the reset token is valid for the user's current password, else null. */
export function verifyResetToken(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  try {
    const p = jwt.verify(token, SECRET) as { sub: string; typ?: string; pwf?: string };
    if (p.typ !== 'reset') return null;
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(p.sub) as { password_hash: string } | undefined;
    return row && passwordFingerprint(row.password_hash) === p.pwf ? p.sub : null;
  } catch {
    return null;
  }
}

/** Sign out: revoke the sign-in this refresh token belongs to. */
export function revokeRefreshToken(token: unknown) {
  if (typeof token !== 'string' || !token) return;
  const row = db.prepare('SELECT family_id FROM refresh_tokens WHERE token_hash = ?').get(hash(token)) as { family_id: string } | undefined;
  if (row) revokeFamily(row.family_id);
}

/** Housekeeping: drop expired and long-revoked tokens. */
export function pruneRefreshTokens() {
  const cutoff = new Date(Date.now() - 7 * 864e5).toISOString();
  db.prepare('DELETE FROM refresh_tokens WHERE expires_at < ? OR revoked_at < ?').run(now(), cutoff);
}

/** Verify an access token. `expiresAt` (ms) lets long-lived sockets close when it lapses. */
export function verifyAccessToken(token: string | undefined | null): { user: User; expiresAt: number; sid: string | null } | null {
  if (!token) return null;
  try {
    const p = jwt.verify(token, SECRET) as { sub: string; typ?: string; exp: number; sid?: unknown };
    if (p.typ !== 'access') return null;
    const user = getUser(p.sub);
    return user ? { user, expiresAt: p.exp * 1000, sid: typeof p.sid === 'string' ? p.sid : null } : null;
  } catch {
    return null;
  }
}

export function verifyToken(token: string | undefined | null): User | null {
  return verifyAccessToken(token)?.user ?? null;
}

export function getUser(id: string): User | null {
  const r = db.prepare('SELECT id, email, name, color, email_verified_at IS NOT NULL AS verified FROM users WHERE id = ?').get(id) as
    | (Omit<User, 'emailVerified'> & { verified: number })
    | undefined;
  if (!r) return null;
  const { verified, ...user } = r;
  return { ...user, emailVerified: !!verified };
}

/**
 * Access token for a WebSocket upgrade. Browsers can't set headers on
 * WebSockets, so clients send `Sec-WebSocket-Protocol: noteapp.v1, bearer.<jwt>`
 * (keeps the token out of URLs and proxy logs). `?token=` is accepted in
 * development only, for scripts.
 */
export function tokenFromUpgrade(req: IncomingMessage): string | null {
  const protocols = String(req.headers['sec-websocket-protocol'] ?? '')
    .split(',')
    .map((s) => s.trim());
  const p = protocols.find((s) => s.startsWith(WS_TOKEN_PREFIX));
  if (p) return p.slice(WS_TOKEN_PREFIX.length);
  return IS_PROD ? null : new URL(req.url ?? '', 'http://x').searchParams.get('token');
}

/** For `new WebSocketServer({ handleProtocols })`: never echo the token back. */
export function handleProtocols(protocols: Set<string>): string | false {
  return protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false;
}

declare module 'express-serve-static-core' {
  interface Request {
    user: User;
    /** The sign-in (refresh-token family) of the access token, for locked-page unlocks. null for older tokens. */
    sid: string | null;
    /** How the request is signed in (app token, core token or web session) and the core claims. */
    identity: AuthInfo;
  }
}

/**
 * What an unverified user may call after signing in: their own profile, and asking for a new
 * confirmation email. Anything else, including every route added in the future, is refused.
 * Sign-in, refresh, sign-out and confirming a token are public routes and never reach this.
 * Compared exactly (case-sensitive), so odd spellings fall through to the refusal.
 */
const UNVERIFIED_ALLOWED = new Set(['GET /me', 'POST /auth/resend-verification']);

/** Mount right after requireAuth: users who haven't confirmed their email get 403 { code: 'email_unverified' } everywhere else. */
export function requireVerifiedEmail(req: Request, res: Response, next: NextFunction) {
  if (req.user.emailVerified) return next();
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  if (UNVERIFIED_ALLOWED.has(`${req.method} ${path}`)) return next();
  res.status(403).json({ error: 'Confirm your email address to continue. Check your inbox for the link.', code: EMAIL_UNVERIFIED });
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  // Our own access token (every AUTH_MODE), or with OIDC on a core access token or the web session cookie
  // (server/identity/authenticate.ts).
  let auth: AuthInfo | HttpError;
  try {
    auth = await authenticateRequest(req);
  } catch (err) {
    return next(err);
  }
  if (auth instanceof HttpError) return res.status(auth.status).json(auth.code ? { error: auth.message, code: auth.code } : { error: auth.message });
  req.user = auth.user;
  req.sid = auth.sid;
  req.identity = auth;
  // Everything this request does runs as this user and sign-in: locked pages open only if this sign-in unlocked them.
  runAsViewer({ userId: auth.user.id, sid: auth.sid }, next);
}
