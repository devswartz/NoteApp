// A stand-in for the Universal Core: panva oidc-provider 9.16 configured to the core ↔ Notivelo contract v0
// (Church-Platform docs/09-design/implementation/core-notivelo-contract-v0.md; its §9 checklist, point by point).
// For tests and CI only.
//
//   1. Audiences are absolute URIs: <app>/api for web and native, <app>/mcp for connectors (RFC 8707 resource).
//   2. No org, role or ent claims in Notivelo tokens. Memberships, entitlements and accounts come from
//      GET /v1/memberships, /v1/entitlements and /v1/accounts/{sub} (contract §5 shapes) behind a client_credentials
//      token whose aud is <issuer>/v1.
//   3. Org-scoped tokens (other apps) use org_role (string), roles (array), ent (array): `orgScopedAccessToken`.
//   4. sid in ID tokens and web/native access tokens; logout tokens with backchannel_logout_session_required;
//      no sid in MCP tokens. (The native client also registers our back-channel URI; contract review R5.)
//   5. No email in any access token; userinfo refuses audience-bound tokens (the library does this).
//   6. Lifetimes: web 300 s, native 900 s, MCP 900 s, through getResourceServerInfo(ctx, resource, client).
//   7. Webhooks: `sendWebhook` posts the §6 envelope with the new type names and Core-Signature (several v1 allowed).
//   8. Connectors: CIMD (ack draft-03), DCR leniency, scope expansion, refresh tokens without offline_access,
//      no reuse grace (the library revokes the grant on any reuse).
//   9. Native client: application_type native, the three redirect URIs (loopback with any port).
//  10. Issuer is a bare origin; discovery at both well-known paths (library default).
//
// Interactions are completed automatically for the account named by login_hint (email or sub) or the default
// account, so tests drive the whole flow with plain HTTP (see `Browser` below).
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import Provider from 'oidc-provider';
import { createDirectory } from './mockCoreDirectory.ts';

export interface MockMembership {
  org: string;
  org_kind?: 'team' | 'personal';
  org_name?: string;
  status?: 'active' | 'suspended' | 'deleting';
  org_role?: 'owner' | 'admin' | 'member' | 'guest';
  roles?: string[];
  membership_version?: number;
  app_installation?: 'enabled' | 'disabled';
}

export interface MockAccount {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  status?: 'active' | 'suspended' | 'deleting' | 'deleted';
  /** Tests: the answer of GET /v1/accounts/{sub} carries no status. */
  statusOmitted?: boolean;
  /** Sent as `account_version` by GET /v1/accounts/{sub} when set. */
  account_version?: number;
  verified_by?: 'mailbox_proof' | 'owner_attested' | 'imported_unproven';
  /** The pending deletion, as GET /v1/accounts/{sub} shows it during the wait or a hold. */
  deletion?: { id: string; final_at: string } | null;
  /** Served by GET /v1/memberships?sub= (contract §5). */
  memberships?: MockMembership[];
}

export interface MockEntitlements {
  plan: string;
  version: number;
  values: Record<string, boolean | number | string>;
}

export interface MockCoreOptions {
  /** The app's origin, for redirect, back-channel and resource URIs (e.g. http://localhost:5173). */
  appOrigin: string;
  /** API audience of web/native access tokens. Default `${appOrigin}/api`. */
  audience?: string;
  /** The MCP resource (aud of connector tokens). Default `${appOrigin}/mcp`. */
  mcpResource?: string;
  webClientId?: string;
  webClientSecret?: string;
  nativeClientId?: string;
  /**
   * The public JWK of Notivelo's `notivelo-core` service client (private_key_jwt, ES256; core-service-tokens contract).
   * When given, the client is registered with client_credentials for the /v1 resource and the scopes
   * core:orgs.read core:members.read core:orgs.write core:accounts.lifecycle.
   */
  serviceJwk?: Record<string, unknown>;
  serviceClientId?: string;
  /** GET /v1/memberships?sub= for an unknown sub answers 200 with an empty list (contract §3.2) instead of 404. */
  unknownSubEmpty?: boolean;
  /** A core without GET /v1/accounts/{sub} (before the v1.13.x patch): it answers 404 for every account. */
  noAccountsEndpoint?: boolean;
  /**
   * False: the web client may not use client_credentials (core-v1.13, e.g. the staging core: service tokens need
   * private_key_jwt, so only `notivelo-core` gets one). Default true (the legacy service token).
   */
  webClientCredentials?: boolean;
}

export const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
/** The core's connector scopes for Notivelo (core-v1.12 design §3.2); `notes:*` are permanent aliases (ADR-082 §4). */
const MCP_SCOPES = ['notivelo:read', 'notivelo:write'];
const MCP_SCOPE_ALIAS: Record<string, string> = { 'notes:read': 'notivelo:read', 'notes:write': 'notivelo:write', 'notivelo:read': 'notivelo:read', 'notivelo:write': 'notivelo:write' };
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//;

/**
 * Connector scope rules (design §3.2): the old names map to the new ones, unknown ignored, none → notivelo:read,
 * notivelo:write implies notivelo:read. Tokens carry only the new names.
 */
export function expandMcpScope(scope: string | undefined | null): string {
  const asked = new Set((scope ?? '').split(/\s+/).map((s) => MCP_SCOPE_ALIAS[s]).filter(Boolean));
  if (asked.has('notivelo:write')) asked.add('notivelo:read');
  if (!asked.size) asked.add('notivelo:read');
  return MCP_SCOPES.filter((s) => asked.has(s)).join(' ');
}

async function readRaw(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startMockCore(opts: MockCoreOptions) {
  const webClientId = opts.webClientId ?? 'notivelo-web';
  const webClientSecret = opts.webClientSecret ?? crypto.randomBytes(24).toString('base64url');
  const nativeClientId = opts.nativeClientId ?? 'notivelo-native';
  const audience = opts.audience ?? `${opts.appOrigin}/api`;
  const mcpResource = opts.mcpResource ?? `${opts.appOrigin}/mcp`;
  const firstParty = new Set([webClientId, nativeClientId]);
  /** `prompt=create` support (off by default), and the prompt of every authorization that asked for it. */
  const signup = { promptCreate: false, refuse: false as boolean | 'all', cancel: false, iss: '', seen: [] as string[] };

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = crypto.randomBytes(8).toString('hex');
  const jwk = { ...(privateKey.export({ format: 'jwk' }) as Record<string, string>), kid, alg: 'ES256', use: 'sig' };

  const accounts = new Map<string, MockAccount>();
  const entitlements = new Map<string, MockEntitlements>();
  /** CIMD documents the mock "fetches" (URL → document): tests can't serve https. */
  const cimdDocs = new Map<string, Record<string, unknown>>();
  let defaultSub: string | null = null;
  /** Access-token lifetimes per client class (contract §4). */
  const ttl = { web: 300, native: 900, mcp: 900 };
  /** Calls to /v1 (tests count them). */
  const apiCalls: string[] = [];
  /** The client_id of the token behind each accepted /v1 call, in order (which service client was used). */
  const apiClients: string[] = [];
  /** POSTs to /token (any grant; tests count refreshes). */
  const tokenCalls = { count: 0 };

  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  // 10. A bare origin, no path.
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const coreApi = `${issuer}/v1`;

  const provider = new Provider(issuer, {
    clients: [
      {
        client_id: webClientId,
        client_secret: webClientSecret,
        redirect_uris: [`${opts.appOrigin}/auth/callback`],
        post_logout_redirect_uris: [`${opts.appOrigin}/login`],
        // client_credentials: the same client is our service client for /v1 (contract §5).
        grant_types: ['authorization_code', 'refresh_token', ...(opts.webClientCredentials === false ? [] : ['client_credentials'])],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
        id_token_signed_response_alg: 'ES256',
        backchannel_logout_uri: `${opts.appOrigin}/api/auth/oidc/backchannel-logout`,
        backchannel_logout_session_required: true,
      },
      ...(opts.serviceJwk
        ? [
            {
              // The org directory's service client (contract v0.4.1 §1): private_key_jwt, client_credentials only.
              client_id: opts.serviceClientId ?? 'notivelo-core',
              token_endpoint_auth_method: 'private_key_jwt',
              token_endpoint_auth_signing_alg: 'ES256',
              jwks: { keys: [opts.serviceJwk] },
              grant_types: ['client_credentials'],
              response_types: [],
              redirect_uris: [],
            },
          ]
        : []),
      {
        // 9. The native public client.
        client_id: nativeClientId,
        application_type: 'native',
        redirect_uris: ['http://127.0.0.1/oauth/callback', 'com.devswartz.notivelo:/oauth/callback', 'notivelo://oauth/callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        id_token_signed_response_alg: 'ES256',
        // 4. With session_required the library puts sid in the ID token (client.includeSid()), and the server that
        // enforces native tokens hears about logouts. Contract review R5 asks the core to register it like this.
        backchannel_logout_uri: `${opts.appOrigin}/api/auth/oidc/backchannel-logout`,
        backchannel_logout_session_required: true,
      },
    ],
    clientDefaults: { id_token_signed_response_alg: 'ES256', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    jwks: { keys: [jwk] },
    cookies: { keys: [crypto.randomBytes(16).toString('hex')] },
    pkce: { required: () => true },
    scopes: ['openid', 'offline_access', 'email', 'profile', ...MCP_SCOPES],
    claims: { openid: ['sub', 'acr', 'amr', 'auth_time', 'sid'], email: ['email', 'email_verified'], profile: ['name'] },
    conformIdTokenClaims: false,
    // 8. Every use rotates; any reuse revokes the grant (library behaviour, no grace).
    rotateRefreshToken: true,
    acrValues: ['aal1', 'aal2', 'aal3'],
    // 8. Connectors always get a refresh token (no offline_access needed); first-party clients need offline_access.
    issueRefreshToken: async (_ctx: unknown, client: { clientId: string; grantTypeAllowed: (g: string) => boolean }, code: { scopes: Set<string> }) => {
      if (!client.grantTypeAllowed('refresh_token')) return false;
      return !firstParty.has(client.clientId) || code.scopes.has('offline_access');
    },
    ttl: {
      AccessToken: (_ctx: unknown, _token: unknown, client: { clientId: string }) => (client.clientId === webClientId ? ttl.web : ttl.native),
      // 60 d sliding for first-party clients, 30 d idle for connectors (contract §4).
      RefreshToken: (_ctx: unknown, _token: unknown, client: { clientId: string }) => (firstParty.has(client.clientId) ? 60 : 30) * 86400,
      ClientCredentials: 300,
      IdToken: 300,
      AuthorizationCode: 120,
      Interaction: 600,
      Session: 86400,
      Grant: 365 * 86400,
    },
    features: {
      devInteractions: { enabled: false },
      backchannelLogout: { enabled: true },
      revocation: { enabled: true },
      introspection: { enabled: true },
      rpInitiatedLogout: { enabled: true },
      registration: { enabled: true },
      clientCredentials: { enabled: true },
      // 8. CIMD, cached per max-age clamped to [300 s, 1 d] (Notivelo's own rule).
      clientIdMetadataDocument: { enabled: true, ack: 'draft-03', cacheDuration: { min: 300, max: 86400 } },
      resourceIndicators: {
        enabled: true,
        defaultResource: (_ctx: unknown, client: { clientId: string }) => (firstParty.has(client.clientId) ? audience : undefined),
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx: unknown, resource: string, client: { clientId: string }) => {
          const jwtFormat = { accessTokenFormat: 'jwt' as const, jwt: { sign: { alg: 'ES256' as const } } };
          // 1, 6. API: first-party clients only; web 300 s, native 900 s.
          if (resource === audience && firstParty.has(client.clientId))
            return { scope: 'openid email profile offline_access', audience, accessTokenTTL: client.clientId === webClientId ? ttl.web : ttl.native, ...jwtFormat };
          if (resource === mcpResource) return { scope: MCP_SCOPES.join(' '), audience: mcpResource, accessTokenTTL: ttl.mcp, ...jwtFormat };
          // The core's own app API, for our service client (client_credentials).
          // The web client: its legacy service token (apps:read) and the user-bound /v1 token (ADR-080 option A:
          // core:orgs.manage, granted when the authorisation request named both resources).
          if (resource === coreApi && client.clientId === webClientId) return { scope: 'apps:read core:orgs.manage', audience: coreApi, accessTokenTTL: 300, ...jwtFormat };
          if (resource === coreApi && client.clientId === (opts.serviceClientId ?? 'notivelo-core'))
            return { scope: 'core:orgs.read core:members.read core:orgs.write core:accounts.lifecycle', audience: coreApi, accessTokenTTL: 300, ...jwtFormat };
          throw new Provider.errors.InvalidTarget();
        },
      },
    },
    // 4. sid in web and native access tokens (the library keeps it on the token model); never in MCP or service tokens.
    extraTokenClaims: async (_ctx: unknown, token: { kind?: string; clientId?: string; sid?: string; aud?: string | string[]; resourceServer?: { audience?: string } }) => {
      if (token.kind !== 'AccessToken' || !token.clientId || !firstParty.has(token.clientId)) return undefined;
      if ((token.resourceServer?.audience ?? token.aud) !== audience) return undefined;
      return token.sid ? { sid: token.sid } : undefined;
    },
    findAccount: async (_ctx: unknown, id: string) => {
      const a = accounts.get(id);
      if (!a) return undefined;
      // 5. These go to the ID token (and userinfo with an opaque token), never into access tokens.
      return { accountId: id, claims: async () => ({ sub: a.sub, email: a.email, email_verified: a.email_verified, name: a.name }) };
    },
    // Lets tests hand the library CIMD documents for https URLs without a TLS server.
    fetch: async (url: string | URL, init: RequestInit) => {
      const doc = cimdDocs.get(String(url));
      if (doc) return new Response(JSON.stringify(doc), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'max-age=600' } });
      return globalThis.fetch(url, init);
    },
    interactions: { url: (_ctx: unknown, interaction: { uid: string }) => `/interaction/${interaction.uid}` },
  } as never);
  provider.proxy = false;

  // 8. DCR leniency and the connector scope rules, as Koa middleware in front of the library (contract §8.2).
  provider.use(async (ctx: { redirect: (url: string) => void; path: string; method: string; req: http.IncomingMessage; request: { body?: unknown }; query: Record<string, string>; querystring: string; is: (t: string) => string | false; body?: unknown }, next: () => Promise<void>) => {
    // Sign-up straight from the app (OIDC "Initiating User Registration", `prompt=create`), switched on per test with
    // `signup.promptCreate`: discovery lists the value, and an authorization that asks for it is noted and continues
    // as the sign-in of the account just made (the real core shows its sign-up page first). Off (default): the library
    // refuses the unknown prompt, like a core that doesn't know it.
    // `signup.refuse`: a rolled-back core that still lists the value: the request comes back as invalid_request
    // (with `iss`, as oidc-provider sends it; `signup.iss` puts another one there). 'all': every authorization is
    // answered like that, whatever its prompt.
    // `signup.cancel`: the person goes back from the core's page ("Back to the app"): access_denied with state and iss.
    if (signup.cancel && ctx.path === '/auth') {
      signup.seen.push(ctx.query.prompt ?? '');
      const back = new URL(ctx.query.redirect_uri);
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('iss', signup.iss || issuer);
      back.searchParams.set('state', ctx.query.state ?? '');
      return void ctx.redirect(back.toString());
    }
    if (signup.refuse === 'all' && ctx.path === '/auth') {
      signup.seen.push(ctx.query.prompt ?? '');
      const back = new URL(ctx.query.redirect_uri);
      back.searchParams.set('error', 'invalid_request');
      back.searchParams.set('error_description', 'unsupported prompt value requested');
      back.searchParams.set('state', ctx.query.state ?? '');
      return void ctx.redirect(back.toString());
    }
    if (signup.promptCreate && ctx.path === '/auth' && (ctx.query.prompt ?? '').split(' ').includes('create')) {
      signup.seen.push(ctx.query.prompt);
      if (signup.refuse) {
        const back = new URL(ctx.query.redirect_uri);
        back.searchParams.set('error', 'invalid_request');
        back.searchParams.set('error_description', 'unsupported prompt value requested');
        back.searchParams.set('iss', signup.iss || issuer);
        back.searchParams.set('state', ctx.query.state ?? '');
        return void ctx.redirect(back.toString());
      }
      const rest = ctx.query.prompt.split(' ').filter((v) => v !== 'create').join(' ');
      const q = new URLSearchParams(ctx.querystring);
      if (rest) q.set('prompt', rest);
      else q.delete('prompt');
      ctx.querystring = q.toString();
    }
    if (ctx.path === '/.well-known/openid-configuration') {
      await next();
      if (signup.promptCreate && ctx.body && typeof ctx.body === 'object') ctx.body = { ...ctx.body, prompt_values_supported: ['none', 'login', 'consent', 'create'] };
      return;
    }
    if (ctx.path === '/reg' && ctx.method === 'POST' && ctx.is('application/json')) {
      const body = JSON.parse((await readRaw(ctx.req)) || '{}') as Record<string, unknown>;
      const redirects = Array.isArray(body.redirect_uris) ? (body.redirect_uris as string[]) : [];
      body.grant_types = ['authorization_code', 'refresh_token']; // e.g. Claude's jwt-bearer is dropped
      body.response_types = ['code'];
      body.token_endpoint_auth_method = 'none';
      delete body.client_secret;
      if (redirects.length && redirects.every((u) => LOOPBACK.test(u))) body.application_type = 'native';
      ctx.request.body = JSON.stringify(body);
    }
    if (ctx.path === '/auth' && ctx.query.resource === mcpResource) {
      ctx.querystring = new URLSearchParams({ ...ctx.query, scope: expandMcpScope(ctx.query.scope) }).toString();
    }
    if (ctx.path === '/token' && ctx.method === 'POST' && ctx.is('application/x-www-form-urlencoded')) {
      const form = new URLSearchParams(await readRaw(ctx.req));
      if (form.get('resource') === mcpResource && form.has('scope')) form.set('scope', expandMcpScope(form.get('scope')));
      ctx.request.body = form.toString();
    }
    await next();
  });

  /** Finish any interaction at once: log in the hinted (or default) account and grant what was asked. */
  async function autoInteraction(req: http.IncomingMessage, res: http.ServerResponse) {
    const details = (await provider.interactionDetails(req, res)) as unknown as {
      params: Record<string, string>;
      prompt: { name: string; details: { missingOIDCScope?: string[]; missingOIDCClaims?: string[]; missingResourceScopes?: Record<string, string[]> } };
      grantId?: string;
      session?: { accountId?: string };
    };
    const hint = details.params.login_hint;
    // No hint: the account already signed in at the core (SSO), as the real core continues its session.
    const sso = details.session?.accountId ? accounts.get(details.session.accountId) : undefined;
    const account = (hint ? accounts.get(hint) : undefined) ?? [...accounts.values()].find((a) => a.email === hint) ?? sso ?? (defaultSub ? accounts.get(defaultSub) : undefined);
    if (!account || account.status === 'suspended') {
      res.writeHead(400).end('no account');
      return;
    }
    const grant = details.grantId ? await provider.Grant.find(details.grantId) : new provider.Grant({ accountId: account.sub, clientId: details.params.client_id });
    const pd = details.prompt.details;
    if (pd.missingOIDCScope) grant!.addOIDCScope(pd.missingOIDCScope.join(' '));
    if (pd.missingOIDCClaims) grant!.addOIDCClaims(pd.missingOIDCClaims);
    for (const [indicator, scopes] of Object.entries(pd.missingResourceScopes ?? {}))
      grant!.addResourceScope(indicator, indicator === mcpResource ? expandMcpScope(scopes.join(' ')) : scopes.join(' '));
    const grantId = await grant!.save();
    await provider.interactionFinished(
      req,
      res,
      { login: { accountId: account.sub, acr: 'aal1', amr: ['pwd'] }, consent: { grantId } },
      { mergeWithLastSubmission: false },
    );
  }

  const json = (res: http.ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

  /** The orgs/memberships API (contract v0.4.1; tests/fixtures/mockCoreDirectory.ts). */
  const directory = createDirectory({ emailOf: (sub) => accounts.get(sub)?.email ?? null });
  /** Answer the next N /v1 calls with 401 (tests of the one-refresh-then-fail-closed rule). */
  const fail401 = { next: 0 };
  /** Tests: GET /v1/accounts/{sub} answers this status (e.g. 500, 403) while it is not 0. */
  const failAccounts = { status: 0 };

  // Account deletions (account contract v0.10 §2.5): GET /v1/deletions and POST …/confirm, scope core:accounts.lifecycle.
  interface MockDeletion {
    id: string;
    sub: string;
    deleted_at: string;
    erase_by: string;
    former_member_ids: Record<string, string>;
    /** Provisional (core 1.19.0): the erased account's personal org. Sent in the event and the list when set. */
    personal_org_id?: string;
    status: 'open' | 'confirmed' | 'cancelled';
    confirmed_at?: string;
    confirmBody?: unknown;
  }
  const lifecycle = {
    deletions: new Map<string, MockDeletion>(),
    /** Every confirm request as received (key = the Idempotency-Key header). */
    confirms: [] as Array<{ id: string; sub: string; key: string | null; body: unknown; status: number; replayed: boolean }>,
    /** Answer the next confirms with these statuses instead (e.g. [500, 500], [409]). */
    failConfirm: [] as number[],
    /** Answer the next GET /v1/deletions with these statuses instead. */
    failList: [] as number[],
  };
  /** A deletion task at the core for `sub` (open). */
  function addDeletion(sub: string, p: Partial<MockDeletion> = {}): MockDeletion {
    const deletedAt = new Date();
    const d: MockDeletion = {
      id: p.id ?? `del_${crypto.randomBytes(10).toString('hex')}`,
      sub,
      deleted_at: p.deleted_at ?? deletedAt.toISOString(),
      erase_by: p.erase_by ?? new Date(deletedAt.getTime() + 72 * 3600_000).toISOString(),
      former_member_ids: p.former_member_ids ?? {},
      ...(p.personal_org_id ? { personal_org_id: p.personal_org_id } : {}),
      status: p.status ?? 'open',
    };
    lifecycle.deletions.set(d.id, d);
    return d;
  }
  /** The account.deleted webhook for a deletion task. */
  function deletionEvent(d: MockDeletion) {
    return webhookEvent({
      type: 'account.deleted',
      subject: d.sub,
      data: {
        account_version: 7,
        deletion_id: d.id,
        deleted_at: d.deleted_at,
        erase_by: d.erase_by,
        former_member_ids: d.former_member_ids,
        ...(d.personal_org_id ? { personal_org_id: d.personal_org_id } : {}),
        confirm_url: `${coreApi}/accounts/${encodeURIComponent(d.sub)}/deletions/${d.id}/confirm`,
      },
    });
  }
  async function lifecycleHandler(req: http.IncomingMessage, res: http.ServerResponse, url: URL, scopes: string[]): Promise<boolean> {
    const confirm = /^\/v1\/accounts\/([^/]+)\/deletions\/([^/]+)\/confirm$/.exec(url.pathname);
    if (url.pathname !== '/v1/deletions' && !confirm) return false;
    if (!scopes.includes('core:accounts.lifecycle')) return json(res, 403, { error: 'insufficient_scope' }), true;
    if (!confirm) {
      if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' }), true;
      const failed = lifecycle.failList.shift();
      if (failed) return json(res, failed, { error: 'failed' }), true;
      const status = url.searchParams.get('status') ?? 'open';
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') ?? 50)));
      const offset = Number(url.searchParams.get('cursor') ?? 0) || 0;
      const all = [...lifecycle.deletions.values()].filter((d) => d.status === status);
      const page = all.slice(offset, offset + limit);
      return (
        json(res, 200, {
          deletions: page.map((d) => ({ id: d.id, sub: d.sub, deleted_at: d.deleted_at, erase_by: d.erase_by, former_member_ids: d.former_member_ids, ...(d.personal_org_id ? { personal_org_id: d.personal_org_id } : {}), status: d.status })),
          next_cursor: offset + limit < all.length ? String(offset + limit) : null,
        }),
        true
      );
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' }), true;
    const sub = decodeURIComponent(confirm[1]);
    const id = decodeURIComponent(confirm[2]);
    let body: unknown = null;
    try {
      body = JSON.parse(await readRaw(req));
    } catch {
      body = null;
    }
    const key = (req.headers['idempotency-key'] as string | undefined) ?? null;
    const record = (status: number, replayed = false) => lifecycle.confirms.push({ id, sub, key, body, status, replayed });
    const failed = lifecycle.failConfirm.shift();
    if (failed) return record(failed), json(res, failed, { error: failed === 409 ? 'deletion_not_open' : failed === 404 ? 'not_found' : 'failed' }), true;
    const d = lifecycle.deletions.get(id);
    if (!d || d.sub !== sub) return record(404), json(res, 404, { error: 'not_found' }), true;
    if (key !== d.id) return record(400), json(res, 400, { error: 'invalid_request', message: 'Idempotency-Key must be the deletion id' }), true;
    const answer = () => ({ id: d.id, app: 'notivelo', status: 'confirmed', confirmed_at: d.confirmed_at });
    if (d.status === 'confirmed' && JSON.stringify(d.confirmBody) === JSON.stringify(body)) {
      record(200, true);
      res.writeHead(200, { 'content-type': 'application/json', 'idempotent-replayed': 'true' }).end(JSON.stringify(answer()));
      return true;
    }
    if (d.status !== 'open') return record(409), json(res, 409, { error: 'deletion_not_open' }), true;
    const b = body as { result?: unknown; counts?: unknown; retained?: unknown } | null;
    const okCounts = (c: unknown) => !!c && typeof c === 'object' && Object.values(c as object).every((v) => Number.isInteger(v) && (v as number) >= 0);
    const valid =
      !!b &&
      ((b.result === 'no_data' && Object.keys(b).length === 1) ||
        (b.result === 'erased' && okCounts(b.counts) && Array.isArray(b.retained) && (b.retained as Array<{ class?: unknown }>).every((r) => r?.class === 'legal_hold' || r?.class === 'retention_policy')));
    if (!valid) return record(400), json(res, 400, { error: 'invalid_request' }), true;
    d.status = 'confirmed';
    d.confirmed_at = new Date().toISOString();
    d.confirmBody = body;
    record(200);
    return json(res, 200, answer()), true;
  }

  /** 2. The core's app API (contract §5), behind a client_credentials token for aud <issuer>/v1. */
  async function coreApiHandler(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const auth = req.headers.authorization ?? '';
    let claims: Record<string, unknown>;
    try {
      claims = jwt.verify(auth.slice(7), publicKey, { algorithms: ['ES256'], issuer, audience: coreApi }) as Record<string, unknown>;
    } catch {
      return json(res, 401, { error: 'invalid_token' });
    }
    if (fail401.next > 0) {
      fail401.next--;
      return json(res, 401, { error: 'invalid_token' });
    }
    apiCalls.push(`${req.method} ${url.pathname}${url.search}`.replace(/^GET /, ''));
    const clientId = String(claims.client_id ?? '');
    apiClients.push(clientId);
    const sub = String(claims.sub ?? '');
    const caller = { clientId, sub, scopes: String(claims.scope ?? '').split(/\s+/).filter(Boolean), user: !!sub && sub !== clientId && String(claims.scope ?? '').split(' ').includes('core:orgs.manage') };
    if (await lifecycleHandler(req, res, url, caller.scopes)) return;
    if (await directory.handle(req, res, url, caller)) return;
    if (url.pathname === '/v1/memberships') {
      const subQ = url.searchParams.get('sub') ?? '';
      const a = accounts.get(subQ);
      if (!a) {
        if (opts.unknownSubEmpty || directory.hasSub(subQ)) return json(res, 200, { sub: subQ, as_of: new Date().toISOString(), memberships: directory.membershipsOf(subQ) });
        return json(res, 404, { error: 'not_found' });
      }
      const memberships = [...(a.memberships ?? []).map((m) => ({
          org: m.org,
          org_kind: m.org_kind ?? 'team',
          org_name: m.org_name ?? null,
          status: m.status ?? 'active',
          org_role: m.org_role ?? 'member',
          roles: m.roles ?? ['notivelo.editor'],
          membership_version: m.membership_version ?? 1,
          app_installation: m.app_installation ?? 'enabled',
        })), ...directory.membershipsOf(a.sub)];
      return json(res, 200, { sub: a.sub, as_of: new Date().toISOString(), memberships });
    }
    if (url.pathname === '/v1/entitlements') {
      const orgs = url.searchParams.getAll('org');
      if (!orgs.length || orgs.length > 50) return json(res, 400, { error: 'invalid_request' });
      return json(res, 200, { entitlements: orgs.flatMap((org) => (entitlements.has(org) ? [{ org, app: 'notivelo', ...entitlements.get(org)! }] : [])) });
    }
    const m = /^\/v1\/accounts\/([^/]+)$/.exec(url.pathname);
    if (m) {
      if (failAccounts.status) return json(res, failAccounts.status, { error: 'unavailable' });
      const a = accounts.get(decodeURIComponent(m[1]));
      if (!a || opts.noAccountsEndpoint) return json(res, 404, { error: 'not_found' });
      // {sub, display_name, status, email, email_verified}; no email when the account has none.
      // `deletion` is in every answer: the request while the account waits or is held, else null.
      return json(res, 200, {
        sub: a.sub,
        display_name: a.name,
        ...(a.statusOmitted ? {} : { status: a.status ?? 'active' }),
        ...(a.email ? { email: a.email } : {}),
        email_verified: a.email_verified,
        ...(a.account_version === undefined ? {} : { account_version: a.account_version }),
        deletion: a.deletion ?? null,
      });
    }
    return json(res, 404, { error: 'not_found' });
  }

  const handler = provider.callback();
  server.on('request', (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    if (url.pathname.startsWith('/interaction/')) {
      autoInteraction(req, res).catch((e) => res.writeHead(500).end(String(e)));
      return;
    }
    if (url.pathname.startsWith('/v1/')) {
      coreApiHandler(req, res, url).catch((e) => res.writeHead(500).end(String(e)));
      return;
    }
    if (url.pathname === '/token' && req.method === 'POST') tokenCalls.count++;
    handler(req, res);
  });

  function addAccount(p: Partial<MockAccount> & { email: string }): MockAccount {
    const a: MockAccount = { sub: p.sub ?? crypto.randomUUID(), email_verified: true, name: p.email.split('@')[0], ...p };
    accounts.set(a.sub, a);
    defaultSub ??= a.sub;
    return a;
  }

  /** Replace an account's membership in `org` (or remove it with null), bumping membership_version. Returns it. */
  function setMembership(sub: string, org: string, m: Omit<MockMembership, 'org' | 'membership_version'> | null): number {
    const a = accounts.get(sub)!;
    const list = a.memberships ?? (a.memberships = []);
    const i = list.findIndex((x) => x.org === org);
    const version = (i >= 0 ? (list[i].membership_version ?? 1) : 0) + 1;
    if (i >= 0) list.splice(i, 1);
    if (m) list.push({ ...m, org, membership_version: version });
    return version;
  }

  function setEntitlements(org: string, e: Omit<MockEntitlements, 'version'> & { version?: number }): number {
    const version = e.version ?? (entitlements.get(org)?.version ?? 0) + 1;
    entitlements.set(org, { plan: e.plan, values: e.values, version });
    return version;
  }

  /** A user-bound /v1 token (ADR-080 option A: sub = the account, client_id = the web client, scope core:orgs.manage). */
  function userCoreToken(sub: string) {
    return sign({ sub, aud: coreApi, client_id: webClientId, scope: 'core:orgs.manage' }, { typ: 'at+jwt', expiresIn: 300 });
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

  /** A native access token for the API, shaped like contract §3 (aud <app>/api, sid, no email, no org). */
  function accessToken(a: MockAccount, extra: Record<string, unknown> = {}, aud = audience) {
    return sign(
      { sub: a.sub, aud, client_id: nativeClientId, scope: 'openid email profile offline_access', sid: `s-${a.sub.slice(0, 8)}`, acr: 'aal1', amr: ['pwd'], auth_time: Math.floor(Date.now() / 1000), ...extra },
      { typ: 'at+jwt', expiresIn: ttl.native },
    );
  }

  /** 3. An org-scoped token as another app would get it (Notivelo never requests one). */
  function orgScopedAccessToken(a: MockAccount, org: { org: string; org_role: string; roles: string[]; ent: string[]; membership_version: number }) {
    return accessToken(a, { ...org });
  }

  /**
   * An MCP connector token (design §3.3): aud <app>/mcp, no sid, no email. `extra` adds or overrides claims (e.g.
   * client_name, or a forged aud); `typ` overrides the header (null: none) for the strict-validation tests.
   */
  function mcpAccessToken(
    a: MockAccount,
    scope = 'notivelo:read notivelo:write',
    clientId = 'https://claude.ai/oauth/mcp-client-metadata',
    extra: Record<string, unknown> = {},
    typ: string | null = 'at+jwt',
  ) {
    return sign({ sub: a.sub, aud: mcpResource, client_id: clientId, scope, ...extra }, { ...(typ ? { typ } : {}), expiresIn: ttl.mcp });
  }

  /** `Core-Signature` for `body`: one v1 per secret (the core sends `v1=<new>,v1=<old>` while rotating). */
  function signWebhook(secrets: string | string[], body: string, t = Math.floor(Date.now() / 1000)) {
    const v1 = (Array.isArray(secrets) ? secrets : [secrets]).map((s) => `v1=${crypto.createHmac('sha256', s).update(`${t}.${body}`).digest('hex')}`);
    return `t=${t},${v1.join(',')}`;
  }

  let sequence = 0;
  /** The §6 envelope. */
  function webhookEvent(p: { type: string; subject: string; org?: string; data?: Record<string, unknown>; id?: string }) {
    return {
      id: p.id ?? `evt_${crypto.randomBytes(10).toString('hex')}`,
      type: p.type,
      specversion: '1.0',
      source: issuer,
      time: new Date().toISOString(),
      app: 'notivelo',
      ...(p.org ? { org: p.org } : {}),
      subject: p.subject,
      sequence: ++sequence,
      data: p.data ?? {},
    };
  }

  /** 7. POST a signed event to `url` (the app's /api/core/webhooks). Returns the HTTP status. */
  async function sendWebhook(url: string, secrets: string | string[], ev: ReturnType<typeof webhookEvent> | Record<string, unknown>, opt: { t?: number; signature?: string } = {}) {
    const raw = JSON.stringify(ev);
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'core-signature': opt.signature ?? signWebhook(secrets, raw, opt.t) }, body: raw });
    return res.status;
  }

  /** Register a CIMD document the library will "fetch" for `url` (must be https; client_id must equal it). */
  function addCimdDocument(url: string, doc: Record<string, unknown>) {
    cimdDocs.set(url, { client_id: url, ...doc });
  }

  async function close() {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }

  return {
    issuer,
    coreApi,
    provider,
    webClientId,
    webClientSecret,
    nativeClientId,
    audience,
    mcpResource,
    ttl,
    accounts,
    apiCalls,
    apiClients,
    tokenCalls,
    addAccount,
    setMembership,
    setEntitlements,
    sign,
    logoutToken,
    accessToken,
    orgScopedAccessToken,
    mcpAccessToken,
    signWebhook,
    webhookEvent,
    sendWebhook,
    addCimdDocument,
    signup,
    directory,
    fail401,
    failAccounts,
    userCoreToken,
    lifecycle,
    addDeletion,
    deletionEvent,
    close,
  };
}

export type MockCore = Awaited<ReturnType<typeof startMockCore>>;

/**
 * A tiny cookie-keeping "browser": follows redirects by hand, keeps cookies per host:port, maps one origin to
 * another (the app's PUBLIC_URL → the test server), and stops at a URL a predicate picks (e.g. a custom scheme).
 */
export class Browser {
  jar = new Map<string, Map<string, string>>();
  /** Send the CSRF cookie back as X-CSRF-Token on writes (as the web app does). Off to test the refusal. */
  csrf = true;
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
    // Like the web app (src/api.ts): a write sends the CSRF cookie back as X-CSRF-Token (server/identity/csrf.ts).
    const method = (init.method ?? 'GET').toUpperCase();
    const csrf = this.cookies(target).get('nv_csrf') ?? this.cookies(target).get('__Host-nv_csrf');
    if (this.csrf && csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers.has('x-csrf-token')) headers.set('x-csrf-token', csrf);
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
