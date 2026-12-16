// The gateway's tokens (docs/design/mcp-gateway.md §Tokens; core D′ spec §9). One core grant per user covers every
// Suite app; the core allows one `resource` per token request, so each app gets its own access token from a refresh
// with resource=<app>.
//
// The core rotates the refresh token (RT) on every use and, for this client, has NO replay grace and revokes the
// grant on a parallel use (refreshParallelPolicy revoke). So:
// - Refreshes of one user never overlap: an in-process chain per user, plus a lease on the grant row
//   (refresh_lock_*, 30 s, expires by itself) that also holds across a restart and two containers during a deploy.
// - The rotated RT is stored (sealed, sealSecret 'mcp-gateway-refresh') before the access token is used.
// - An RT is never sent twice: when a refresh's outcome is unknown (timeout, connection lost after sending, 5xx,
//   unreadable answer), the core may have consumed it, so the grant is dropped (best-effort revocation) and the user
//   reconnects. A failure before anything was sent (connection refused, DNS) keeps it.
// - Access tokens are cached in memory per (user, app) until 60 s before they expire (the core's are 900 s).
// - invalid_grant (revoked, expired, replayed): the stored grant is deleted, the caches cleared, an alert raised; the
//   user reconnects. invalid_target / invalid_scope / access_denied / grant_revoked: that app wasn't granted (remembered 5 min).
import crypto from 'node:crypto';
import { sealSecret, openSecret } from '../auth.ts';
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/mcpGateway/repo.ts';
import { alert } from '../identity/serviceToken.ts';
import { log } from '../log.ts';
import type { GatewayAppConfig, GatewayConfig } from './config.ts';
import { gatewayCore } from './core.ts';

export const SEAL_LABEL = 'mcp-gateway-refresh';
const MAX_TTL_S = 900;
const MARGIN_S = 60;
const NOT_GRANTED_TTL_MS = 5 * 60_000;
export const LEASE_MS = 30_000;
/** How long a caller waits for another process's lease before giving up ("unavailable"). */
export const lease = { waitMs: 15_000, pollMs: 250 };

export type Access = 'read' | 'write';
/** What the grant row remembers per app: the access seen, or 'off' when the user unticked it (one-step consent). */
export type AppState = Access | 'off';
export type TokenFailure = 'not_connected' | 'not_granted' | 'revoked' | 'unavailable';
export type TokenResult = { ok: true; token: string; access: Access } | { ok: false; error: TokenFailure };

const cache = new Map<string, { token: string; access: Access; exp: number }>();
const notGranted = new Map<string, number>();
const chains = new Map<string, Promise<unknown>>();

const key = (userId: string, app: string) => `${userId}\u0000${app}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run `fn` after every earlier call for the same user (in this process). */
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

export const parseApps = (json: string | null | undefined): Record<string, AppState> => {
  try {
    const v = JSON.parse(json ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, AppState] => e[1] === 'read' || e[1] === 'write' || e[1] === 'off'));
  } catch {
    return {};
  }
};

const ttlMs = (expiresIn: unknown) => {
  const s = typeof expiresIn === 'number' && expiresIn > 0 ? Math.min(expiresIn, MAX_TTL_S) : 300;
  return Math.max(0, s - MARGIN_S) * 1000;
};

/** Network errors raised before the request left this machine: the core never saw the RT. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL']);
export function neverSent(err: unknown): boolean {
  for (let e = err as { code?: unknown; cause?: unknown } | undefined, i = 0; e && i < 4; e = e.cause as typeof e, i++) {
    if (typeof e.code === 'string' && NOT_SENT.has(e.code)) return true;
  }
  return false;
}

const forgetListeners: ((userId: string) => void)[] = [];
/** Run `fn` whenever a user's cached state is forgotten (tools.ts drops that user's cached tool lists). */
export function onForgetUser(fn: (userId: string) => void) {
  forgetListeners.push(fn);
}

// Users whose grant was dropped by a revocation (not by their own disconnect or reconnect): their next calls say
// "expired or was revoked" instead of "isn't connected" (design step 9). Per process, bounded, cleared on a new grant.
const dropped = new Map<string, number>();
const DROPPED_TTL_MS = 24 * 3600_000;
function markDropped(userId: string) {
  const t = Date.now();
  dropped.set(userId, t + DROPPED_TTL_MS);
  if (dropped.size > 10_000) for (const [k, exp] of dropped) if (exp <= t) dropped.delete(k);
}

/** Forget a user's cached access tokens and "not granted" answers (after a connect, disconnect or revocation). */
export function forgetUser(userId: string) {
  for (const f of forgetListeners) f(userId);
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
  dropped.clear();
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
  const r = await accessTokenInner(userId, app, cfg);
  if (!r.ok && r.error === 'not_connected' && (dropped.get(userId) ?? 0) > Date.now()) return { ok: false, error: 'revoked' };
  return r;
}

async function accessTokenInner(userId: string, app: GatewayAppConfig, cfg: GatewayConfig): Promise<TokenResult> {
  const k = key(userId, app.id);
  const hit = cache.get(k);
  if (hit && hit.exp > Date.now()) return { ok: true, token: hit.token, access: hit.access };
  const ng = notGranted.get(k);
  if (ng && ng > Date.now()) return { ok: false, error: 'not_granted' };
  return serialized(userId, async (): Promise<TokenResult> => {
    // Another caller may have refreshed while this one waited.
    const again = cache.get(k);
    if (again && again.exp > Date.now()) return { ok: true, token: again.token, access: again.access };
    const lockId = crypto.randomUUID();
    const got = await takeLease(userId, lockId);
    if (got !== 'held') return { ok: false, error: got };
    try {
      return await refresh(userId, app, cfg, lockId);
    } finally {
      // A no-op when rotateGrant already gave it back or the row is gone.
      await withSystemScope('mcp gateway token', (db) => repo.releaseRefreshLease(db, userId, lockId)).catch(() => undefined);
    }
  });
}

/** Wait for the user's refresh lease (another process may hold it). */
async function takeLease(userId: string, lockId: string): Promise<'held' | 'not_connected' | 'unavailable'> {
  const end = Date.now() + lease.waitMs;
  for (;;) {
    const t = Date.now();
    const ok = await withSystemScope('mcp gateway token', async (db) => {
      if (!(await repo.grantFor(db, userId))) return null;
      return repo.takeRefreshLease(db, userId, lockId, new Date(t + LEASE_MS).toISOString(), new Date(t).toISOString());
    });
    if (ok === null) return 'not_connected';
    if (ok) return 'held';
    if (Date.now() >= end) {
      log.warn('mcp gateway refresh lease busy', { userId });
      return 'unavailable';
    }
    await sleep(lease.pollMs);
  }
}

async function refresh(userId: string, app: GatewayAppConfig, cfg: GatewayConfig, lockId: string): Promise<TokenResult> {
  // Read after taking the lease: another process may just have rotated the RT.
  const row = await withSystemScope('mcp gateway token', (db) => repo.grantFor(db, userId));
  if (!row || row.refresh_lock_id !== lockId) return { ok: false, error: row ? 'unavailable' : 'not_connected' };
  const apps = parseApps(row.apps);
  if (apps[app.id] === 'off') {
    // Unticked at the one-step consent: never asked for, even when the core grant covers it from an earlier connect.
    notGranted.set(key(userId, app.id), Date.now() + NOT_GRANTED_TTL_MS);
    return { ok: false, error: 'not_granted' };
  }
  const refreshToken = openSecret(SEAL_LABEL, row.refresh_enc);
  if (!refreshToken) {
    // JWT_SECRET changed (or the row was tampered with): the token is unusable.
    await withSystemScope('mcp gateway token', (db) => repo.deleteGrant(db, userId, row.refresh_enc));
    forgetUser(userId);
    markDropped(userId);
    alert('mcp_gateway_grant_unreadable', { userId });
    return { ok: false, error: 'not_connected' };
  }
  const core = gatewayCore();
  let tokenEndpoint: string;
  try {
    tokenEndpoint = (await core.endpoints()).token_endpoint;
  } catch (err) {
    log.warn('mcp gateway refresh failed', { userId, app: app.id, stage: 'discovery', err: err instanceof Error ? err.message : String(err) });
    return { ok: false, error: 'unavailable' };
  }
  let reply;
  try {
    reply = await core.post(tokenEndpoint, { grant_type: 'refresh_token', refresh_token: refreshToken, resource: app.resource }, cfg);
  } catch (err) {
    if (neverSent(err)) {
      log.warn('mcp gateway refresh failed', { userId, app: app.id, stage: 'connect', err: err instanceof Error ? err.message : String(err) });
      return { ok: false, error: 'unavailable' };
    }
    return uncertain(userId, row.refresh_enc, refreshToken, cfg, `request: ${err instanceof Error ? err.message : String(err)}`);
  }
  const body = reply.body ?? {};
  if (reply.status === 200) {
    if (typeof body.access_token !== 'string') return uncertain(userId, row.refresh_enc, refreshToken, cfg, 'no access_token in the answer');
    const accessTokenValue = body.access_token;
    if (typeof body.refresh_token !== 'string' || !body.refresh_token) {
      // The core rotates the RT on every use: the one just sent is spent. Keeping it would send it again on the next
      // refresh (a replay, which revokes the grant). Drop the grant; the user reconnects. This token isn't used.
      await withSystemScope('mcp gateway token', (db) => repo.deleteGrant(db, userId, row.refresh_enc));
      forgetUser(userId);
      markDropped(userId);
      alert('mcp_gateway_grant_dropped', { userId, app: app.id, reason: 'no_rotated_refresh_token' });
      return { ok: false, error: 'revoked' };
    }
    const access = accessFromScope(body.scope, app.id);
    if (access) apps[app.id] = access;
    else delete apps[app.id];
    // Durable before use: the RT the core just issued replaces the one it consumed.
    const nextEnc = sealSecret(SEAL_LABEL, body.refresh_token);
    const stored = await withSystemScope('mcp gateway token', (db) => repo.rotateGrant(db, userId, lockId, row.refresh_enc, nextEnc, JSON.stringify(apps), now()));
    if (!stored) {
      // Disconnected or reconnected meanwhile: that newer state wins; this token isn't used.
      log.info('mcp gateway refresh discarded', { userId, app: app.id });
      return { ok: false, error: 'not_connected' };
    }
    if (!access) {
      notGranted.set(key(userId, app.id), Date.now() + NOT_GRANTED_TTL_MS);
      return { ok: false, error: 'not_granted' };
    }
    cache.set(key(userId, app.id), { token: accessTokenValue, access, exp: Date.now() + ttlMs(body.expires_in) });
    return { ok: true, token: accessTokenValue, access };
  }
  const code = typeof body.error === 'string' ? body.error : '';
  if (code === 'invalid_grant') {
    const n = await withSystemScope('mcp gateway token', (db) => repo.deleteGrant(db, userId, row.refresh_enc));
    forgetUser(userId);
    markDropped(userId);
    alert('mcp_gateway_grant_dropped', { userId, app: app.id, reason: 'invalid_grant', deleted: n });
    return { ok: false, error: 'revoked' };
  }
  if (reply.status >= 400 && reply.status < 500 && code) {
    // A definite refusal: the core didn't consume the RT.
    if (code === 'invalid_target' || code === 'invalid_scope' || code === 'access_denied' || code === 'unauthorized_client' || code === 'grant_revoked') {
      if (apps[app.id]) {
        delete apps[app.id];
        await withSystemScope('mcp gateway token', (db) => repo.setApps(db, userId, JSON.stringify(apps), now()));
      }
      notGranted.set(key(userId, app.id), Date.now() + NOT_GRANTED_TTL_MS);
      return { ok: false, error: 'not_granted' };
    }
    log.warn('mcp gateway refresh refused', { userId, app: app.id, status: reply.status, error: code });
    if (code === 'invalid_client') alert('mcp_gateway_client_refused', { status: reply.status });
    return { ok: false, error: 'unavailable' };
  }
  return uncertain(userId, row.refresh_enc, refreshToken, cfg, `status ${reply.status}${code ? ` ${code}` : ''}`);
}

/**
 * The core may or may not have consumed the RT. Sending it again could revoke the grant (no replay grace for this
 * client), and the core may hold a successor we never saw: drop ours, revoke it best effort, and let the user reconnect.
 */
async function uncertain(userId: string, refreshEnc: string, refreshToken: string, cfg: GatewayConfig, why: string): Promise<TokenResult> {
  await withSystemScope('mcp gateway token', (db) => repo.deleteGrant(db, userId, refreshEnc));
  forgetUser(userId);
  markDropped(userId);
  alert('mcp_gateway_grant_dropped', { userId, reason: 'refresh_outcome_unknown', detail: why });
  void revokeAtCore(refreshToken, cfg, userId);
  return { ok: false, error: 'revoked' };
}

async function revokeAtCore(token: string, cfg: GatewayConfig, userId: string): Promise<void> {
  try {
    const core = gatewayCore();
    const { revocation_endpoint } = await core.endpoints();
    if (revocation_endpoint) await core.post(revocation_endpoint, { token, token_type_hint: 'refresh_token' }, cfg);
  } catch (err) {
    log.warn('mcp gateway revocation failed', { userId, err: err instanceof Error ? err.message : String(err) });
  }
}

// ── The grant itself ──

export async function grantStatus(
  userId: string,
): Promise<{ connected: boolean; apps: Record<string, Access>; off: string[]; connectedAt: string | null; refreshedAt: string | null }> {
  const row = await withSystemScope('mcp gateway status', (db) => repo.grantFor(db, userId));
  const all = parseApps(row?.apps);
  const apps = Object.fromEntries(Object.entries(all).filter((e): e is [string, Access] => e[1] !== 'off'));
  const off = Object.keys(all).filter((k) => all[k] === 'off');
  return { connected: !!row, apps, off, connectedAt: row?.created_at ?? null, refreshedAt: row?.refreshed_at ?? null };
}

/** Store a new grant (a reconnect replaces the old one, which is revoked at the core best effort). */
export async function saveGrant(userId: string, sub: string, refreshToken: string, apps: Record<string, AppState>, cfg: GatewayConfig): Promise<void> {
  await serialized(userId, async () => {
    const old = await withSystemScope('mcp gateway connect', (db) => repo.grantFor(db, userId));
    await withSystemScope('mcp gateway connect', (db) => repo.putGrant(db, { userId, sub, refreshEnc: sealSecret(SEAL_LABEL, refreshToken), apps: JSON.stringify(apps) }, now()));
    forgetUser(userId);
    dropped.delete(userId);
    const oldToken = old ? openSecret(SEAL_LABEL, old.refresh_enc) : null;
    // Usually the same core grant (the core keeps one grant per client and account); revoking its old RT would then
    // end the new one too, so only a different account's grant is revoked.
    if (oldToken && old!.sub !== sub) void revokeAtCore(oldToken, cfg, userId);
  });
}

/** Store `ids` as 'off' (the core didn't grant them): no token is asked for them again until the user connects again. */
export async function markAppsOff(userId: string, ids: string[]): Promise<void> {
  await serialized(userId, async () => {
    const row = await withSystemScope('mcp gateway connect', (db) => repo.grantFor(db, userId));
    if (!row) return;
    const apps = parseApps(row.apps);
    for (const id of ids) apps[id] = 'off';
    await withSystemScope('mcp gateway connect', (db) => repo.setApps(db, userId, JSON.stringify(apps), now()));
    forgetUser(userId);
  });
}

/** Disconnect: revoke at the core (/token/revocation, which destroys the grant), then delete the row. True when there was a grant. */
export async function disconnect(userId: string, cfg: GatewayConfig): Promise<boolean> {
  return serialized(userId, async () => {
    const row = await withSystemScope('mcp gateway disconnect', (db) => repo.grantFor(db, userId));
    if (!row) return false;
    const token = openSecret(SEAL_LABEL, row.refresh_enc);
    if (token) await revokeAtCore(token, cfg, userId);
    await withSystemScope('mcp gateway disconnect', (db) => repo.deleteGrant(db, userId));
    forgetUser(userId);
    dropped.delete(userId);
    log.info('mcp gateway disconnected', { action: 'mcp.gateway_disconnected', userId });
    return true;
  });
}

/**
 * The core ended every sign-in of `sub` (account.suspended) or deleted the account (account.deleted): drop its gateway
 * grants. With `cfg`, each refresh token is also revoked at the core, best effort, before its row goes. Returns the user ids.
 */
export async function dropGrantsForSub(sub: string, cfg?: GatewayConfig | null): Promise<string[]> {
  if (cfg) {
    const rows = await withSystemScope('mcp gateway revocation', (db) => repo.grantsForSub(db, sub));
    for (const r of rows) {
      const token = openSecret(SEAL_LABEL, r.refresh_enc);
      if (token) await revokeAtCore(token, cfg, r.user_id);
    }
  }
  const users = await withSystemScope('mcp gateway revocation', (db) => repo.deleteGrantsForSub(db, sub));
  for (const u of users) {
    forgetUser(u);
    markDropped(u);
  }
  if (users.length) log.info('mcp gateway grants dropped', { reason: 'core revocation', users: users.length });
  return users;
}
