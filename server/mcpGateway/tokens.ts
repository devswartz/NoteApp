// The gateway's tokens (docs/design/mcp-gateway.md §Tokens). One core grant per user covers every Suite app; the core
// allows one `resource` per token request, so each app gets its own access token from a refresh with resource=<app>.
//
// - The refresh token is stored sealed (sealSecret 'mcp-gateway-refresh'; migration 046). The core rotates it on
//   every use and revokes the grant when an old one is replayed outside its short grace: refreshes of one user run
//   one at a time (a per-user chain), and the rotated token is stored before the next refresh starts.
// - Access tokens are cached in memory per (user, app) for min(expires_in, 300 s) minus 30 s.
// - invalid_grant (revoked, expired, replayed): the stored grant is deleted, the caches cleared, an alert raised; the
//   user reconnects. invalid_target / invalid_scope / access_denied: that app wasn't granted (cached for 5 min).
// - One server process (CT115 runs one per environment). Several processes would need a DB lock around the refresh.
import { sealSecret, openSecret } from '../auth.ts';
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/mcpGateway/repo.ts';
import { alert } from '../identity/serviceToken.ts';
import { log } from '../log.ts';
import type { GatewayAppConfig, GatewayConfig } from './config.ts';
import { gatewayCore } from './core.ts';

export const SEAL_LABEL = 'mcp-gateway-refresh';
const MAX_TTL_S = 300;
const MARGIN_S = 30;
const NOT_GRANTED_TTL_MS = 5 * 60_000;

export type Access = 'read' | 'write';
export type TokenFailure = 'not_connected' | 'not_granted' | 'revoked' | 'unavailable';
export type TokenResult = { ok: true; token: string; access: Access } | { ok: false; error: TokenFailure };

const cache = new Map<string, { token: string; access: Access; exp: number }>();
const notGranted = new Map<string, number>();
const chains = new Map<string, Promise<unknown>>();

const key = (userId: string, app: string) => `${userId}\u0000${app}`;

/** Run `fn` after every earlier call for the same user (a per-user single flight for refreshes). */
function serialized<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(userId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  chains.set(userId, tail);
  void tail.then(() => {
    if (chains.get(userId) === tail) chains.delete(userId);
  });
  return next;
}

/** What the core's `scope` says about one app: write, read, or nothing. A reply without `scope` is what was asked. */
export function accessFromScope(scope: unknown, app: string): Access | null {
  if (typeof scope !== 'string') return 'write';
  const s = new Set(scope.split(/\s+/));
  if (s.has(`${app}:write`)) return 'write';
  if (s.has(`${app}:read`)) return 'read';
  return null;
}

export const parseApps = (json: string | null | undefined): Record<string, Access> => {
  try {
    const v = JSON.parse(json ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, Access] => e[1] === 'read' || e[1] === 'write'));
  } catch {
    return {};
  }
};

const ttlMs = (expiresIn: unknown) => {
  const s = typeof expiresIn === 'number' && expiresIn > 0 ? Math.min(expiresIn, MAX_TTL_S) : MAX_TTL_S;
  return Math.max(0, s - MARGIN_S) * 1000;
};

/** Forget a user's cached access tokens and "not granted" answers (after a connect, disconnect or revocation). */
export function forgetUser(userId: string) {
  const p = `${userId}\u0000`;
  for (const k of cache.keys()) if (k.startsWith(p)) cache.delete(k);
  for (const k of notGranted.keys()) if (k.startsWith(p)) notGranted.delete(k);
}

/** Forget one cached access token (the app answered 401). */
export function dropAccessToken(userId: string, app: string) {
  cache.delete(key(userId, app));
}

/** Tests: forget everything. */
export function resetGatewayTokens() {
  cache.clear();
  notGranted.clear();
  chains.clear();
}

/** Remember an access token the code exchange returned (for the first app). */
export function primeAccessToken(userId: string, app: string, token: string, access: Access, expiresIn: unknown) {
  cache.set(key(userId, app), { token, access, exp: Date.now() + ttlMs(expiresIn) });
}

/** An access token for `app` (cached, else one refresh). */
export async function accessToken(userId: string, app: GatewayAppConfig, cfg: GatewayConfig): Promise<TokenResult> {
  const k = key(userId, app.id);
  const hit = cache.get(k);
  if (hit && hit.exp > Date.now()) return { ok: true, token: hit.token, access: hit.access };
  const ng = notGranted.get(k);
  if (ng && ng > Date.now()) return { ok: false, error: 'not_granted' };
  return serialized(userId, async () => {
    // Another caller may have refreshed while this one waited.
    const again = cache.get(k);
    if (again && again.exp > Date.now()) return { ok: true, token: again.token, access: again.access } as TokenResult;
    return refresh(userId, app, cfg);
  });
}

async function refresh(userId: string, app: GatewayAppConfig, cfg: GatewayConfig): Promise<TokenResult> {
  const row = await withSystemScope('mcp gateway token', (db) => repo.grantFor(db, userId));
  if (!row) return { ok: false, error: 'not_connected' };
  const refreshToken = openSecret(SEAL_LABEL, row.refresh_enc);
  if (!refreshToken) {
    // JWT_SECRET changed (or the row was tampered with): the token is unusable.
    await withSystemScope('mcp gateway token', (db) => repo.deleteGrant(db, userId, row.refresh_enc));
    forgetUser(userId);
    alert('mcp_gateway_grant_unreadable', { userId });
    return { ok: false, error: 'not_connected' };
  }
  const core = gatewayCore();
  let reply;
  try {
    const { token_endpoint } = await core.endpoints();
    reply = await core.post(token_endpoint, { grant_type: 'refresh_token', refresh_token: refreshToken, resource: app.resource }, cfg);
  } catch (err) {
    log.warn('mcp gateway refresh failed', { userId, app: app.id, err: err instanceof Error ? err.message : String(err) });
    return { ok: false, error: 'unavailable' };
  }
  const body = reply.body ?? {};
  const apps = parseApps(row.apps);
  if (reply.status === 200 && typeof body.access_token === 'string') {
    const access = accessFromScope(body.scope, app.id);
    const ts = now();
    if (!access) {
      // A token without this app's scopes: not granted. The refresh token may still have rotated: keep it.
      delete apps[app.id];
      await store(userId, row.refresh_enc, body.refresh_token, apps, ts);
      notGranted.set(key(userId, app.id), Date.now() + NOT_GRANTED_TTL_MS);
      return { ok: false, error: 'not_granted' };
    }
    apps[app.id] = access;
    const stored = await store(userId, row.refresh_enc, body.refresh_token, apps, ts);
    // A disconnect or a new connect replaced the row meanwhile: use the token once, don't cache it.
    if (stored) cache.set(key(userId, app.id), { token: body.access_token, access, exp: Date.now() + ttlMs(body.expires_in) });
    return { ok: true, token: body.access_token, access };
  }
  const code = typeof body.error === 'string' ? body.error : '';
  if (code === 'invalid_grant') {
    const n = await withSystemScope('mcp gateway token', (db) => repo.deleteGrant(db, userId, row.refresh_enc));
    forgetUser(userId);
    alert('mcp_gateway_grant_dropped', { userId, app: app.id, reason: 'invalid_grant', deleted: n });
    return { ok: false, error: 'revoked' };
  }
  if (code === 'invalid_target' || code === 'invalid_scope' || code === 'access_denied' || code === 'unauthorized_client') {
    if (apps[app.id]) {
      delete apps[app.id];
      await withSystemScope('mcp gateway token', (db) => repo.setApps(db, userId, JSON.stringify(apps), now()));
    }
    notGranted.set(key(userId, app.id), Date.now() + NOT_GRANTED_TTL_MS);
    return { ok: false, error: 'not_granted' };
  }
  log.warn('mcp gateway refresh refused', { userId, app: app.id, status: reply.status, error: code || undefined });
  if (code === 'invalid_client') alert('mcp_gateway_client_refused', { status: reply.status });
  return { ok: false, error: 'unavailable' };
}

/** Store the rotated refresh token (if the core sent one) and the per-app grants. False when the row changed. */
async function store(userId: string, prevEnc: string, next: unknown, apps: Record<string, Access>, ts: string): Promise<boolean> {
  const nextEnc = typeof next === 'string' && next ? sealSecret(SEAL_LABEL, next) : prevEnc;
  return withSystemScope('mcp gateway token', (db) => repo.rotateGrant(db, userId, prevEnc, nextEnc, JSON.stringify(apps), ts));
}

// ── The grant itself ──

export async function grantStatus(userId: string): Promise<{ connected: boolean; apps: Record<string, Access>; connectedAt: string | null; refreshedAt: string | null }> {
  const row = await withSystemScope('mcp gateway status', (db) => repo.grantFor(db, userId));
  return { connected: !!row, apps: parseApps(row?.apps), connectedAt: row?.created_at ?? null, refreshedAt: row?.refreshed_at ?? null };
}

export async function saveGrant(userId: string, sub: string, refreshToken: string, apps: Record<string, Access>): Promise<void> {
  await withSystemScope('mcp gateway connect', (db) => repo.putGrant(db, { userId, sub, refreshEnc: sealSecret(SEAL_LABEL, refreshToken), apps: JSON.stringify(apps) }, now()));
  forgetUser(userId);
}

/** Disconnect: revoke at the core (best effort), then delete the row. True when there was a grant. */
export async function disconnect(userId: string, cfg: GatewayConfig): Promise<boolean> {
  return serialized(userId, async () => {
    const row = await withSystemScope('mcp gateway disconnect', (db) => repo.grantFor(db, userId));
    if (!row) return false;
    const token = openSecret(SEAL_LABEL, row.refresh_enc);
    if (token) {
      try {
        const core = gatewayCore();
        const { revocation_endpoint } = await core.endpoints();
        if (revocation_endpoint) await core.post(revocation_endpoint, { token, token_type_hint: 'refresh_token' }, cfg);
      } catch (err) {
        log.warn('mcp gateway revocation failed', { userId, err: err instanceof Error ? err.message : String(err) });
      }
    }
    await withSystemScope('mcp gateway disconnect', (db) => repo.deleteGrant(db, userId));
    forgetUser(userId);
    return true;
  });
}

/** The core ended every sign-in of `sub` (account.suspended): drop its gateway grants. Returns the user ids. */
export async function dropGrantsForSub(sub: string): Promise<string[]> {
  const users = await withSystemScope('mcp gateway revocation', (db) => repo.deleteGrantsForSub(db, sub));
  for (const u of users) forgetUser(u);
  if (users.length) log.info('mcp gateway grants dropped', { reason: 'core revocation', users: users.length });
  return users;
}
