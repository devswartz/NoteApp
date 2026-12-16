// Connecting the Suite apps (docs/design/mcp-gateway.md §Connect): one core authorization covering every app resource.
//
//   1. startConnect(userId) → a link <PUBLIC_URL>/api/mcp-gateway/authorize?ticket=… (from Settings, or returned by a
//      suite tool call when the user hasn't connected). The ticket is single use and expires after 15 minutes.
//   2. authorize: consumes the ticket, binds the flow to an HttpOnly cookie, 302 to the core's /auth with PKCE (S256),
//      every app's `resource` (one /auth, repeated resource=) and <app>:write scopes (write implies read at the core).
//      The user picks per app at the core's consent.
//   3. callback: state + cookie checked, the code exchanged (private_key_jwt, resource = the first app), the access
//      token's `sub` checked against the user's linked core account (users.external_sub), the refresh token sealed.
// Flows live in memory (one server process); a restart only means starting again.
//
// One-step consent (MCP_GATEWAY_ONE_STEP, docs/design/one-step-suite-consent.md): the AI connector's consent page starts
// the same flow with the apps the user ticked (`apps`; the core is asked for those only, and the others are stored as
// 'off' so no token is ever fetched for them) and a continuation (`then`): the pending Notivelo authorization request,
// answered by the callback whatever happened at the core.
import crypto from 'node:crypto';
import { PUBLIC_URL } from '../config.ts';
import { withSystemScope } from '../data/db.ts';
import * as identity from '../data/identity/repo.ts';
import { log } from '../log.ts';
import { pickApps, type GatewayConfig } from './config.ts';
import { gatewayCore } from './core.ts';
import { accessFromScope, primeAccessToken, saveGrant, type Access, type AppState } from './tokens.ts';

export const COOKIE = 'mcp_gateway_flow';
export const COOKIE_PATH = '/api/mcp-gateway';
export const TICKET_TTL_MS = 15 * 60_000;
export const FLOW_TTL_MS = 10 * 60_000;
const MAX_PENDING = 1000;

/** One-step consent: the Notivelo authorization request to answer after the core (server/oauth/routes.ts). */
export interface OAuthContinuation {
  requestId: string;
  /** What the user allowed for Notivelo itself (notes:read, notes:write). */
  scopes: string[];
  /** The issuer the AI app expects in `iss`. */
  origin: string;
}

interface ConnectOptions {
  /** Only these apps (ids); the others are stored as 'off'. Absent: every configured app. */
  apps?: string[];
  then?: OAuthContinuation;
}

interface Flow extends ConnectOptions {
  userId: string;
  verifier: string;
  cookieHash: string;
  expires: number;
}

const tickets = new Map<string, { userId: string; expires: number } & ConnectOptions>();
const flows = new Map<string, Flow>();

const rand = () => crypto.randomBytes(32).toString('base64url');
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');

function prune() {
  const t = Date.now();
  for (const [k, v] of tickets) if (v.expires <= t) tickets.delete(k);
  for (const [k, v] of flows) if (v.expires <= t) flows.delete(k);
}

/** Tests: forget pending flows. */
export function resetConnectFlows() {
  tickets.clear();
  flows.clear();
}

/** Step 1: a one-time link that starts the core authorization in a browser. */
export function startConnect(userId: string, opts: ConnectOptions = {}): { url: string } {
  prune();
  if (tickets.size >= MAX_PENDING) throw new Error('too many pending connects');
  // One pending link per user: the newest wins.
  for (const [k, v] of tickets) if (v.userId === userId) tickets.delete(k);
  const ticket = rand();
  tickets.set(ticket, { userId, expires: Date.now() + TICKET_TTL_MS, apps: opts.apps, then: opts.then });
  return { url: `${PUBLIC_URL}${COOKIE_PATH}/authorize?ticket=${encodeURIComponent(ticket)}` };
}

/** Step 2: consume the ticket, bind the flow to a cookie, and build the core's authorize URL. */
export async function authorizeConnect(ticket: unknown, cfg: GatewayConfig): Promise<{ cookie: string; location: string } | null> {
  prune();
  const t = typeof ticket === 'string' ? tickets.get(ticket) : undefined;
  if (!t) return null;
  tickets.delete(ticket as string);
  if (flows.size >= MAX_PENDING) return null;
  const c = t.apps ? pickApps(cfg, t.apps) : cfg;
  if (!c.apps.length) return null;
  const { authorization_endpoint } = await gatewayCore().endpoints();
  const state = rand();
  const cookie = rand();
  const verifier = crypto.randomBytes(48).toString('base64url');
  flows.set(state, { userId: t.userId, verifier, cookieHash: sha(cookie), expires: Date.now() + FLOW_TTL_MS, apps: t.apps, then: t.then });
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    scope: c.scope,
    state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  for (const a of c.apps) q.append('resource', a.resource);
  const sep = authorization_endpoint.includes('?') ? '&' : '?';
  return { cookie, location: `${authorization_endpoint}${sep}${q}` };
}

/** `then`: the one-step continuation (absent for bad_state: an unverified callback never answers a request). */
export type ConnectOutcome =
  | { ok: true; userId: string; apps: Record<string, Access>; then?: OAuthContinuation }
  | { ok: false; reason: 'bad_state' | 'denied' | 'wrong_account' | 'not_linked' | 'core_error'; userId?: string; then?: OAuthContinuation };

/** Step 3: the core's redirect back. Never throws for the caller's input; core trouble is `core_error`. */
export async function completeConnect(q: { state?: unknown; code?: unknown; error?: unknown }, cookie: string | undefined, cfg: GatewayConfig): Promise<ConnectOutcome> {
  prune();
  const state = typeof q.state === 'string' ? q.state : '';
  const f = state ? flows.get(state) : undefined;
  if (!f || !cookie || sha(cookie) !== f.cookieHash) return { ok: false, reason: 'bad_state' };
  flows.delete(state);
  const then = f.then;
  const failed = (reason: 'denied' | 'wrong_account' | 'not_linked' | 'core_error'): ConnectOutcome => ({ ok: false, reason, userId: f.userId, then });
  if (typeof q.error === 'string' || typeof q.code !== 'string' || !q.code) return failed('denied');
  const c = f.apps ? pickApps(cfg, f.apps) : cfg;
  if (!c.apps.length) return failed('core_error');
  const first = c.apps[0];
  const core = gatewayCore();
  let body: Record<string, unknown>;
  try {
    const { token_endpoint } = await core.endpoints();
    const r = await core.post(token_endpoint, { grant_type: 'authorization_code', code: q.code, redirect_uri: cfg.redirectUri, code_verifier: f.verifier, resource: first.resource }, cfg);
    if (r.status !== 200 || typeof r.body?.access_token !== 'string' || typeof r.body.refresh_token !== 'string') {
      log.warn('mcp gateway code exchange refused', { userId: f.userId, status: r.status, error: typeof r.body?.error === 'string' ? r.body.error : undefined, refreshToken: typeof r.body?.refresh_token === 'string' });
      return failed('core_error');
    }
    body = r.body as Record<string, unknown>;
  } catch (err) {
    log.warn('mcp gateway code exchange failed', { userId: f.userId, err: err instanceof Error ? err.message : String(err) });
    return failed('core_error');
  }
  const accessToken = body.access_token as string;
  // The grant must belong to the user's own core account: a connect link that reached someone else can't attach
  // their account to this user.
  const sub = await core.subOf(accessToken, first.resource).catch(() => null);
  const link = await withSystemScope('mcp gateway connect', (db) => identity.coreLinkOf(db, f.userId));
  if (!link?.external_sub) {
    log.warn('mcp gateway connect refused', { userId: f.userId, reason: 'not_linked' });
    return failed('not_linked');
  }
  if (!sub || sub !== link.external_sub) {
    log.warn('mcp gateway connect refused', { userId: f.userId, reason: 'wrong_account', verified: !!sub });
    return failed('wrong_account');
  }
  const apps: Record<string, Access> = {};
  const access = accessFromScope(body.scope, first.id);
  if (access) apps[first.id] = access;
  // Unticked apps: never a token for them, even when the core grant still covers them from an earlier connect.
  const stored: Record<string, AppState> = { ...apps };
  if (f.apps) for (const a of cfg.apps) if (!c.apps.includes(a)) stored[a.id] = 'off';
  await saveGrant(f.userId, sub, body.refresh_token as string, stored, cfg);
  if (access) primeAccessToken(f.userId, first.id, accessToken, access, body.expires_in);
  log.info('mcp gateway connected', { action: 'mcp.gateway_connected', userId: f.userId, oneStep: !!then, apps: c.apps.map((a) => a.id).join(',') });
  return { ok: true, userId: f.userId, apps, then };
}
