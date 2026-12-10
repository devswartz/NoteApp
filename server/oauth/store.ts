// Database side of the OAuth server: authorization requests and codes, grants (connections) and tokens.
// Codes and tokens are random, opaque and stored only as SHA-256 hashes. The SQL is in server/data/oauth/repo.ts;
// every function takes the caller's scoped handle (server/data/db.ts) first.
import crypto from 'node:crypto';
import { newId, now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import * as repo from '../data/oauth/repo.ts';
import { withSystemScope, type Db } from '../data/db.ts';
import {
  ACCESS_PREFIX,
  ACCESS_TOKEN_TTL_S,
  CODE_TTL_S,
  REFRESH_PREFIX,
  REFRESH_REUSE_GRACE_S,
  REFRESH_TOKEN_TTL_DAYS,
  REQUEST_TTL_S,
  hashToken,
  randomToken,
  scopeList,
  scopeString,
  type Scope,
} from './config.ts';
import { OAuthError } from './clients.ts';

export type PendingRequest = repo.OAuthRequestRow;

const later = (s: number) => new Date(Date.now() + s * 1000).toISOString();

export async function createRequest(
  exec: Db,
  r: { clientId: string; redirectUri: string; scopes: Scope[]; state: string | null; codeChallenge: string; resource: string },
): Promise<string> {
  const id = crypto.randomBytes(24).toString('base64url');
  await repo.insertRequest(exec, {
    id,
    clientId: r.clientId,
    redirectUri: r.redirectUri,
    scopes: scopeString(r.scopes),
    state: r.state,
    codeChallenge: r.codeChallenge,
    resource: r.resource,
    createdAt: now(),
    expiresAt: later(REQUEST_TTL_S),
  });
  return id;
}

/** A request still waiting for the user's decision. */
export async function openRequest(exec: Db, id: unknown): Promise<PendingRequest | null> {
  if (typeof id !== 'string' || !id || id.length > 100) return null;
  const r = await repo.requestById(exec, id);
  if (!r || r.code_hash || r.used_at || r.expires_at < now()) return null;
  return r;
}

/** The user allowed the request with `scopes` (a subset of what was asked): create the grant and a one-time code. */
export function approveRequest(exec: Db, req: PendingRequest, userId: string, scopes: Scope[]): Promise<string> {
  const code = randomToken();
  return inTx(exec, async (tx) => {
    // Single decision per request: refuse if it was decided meanwhile (another tab).
    const fresh = await openRequest(tx, req.id);
    if (!fresh) throw new OAuthError('invalid_request', 'This request was already answered or has expired', 409);
    const grantId = newId();
    await repo.insertGrant(tx, { id: grantId, userId, clientId: req.client_id, scopes: scopeString(scopes), resource: req.resource, createdAt: now() });
    await repo.setRequestCode(tx, req.id, userId, hashToken(code), later(CODE_TTL_S), grantId);
    return code;
  });
}

/** The user said no (or the request is abandoned): it can't be answered again. */
export async function denyRequest(exec: Db, id: string) {
  await repo.closeRequest(exec, id, now());
}

export interface TokenSet {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function issue(exec: Db, grantId: string, accessScopes: Scope[], refreshScopes: Scope[]): Promise<TokenSet> {
  const access = randomToken(ACCESS_PREFIX);
  const refresh = randomToken(REFRESH_PREFIX);
  await repo.insertToken(exec, {
    id: newId(),
    grantId,
    kind: 'access',
    tokenHash: hashToken(access),
    scopes: scopeString(accessScopes),
    createdAt: now(),
    expiresAt: later(ACCESS_TOKEN_TTL_S),
  });
  await repo.insertToken(exec, {
    id: newId(),
    grantId,
    kind: 'refresh',
    tokenHash: hashToken(refresh),
    scopes: scopeString(refreshScopes),
    createdAt: now(),
    expiresAt: later(REFRESH_TOKEN_TTL_DAYS * 86_400),
  });
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_S, refresh_token: refresh, scope: scopeString(accessScopes) };
}

/** A replayed code or refresh token: the connection is revoked after the (rolled back) transaction. */
class ReplayError extends OAuthError {
  constructor(
    readonly grantId: string,
    description: string,
  ) {
    super('invalid_grant', description);
  }
}
async function revokingOnReplay<T>(exec: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  try {
    return await inTx(exec, fn);
  } catch (e) {
    if (e instanceof ReplayError) await revokeGrant(exec, e.grantId);
    throw e;
  }
}

const s256 = (verifier: string) => crypto.createHash('sha256').update(verifier).digest('base64url');
const safeEqual = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function revokeGrant(exec: Db, grantId: string): Promise<void> {
  const ts = now();
  return inTx(exec, (tx) => repo.revokeGrantRows(tx, grantId, ts));
}

/** authorization_code grant. The code is single use: presenting it twice revokes everything issued from it (RFC 6749 §4.1.2). */
export async function exchangeCode(exec: Db, p: { code: unknown; clientId: unknown; redirectUri: unknown; verifier: unknown; resource: string | null }): Promise<TokenSet> {
  const bad = (msg: string) => new OAuthError('invalid_grant', msg);
  if (typeof p.code !== 'string' || !p.code) throw new OAuthError('invalid_request', 'code is required');
  if (typeof p.verifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(p.verifier)) throw new OAuthError('invalid_request', 'A valid code_verifier is required (PKCE)');
  return revokingOnReplay(exec, async (tx) => {
    const r = await repo.requestByCodeHash(tx, hashToken(p.code as string));
    if (!r || !r.grant_id) throw bad('Invalid authorization code');
    if (r.used_at) throw new ReplayError(r.grant_id, 'Authorization code already used');
    if (r.client_id !== p.clientId) throw bad('The code was issued to another client');
    if (r.redirect_uri !== p.redirectUri) throw bad('redirect_uri does not match the authorization request');
    if (!r.code_expires_at || r.code_expires_at < now()) throw bad('Authorization code expired');
    if (p.resource !== null && p.resource !== r.resource) throw new OAuthError('invalid_target', 'resource does not match the authorization request');
    if (!safeEqual(s256(p.verifier as string), r.code_challenge)) throw bad('PKCE verification failed');
    await repo.markRequestUsed(tx, r.id, now());
    const grant = await repo.grantScopes(tx, r.grant_id);
    if (!grant || grant.revoked_at) throw bad('This authorization was revoked');
    const scopes = scopeList(grant.scopes);
    return issue(tx, r.grant_id, scopes, scopes);
  });
}


/**
 * refresh_token grant with rotation: the old refresh token is retired and a new pair issued. Presenting a
 * retired refresh token again within REFRESH_REUSE_GRACE_S gets another fresh pair (a retry); after that it revokes
 * the whole connection (it may have been stolen). `scope` may narrow the
 * new access token, never widen it; the new refresh token keeps the old one's scopes (RFC 6749 §6).
 */
export async function refresh(exec: Db, p: { token: unknown; clientId: unknown; scope: unknown; resource: string | null }): Promise<TokenSet> {
  const bad = (msg: string) => new OAuthError('invalid_grant', msg);
  if (typeof p.token !== 'string' || !p.token) throw new OAuthError('invalid_request', 'refresh_token is required');
  return revokingOnReplay(exec, async (tx) => {
    const t = await repo.refreshTokenByHash(tx, hashToken(p.token as string));
    if (!t) throw bad('Invalid refresh token');
    const g = await repo.grantById(tx, t.grant_id);
    if (!g || g.revoked_at || t.revoked_at) throw bad('Refresh token revoked');
    if (g.client_id !== p.clientId) throw bad('The refresh token was issued to another client');
    // Reuse within the grace window (a retry after a lost response) gets a fresh pair; later reuse looks like theft.
    if (t.used_at && Date.parse(t.used_at) + REFRESH_REUSE_GRACE_S * 1000 < Date.now())
      throw new ReplayError(t.grant_id, 'Refresh token already used; the connection has been revoked');
    if (t.expires_at < now()) throw bad('Refresh token expired');
    if (p.resource !== null && p.resource !== g.resource) throw new OAuthError('invalid_target', 'resource does not match this grant');
    const held = scopeList(t.scopes);
    let accessScopes = held;
    if (typeof p.scope === 'string' && p.scope.trim()) {
      const asked = p.scope.split(/\s+/).filter(Boolean);
      if (asked.some((s) => !held.includes(s as Scope))) throw new OAuthError('invalid_scope', 'Refresh can’t add scopes that weren’t granted');
      accessScopes = scopeList(p.scope);
    }
    // The first use starts the grace window; a retry inside it doesn't extend it.
    if (!t.used_at) await repo.markTokenUsed(tx, t.id, now());
    return issue(tx, t.grant_id, accessScopes, held);
  });
}

/** RFC 7009. A refresh token ends the whole connection; an access token only itself. Unknown tokens are ignored. */
export async function revokeToken(exec: Db, token: unknown, clientId: unknown): Promise<void> {
  if (typeof token !== 'string' || !token) throw new OAuthError('invalid_request', 'token is required');
  await inTx(exec, async (tx) => {
    const t = await repo.tokenWithClientByHash(tx, hashToken(token));
    if (!t) return;
    // Public clients identify themselves only by client_id; a token presented by another client is left alone.
    if (t.client_id !== clientId) return;
    if (t.kind === 'refresh') await revokeGrant(tx, t.grant_id);
    else await repo.revokeTokenRow(tx, t.id, now());
  });
}

export interface ConnectedAppRow {
  clientId: string;
  name: string;
  clientUri: string | null;
  kind: 'dcr' | 'cimd';
  scopes: Scope[];
  connectedAt: string;
  lastUsedAt: string | null;
}

/** Live connections of a user, one row per app (a live connection has an unrevoked, unexpired refresh token). */
export async function connectedApps(exec: Db, userId: string): Promise<ConnectedAppRow[]> {
  const rows = await repo.connectedAppRows(exec, userId, now());
  const byClient = new Map<string, ConnectedAppRow>();
  for (const r of rows) {
    const prev = byClient.get(r.client_id);
    const scopes = scopeList(r.scopes);
    if (!prev) {
      byClient.set(r.client_id, { clientId: r.client_id, name: r.name, clientUri: r.client_uri, kind: r.kind, scopes, connectedAt: r.created_at, lastUsedAt: r.last_used_at });
      continue;
    }
    prev.scopes = scopeList(scopeString([...prev.scopes, ...scopes]));
    if (r.last_used_at && (!prev.lastUsedAt || r.last_used_at > prev.lastUsedAt)) prev.lastUsedAt = r.last_used_at;
  }
  return [...byClient.values()];
}

/** Settings → Connected apps → Revoke: end every connection between this user and this app. */
export function revokeClientForUser(exec: Db, userId: string, clientId: string): Promise<number> {
  return inTx(exec, async (tx) => {
    const grants = await repo.liveGrantIds(tx, userId, clientId);
    for (const g of grants) await revokeGrant(tx, g);
    return grants.length;
  });
}

/** Housekeeping: finished requests, expired or long-revoked tokens, and connections with nothing left. */
export function pruneOAuth(): Promise<void> {
  const ts = now();
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const dayAgo = new Date(Date.now() - 864e5).toISOString();
  return withSystemScope('housekeeping', (db) => inTx(db, (tx) => repo.pruneOAuthRows(tx, ts, weekAgo, dayAgo)));
}
