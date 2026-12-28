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
import { newId, now } from './db.ts';
import { inTx } from './platform/db/index.ts';
import { withAccountScope, withSystemScope, type Db } from './data/db.ts';
import * as users from './data/users/repo.ts';
import * as sessions from './data/sessions/repo.ts';
import * as lockRepo from './data/locks/repo.ts';
import * as oauthRepo from './data/oauth/repo.ts';
import { DATA_DIR, IS_PROD } from './config.ts';
import type { AuthSession, User } from '../shared/types.ts';
import { EMAIL_UNVERIFIED } from '../shared/config.ts';
import { fileKeyExpiry, type FileKey } from '../shared/fileLinks.ts';
import { runAsViewer } from './viewer.ts';
import { HttpError } from './access.ts';
import { authenticateRequest, type AuthInfo } from './identity/authenticate.ts';
import { csrfCookieIfNeeded } from './identity/csrf.ts';
import { recordActivity } from './metrics/activity.ts';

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

/**
 * HMAC-SHA256 of `data` under a key derived from the server secret for one purpose (hex). For values the server must
 * be able to recompute but nobody without the secret can forge, e.g. the invite email proof and confirmation codes
 * (server/verification.ts). Changing JWT_SECRET invalidates every such value.
 */
export function secretTag(label: string, data: string): string {
  return crypto.createHmac('sha256', derivedKey(`tag:${label}`)).update(data).digest('hex');
}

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

async function insertRefreshToken(exec: Db, userId: string, familyId: string, userAgent: string | null): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const ts = new Date();
  await sessions.insertRefreshToken(exec, {
    id: newId(),
    userId,
    familyId,
    tokenHash: hash(token),
    createdAt: ts.toISOString(),
    expiresAt: new Date(ts.getTime() + REFRESH_TTL_DAYS * 864e5).toISOString(),
    userAgent: userAgent?.slice(0, 200) ?? null,
  });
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
export async function issueSession(userId: string, userAgent: string | null = null): Promise<Omit<AuthSession, 'user'>> {
  const familyId = newId();
  const token = await withAccountScope(userId, (db) => insertRefreshToken(db, userId, familyId, userAgent));
  return session(userId, token, familyId);
}

type RefreshRow = sessions.RefreshRow;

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
export async function rotateRefreshToken(token: unknown, userAgent: string | null = null): Promise<(Omit<AuthSession, 'user'> & { userId: string }) | null> {
  if (typeof token !== 'string' || !token) return null;
  // One transaction, as before: two refreshes of the same token can't both rotate it.
  // System scope: the account is known only once the token is found.
  return withSystemScope('session refresh', (db) => inTx(db, async (tx) => {
    const row = await sessions.findRefreshByHash(tx, hash(token));
    if (!row || row.revoked_at || row.expires_at < now()) return null;
    if (!(await getUser(row.user_id, tx))) return null;
    if (row.used_at) {
      // Already rotated. Inside the grace window, hand back the current head of
      // the chain (no new chain); otherwise assume theft and end the sign-in.
      const inGrace = Date.now() - Date.parse(row.used_at) <= REUSE_GRACE_S * 1000;
      const head = inGrace ? await chainHead(tx, token, row) : null;
      if (!head) {
        await revokeFamily(tx, row.family_id);
        return null;
      }
      return { userId: row.user_id, ...session(row.user_id, head, row.family_id) };
    }
    const next = await insertRefreshToken(tx, row.user_id, row.family_id, userAgent);
    await sessions.markRotated(tx, row.id, now(), sealReplacement(token, next));
    return { userId: row.user_id, ...session(row.user_id, next, row.family_id) };
  }));
}

/**
 * Fork a sign-in (POST /auth/fork, docs/rewrite/final-release-plan.md §5.4): given a valid refresh token, start a
 * NEW, independent family for another app on the same device (the native app importing the old Tauri/Capacitor
 * app's token). The presented token and its family are left exactly as they are, so the old app keeps refreshing.
 * A token rotated in the last REUSE_GRACE_S (the old app refreshed a moment ago) still forks; an older rotated
 * token is refused but, unlike a refresh replay, does not revoke the old family. Null if the token is unknown,
 * expired, revoked or rotated too long ago; { wait } if `admit` refused. `fromClient` is the stored client tag of the presented token.
 */
export async function forkRefreshToken(
  token: unknown,
  userAgent: string | null = null,
  /** Per-user rate limit, asked once the user is known and before anything is written: 0 = go, else seconds to wait. */
  admit: (userId: string) => number = () => 0,
): Promise<(Omit<AuthSession, 'user'> & { userId: string; fromClient: string | null }) | { wait: number } | null> {
  if (typeof token !== 'string' || !token || token.length > 200) return null;
  return withSystemScope('session fork', (db) => inTx(db, async (tx) => {
    const row = await sessions.findRefreshByHash(tx, hash(token));
    if (!row || row.revoked_at || row.expires_at < now()) return null;
    if (row.used_at) {
      const inGrace = Date.now() - Date.parse(row.used_at) <= REUSE_GRACE_S * 1000;
      if (!inGrace || !(await chainHead(tx, token, row))) return null;
    }
    if (!(await getUser(row.user_id, tx))) return null;
    const wait = admit(row.user_id);
    if (wait) return { wait };
    const familyId = newId();
    const next = await insertRefreshToken(tx, row.user_id, familyId, userAgent);
    const fromClient = (await sessions.clientOf(tx, row.id)) ?? null;
    return { userId: row.user_id, fromClient, ...session(row.user_id, next, familyId) };
  }));
}

/**
 * Follow a rotated token's replacements to the newest one that hasn't been
 * used yet. Each replacement is sealed with the token before it, so only the
 * holder of the replayed token can walk the chain. Null if any link is
 * missing, revoked or expired.
 */
async function chainHead(exec: Db, token: string, row: RefreshRow): Promise<string | null> {
  let current = token;
  let r: RefreshRow | undefined = row;
  for (let i = 0; i < 20 && r; i++) {
    if (r.revoked_at || r.expires_at < now()) return null;
    if (!r.used_at) return current;
    const next = r.replacement_enc ? openReplacement(current, r.replacement_enc) : null;
    if (!next) return null;
    current = next;
    r = await sessions.findRefreshByHash(exec, hash(current));
  }
  return null;
}

export async function revokeFamily(exec: Db, familyId: string) {
  await sessions.revokeFamilyTokens(exec, familyId, now());
  // Signing out locks that sign-in's locked pages and forgets its Face ID / Touch ID secret.
  await lockRepo.forgetFamily(exec, familyId);
}

/** Revoke every sign-in of a user (after a password change or reset), including connected AI apps (server/oauth/). */
export async function revokeAllForUser(exec: Db, userId: string) {
  await sessions.revokeUserTokens(exec, userId, now());
  await lockRepo.forgetUser(exec, userId);
  await oauthRepo.revokeAllGrantsOfUser(exec, userId, now());
}

// ── Password reset tokens ──
// Stateless: a JWT bound to a fingerprint of the user's current password hash and of the address the link was
// mailed to. Resetting (or changing) the password changes the hash, so a token works once and every older token
// dies with it; a change of address (the core's, server/identity/users.ts applyCoreEmail) ends the links mailed to
// the old one. No table needed. A link signed before the address was part of the fingerprint reads as expired.
export const RESET_TTL_S = 60 * 60;
const resetFingerprint = (passwordHash: string, email: string) =>
  crypto.createHash('sha256').update(`${passwordHash}\n${email.trim().toLowerCase()}`).digest('base64url').slice(0, 16);

export function signResetToken(userId: string, passwordHash: string, email: string): string {
  return jwt.sign({ sub: userId, typ: 'reset', pwf: resetFingerprint(passwordHash, email) }, SECRET, { expiresIn: RESET_TTL_S });
}

/** The user id if the reset token is valid for the user's current password and address, else null. */
export async function verifyResetToken(token: unknown, exec?: Db): Promise<string | null> {
  if (typeof token !== 'string') return null;
  let p: { sub: string; typ?: string; pwf?: string };
  try {
    p = jwt.verify(token, SECRET) as typeof p;
  } catch {
    return null;
  }
  if (p.typ !== 'reset') return null;
  if (typeof p.sub !== 'string' || typeof p.pwf !== 'string') return null;
  let row: { password_hash: string; email: string } | undefined;
  try {
    row = exec ? await users.resetBinding(exec, p.sub) : await withSystemScope('password reset', (db) => users.resetBinding(db, p.sub));
  } catch {
    return null; // as before: any failure reads as an invalid link
  }
  return row !== undefined && resetFingerprint(row.password_hash, row.email) === p.pwf ? p.sub : null;
}

/** Sign out: revoke the sign-in this refresh token belongs to. */
export async function revokeRefreshToken(token: unknown) {
  if (typeof token !== 'string' || !token) return;
  await withSystemScope('sign-out', (db) =>
    inTx(db, async (tx) => {
      const row = await sessions.findRefreshByHash(tx, hash(token));
      if (row) await revokeFamily(tx, row.family_id);
    }),
  );
}

/** Housekeeping: drop expired and long-revoked tokens. */
export async function pruneRefreshTokens() {
  const cutoff = new Date(Date.now() - 7 * 864e5).toISOString();
  await withSystemScope('housekeeping', (db) => sessions.pruneRefreshTokens(db, now(), cutoff));
}

/**
 * An access token from before a core sign-in was linked onto this account while its email was unverified: whoever held
 * it never proved the mailbox, so it ends with the link (server/identity/users.ts resolveCoreUser) instead of living
 * on until it expires. linkUser sets both times to the same instant only in that case; an account created by a core
 * sign-in has them equal to created_at and had no earlier tokens. `iat` is in whole seconds, so the link's own second
 * is refused too.
 */
async function endedByLink(db: Db, userId: string, iat: number | undefined): Promise<boolean> {
  const t = await users.accountTimes(db, userId);
  if (!t?.external_linked_at || t.external_linked_at !== t.email_verified_at || t.external_linked_at === t.created_at) return false;
  return (iat ?? 0) <= Math.floor(Date.parse(t.external_linked_at) / 1000);
}

/** Verify an access token. `expiresAt` (ms) lets long-lived sockets close when it lapses. */
export async function verifyAccessToken(token: string | undefined | null): Promise<{ user: User; expiresAt: number; sid: string | null } | null> {
  if (!token) return null;
  let p: { sub: string; typ?: string; iat?: number; exp: number; sid?: unknown };
  try {
    p = jwt.verify(token, SECRET) as typeof p;
  } catch {
    return null;
  }
  if (p.typ !== 'access') return null;
  let user: User | null;
  try {
    user = await withAccountScope(p.sub, async (db) => ((await endedByLink(db, p.sub, p.iat)) ? null : getUser(p.sub, db)));
  } catch {
    return null; // as before: any failure reads as "not signed in"
  }
  return user ? { user, expiresAt: p.exp * 1000, sid: typeof p.sid === 'string' ? p.sid : null } : null;
}

export async function verifyToken(token: string | undefined | null): Promise<User | null> {
  return (await verifyAccessToken(token))?.user ?? null;
}

export async function getUser(id: string, exec?: Db): Promise<User | null> {
  const r = exec ? await users.findUser(exec, id) : await withAccountScope(id, (db) => users.findUser(db, id));
  if (!r) return null;
  return toUser(r);
}

/** The signed-in user as clients see them (shared/types.ts `User`). */
export function toUser(r: users.UserRow): User {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    color: r.color,
    emailVerified: r.email_verified_at !== null,
    locale: r.locale,
    firstDayOfWeek: r.first_day_of_week as User['firstDayOfWeek'],
    timeFormat: r.time_format as User['timeFormat'],
  };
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
const UNVERIFIED_ALLOWED = new Set(['GET /me', 'POST /auth/resend-verification', 'POST /auth/verify-code', 'POST /auth/verify-invite']);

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
  if (auth instanceof HttpError) {
    for (const [k, v] of Object.entries(auth.headers ?? {})) res.append(k, v);
    return res.status(auth.status).json(auth.code ? { error: auth.message, code: auth.code } : { error: auth.message });
  }
  // Web session: make sure the browser holds a CSRF token for it (server/identity/csrf.ts; sessions from before N7).
  if (auth.kind === 'bff' && auth.bffSessionId) {
    const c = csrfCookieIfNeeded(req, auth.bffSessionId);
    if (c) res.append('Set-Cookie', c);
  }
  req.user = auth.user;
  req.sid = auth.sid;
  req.identity = auth;
  recordActivity(auth.user.id); // DAU for /api/admin/metrics: at most one write per user per UTC day (server/metrics/activity.ts)
  // Everything this request does runs as this user and sign-in: locked pages open only if this sign-in unlocked them.
  runAsViewer({ userId: auth.user.id, sid: auth.sid }, next);
}
