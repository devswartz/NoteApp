// OAuth 2.1 authorization server for AI connectors (ChatGPT, Claude and other remote MCP clients), following
// the MCP authorization spec (2026-07-28). The MCP endpoint itself (/mcp) checks tokens with verify.ts.
//
//   GET  /.well-known/oauth-authorization-server        RFC 8414 metadata (server/wellKnown.ts)
//   GET  /.well-known/oauth-protected-resource[/mcp]    RFC 9728 metadata; resource = <origin>/mcp
//   POST /oauth/register     Dynamic Client Registration (RFC 7591), public clients only, rate limited
//   GET  /oauth/authorize    authorization code + PKCE (S256 only); client_id may be a metadata-document URL
//   POST /oauth/token        authorization_code and refresh_token (rotated) grants
//   POST /oauth/revoke       RFC 7009
//
// Consent: /oauth/authorize validates the request, stores it, and sends the browser to the web app's
// /oauth/consent?request=<id> page. That page signs the user in if needed (the app's sign-in: passwords, or with
// AUTH_MODE=oidc the core's web sign-in, which comes back to the consent page), then shows the request from GET /api/oauth/requests/:id and posts the decision to
// POST /api/oauth/requests/:id, which answers with the client redirect (code or access_denied, plus state and iss).
// Problems that make the redirect untrustworthy (unknown client, unregistered redirect_uri) never redirect:
// the page shows /oauth/consent?error=<code> instead.
//
// Tokens: opaque, hashed at rest. Access tokens last ACCESS_TOKEN_TTL_S and are bound to the resource;
// refresh tokens rotate on every use and a replayed one revokes the connection. Settings → Connected apps
// lists connections (GET /api/me/connected-apps) and revokes them (DELETE /api/me/connected-apps/:clientId).
import express, { Router, type Request, type Response } from 'express';
import { h, param } from '../http.ts';
import { HttpError } from '../access.ts';
import { takeOAuth } from '../ratelimit.ts';
import { APP_NAME } from '../../shared/config.ts';
import type { ConnectedApp, ConnectorReconnect, OAuthConsentInfo } from '../../shared/types.ts';
import { ALL_SCOPE_NAMES, canonicalResource, originFor, parseScopes, resourceFor, scopeList, type Scope } from './config.ts';
import { verifiedForRequest } from './knownClients.ts';
import { OAuthError, getStoredClient, redirectMatches, registerClient, resolveClient } from './clients.ts';
import { withAccountScope, withSystemScope, type Db } from '../data/db.ts';
import { mcpAuthorizationServers, mcpResourceId } from '../identity/mcpResource.ts';
import { coreAppsUrl, mcpAdvertisedScopes, mcpAs, mcpAsSetting, oauthEndDate, oauthPhase } from '../identity/mcpAs.ts';
import { log } from '../log.ts';
import { oneStepConfig } from '../mcpGateway/config.ts';
import { startConnect, type OAuthContinuation } from '../mcpGateway/connect.ts';
import { disconnect, grantStatus } from '../mcpGateway/tokens.ts';
import * as identity from '../data/identity/repo.ts';
import { approveRequest, connectedApps, createRequest, denyRequest, exchangeCode, openRequest, refresh, revokeClientForUser, revokeToken } from './store.ts';

// ── Metadata ──

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    // Ours and the core's names for the same two permissions (both accepted: parseScopes).
    scopes_supported: [...ALL_SCOPE_NAMES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/support`,
  };
}

export function protectedResourceMetadata(origin: string) {
  return {
    // Which AS new connections use is the MCP_AS switch: server/identity/mcpAs.ts.
    resource: mcpResourceId(resourceFor(origin)),
    authorization_servers: mcpAuthorizationServers(origin),
    scopes_supported: mcpAdvertisedScopes(),
    bearer_methods_supported: ['header'],
    resource_name: APP_NAME,
    resource_documentation: `${origin}/support`,
  };
}

/** Mounted under /.well-known by server/wellKnown.ts. */
export function oauthWellKnownRoutes() {
  const r = Router();
  const send = (body: (origin: string) => unknown) => (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json(body(originFor(req)));
  };
  // Served until N4 (MCP_OAUTH_END_DATE with MCP_AS=core): connections made with our AS keep refreshing here after the
  // protected-resource metadata names the core. After it there is no AS here any more.
  r.get('/oauth-authorization-server', (req, res, next) => (oauthPhase() === 'off' ? void res.status(404).json({ error: 'not_found' }) : next()), send(authorizationServerMetadata));
  r.get('/oauth-protected-resource', send(protectedResourceMetadata));
  r.get('/oauth-protected-resource/mcp', send(protectedResourceMetadata));
  return r;
}

// ── Public endpoints (/oauth) ──

const noStore = (res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
};

function oauthError(res: Response, e: unknown) {
  noStore(res);
  if (e instanceof OAuthError) {
    if (e.status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="oauth"');
    return res.status(e.status).json({ error: e.error, error_description: e.description });
  }
  throw e;
}

/** One value of a parameter; repeated parameters are refused (RFC 6749 §3.1). */
function single(v: unknown, name: string): string | null {
  if (v === undefined || v === '') return null;
  if (typeof v !== 'string') throw new OAuthError('invalid_request', `${name} must be given once`);
  return v;
}

/** The client of a token or revocation request: client_id in the body, or the user name of HTTP Basic auth. */
function clientIdOf(req: Request): string | null {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.client_id === 'string' && body.client_id) return body.client_id;
  const auth = req.get('authorization');
  if (auth?.startsWith('Basic ')) {
    const raw = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const i = raw.indexOf(':');
    try {
      return decodeURIComponent(i < 0 ? raw : raw.slice(0, i)) || null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Add parameters to a client redirect URI (it may already have a query). */
export function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

/** Where new connections go once MCP_AS=core: the same connector address, through the identity core's sign-in. */
function movedDescription(origin: string): string {
  return `New connections to ${APP_NAME} are made through its account sign-in. Remove ${APP_NAME} from your AI app and add it again with ${mcpResourceId(resourceFor(origin))}.`;
}

const consentError = (res: Response, code: string) => res.redirect(302, `/oauth/consent?error=${encodeURIComponent(code)}`);

function rateLimited(req: Request, res: Response, kind: Parameters<typeof takeOAuth>[1]): boolean {
  const wait = takeOAuth(req, kind);
  if (!wait) return false;
  res.setHeader('Retry-After', String(wait));
  res.status(429).json({ error: 'slow_down', error_description: 'Too many requests. Try again later.' });
  return true;
}

export function oauthRoutes() {
  const r = Router();
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const json = express.json({ limit: '64kb' });

  // MCP_AS=core (server/identity/mcpAs.ts): the identity core is the authorization server for new connections.
  // Connections made here before the switch keep refreshing (and can be revoked) until MCP_OAUTH_END_DATE; registering
  // and authorizing are refused with a pointer (410).
  //
  // The gate follows MCP_AS (oauthPhase), never AUTH_MODE on its own: with MCP_AS=own every AUTH_MODE, oidc included,
  // keeps /oauth fully open (owner decision 2026-12-13: published connectors stay on our AS). /oauth/consent is the web
  // app's page (it also explains connector_moved), so it is never answered here.
  // The consent page (the web app's /oauth/consent, answered by the SPA after this router) is never framed: with the
  // one-step consent it is the only consent surface for the Suite apps too (clickjacking). server/security.ts sends the
  // same headers for every page; this keeps it so for this route whatever the mount order.
  r.use('/consent', (_req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY');
    const csp = res.getHeader('Content-Security-Policy');
    if (typeof csp !== 'string' || !/frame-ancestors 'none'/.test(csp)) res.setHeader('Content-Security-Policy', csp ? `${csp}; frame-ancestors 'none'` : "frame-ancestors 'none'");
    next();
  });

  r.use((req, res, next) => {
    if (oauthPhase() === 'open' || req.path === '/token' || req.path === '/revoke' || req.path === '/consent') return next();
    if (mcpAsSetting() !== 'core' || (req.path !== '/register' && req.path !== '/authorize')) return void res.status(404).json({ error: 'not_found' });
    noStore(res);
    // A person in a browser: the consent page explains how to reconnect. A client registering: a JSON pointer.
    if (req.path === '/authorize') return void res.redirect(302, '/oauth/consent?error=connector_moved');
    res.status(410).json({ error: 'invalid_request', error_description: movedDescription(originFor(req)) });
  });

  // Browser-based clients (e.g. MCP inspectors) call these cross-origin. No cookies are involved.
  r.use((req, res, next) => {
    if (req.path === '/authorize' || req.path === '/consent') return next();
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method !== 'OPTIONS') return next();
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.status(204).end();
  });

  r.post('/register', json, async (req, res) => {
    if (rateLimited(req, res, 'register')) return;
    try {
      noStore(res);
      res.status(201).json(await withSystemScope('oauth register', (db) => registerClient(db, req.body)));
    } catch (e) {
      oauthError(res, e);
    }
  });

  r.get('/authorize', async (req, res, next) => {
    if (rateLimited(req, res, 'authorize')) return;
    try {
      const q = req.query as Record<string, unknown>;
      let clientId: string | null, redirectParam: string | null;
      try {
        clientId = single(q.client_id, 'client_id');
        redirectParam = single(q.redirect_uri, 'redirect_uri');
      } catch {
        return consentError(res, 'invalid_request');
      }
      let client;
      try {
        client = await resolveClient(clientId);
      } catch (e) {
        if (e instanceof OAuthError) return consentError(res, 'invalid_client');
        throw e;
      }
      if (!client) return consentError(res, 'invalid_client');
      // OAuth 2.1: redirect_uri may be left out only when exactly one is registered.
      const redirectUri = redirectParam ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : null);
      if (!redirectUri || !redirectMatches(client, redirectUri)) return consentError(res, 'invalid_redirect_uri');

      // From here on, errors go back to the client.
      const origin = originFor(req);
      let state: string | null = null;
      const back = (error: string, description: string) =>
        res.redirect(302, withParams(redirectUri, { error, error_description: description, state, iss: origin }));
      try {
        state = single(q.state, 'state');
        if (state && state.length > 2000) return back('invalid_request', 'state is too long');
        if (single(q.response_type, 'response_type') !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported');
        const challenge = single(q.code_challenge, 'code_challenge');
        const method = single(q.code_challenge_method, 'code_challenge_method');
        if (!challenge || method !== 'S256') return back('invalid_request', 'PKCE is required: code_challenge with code_challenge_method=S256');
        if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return back('invalid_request', 'code_challenge must be a base64url SHA-256 hash');
        const ownResource = canonicalResource(resourceFor(origin))!;
        const resourceParam = single(q.resource, 'resource');
        if (resourceParam !== null && canonicalResource(resourceParam) !== ownResource) return back('invalid_target', `resource must be ${ownResource}`);
        const scopes = parseScopes(single(q.scope, 'scope'));
        const c = client;
        const id = await withSystemScope('oauth authorize', (db) => createRequest(db, { clientId: c.id, redirectUri, scopes, state, codeChallenge: challenge, resource: ownResource }));
        res.setHeader('Cache-Control', 'no-store');
        res.redirect(302, `/oauth/consent?request=${encodeURIComponent(id)}`);
      } catch (e) {
        if (e instanceof OAuthError) return back(e.error, e.description);
        throw e;
      }
    } catch (e) {
      next(e);
    }
  });

  r.post('/token', form, json, async (req, res) => {
    if (rateLimited(req, res, 'token')) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const clientId = clientIdOf(req);
      const tokens = await withSystemScope('oauth token', async (db) => {
        if (!clientId || !(await getStoredClient(db, clientId))) throw new OAuthError('invalid_client', 'Unknown client', 401);
        const resourceRaw = single(body.resource, 'resource');
        const resource = resourceRaw === null ? null : canonicalResource(resourceRaw);
        if (resourceRaw !== null && !resource) throw new OAuthError('invalid_target', 'resource must be an absolute URI without a fragment');
        const phase = oauthPhase();
        // N4: every connection made here has ended; Claude and ChatGPT answer invalid_grant by asking to reconnect.
        if (phase === 'off') throw new OAuthError('invalid_grant', movedDescription(originFor(req)));
        if (body.grant_type === 'authorization_code' && phase !== 'open') throw new OAuthError('unsupported_grant_type', movedDescription(originFor(req)));
        if (body.grant_type === 'authorization_code')
          return exchangeCode(db, { code: body.code, clientId, redirectUri: body.redirect_uri, verifier: body.code_verifier, resource });
        if (body.grant_type === 'refresh_token') return refresh(db, { token: body.refresh_token, clientId, scope: body.scope, resource });
        throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
      });
      noStore(res);
      res.json(tokens);
    } catch (e) {
      oauthError(res, e);
    }
  });

  r.post('/revoke', form, json, async (req, res) => {
    if (rateLimited(req, res, 'token')) return;
    try {
      await withSystemScope('oauth token', (db) => revokeToken(db, (req.body ?? {}).token, clientIdOf(req)));
      noStore(res);
      res.status(200).json({});
    } catch (e) {
      oauthError(res, e);
    }
  });

  return r;
}

// ── Signed-in endpoints (/api), used by the consent page and Settings ──

export const oauthApiRoutes = Router();

/** Whether the one-step Suite section applies to this user: on, and the account is linked to the core. */
async function suiteFor(db: Db, userId: string) {
  const cfg = oneStepConfig();
  if (!cfg) return null;
  const link = await identity.coreLinkOf(db, userId);
  return link?.external_sub ? cfg : null;
}

async function requestInfo(db: Db, id: string, origin: string, userId: string): Promise<OAuthConsentInfo> {
  if (oauthPhase() !== 'open') throw new HttpError(410, movedDescription(origin), 'connector_moved');
  const r = await openRequest(db, id);
  if (!r) throw new HttpError(404, 'This request has expired or was already answered. Go back to the app and connect again.');
  const client = await getStoredClient(db, r.client_id);
  if (!client) throw new HttpError(404, 'This app is no longer registered. Go back to the app and connect again.');
  const host = (u: string | null) => {
    try {
      return u ? new URL(u).host : null;
    } catch {
      return null;
    }
  };
  const suite = await suiteFor(db, userId);
  let suiteInfo: OAuthConsentInfo['suite'];
  if (suite) {
    const st = await grantStatus(userId);
    suiteInfo = {
      mode: suite.mode,
      apps: suite.apps.map((a) => ({ id: a.id, name: a.label, access: 'write' as const, ...(st.connected ? { granted: !st.off.includes(a.id) } : {}) })),
      connected: st.connected,
      accountAppsUrl: coreAppsUrl(),
    };
  }
  return {
    ...(suiteInfo ? { suite: suiteInfo } : {}),
    client: { id: client.id, name: client.name, kind: client.kind, uri: client.clientUri, idHost: client.kind === 'cimd' ? host(client.id) : null, verifiedName: verifiedForRequest(client.redirectUris, r.redirect_uri) },
    redirectHost: host(r.redirect_uri) ?? '',
    scopes: scopeList(r.scopes),
    resource: r.resource,
    origin,
  };
}

/**
 * CSRF for the consent decision. A web-session (cookie) request has already passed the exact-origin and double-submit
 * token checks (server/identity/authenticate.ts csrfRefusal); a bearer request can't be forged cross-site. On top of
 * that, any browser request that names another origin is refused here: the decision now also starts the Suite grant
 * at the core (single screen: no core screen follows).
 */
function sameOriginOnly(req: Request) {
  const refuse = () => new HttpError(403, 'Cross-site request refused', 'csrf');
  if (req.headers['sec-fetch-site'] === 'cross-site') throw refuse();
  const origin = req.headers.origin;
  if (origin === undefined) return; // not a browser, or a browser that sends Origin only cross-origin (then Sec-Fetch-Site)
  let host: string | null = null;
  try {
    host = new URL(origin).host;
  } catch {
    host = null; // "null" (sandboxed frame, data: URL) and junk
  }
  // The page's own origin: PUBLIC_URL, or the host the request came to (the old hosts still serve the consent page).
  if (!host || (origin !== originFor(req) && host !== req.get('host'))) throw refuse();
}

oauthApiRoutes.get(
  '/oauth/requests/:id',
  // A pending request belongs to no user until it is answered, so the consent screen reads and answers it in a system
  // scope; the signed-in user is passed explicitly.
  h((req) => withSystemScope('oauth consent', (db) => requestInfo(db, param(req, 'id'), originFor(req), req.user.id))),
);

oauthApiRoutes.post(
  '/oauth/requests/:id',
  h((req) =>
    withSystemScope('oauth consent', async (db) => {
      if (oauthPhase() !== 'open') throw new HttpError(410, movedDescription(originFor(req)), 'connector_moved');
      sameOriginOnly(req);
      const id = param(req, 'id');
      const r = await openRequest(db, id);
      if (!r) throw new HttpError(404, 'This request has expired or was already answered. Go back to the app and connect again.');
      const origin = originFor(req);
      const body = (req.body ?? {}) as { allow?: unknown; scopes?: unknown; suiteApps?: unknown };
      if (body.allow !== true) {
        await denyRequest(db, id);
        return { redirect: withParams(r.redirect_uri, { error: 'access_denied', error_description: 'The user declined', state: r.state, iss: origin }) };
      }
      // The user may allow less than was asked (e.g. read only), never more.
      const asked = scopeList(r.scopes);
      const chosen = Array.isArray(body.scopes) ? parseScopes(body.scopes.filter((s) => typeof s === 'string').join(' ')) : asked;
      const granted = chosen.filter((s) => asked.includes(s)) as Scope[];
      if (!granted.length) throw new HttpError(400, 'Choose at least one permission');
      // One-step consent: the ticked Suite apps go through the core first; the gateway callback answers this request
      // afterwards (finishOAuthRequest), whatever happened at the core. Nothing ticked: the core is not called.
      const suite = await suiteFor(db, req.user.id);
      const ticked = suite && Array.isArray(body.suiteApps) ? suite.apps.map((a) => a.id).filter((a) => (body.suiteApps as unknown[]).includes(a)) : [];
      if (suite && ticked.length) {
        // Single screen: the core grant is replaced by exactly this set (core v1.16.4). Two screens: only these are
        // asked for; earlier core grants stay (unticking never revokes there), the others are stored 'off'.
        const { url } = startConnect(req.user.id, { apps: ticked, then: { requestId: r.id, scopes: granted, origin } });
        return { redirect: url, suite: true };
      }
      if (suite?.mode === 'single' && Array.isArray(body.suiteApps) && (await grantStatus(req.user.id)).connected) {
        // Single screen, every app unticked by someone already connected: the page showed their current apps ticked,
        // so this takes the Suite access away (revoked at the core), as an unticked app there always does.
        await disconnect(req.user.id, suite);
      }
      try {
        const code = await approveRequest(db, r, req.user.id, granted);
        return { redirect: withParams(r.redirect_uri, { code, state: r.state, iss: origin }) };
      } catch (e) {
        if (e instanceof OAuthError) throw new HttpError(e.status === 409 ? 409 : 400, e.description);
        throw e;
      }
    }),
  ),
);

/**
 * One-step consent, after the core (server/routes/mcpGateway.ts callback): answer the pending request as the user
 * allowed it, and return the AI app's redirect (code, state, iss). Null when the request expired or was answered
 * meanwhile (another tab), or our AS is closed.
 */
export async function finishOAuthRequest(then: OAuthContinuation, userId: string): Promise<string | null> {
  if (oauthPhase() !== 'open') return null;
  return withSystemScope('oauth consent', async (db) => {
    const r = await openRequest(db, then.requestId);
    if (!r) return null;
    const asked = scopeList(r.scopes);
    const scopes = parseScopes(then.scopes.join(' ')).filter((s) => asked.includes(s));
    if (!scopes.length) return null;
    try {
      const code = await approveRequest(db, r, userId, scopes);
      return withParams(r.redirect_uri, { code, state: r.state, iss: then.origin });
    } catch (e) {
      if (e instanceof OAuthError) return null;
      throw e;
    }
  });
}

oauthApiRoutes.get(
  '/me/connected-apps',
  h((req): Promise<ConnectedApp[]> => withAccountScope(req.user.id, (db) => connectedApps(db, req.user.id))),
);

oauthApiRoutes.delete(
  '/me/connected-apps/:clientId',
  h(async (req) => {
    const n = await withAccountScope(req.user.id, (db) => revokeClientForUser(db, req.user.id, param(req, 'clientId')));
    if (!n) throw new HttpError(404, 'That app isn’t connected');
    return { ok: true };
  }),
);

/**
 * The reconnect prompt (ADR-082 N2–N4): GET /api/me carries this. `needed` while MCP_AS=core and the user still has a
 * live connection made with our own /oauth; the web shows a banner and a notice in Settings → Connected apps.
 */
export async function connectorReconnect(req: Request): Promise<ConnectorReconnect> {
  const userId = req.user.id;
  const origin = originFor(req);
  const as = mcpAs();
  const appsUrl = as === 'own' ? null : coreAppsUrl();
  const connectorUrl = mcpResourceId(resourceFor(origin));
  if (as !== 'core') return { needed: false, endDate: null, appsUrl, connectorUrl };
  const end = mcpAsSetting() === 'core' ? oauthEndDate() : null;
  let needed = false;
  try {
    needed = (await withAccountScope(userId, (db) => connectedApps(db, userId))).length > 0;
  } catch (err) {
    log.warn('connector reconnect check failed', { err: err instanceof Error ? err.message : String(err) });
  }
  return { needed, endDate: end ? end.toISOString() : null, appsUrl, connectorUrl };
}
