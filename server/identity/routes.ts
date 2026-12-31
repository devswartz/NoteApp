// OIDC relying-party routes (docs/design/core-auth-migration.md §5.3–5.8). All answer 404 unless OIDC is on
// (AUTH_MODE=oidc|both and CORE_ISSUER set).
//
//   GET  /api/auth/oidc/login?return=/path   web: start a core sign-in (BFF, code + PKCE, state + nonce)
//   GET  /auth/callback                      web: the core's redirect back (also /api/auth/oidc/callback for dev)
//   POST /api/auth/oidc/logout               web: end the cookie session; answers the core's end-session URL
//   POST /api/auth/oidc/backchannel-logout   core → us: logout_token (OIDC Back-Channel Logout 1.0)
//   POST /api/auth/oidc/link                 native: link/create the account for a core sign-in (bearer + ID token)
//   POST /api/core/webhooks                  core → us: signed membership/account/entitlement events (contract §6)
import crypto from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/identity/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { getUser } from '../auth.ts';
import { HttpError, h } from '../http.ts';
import { log } from '../log.ts';
import { originFor } from '../oauth/config.ts';
import { coreSignup, localEnabled, oidcEnabled, oidcHonoured, oidcSettings, type NativePlatform, type OidcSettings } from './config.ts';
import { CoreError, getDiscovery, promptCreateRefused, promptCreateUsable, tokenRequest, verifyCoreJwt, type CoreClaims } from './core.ts';
import { cookieAttrs, coreTokenRevoked, createBffSession, endedSessionByCookie, idTokenOf, parseCookies, replaceSession, revokeCore, secureCookies, sessionByCookie, sessionCookieName, sessionFromCookieHeader, sessionRef, signOutSession } from './sessions.ts';
import { coreWritesActive } from './authority.ts';
import { coreWrite } from './coreWrites.ts';
import { applyInviteGrantsFor, writeThroughJoins } from './writeThrough.ts';
import { csrfPasses, csrfRefusal } from './authenticate.ts';
import { csrfSetCookie, newCsrfToken } from './csrf.ts';

/** The user-bound /v1 scope (contract §1: membership management on a user's behalf). */
export const CORE_MANAGE_SCOPE = 'core:orgs.manage';
import { refreshCoreEmail, resolveCoreUser } from './users.ts';
import { refreshEntitlements, storedMembershipVersion, syncMembershipsForSub, trySyncMemberships } from './memberships.ts';
import { storedEntitlementVersion } from './entitlements.ts';
import { requestLog } from '../requests.ts';
import { workspaceAuthority } from './authority.ts';
import { INBOX_TYPES, enqueue, webhookSecrets } from './webhookInbox.ts';
import { deletionNotice, recordDeletion } from './accountErasure.ts';
import { isRequestEvent, recordRequestEvent, requestRecording } from './deletionRequests.ts';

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
  // Core-first writes (docs/design/core-org-authority.md): the sign-in also asks for the user-bound /v1 token's
  // resource and scope (ADR-080 option A). `silent=1`: a re-authorisation without asking the user (prompt=none);
  // remembered in the login state as a "silent:" prefix of the return path.
  const writes = coreWritesActive() && !!s.coreApiEnabled && !!s.coreApi;
  // Also used without core writes: moving a pre-cutover local web sign-in onto a web session (src/api.ts
  // migrateToWebSession), so the suite modules' session-verify finds it. Falls back to the normal sign-in either way.
  const silent = req.query.silent === '1';
  // `reauth=1`: a fresh authentication for account deletion (server/identity/accountDelete.ts): max_age=0 and
  // prompt=login make the core ask again and put a new auth_time in the ID token. Remembered as a "reauth:" prefix.
  const reauth = !silent && req.query.reauth === '1';
  // `fresh=1`: the web app could not confirm that its last sign-out reached us (src/lib/signOutPending.ts), so the
  // core's own session may still be there. The same request as for `reauth` makes the core ask who is signing in
  // instead of answering from that session. Nothing is remembered: it is an ordinary sign-in afterwards.
  const fresh = !silent && !reauth && req.query.fresh === '1';
  // `signup=1`: "Create account" on the sign-in page. The standard `prompt=create` opens the core on its sign-up page
  // inside this same authorization, so the new person comes back signed in like any sign-in (same state, nonce, PKCE,
  // browser cookie and return check). Only sent when CORE_SIGNUP is open (discovery lists the value even while the
  // core's sign-up is closed, so it never decides that) and the core's discovery lists it, CORE_PROMPT_CREATE isn't
  // off and the core hasn't just refused it; otherwise this is the normal sign-in, whose page offers "Create an
  // account". Someone the core already knows in this browser just comes back signed in: a sign-in like any other.
  // Remembered as a "signup:" prefix, for a core that refuses the value after all (completeLogin), which then starts
  // this route once more with `signup_retry=1`: the normal sign-in, remembered as "retried:" so it can't happen twice.
  // Never with acr_values (none of our sign-ins send it): a new account couldn't finish a second factor.
  const retried = !silent && !reauth && req.query.signup_retry === '1';
  const signup = !silent && !reauth && !fresh && !retried && req.query.signup === '1' && coreSignup() === 'open' && promptCreateUsable(d);
  await withSystemScope('sign-in', (db) =>
    repo.insertLoginState(db, {
      state_hash: sha(state),
      browser_hash: sha(browser),
      verifier,
      nonce,
      return_to: `${silent ? 'silent:' : reauth ? 'reauth:' : signup ? 'signup:' : retried ? 'retried:' : ''}${safeReturn(req.query.return)}`,
      created_at: ts.toISOString(),
      expires_at: new Date(ts.getTime() + LOGIN_TTL_S * 1000).toISOString(),
    }),
  );
  const u = new URL(d.authorization_endpoint);
  const scope = writes && !s.scopes.split(/\s+/).includes(CORE_MANAGE_SCOPE) ? `${s.scopes} ${CORE_MANAGE_SCOPE}` : s.scopes;
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: s.clientId,
    redirect_uri: redirectUri(req),
    scope,
    state,
    nonce,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    // RFC 8707: the access token's audience is our API (an absolute URI, contract §3).
    resource: s.audience,
    // The core issues refresh tokens (offline_access) only with explicit consent; a silent re-authorisation asks
    // for none (it falls back to the normal sign-in when the core needs an interaction, see completeLogin).
    ...(silent
      ? { prompt: 'none' }
      : reauth || fresh
        ? { prompt: scope.split(/\s+/).includes('offline_access') ? 'login consent' : 'login', max_age: '0' }
        : signup
          ? { prompt: scope.split(/\s+/).includes('offline_access') ? 'create consent' : 'create' }
          : scope.split(/\s+/).includes('offline_access')
            ? { prompt: 'consent' }
            : {}),
    ...(typeof req.query.login_hint === 'string' && req.query.login_hint.length < 200 ? { login_hint: req.query.login_hint } : {}),
  });
  // RFC 8707: both resources in the authorisation request; the code exchange takes the app API (completeLogin).
  if (writes) params.append('resource', s.coreApi);
  u.search = params.toString();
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
  // Single use: read and deleted in one transaction.
  const row = state ? await withSystemScope('sign-in', (db) => inTx(db, (tx) => repo.takeLoginState(tx, sha(state)))) : undefined;
  const clear = `${BROWSER_COOKIE}=; ${cookieAttrs(0)}`;
  if (!row || row.expires_at < now() || !browser || sha(browser) !== row.browser_hash) {
    res.setHeader('Set-Cookie', clear);
    return loginError(res, 'login_expired');
  }
  const silent = row.return_to.startsWith('silent:');
  const reauth = row.return_to.startsWith('reauth:');
  const signup = row.return_to.startsWith('signup:');
  const retried = row.return_to.startsWith('retried:');
  const returnTo = safeReturn(
    silent
      ? row.return_to.slice('silent:'.length)
      : reauth
        ? row.return_to.slice('reauth:'.length)
        : signup
          ? row.return_to.slice('signup:'.length)
          : retried
            ? row.return_to.slice('retried:'.length)
            : row.return_to,
  );
  /** A silent re-authorisation that needs the user: start the normal sign-in for the same page. */
  const interactive = () => {
    res.setHeader('Set-Cookie', clear);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, `/api/auth/oidc/login?return=${encodeURIComponent(returnTo)}`);
  };
  if (typeof q.error === 'string') {
    if (silent) return interactive(); // login_required, consent_required, interaction_required, …
    res.setHeader('Set-Cookie', clear);
    // A core that lists `prompt=create` but refuses it (rolled back) redirects back with invalid_request. Matched on
    // that and on our own login state saying this request carried `create` (state and browser checked above, and the
    // issuer when the core names one), never on the description. Stop sending `create`, and start the normal sign-in
    // once for the same page: that one is remembered as "retried:", so a second failure is the usual error below.
    if (signup && q.error === 'invalid_request' && (q.iss === undefined || q.iss === s.issuer)) {
      promptCreateRefused();
      res.setHeader('Cache-Control', 'no-store');
      return void res.redirect(302, `/api/auth/oidc/login?signup_retry=1&return=${encodeURIComponent(returnTo)}`);
    }
    // access_denied: the person chose to go back (the core's "Back to the app" link, or a refused consent). Nothing
    // went wrong, so no message: sign-in and sign-up end at the plain signed-out start screen, like the native apps.
    // A step-up for deleting the account keeps its session (nothing was signed in) and goes back to the page it
    // started from, where the dialog says the confirmation didn't happen. State and browser were checked above.
    if (q.error === 'access_denied' && (q.iss === undefined || q.iss === s.issuer)) {
      res.setHeader('Cache-Control', 'no-store');
      return void res.redirect(302, reauth ? returnTo : '/login');
    }
    return loginError(res, 'login_failed');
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
    const tokens = await tokenRequest({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri(req), code_verifier: row.verifier, resource: s.audience }, s);
    if (!tokens.id_token) throw new CoreError('no id_token');
    const v = await verifyCoreJwt(tokens.id_token, { audience: s.clientId, typ: 'id' });
    if (!v.ok) throw new CoreError(`id_token ${v.reason}`);
    const c = v.claims;
    if (c.nonce !== row.nonce) throw new CoreError('id_token nonce mismatch');
    // A silent re-authorisation must not trade a session that can refresh for one that can't.
    if (silent && !tokens.refresh_token) return interactive();
    const { userId, outcome } = await resolveCoreUser({ sub: c.sub, email: c.email, emailVerified: c.email_verified, name: c.name });
    await trySyncMemberships(c.sub, userId);
    // Core-first writes only (local/shadow unchanged): a re-authorisation replaces this browser's session (same user);
    // the old row ends without touching the core grant.
    const previous = coreWritesActive() ? await sessionFromCookieHeader(req.headers.cookie) : null;
    const cookie = await createBffSession({ userId, sub: c.sub, sid: c.sid ?? null, tokens, idClaims: c, userAgent: req.get('user-agent') ?? null });
    if (previous && previous.user_id === userId) await replaceSession(previous.id);
    log.info('oidc login', { userId, outcome, kind: 'web', ...(silent ? { reauth: true } : {}), ...(reauth ? { stepUp: true } : {}) });
    // A core that ignores max_age=0 sends an old (or no) auth_time: the deletion will be refused; say why in the log.
    if (reauth && (typeof c.auth_time !== 'number' || Math.floor(Date.now() / 1000) - c.auth_time > 120))
      log.warn('step-up sign-in without a fresh auth_time', { userId, hasAuthTime: typeof c.auth_time === 'number' });
    await afterCoreSignIn(cookie, userId, c.sub);
    // The CSRF token for this session (server/identity/csrf.ts), readable by our scripts, sent back on every write.
    const created = await sessionByCookie(cookie);
    res.setHeader('Set-Cookie', [
      clear,
      `${sessionCookieName()}=${cookie}; ${cookieAttrs(90 * 86400)}`,
      ...(created ? [csrfSetCookie(newCsrfToken(created.id))] : []),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, returnTo);
  } catch (err) {
    res.setHeader('Set-Cookie', clear);
    if (err instanceof HttpError) return loginError(res, err.code ?? 'login_failed');
    log.warn('oidc login failed', { err: err instanceof Error ? err.message : String(err) });
    return loginError(res, 'login_failed');
  }
}

/**
 * After a core-mode web sign-in (Q5, contract §15.2): POST /v1/invitations/accept-pending with the new session's
 * user-bound token, then the ?sub= reconcile again when it joined anything, then the invite extras
 * (core_invite_grants). The core already auto-accepts at its own sign-in, so this usually joins nothing. Never blocks
 * or fails the sign-in.
 */
async function afterCoreSignIn(cookie: string, userId: string, sub: string): Promise<void> {
  if (!coreWritesActive()) return;
  try {
    const sess = await sessionByCookie(cookie);
    if (!sess) return;
    const r = await coreWrite({
      action: 'accept_pending',
      workspaceId: null,
      actorUserId: userId,
      targetSub: sub,
      method: 'POST',
      path: '/invitations/accept-pending',
      token: 'user',
      sessionId: sess.id,
      key: `notivelo:${crypto.randomUUID()}`,
    });
    const joined = Array.isArray((r.body as { joined?: unknown } | null)?.joined) ? ((r.body as { joined: unknown[] }).joined.length) : 0;
    if (joined) await trySyncMemberships(sub, userId);
  } catch (err) {
    log.warn('accept-pending after sign-in failed', { err: err instanceof Error ? err.message : String(err) });
  }
  try {
    await writeThroughJoins(userId, sub); // shadow + CORE_WRITES: joins made at the core reach the local tables
    await applyInviteGrantsFor(userId);
  } catch (err) {
    log.warn('invite extras after sign-in failed', { err: err instanceof Error ? err.message : String(err) });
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
    // `for`: the session this sign-out was meant for (sessionRef; GET /api/me names it). The web app sends it since a
    // sign-out can arrive late (it was confirmed without a network and is finished when the network returns): by then
    // the browser may hold a newer session, which must stay. Without `for` (older clients) the cookie's session ends.
    const want = typeof req.body?.for === 'string' && req.body.for.length <= 64 ? (req.body.for as string) : null;
    const cookie = parseCookies(req.headers.cookie)[sessionCookieName()];
    const sess = await sessionByCookie(cookie);
    const coreSignOut = async (idToken: string | null): Promise<string | null> => {
      try {
        const d = await getDiscovery();
        if (!d.end_session_endpoint) return null;
        const u = new URL(d.end_session_endpoint);
        u.searchParams.set('client_id', oidcSettings()!.clientId);
        if (idToken) u.searchParams.set('id_token_hint', idToken);
        u.searchParams.set('post_logout_redirect_uri', `${originFor(req)}/login`);
        return u.toString();
      } catch {
        return null; // the core is unreachable: the local session is over anyway
      }
    };
    let endSessionUrl: string | null = null;
    if (sess) {
      // Same CSRF rules as any other write (N7): another site, or a sibling subdomain, cannot sign the user out.
      const refused = csrfRefusal(req, sess.id);
      if (refused) throw refused;
      // Meant for another session than the one this browser holds now: nothing ends and the cookies stay.
      if (want && want !== sessionRef(sess.id)) return { ok: true, endSessionUrl: null, session: 'other' };
      endSessionUrl = await coreSignOut(await signOutSession(sess));
    } else if (want) {
      // The session is over already. If it is the one this sign-out was meant for and the browser still holds its own
      // cookie and CSRF token (the earlier request ended it here, but its answer never arrived), the core's sign-out is
      // still owed: answer its URL again. For any other session, or without that session's own token, nothing.
      const ended = await endedSessionByCookie(cookie);
      if (ended && want === sessionRef(ended.id) && csrfPasses(req, ended.id)) endSessionUrl = await coreSignOut(idTokenOf(ended));
    }
    res.setHeader('Set-Cookie', [`${sessionCookieName()}=; ${cookieAttrs(0)}`, csrfSetCookie('')]);
    return { ok: true, endSessionUrl, session: sess ? 'ended' : 'none' };
  }),
);

oidcRoutes.post('/auth/oidc/backchannel-logout', requireHonoured, express.urlencoded({ extended: false, limit: '16kb' }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const s = oidcSettings()!;
  const token = (req.body as { logout_token?: unknown })?.logout_token;
  if (typeof token !== 'string') return void res.status(400).json({ error: 'invalid_request' });
  const auds = [...new Set([s.clientId, ...nativeIds(s)])];
  const v = await verifyCoreJwt(token, { audience: auds as [string], typ: 'logout' });
  const c = v.ok ? (v.claims as CoreClaims) : null;
  const valid = c && c.events && typeof c.events === 'object' && BACKCHANNEL_EVENT in c.events && c.nonce === undefined && (c.sub || c.sid);
  if (!c || !valid) return void res.status(400).json({ error: 'invalid_request', error_description: 'Invalid logout token' });
  let sub = c.sub;
  if (!sub && c.sid) sub = (await withSystemScope('core revocation', (db) => repo.subForCoreSid(db, c.sid!))) ?? '';
  if (sub) await revokeCore(sub, c.sid ?? null, 'back-channel logout');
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
    if (!a?.ok || (await coreTokenRevoked(a.claims))) throw new HttpError(401, 'Not signed in');
    const idToken = (req.body as { idToken?: unknown })?.idToken;
    if (typeof idToken !== 'string') throw new HttpError(400, 'idToken is required');
    const auds = [...new Set([...nativeIds(s), s.clientId])];
    const v = await verifyCoreJwt(idToken, { audience: auds as [string], typ: 'id' });
    if (!v.ok || v.claims.sub !== a.claims.sub) throw new HttpError(401, 'The ID token does not match this sign-in');
    const c = v.claims;
    const { userId, outcome } = await resolveCoreUser({ sub: c.sub, email: c.email, emailVerified: c.email_verified, name: c.name });
    await trySyncMemberships(c.sub, userId);
    log.info('oidc login', { userId, outcome, kind: 'native' });
    return { user: await getUser(userId), outcome };
  }),
);

// ── Core webhooks (contract §6) ──
//
// Envelope (thin, ids and versions only; we re-fetch): { id, type, specversion, source, time, app, org, subject,
// sequence, data }. Signed `Core-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>` (several v1
// during the core's secret rotation; we may hold two secrets during ours). Refused when |now − t| > 300 s.
// De-duplicated on `id` (kept 72 h), and only recorded once handled: a failed re-fetch answers 503 so the core retries.
//
//   membership.added | membership.role_changed | membership.removed   subject = sub → re-fetch /v1/memberships, reconcile
//   account.suspended                                                 subject = sub → revoke every sign-in, close sockets
//   entitlement.changed                                               subject = org → re-fetch /v1/entitlements
//   account.email_changed                                             subject = sub → re-fetch /v1/accounts/{sub}, store
//                                                                     the verified address (data.email is not used)
//   account.deleted                                                   subject = sub → erasure task, erase, confirm
//                                                                     (every mode; server/identity/accountErasure.ts)
//   account.deletion_requested | account.deletion_cancelled           subject = sub: the request is put on record, only
//                                                                     while SHARED_SPACE_WARNING=record (every mode;
//                                                                     server/identity/deletionRequests.ts). Otherwise
//                                                                     202, ignored, like any unknown type.
// Events whose data.membership_version / data.version is at or below what we hold are acknowledged and skipped.
// Unknown types: 202, ignored.

const WEBHOOK_TOLERANCE_S = 300;

/** `Core-Signature: t=<unix>,v1=<hex>[,v1=<hex>…]` against any of `secrets`, constant-time, 300 s replay window. */
export function verifyCoreSignature(secrets: string | string[], header: string | undefined, raw: Buffer, nowS = Math.floor(Date.now() / 1000)): boolean {
  if (!header) return false;
  const parts = header.split(',').map((p) => {
    const i = p.indexOf('=');
    return i < 0 ? [p.trim(), ''] : [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  });
  const ts = parts.filter(([k]) => k === 't');
  if (ts.length !== 1 || !/^\d{1,12}$/.test(ts[0][1])) return false;
  const t = Number(ts[0][1]);
  if (Math.abs(nowS - t) > WEBHOOK_TOLERANCE_S) return false;
  const sigs = parts.filter(([k, v]) => k === 'v1' && /^[0-9a-f]{64}$/i.test(v)).map(([, v]) => Buffer.from(v, 'hex'));
  for (const secret of Array.isArray(secrets) ? secrets : [secrets]) {
    if (!secret) continue;
    const want = crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
    // Check every candidate (no early exit on the secret loop's result) so timing says nothing about which matched.
    let ok = false;
    for (const v of sigs) ok = crypto.timingSafeEqual(v, want) || ok;
    if (ok) return true;
  }
  return false;
}

interface CoreEvent {
  id: string;
  type: string;
  org?: string;
  subject?: string;
  sequence?: number;
  data: Record<string, unknown>;
}

const MEMBERSHIP_EVENTS = new Set(['membership.added', 'membership.removed', 'membership.role_changed']);
const KNOWN_EVENTS = new Set([...MEMBERSHIP_EVENTS, 'account.suspended', 'account.email_changed', 'entitlement.changed']);
const UUIDish = /^[\w.:-]{1,200}$/;

/** Handle one verified event. Throws when the core can't be asked (the caller answers 503 and the core retries). */
async function handleCoreEvent(ev: CoreEvent): Promise<'done' | 'stale'> {
  const d = ev.data;
  if (MEMBERSHIP_EVENTS.has(ev.type)) {
    const sub = ev.subject!;
    const version = Number(d.membership_version);
    if (ev.org && Number.isFinite(version) && version <= (await storedMembershipVersion(sub, ev.org))) return 'stale';
    await syncMembershipsForSub(sub);
    return 'done';
  }
  if (ev.type === 'account.suspended') {
    await revokeCore(ev.subject!, null, ev.type);
    return 'done';
  }
  if (ev.type === 'account.email_changed') {
    await refreshCoreEmail(ev.subject!);
    return 'done';
  }
  if (ev.type === 'entitlement.changed') {
    const org = ev.subject!;
    const version = Number(d.version);
    if (Number.isFinite(version) && version <= (await storedEntitlementVersion(org))) return 'stale';
    await refreshEntitlements([org]);
    return 'done';
  }
  return 'done';
}

// The body limit of this route only: 256 KB. An account.deleted carries a map with a key for every org the account was
// ever in (about 77 bytes each, no cap at the core), so this holds about 3,300 of them; a larger one is refused with
// 413 and the deletion is picked up from the core's list instead (accountErasure.ts pollDeletions). A refusal is
// logged with its sizes only: nothing of the body was read.
const coreWebhookBody: express.RequestHandler = (req, res, next) =>
  express.raw({ type: '*/*', limit: '256kb' })(req, res, (err?: unknown) => {
    const e = err as { type?: string; length?: number; limit?: number } | undefined;
    if (e?.type === 'entity.too.large') log.warn('core webhook refused: body too large', { bytes: e.length ?? null, limit: e.limit ?? null });
    next(err);
  });

oidcRoutes.post('/core/webhooks', requireHonoured, coreWebhookBody, async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  // Secrets: the files (CORE_WEBHOOK_SECRET_FILE, .next, _previous) and the legacy CORE_WEBHOOK_SECRET (webhookInbox.ts).
  const secrets = webhookSecrets();
  if (!secrets.length || !verifyCoreSignature(secrets, req.get('core-signature'), raw)) return void res.status(401).json({ error: 'Invalid signature' });
  let ev: Partial<CoreEvent>;
  try {
    ev = JSON.parse(raw.toString('utf8'));
  } catch {
    return void res.status(400).json({ error: 'Invalid JSON' });
  }
  if (typeof ev.id !== 'string' || !UUIDish.test(ev.id) || typeof ev.type !== 'string' || ev.type.length > 100) return void res.status(400).json({ error: 'Invalid event' });
  // account.deleted (every mode; docs/design/core-account-erasure.md): recorded as an erasure task (keyed by the
  // deletion id), answered at once (2xx = received only), erased and confirmed by server/identity/accountErasure.ts.
  if (ev.type === 'account.deleted') {
    const data: Record<string, unknown> = ev.data && typeof ev.data === 'object' ? ev.data : {};
    const n = deletionNotice(data.deletion_id, ev.subject, data.deleted_at, data.erase_by, data.former_member_ids, data.personal_org_id);
    if (!n) return void res.status(400).json({ error: 'Invalid event: subject or deletion_id' });
    try {
      const r = await recordDeletion(n, 'webhook');
      return void res.status(r === 'queued' ? 202 : 200).json({ ok: true, ...(r === 'duplicate' ? { duplicate: true } : { queued: true }) });
    } catch (err) {
      log.warn('core account.deleted not recorded; the core will retry', { err: err instanceof Error ? err.message : String(err) });
      return void res.status(503).json({ error: 'Temporarily unavailable' });
    }
  }
  // A request to delete an account, or its cancel (every mode): put on record, nothing else. Answered 202 whatever was
  // done with it (stored, a repeat, an old one, nobody here with that id): the core has nothing to retry. A
  // database failure answers 503, and so does an account read that is needed and cannot be made or applied just now.
  // With the switch off these two types fall through and are ignored as before.
  if (isRequestEvent(ev.type) && requestRecording() === 'record') {
    try {
      const outcome = await recordRequestEvent(ev.type, ev.subject, ev.data && typeof ev.data === 'object' ? ev.data : {});
      return void res.status(202).json({ ok: true, ...(outcome === 'stored' ? { recorded: true } : { ignored: true }) });
    } catch (err) {
      log.warn('core deletion request not recorded; the core will retry', { type: ev.type, err: err instanceof Error ? err.message : String(err) });
      return void res.status(503).json({ error: 'Temporarily unavailable' });
    }
  }
  // shadow/core (docs/design/core-org-authority.md): the inbox. Stored (de-duplicated on id), answered at once,
  // applied by the worker. local: the synchronous handling below, as before.
  if (workspaceAuthority() !== 'local') {
    if (!INBOX_TYPES.has(ev.type)) return void res.status(202).json({ ok: true, ignored: true });
    const org = typeof ev.org === 'string' && UUIDish.test(ev.org) ? ev.org : null;
    const subject = typeof ev.subject === 'string' && UUIDish.test(ev.subject) ? ev.subject : null;
    if (!subject && ev.type !== 'app.webhook_test') return void res.status(400).json({ error: 'Invalid event: subject' });
    const r = await enqueue({ id: ev.id, type: ev.type, org, subject }, raw.toString('utf8'));
    return void res.status(r === 'queued' ? 202 : 200).json({ ok: true, ...(r === 'duplicate' ? { duplicate: true } : { queued: true }) });
  }
  if (!KNOWN_EVENTS.has(ev.type)) return void res.status(202).json({ ok: true, ignored: true });
  if (typeof ev.subject !== 'string' || !UUIDish.test(ev.subject)) return void res.status(400).json({ error: 'Invalid event: subject' });
  const data = ev.data && typeof ev.data === 'object' ? ev.data : {};
  if (await withSystemScope('core webhook', (db) => repo.coreWebhookSeen(db, ev.id!))) return void res.status(200).json({ ok: true, duplicate: true });
  try {
    const outcome = await handleCoreEvent({ id: ev.id, type: ev.type, org: typeof ev.org === 'string' ? ev.org : undefined, subject: ev.subject, data });
    await withSystemScope('core webhook', (db) => repo.recordCoreWebhook(db, ev.id!, ev.type!, now()));
    res.status(200).json({ ok: true, ...(outcome === 'stale' ? { stale: true } : {}) });
  } catch (err) {
    log.warn('core webhook not handled; the core will retry', { type: ev.type, err: err instanceof Error ? err.message : String(err) });
    res.status(503).json({ error: 'Temporarily unavailable' });
  }
});

/** Every client id a native app may use (the default one and any per-platform override). */
const nativeIds = (s: OidcSettings) => [...new Set([...(s.nativeClientId ? [s.nativeClientId] : []), ...Object.values(s.nativeClients)])];

/** Fixed per app, whatever the core's domain (registered at the core once; docs/design/core-auth-migration.md §3). */
export const NATIVE_REDIRECTS: Record<NativePlatform, string[]> = {
  windows: ['http://127.0.0.1/oauth/callback', 'notivelo://oauth/callback'],
  apple: ['com.devswartz.notivelo:/oauth/callback'],
  android: ['com.devswartz.notivelo:/oauth/callback'],
};

/**
 * GET /.well-known/notivelo-auth: where the apps learn the core (no build hard-codes it). The issuer here is the
 * one config value (CORE_ISSUER, or the runtime override), so a build made before the production domain is known
 * keeps working after the swap: it runs OIDC discovery against whatever issuer this says. Platforms not yet rolled
 * out (OIDC_NATIVE_PLATFORMS) are absent and keep the password form. Short cache: a swap shows within a minute.
 */
export function notiveloAuthWellKnown(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!oidcEnabled()) return void res.json({ version: 1, oidc: false, localPasswords: true });
  const s = oidcSettings()!;
  res.json({
    version: 1,
    oidc: true,
    issuer: s.issuer,
    name: s.providerName,
    scopes: s.scopes,
    /** Send as RFC 8707 `resource`; the access token's aud. */
    audience: s.audience,
    localPasswords: localEnabled(),
    clients: Object.fromEntries(Object.entries(s.nativeClients).map(([p, id]) => [p, { client_id: id, redirect_uris: NATIVE_REDIRECTS[p as NativePlatform] }])),
    origin: originFor(req),
    ...authorityCapabilities(),
  });
}

/**
 * Who governs workspaces (docs/design/core-org-authority.md "Capabilities"): `workspaceAuthority` local|shadow|core,
 * `coreApiUrl` (the core /v1 resource, when shadow/core) and `coreWrites` (membership writes go to the core). Native
 * apps (ADR-081) read it from /api/auth/config or /.well-known/notivelo-auth to manage memberships at the core directly.
 */
export function authorityCapabilities() {
  const mode = workspaceAuthority();
  const s = oidcSettings();
  const writes = coreWritesActive();
  return {
    /** The native contract (ADR-081): "core" = manage memberships at oidc.coreApi with the app's own user token. */
    membershipAuthority: writes ? ('core' as const) : ('local' as const),
    workspaceAuthority: mode,
    coreApiUrl: mode !== 'local' && s?.coreApiEnabled ? s.coreApi : null,
    coreWrites: writes,
  };
}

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
      /** Per platform (windows, apple, android), only where "Sign in with …" is rolled out. */
      clients: s.nativeClients,
      scopes: s.scopes,
      audience: s.audience,
      /** The core /v1 resource (CORE_API_URL): native apps ask for it as a second `resource` (ADR-081). */
      ...(s.coreApiEnabled && s.coreApi ? { coreApi: s.coreApi } : {}),
      origin: originFor(req),
    },
  };
}

export { secureCookies };
