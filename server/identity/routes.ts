// OIDC relying-party routes (docs/design/core-auth-migration.md §5.3–5.8). All answer 404 unless OIDC is on
// (AUTH_MODE=oidc|both and OIDC_ISSUER/OIDC_CLIENT_ID set).
//
//   GET  /api/auth/oidc/login?return=/path   web: start a core sign-in (BFF, code + PKCE, state + nonce)
//   GET  /auth/callback                      web: the core's redirect back (also /api/auth/oidc/callback for dev)
//   POST /api/auth/oidc/logout               web: end the cookie session; answers the core's end-session URL
//   POST /api/auth/oidc/backchannel-logout   core → us: logout_token (OIDC Back-Channel Logout 1.0)
//   POST /api/auth/oidc/link                 native: link/create the account for a core sign-in (bearer + ID token)
//   POST /api/core/webhooks                  core → us: signed membership/user events
import crypto from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import { db, now } from '../db.ts';
import { getUser } from '../auth.ts';
import { HttpError, h } from '../http.ts';
import { log } from '../log.ts';
import { originFor } from '../oauth/config.ts';
import { oidcEnabled, oidcHonoured, oidcSettings } from './config.ts';
import { CoreError, fetchOrgs, getDiscovery, tokenRequest, verifyCoreJwt, type CoreClaims } from './core.ts';
import { cookieAttrs, coreTokenRevoked, createBffSession, parseCookies, revokeCore, secureCookies, sessionCookieName, sessionFromCookieHeader, signOutSession } from './sessions.ts';
import { resolveCoreUser, roleForCore, syncOrgMemberships, userIdForSub } from './users.ts';
import { closeUserSockets } from './sessions.ts';
import { publish } from '../events.ts';
import { requestLog } from '../requests.ts';

const LOGIN_TTL_S = 10 * 60;
const BROWSER_COOKIE = 'nv_oidc';
const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function requireOidc(_req: Request, res: Response, next: () => void) {
  if (!oidcEnabled()) return void res.status(404).json({ error: 'Not found' });
  next();
}
/** Endpoints that keep existing sign-ins honest (sign-out, back-channel logout, core webhooks): on while honoured. */
function requireHonoured(_req: Request, res: Response, next: () => void) {
  if (!oidcHonoured()) return void res.status(404).json({ error: 'Not found' });
  next();
}

/** A same-site path to go back to after sign-in: "/x?y", never "//host" or an absolute URL. */
export function safeReturn(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || raw.length > 1000) return '/';
  return raw;
}

export const callbackPath = '/auth/callback';
const redirectUri = (req: Request) => `${originFor(req)}${callbackPath}`;

async function beginLogin(req: Request, res: Response) {
  const s = oidcSettings()!;
  const d = await getDiscovery(s);
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const browser = crypto.randomBytes(24).toString('base64url');
  const ts = new Date();
  db.prepare('INSERT INTO oidc_login_states (state_hash, browser_hash, verifier, nonce, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    sha(state), sha(browser), verifier, nonce, safeReturn(req.query.return), ts.toISOString(), new Date(ts.getTime() + LOGIN_TTL_S * 1000).toISOString(),
  );
  const u = new URL(d.authorization_endpoint);
  const scope = s.scopes;
  u.search = new URLSearchParams({
    response_type: 'code',
    client_id: s.clientId,
    redirect_uri: redirectUri(req),
    scope,
    state,
    nonce,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    // The core issues refresh tokens (offline_access) only with explicit consent.
    ...(scope.split(/\s+/).includes('offline_access') ? { prompt: 'consent' } : {}),
    ...(typeof req.query.login_hint === 'string' && req.query.login_hint.length < 200 ? { login_hint: req.query.login_hint } : {}),
  }).toString();
  // Binds the sign-in to this browser (login CSRF): the callback needs the same cookie.
  res.setHeader('Set-Cookie', `${BROWSER_COOKIE}=${browser}; ${cookieAttrs(LOGIN_TTL_S)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, u.toString());
}

const loginError = (res: Response, code: string) => {
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, `/login?error=${encodeURIComponent(code)}`);
};

async function completeLogin(req: Request, res: Response) {
  const s = oidcSettings()!;
  const q = req.query as Record<string, unknown>;
  const state = typeof q.state === 'string' ? q.state : '';
  const browser = parseCookies(req.headers.cookie)[BROWSER_COOKIE] ?? '';
  const row = state
    ? (db.prepare('SELECT * FROM oidc_login_states WHERE state_hash = ?').get(sha(state)) as
        | { state_hash: string; browser_hash: string; verifier: string; nonce: string; return_to: string; expires_at: string }
        | undefined)
    : undefined;
  if (row) db.prepare('DELETE FROM oidc_login_states WHERE state_hash = ?').run(row.state_hash); // single use
  const clear = `${BROWSER_COOKIE}=; ${cookieAttrs(0)}`;
  if (!row || row.expires_at < now() || !browser || sha(browser) !== row.browser_hash) {
    res.setHeader('Set-Cookie', clear);
    return loginError(res, 'login_expired');
  }
  if (typeof q.error === 'string') {
    res.setHeader('Set-Cookie', clear);
    return loginError(res, q.error === 'access_denied' ? 'access_denied' : 'login_failed');
  }
  // RFC 9207: when the core sends iss, it must be the issuer we started with (mix-up defence).
  if (q.iss !== undefined && q.iss !== s.issuer) {
    res.setHeader('Set-Cookie', clear);
    return loginError(res, 'login_failed');
  }
  if (typeof q.code !== 'string' || !q.code) {
    res.setHeader('Set-Cookie', clear);
    return loginError(res, 'login_failed');
  }
  try {
    const tokens = await tokenRequest({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri(req), code_verifier: row.verifier }, s);
    if (!tokens.id_token) throw new CoreError('no id_token');
    const v = await verifyCoreJwt(tokens.id_token, { audience: s.clientId, typ: 'id' });
    if (!v.ok) throw new CoreError(`id_token ${v.reason}`);
    const c = v.claims;
    if (c.nonce !== row.nonce) throw new CoreError('id_token nonce mismatch');
    const { userId, outcome } = await resolveCoreUser({ sub: c.sub, email: c.email, emailVerified: c.email_verified, name: c.name });
    const orgs = await fetchOrgs(tokens.access_token);
    if (orgs) syncOrgMemberships(userId, orgs);
    const cookie = await createBffSession({ userId, sub: c.sub, sid: c.sid ?? null, tokens, idClaims: c, userAgent: req.get('user-agent') ?? null });
    log.info('oidc login', { userId, outcome, kind: 'web' });
    res.setHeader('Set-Cookie', [clear, `${sessionCookieName()}=${cookie}; ${cookieAttrs(90 * 86400)}`]);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, row.return_to);
  } catch (err) {
    res.setHeader('Set-Cookie', clear);
    if (err instanceof HttpError) return loginError(res, err.code ?? 'login_failed');
    log.warn('oidc login failed', { err: err instanceof Error ? err.message : String(err) });
    return loginError(res, 'login_failed');
  }
}

/** The callback, mounted at /auth by server/app.ts: GET /auth/callback (404 unless OIDC is on). */
export function oidcCallbackRoutes() {
  const r = Router();
  r.get('/callback', requestLog, requireOidc, (req, res, next) => void completeLogin(req, res).catch(next));
  return r;
}

/** Public API routes (no token). Mounted in server/routes/index.ts before requireAuth. */
export const oidcRoutes = Router();

oidcRoutes.get('/auth/oidc/login', requireOidc, (req, res, next) => void beginLogin(req, res).catch(next));
oidcRoutes.get('/auth/oidc/callback', requireOidc, (req, res, next) => void completeLogin(req, res).catch(next));

oidcRoutes.post(
  '/auth/oidc/logout',
  requireHonoured,
  h(async (req, res) => {
    const sess = sessionFromCookieHeader(req.headers.cookie);
    let endSessionUrl: string | null = null;
    if (sess) {
      const idToken = await signOutSession(sess);
      try {
        const d = await getDiscovery();
        if (d.end_session_endpoint) {
          const u = new URL(d.end_session_endpoint);
          u.searchParams.set('client_id', oidcSettings()!.clientId);
          if (idToken) u.searchParams.set('id_token_hint', idToken);
          u.searchParams.set('post_logout_redirect_uri', `${originFor(req)}/login`);
          endSessionUrl = u.toString();
        }
      } catch {
        /* the core is unreachable: the local session is over anyway */
      }
    }
    res.setHeader('Set-Cookie', `${sessionCookieName()}=; ${cookieAttrs(0)}`);
    return { ok: true, endSessionUrl };
  }),
);

oidcRoutes.post('/auth/oidc/backchannel-logout', requireHonoured, express.urlencoded({ extended: false, limit: '16kb' }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const s = oidcSettings()!;
  const token = (req.body as { logout_token?: unknown })?.logout_token;
  if (typeof token !== 'string') return void res.status(400).json({ error: 'invalid_request' });
  const auds = [s.clientId, ...(s.nativeClientId ? [s.nativeClientId] : [])];
  const v = await verifyCoreJwt(token, { audience: auds as [string], typ: 'logout' });
  const c = v.ok ? (v.claims as CoreClaims) : null;
  const valid = c && c.events && typeof c.events === 'object' && BACKCHANNEL_EVENT in c.events && c.nonce === undefined && (c.sub || c.sid);
  if (!c || !valid) return void res.status(400).json({ error: 'invalid_request', error_description: 'Invalid logout token' });
  let sub = c.sub;
  if (!sub && c.sid) sub = (db.prepare('SELECT core_sub FROM bff_sessions WHERE core_sid = ? LIMIT 1').get(c.sid) as { core_sub: string } | undefined)?.core_sub ?? '';
  if (sub) revokeCore(sub, c.sid ?? null, 'back-channel logout');
  res.status(200).end();
});

oidcRoutes.post(
  '/auth/oidc/link',
  requireOidc,
  h(async (req) => {
    const s = oidcSettings()!;
    const auth = req.headers.authorization;
    const access = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const a = access ? await verifyCoreJwt(access, { audience: s.audience, typ: 'access' }) : null;
    if (!a?.ok || coreTokenRevoked(a.claims)) throw new HttpError(401, 'Not signed in');
    const idToken = (req.body as { idToken?: unknown })?.idToken;
    if (typeof idToken !== 'string') throw new HttpError(400, 'idToken is required');
    const auds = [...(s.nativeClientId ? [s.nativeClientId] : []), s.clientId];
    const v = await verifyCoreJwt(idToken, { audience: auds as [string], typ: 'id' });
    if (!v.ok || v.claims.sub !== a.claims.sub) throw new HttpError(401, 'The ID token does not match this sign-in');
    const c = v.claims;
    const { userId, outcome } = await resolveCoreUser({ sub: c.sub, email: c.email, emailVerified: c.email_verified, name: c.name });
    const orgs = await fetchOrgs(access);
    if (orgs) syncOrgMemberships(userId, orgs);
    log.info('oidc login', { userId, outcome, kind: 'native' });
    return { user: getUser(userId), outcome };
  }),
);

// ── Core webhooks (membership and user events) ──

const WEBHOOK_TOLERANCE_S = 300;

/** `Core-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>` (several v1 allowed, for secret rotation). */
export function verifyCoreSignature(secret: string, header: string | undefined, raw: Buffer, nowS = Math.floor(Date.now() / 1000)): boolean {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  if (!Number.isFinite(t) || Math.abs(nowS - t) > WEBHOOK_TOLERANCE_S) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return parts.some(([k, v]) => {
    if (k !== 'v1' || !v || !/^[0-9a-f]{64}$/i.test(v)) return false;
    return crypto.timingSafeEqual(Buffer.from(v, 'hex'), want);
  });
}

oidcRoutes.post('/core/webhooks', requireHonoured, express.raw({ type: '*/*', limit: '64kb' }), (req, res) => {
  const s = oidcSettings()!;
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!s.webhookSecret || !verifyCoreSignature(s.webhookSecret, req.get('core-signature'), raw)) return void res.status(401).json({ error: 'Invalid signature' });
  let ev: { id?: unknown; type?: unknown; data?: Record<string, unknown> };
  try {
    ev = JSON.parse(raw.toString('utf8'));
  } catch {
    return void res.status(400).json({ error: 'Invalid JSON' });
  }
  if (typeof ev.id !== 'string' || typeof ev.type !== 'string' || !ev.data || typeof ev.data !== 'object') return void res.status(400).json({ error: 'Invalid event' });
  const fresh = db.prepare('INSERT OR IGNORE INTO core_webhook_events (id, type, received_at) VALUES (?, ?, ?)').run(ev.id.slice(0, 200), ev.type.slice(0, 100), now());
  if (!fresh.changes) return void res.status(200).json({ ok: true, duplicate: true });
  const d = ev.data;
  const sub = typeof d.sub === 'string' ? d.sub : null;
  switch (ev.type) {
    case 'membership.created':
    case 'membership.updated':
    case 'membership.deleted': {
      const orgId = typeof d.org_id === 'string' ? d.org_id : null;
      const userId = sub ? userIdForSub(sub) : null;
      if (!userId || !orgId) break;
      const map = db.prepare('SELECT workspace_id FROM org_workspaces WHERE org_id = ?').get(orgId) as { workspace_id: string } | undefined;
      if (!map) break;
      if (ev.type === 'membership.deleted') {
        const r = db.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND via_org = ? AND role <> 'owner'").run(map.workspace_id, userId, orgId);
        if (r.changes) {
          publish({ type: 'members', workspaceId: map.workspace_id });
          publish({ type: 'workspaces' }, { userIds: [userId] });
          closeUserSockets(userId, 'Membership removed'); // they reconnect and see only what they still may
        }
      } else {
        const role = roleForCore(typeof d.role === 'string' ? d.role : 'member');
        const cur = db.prepare('SELECT role, via_org FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(map.workspace_id, userId) as { role: string; via_org: string | null } | undefined;
        if (!cur) db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, via_org) VALUES (?, ?, ?, ?, ?)').run(map.workspace_id, userId, role, now(), orgId);
        else if (cur.via_org && cur.role !== 'owner') db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, map.workspace_id, userId);
        publish({ type: 'members', workspaceId: map.workspace_id });
        publish({ type: 'workspaces' }, { userIds: [userId] });
      }
      break;
    }
    case 'user.logout':
    case 'user.disabled':
    case 'user.deleted':
      if (sub) revokeCore(sub, typeof d.sid === 'string' ? d.sid : null, ev.type);
      break;
    default:
      return void res.status(202).json({ ok: true, ignored: true });
  }
  res.status(200).json({ ok: true });
});

/** What /api/auth/config adds: the sign-in button for the core, and whether passwords still work. */
export function oidcPublicConfig(req: Request) {
  if (!oidcEnabled()) return {};
  const s = oidcSettings()!;
  return {
    oidc: {
      name: s.providerName,
      issuer: s.issuer,
      /** Web: navigate here (full page) to sign in. */
      loginUrl: `/api/auth/oidc/login`,
      /** Native apps: public client id and scopes for their own code + PKCE flow. */
      clientId: s.nativeClientId,
      scopes: s.scopes,
      audience: s.audience,
      origin: originFor(req),
    },
  };
}

export { secureCookies };
