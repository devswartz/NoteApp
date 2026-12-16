// Connecting the Suite apps (docs/design/mcp-gateway.md §Connect): one core authorization covering every app resource.
//
//   1. startConnect(userId) → a link <PUBLIC_URL>/api/mcp-gateway/authorize?ticket=… (from Settings, or returned by a
//      suite tool call when the user hasn't connected). The ticket is single use and expires after 15 minutes.
//   2. authorize: consumes the ticket, binds the flow to an HttpOnly cookie, 302 to the core's /auth with PKCE (S256),
//      every app's `resource` (one /auth, repeated resource=) and <app>:write scopes (write implies read at the core),
//      and login_hint = the user's core sub. The user picks per app at the core's consent.
//      Single-screen mode (MCP_GATEWAY_ONE_STEP=single, core v1.16.4 delegated consent): the parameters are pushed to
//      the core's PAR endpoint (RFC 9126, client-authenticated) and the browser only carries client_id + request_uri;
//      the core refuses a plain /auth for this client. A connect that doesn't come from Notivelo's consent page
//      (Settings, connect_suite_apps) also sends prompt=consent there, so the core shows its own screen for it.
//   3. callback: state + cookie checked, the code exchanged (private_key_jwt, resource = the first app), the access
//      token's `sub` checked against the user's linked core account (users.external_sub), the refresh token sealed.
//      From the one-step consent, every other ticked app is then refreshed once, so an app the core didn't grant (its
//      per-app "Don't allow") is known at once and stored as 'off'.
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
import { pickApps, usesPar, type GatewayConfig } from './config.ts';
import { gatewayCore } from './core.ts';
import { accessFromScope, accessToken as appAccessToken, markAppsOff, primeAccessToken, saveGrant, type Access, type AppState } from './tokens.ts';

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

/** Step 2's answer: the browser goes to `location`, or (null) the ticket was unknown, or the core couldn't be asked. */
export type AuthorizeResult =
  | { ok: true; cookie: string; location: string }
  | { ok: false; reason: 'not_linked' | 'core_error'; userId: string; then?: OAuthContinuation };

/** Step 2: consume the ticket, bind the flow to a cookie, and build the core's authorize URL (pushed first with PAR). */
export async function authorizeConnect(ticket: unknown, cfg: GatewayConfig, par = usesPar()): Promise<AuthorizeResult | null> {
  prune();
  const t = typeof ticket === 'string' ? tickets.get(ticket) : undefined;
  if (!t) return null;
  tickets.delete(ticket as string);
  if (flows.size >= MAX_PENDING) return null;
  const c = t.apps ? pickApps(cfg, t.apps) : cfg;
  if (!c.apps.length) return null;
  const failed = (reason: 'not_linked' | 'core_error'): AuthorizeResult => ({ ok: false, reason, userId: t.userId, then: t.then });
  // The expected core account: the core signs in (or, single screen, delegates) only for it.
  const link = await withSystemScope('mcp gateway connect', (db) => identity.coreLinkOf(db, t.userId));
  const hint = link?.external_sub ?? null;
  if (par && !hint) return failed('not_linked');
  let ends: Awaited<ReturnType<ReturnType<typeof gatewayCore>['endpoints']>>;
  try {
    ends = await gatewayCore().endpoints();
  } catch (err) {
    log.warn('mcp gateway authorize failed', { userId: t.userId, stage: 'discovery', err: err instanceof Error ? err.message : String(err) });
    return failed('core_error');
  }
  const state = rand();
  const cookie = rand();
  const verifier = crypto.randomBytes(48).toString('base64url');
  const params: Record<string, string | string[]> = {
    response_type: 'code',
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    scope: c.scope,
    state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: c.apps.map((a) => a.resource),
  };
  if (hint) params.login_hint = hint;
  // Not from Notivelo's own consent page (Settings, connect_suite_apps): the core's screen is the consent.
  if (par && !t.then) params.prompt = 'consent';
  const sep = ends.authorization_endpoint.includes('?') ? '&' : '?';
  let location: string;
  if (par) {
    if (!ends.par_endpoint) {
      log.warn('mcp gateway authorize failed', { userId: t.userId, stage: 'par', err: 'the core advertises no pushed_authorization_request_endpoint' });
      return failed('core_error');
    }
    let requestUri: unknown;
    try {
      const r = await gatewayCore().post(ends.par_endpoint, params, c);
      requestUri = r.status === 201 || r.status === 200 ? r.body?.request_uri : undefined;
      if (typeof requestUri !== 'string' || !requestUri) {
        log.warn('mcp gateway authorize failed', { userId: t.userId, stage: 'par', status: r.status, error: typeof r.body?.error === 'string' ? r.body.error : undefined });
        return failed('core_error');
      }
    } catch (err) {
      log.warn('mcp gateway authorize failed', { userId: t.userId, stage: 'par', err: err instanceof Error ? err.message : String(err) });
      return failed('core_error');
    }
    location = `${ends.authorization_endpoint}${sep}${new URLSearchParams({ client_id: c.clientId, request_uri: requestUri as string })}`;
  } else {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) for (const x of typeof v === 'string' ? [v] : v) q.append(k, x);
    location = `${ends.authorization_endpoint}${sep}${q}`;
  }
  flows.set(state, { userId: t.userId, verifier, cookieHash: sha(cookie), expires: Date.now() + FLOW_TTL_MS, apps: t.apps, then: t.then });
  return { ok: true, cookie, location };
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
  const core = gatewayCore();
  // The core's per-app "Don't allow" (Ask 2): a code exchange for an app it didn't grant is refused with invalid_target
  // (or invalid_scope / access_denied / grant_revoked) and the code isn't spent, so try the next requested app.
  const refused: string[] = [];
  let first = c.apps[0];
  let body: Record<string, unknown> | null = null;
  for (const app of c.apps) {
    first = app;
    let r;
    try {
      const { token_endpoint } = await core.endpoints();
      r = await core.post(token_endpoint, { grant_type: 'authorization_code', code: q.code, redirect_uri: cfg.redirectUri, code_verifier: f.verifier, resource: app.resource }, cfg);
    } catch (err) {
      log.warn('mcp gateway code exchange failed', { userId: f.userId, err: err instanceof Error ? err.message : String(err) });
      return failed('core_error');
    }
    const error = typeof r.body?.error === 'string' ? r.body.error : undefined;
    if (r.status === 400 && (error === 'invalid_target' || error === 'invalid_scope' || error === 'access_denied' || error === 'grant_revoked')) {
      refused.push(app.id);
      continue;
    }
    if (r.status !== 200 || typeof r.body?.access_token !== 'string' || typeof r.body.refresh_token !== 'string') {
      log.warn('mcp gateway code exchange refused', { userId: f.userId, status: r.status, error, refreshToken: typeof r.body?.refresh_token === 'string' });
      return failed('core_error');
    }
    body = r.body as Record<string, unknown>;
    break;
  }
  if (!body) {
    log.warn('mcp gateway code exchange refused', { userId: f.userId, reason: 'no requested app granted' });
    return failed('denied');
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
  for (const id of refused) stored[id] = 'off';
  if (!access) stored[first.id] = 'off';
  await saveGrant(f.userId, sub, body.refresh_token as string, stored, cfg);
  if (access) primeAccessToken(f.userId, first.id, accessToken, access, body.expires_in);
  // One-step consent: the other ticked apps get one refresh each (serialized per user), so what the core granted is
  // known now and an app it didn't grant (its per-app "Don't allow") is 'off': no token is asked for it again until the
  // user connects again. A plain connect (Settings, connect_suite_apps) learns that per app on first use, as before.
  const notGranted: string[] = [];
  if (f.apps) for (const a of c.apps) {
    if (a === first || refused.includes(a.id)) continue;
    const t = await appAccessToken(f.userId, a, cfg);
    if (t.ok) apps[a.id] = t.access;
    else if (t.error === 'not_granted') notGranted.push(a.id);
    else break; // revoked / unavailable: the tools find out per call, as before
  }
  if (notGranted.length) await markAppsOff(f.userId, notGranted);
  const off = [...refused, ...notGranted, ...(access ? [] : [first.id])];
  log.info('mcp gateway connected', { action: 'mcp.gateway_connected', userId: f.userId, oneStep: !!then, apps: c.apps.map((a) => a.id).join(','), notAllowed: off.join(',') || undefined });
  return { ok: true, userId: f.userId, apps, then };
}
