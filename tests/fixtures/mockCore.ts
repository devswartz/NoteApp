// A stand-in for the Universal Core: panva oidc-provider 9.x configured like the core spike
// (docs/design/core-auth-migration.md §8). For tests and CI only.
//
//   ES256 keys (generated per run), PKCE required (S256 only), `sub` a UUID, acr/amr in the ID token,
//   JWT access tokens (RFC 9068) with `org`, `role`, `ent`; refresh tokens only for offline_access with
//   prompt=consent, rotated; back-channel logout; DCR + resource indicators for AI connectors (aud = <app>/mcp);
//   plus the core's /orgs endpoint and helpers to sign logout tokens and webhooks.
//
// Interactions are completed automatically for the account named by login_hint (email) or the default account,
// (login_hint may also be a sub), so tests drive the whole flow with plain HTTP (see `Browser` below).
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import Provider from 'oidc-provider';

export interface MockAccount {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  /** Active org and app role (go into access tokens). */
  org?: string;
  role?: string;
  ent?: string[];
  /** Full memberships, served by GET /orgs. */
  orgs?: { id: string; name: string; role: string }[];
}

export interface MockCoreOptions {
  /** The app's origin, for the web client's redirect and back-channel URIs (e.g. http://localhost:5173). */
  appOrigin: string;
  /** The MCP resource (aud of connector tokens). Default `${appOrigin}/mcp`. */
  mcpResource?: string;
  webClientId?: string;
  webClientSecret?: string;
  nativeClientId?: string;
  /** API audience of web/native access tokens. */
  audience?: string;
}

export const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const API_RESOURCE = 'urn:notivelo:api';

export async function startMockCore(opts: MockCoreOptions) {
  const webClientId = opts.webClientId ?? 'notivelo-web';
  const webClientSecret = opts.webClientSecret ?? crypto.randomBytes(24).toString('base64url');
  const nativeClientId = opts.nativeClientId ?? 'notivelo-native';
  const audience = opts.audience ?? 'notivelo';
  const mcpResource = opts.mcpResource ?? `${opts.appOrigin}/mcp`;

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = crypto.randomBytes(8).toString('hex');
  const jwk = { ...(privateKey.export({ format: 'jwk' }) as Record<string, string>), kid, alg: 'ES256', use: 'sig' };

  const accounts = new Map<string, MockAccount>();
  let defaultSub: string | null = null;
  /** Access-token lifetimes per client (the BFF's are short). */
  const ttl = { web: 300, native: 900, mcp: 3600 };

  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const provider = new Provider(issuer, {
    clients: [
      {
        client_id: webClientId,
        client_secret: webClientSecret,
        redirect_uris: [`${opts.appOrigin}/auth/callback`],
        post_logout_redirect_uris: [`${opts.appOrigin}/login`],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
        id_token_signed_response_alg: 'ES256',
        backchannel_logout_uri: `${opts.appOrigin}/api/auth/oidc/backchannel-logout`,
        backchannel_logout_session_required: true,
      },
      {
        client_id: nativeClientId,
        application_type: 'native',
        redirect_uris: ['com.devswartz.notivelo:/oauth/callback', 'notivelo://oauth/callback', 'http://127.0.0.1/oauth/callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        id_token_signed_response_alg: 'ES256',
      },
    ],
    clientDefaults: { id_token_signed_response_alg: 'ES256', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    jwks: { keys: [jwk] },
    cookies: { keys: [crypto.randomBytes(16).toString('hex')] },
    pkce: { required: () => true },
    scopes: ['openid', 'offline_access', 'email', 'profile', 'notes:read', 'notes:write'],
    claims: { openid: ['sub', 'acr', 'amr', 'auth_time', 'sid'], email: ['email', 'email_verified'], profile: ['name'] },
    conformIdTokenClaims: false,
    rotateRefreshToken: true,
    acrValues: ['urn:core:loa:pwd'],
    ttl: {
      AccessToken: (_ctx: unknown, _token: unknown, client: { clientId: string }) => (client.clientId === webClientId ? ttl.web : ttl.native),
      RefreshToken: () => 60 * 86400,
      IdToken: 3600,
      AuthorizationCode: 120,
      Interaction: 600,
      Session: 86400,
      Grant: 90 * 86400,
    },
    features: {
      devInteractions: { enabled: false },
      backchannelLogout: { enabled: true },
      revocation: { enabled: true },
      introspection: { enabled: true },
      rpInitiatedLogout: { enabled: true },
      registration: { enabled: true },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => API_RESOURCE,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx: unknown, resource: string, client: { clientId: string }) => {
          const jwtFormat = { accessTokenFormat: 'jwt' as const, jwt: { sign: { alg: 'ES256' as const } } };
          if (resource === API_RESOURCE)
            return { scope: 'openid email profile offline_access', audience, accessTokenTTL: client.clientId === webClientId ? ttl.web : ttl.native, ...jwtFormat };
          if (resource === mcpResource) return { scope: 'notes:read notes:write', audience: mcpResource, accessTokenTTL: ttl.mcp, ...jwtFormat };
          throw new Provider.errors.InvalidTarget();
        },
      },
    },
    extraTokenClaims: async (_ctx: unknown, token: { accountId?: string; kind?: string }) => {
      const a = token.accountId ? accounts.get(token.accountId) : undefined;
      if (!a || token.kind !== 'AccessToken') return undefined;
      return { ...(a.org ? { org: a.org } : {}), ...(a.role ? { role: a.role } : {}), ...(a.ent ? { ent: a.ent } : {}) };
    },
    findAccount: async (_ctx: unknown, id: string) => {
      const a = accounts.get(id);
      if (!a) return undefined;
      return { accountId: id, claims: async () => ({ sub: a.sub, email: a.email, email_verified: a.email_verified, name: a.name }) };
    },
    interactions: { url: (_ctx: unknown, interaction: { uid: string }) => `/interaction/${interaction.uid}` },
  } as never);
  provider.proxy = false;

  /** Finish any interaction at once: log in the hinted (or default) account and grant what was asked. */
  async function autoInteraction(req: http.IncomingMessage, res: http.ServerResponse) {
    const details = (await provider.interactionDetails(req, res)) as unknown as {
      params: Record<string, string>;
      prompt: { name: string; details: { missingOIDCScope?: string[]; missingOIDCClaims?: string[]; missingResourceScopes?: Record<string, string[]> } };
      grantId?: string;
      session?: { accountId?: string };
    };
    const hint = details.params.login_hint;
    const account = (hint ? accounts.get(hint) : undefined) ?? [...accounts.values()].find((a) => a.email === hint) ?? (defaultSub ? accounts.get(defaultSub) : undefined);
    if (!account) {
      res.writeHead(400).end('no account');
      return;
    }
    const grant = details.grantId ? await provider.Grant.find(details.grantId) : new provider.Grant({ accountId: account.sub, clientId: details.params.client_id });
    const pd = details.prompt.details;
    if (pd.missingOIDCScope) grant!.addOIDCScope(pd.missingOIDCScope.join(' '));
    if (pd.missingOIDCClaims) grant!.addOIDCClaims(pd.missingOIDCClaims);
    for (const [indicator, scopes] of Object.entries(pd.missingResourceScopes ?? {})) grant!.addResourceScope(indicator, scopes.join(' '));
    const grantId = await grant!.save();
    await provider.interactionFinished(
      req,
      res,
      { login: { accountId: account.sub, acr: 'urn:core:loa:pwd', amr: ['pwd'] }, consent: { grantId } },
      { mergeWithLastSubmission: false },
    );
  }

  const pubJwk = publicKey;
  const handler = provider.callback();
  server.on('request', (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    if (url.pathname.startsWith('/interaction/')) {
      autoInteraction(req, res).catch((e) => {
        res.writeHead(500).end(String(e));
      });
      return;
    }
    if (url.pathname === '/orgs') {
      const auth = req.headers.authorization ?? '';
      try {
        const c = jwt.verify(auth.slice(7), pubJwk, { algorithms: ['ES256'], issuer }) as { sub: string };
        const a = accounts.get(c.sub);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ orgs: a?.orgs ?? [] }));
      } catch {
        res.writeHead(401).end();
      }
      return;
    }
    handler(req, res);
  });

  function addAccount(p: Partial<MockAccount> & { email: string }): MockAccount {
    const a: MockAccount = { sub: p.sub ?? crypto.randomUUID(), email_verified: true, name: p.email.split('@')[0], ...p };
    accounts.set(a.sub, a);
    defaultSub ??= a.sub;
    return a;
  }

  /** Sign a token as the core would (logout tokens, forged-claims tests). */
  function sign(payload: Record<string, unknown>, opt: { typ?: string; expiresIn?: number } = {}) {
    return jwt.sign({ iss: issuer, iat: Math.floor(Date.now() / 1000), jti: crypto.randomUUID(), ...payload }, privateKey, {
      algorithm: 'ES256',
      keyid: kid,
      ...(opt.expiresIn ? { expiresIn: opt.expiresIn } : {}),
      header: { alg: 'ES256', kid, ...(opt.typ ? { typ: opt.typ } : {}) },
    });
  }

  function logoutToken(p: { sub?: string; sid?: string; aud?: string }) {
    return sign({ aud: p.aud ?? webClientId, events: { [BACKCHANNEL_EVENT]: {} }, ...(p.sub ? { sub: p.sub } : {}), ...(p.sid ? { sid: p.sid } : {}) }, { typ: 'logout+jwt', expiresIn: 120 });
  }

  /** An access token for the API as the core would issue it (aud notivelo, typ at+jwt). */
  function accessToken(a: MockAccount, extra: Record<string, unknown> = {}, aud = audience) {
    return sign({ sub: a.sub, aud, client_id: nativeClientId, scope: 'openid email profile offline_access', ...(a.org ? { org: a.org } : {}), ...(a.role ? { role: a.role } : {}), ...(a.ent ? { ent: a.ent } : {}), ...extra }, { typ: 'at+jwt', expiresIn: 900 });
  }

  function signWebhook(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
    return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  }

  async function close() {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }

  return { issuer, provider, webClientId, webClientSecret, nativeClientId, audience, mcpResource, ttl, accounts, addAccount, sign, logoutToken, accessToken, signWebhook, close };
}

export type MockCore = Awaited<ReturnType<typeof startMockCore>>;

/**
 * A tiny cookie-keeping "browser": follows redirects by hand, keeps cookies per host:port, maps one origin to
 * another (the app's PUBLIC_URL → the test server), and stops at a URL a predicate picks (e.g. a custom scheme).
 */
export class Browser {
  jar = new Map<string, Map<string, string>>();
  constructor(private readonly aliases: Record<string, string> = {}) {}

  private real(u: string): string {
    for (const [from, to] of Object.entries(this.aliases)) if (u.startsWith(from)) return to + u.slice(from.length);
    return u;
  }
  cookies(origin: string): Map<string, string> {
    const key = new URL(this.real(origin)).host;
    let m = this.jar.get(key);
    if (!m) this.jar.set(key, (m = new Map()));
    return m;
  }
  cookieHeader(origin: string) {
    return [...this.cookies(origin)].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  private store(origin: string, res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || !value;
      if (expired) this.cookies(origin).delete(name);
      else this.cookies(origin).set(name, value);
    }
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const target = this.real(url);
    const headers = new Headers(init.headers);
    const ck = this.cookieHeader(target);
    if (ck) headers.set('cookie', ck);
    const res = await fetch(target, { ...init, headers, redirect: 'manual' });
    this.store(target, res);
    return res;
  }

  /** GET `url` and follow redirects until `stop(url)` or a non-redirect. Returns the final URL (unresolved alias) and response. */
  async navigate(url: string, stop: (u: string) => boolean = () => false, max = 20): Promise<{ url: string; res: Response | null }> {
    let current = url;
    for (let i = 0; i < max; i++) {
      if (stop(current) || !/^https?:/.test(current)) return { url: current, res: null };
      const res = await this.fetch(current);
      const loc = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !loc) return { url: current, res };
      current = new URL(loc, current).toString();
    }
    throw new Error('too many redirects');
  }
}
