// Session verify for the per-app BFFs of the combined app (combined-app plan §1.3, step N6; docs/api/session-verify.md).
//
// The suite apps run as their own small servers behind the Cloudflare path routing app.notiveloapp.com/x/<app>/*. They
// are on our host, so the browser sends them our web session cookie (`__Host-nv_session`), but they cannot read it: the
// session lives in our bff_sessions table. They ask us, server to server:
//
//   POST /api/internal/session/verify
//   Authorization: Bearer <core client_credentials token, scope notivelo:session.verify>
//   { "session": "<the nv_session cookie value>", "csrf": "<X-CSRF-Token of the browser request, optional>" }
//
// and get who it is (user, core sub and sid, how they signed in, their workspaces with core org ids), or
// { "active": false } (RFC 7662 style: a dead session is a normal answer, not a caller error). Logout propagation is
// that answer: sign-out, the core's back-channel logout (revokeCore) and a refused token refresh all end the
// bff_sessions row, and from then on verify says active:false. BFFs may cache an active answer for `cache_ttl_s`
// (30 s) at most, so a sign-out reaches every app within that.
//
//   SESSION_VERIFY_CLIENT_IDS   comma-separated allow-list of core client ids (the per-app BFF clients). Empty or
//                               unset: the route is off and answers 404. Needs the core configured (OIDC_ISSUER).
//   SESSION_VERIFY_AUDIENCE     optional: the `aud` the token must carry, default OIDC_AUDIENCE (<PUBLIC_URL>/api).
//
// The token is checked like the metrics token (server/identity/metricsAuth.ts): signed by the core, typ 'service'
// (sub = client_id, no sid), exactly our audience, scope notivelo:session.verify, client on the allow-list. Our own
// tokens, user tokens and cookies are refused: a BFF never gets to act as the user here, it only learns who it is.
import { getUser } from '../auth.ts';
import { withSystemScope } from '../data/db.ts';
import * as authorityRepo from '../data/coreAuthority/repo.ts';
import * as workspaceRepo from '../data/workspaces/repo.ts';
import { oidcHonoured, oidcSettings } from './config.ts';
import { looksLikeCoreJwt, verifyCoreJwt } from './core.ts';
import { csrfTokenFor } from './csrf.ts';
import { ensureFresh, sessionByCookie, sessionClaims } from './sessions.ts';

export const SESSION_VERIFY_SCOPE = 'notivelo:session.verify';
/** How long a BFF may reuse an active answer (seconds). */
export const SESSION_VERIFY_TTL_S = 30;

export interface SessionVerifyConfig {
  audience: string;
  clientIds: string[];
}

/** The configuration, or null when the route is off (no allow-list, or no core). */
export function sessionVerifyConfig(env: NodeJS.ProcessEnv = process.env): SessionVerifyConfig | null {
  const clientIds = (env.SESSION_VERIFY_CLIENT_IDS ?? '')
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!clientIds.length) return null;
  const s = oidcSettings(env);
  if (!s || !oidcHonoured(env)) return null;
  return { audience: (env.SESSION_VERIFY_AUDIENCE || s.audience).trim().replace(/\/+$/, ''), clientIds };
}

export type SessionVerifyAuth =
  | { ok: true; clientId: string }
  | { ok: false; status: 401 | 403 | 404; error: 'not_found' | 'invalid_token' | 'insufficient_scope' | 'client_not_allowed' };

/** Check the Authorization header of a verify request. */
export async function verifySessionVerifyCaller(authorization: string | undefined, cfg: SessionVerifyConfig | null = sessionVerifyConfig()): Promise<SessionVerifyAuth> {
  if (!cfg) return { ok: false, status: 404, error: 'not_found' };
  const m = /^Bearer\s+(\S+)$/i.exec((authorization ?? '').trim());
  if (!m) return { ok: false, status: 401, error: 'invalid_token' };
  const token = m[1]!;
  if (!looksLikeCoreJwt(token)) return { ok: false, status: 401, error: 'invalid_token' };
  const v = await verifyCoreJwt(token, { audience: cfg.audience, typ: 'service' });
  if (!v.ok) return { ok: false, status: 401, error: 'invalid_token' };
  const scopes = String(v.claims.scope ?? '').split(/\s+/);
  if (!scopes.includes(SESSION_VERIFY_SCOPE)) return { ok: false, status: 403, error: 'insufficient_scope' };
  const clientId = v.claims.client_id as string; // present: checked by verifyCoreJwt (typ 'service')
  if (!cfg.clientIds.includes(clientId)) return { ok: false, status: 403, error: 'client_not_allowed' };
  return { ok: true, clientId };
}

export interface ActiveSession {
  active: true;
  session_id: string;
  sub: string;
  sid: string | null;
  user: { id: string; name: string; email: string; email_verified: boolean };
  auth_time: number | null;
  acr: string | null;
  amr: string[];
  expires_at: string;
  /**
   * The user's workspaces that have a core org (Phase 1: core org ids only). `id` = `org_id`, always a core org UUID:
   * the id a suite module gets as ModuleProps.workspaceId. Workspaces without a core org are left out.
   */
  workspaces: {
    id: string;
    org_id: string;
    workspace_id: string;
    name: string;
    role: string;
    /** The org's kind as the core reported it (stored in org_workspaces.kind). 'team' when none is stored. */
    kind: 'personal' | 'team';
    /** 'closing' while the org is closing or closed (read-only for everyone); else 'active'. From the local org cache. */
    status: 'active' | 'closing';
  }[];
  /**
   * The org of the user's default workspace in Notivelo (where new notebooks and tasks land), when it has one; else
   * null. Notivelo keeps no server-side "current" workspace (that is the /w/:wsId of the page): a BFF takes the
   * workspace from the request (the module's ModuleProps.workspaceId) and uses this only as a fallback.
   */
  default_org_id: string | null;
  /** Present when the request carried `csrf`: whether it is this session's CSRF token (server/identity/csrf.ts). */
  csrf_valid?: boolean;
  cache_ttl_s: number;
}

/** Who the cookie value `session` belongs to, or { active: false } when it is unknown, ended, expired or revoked. */
export async function verifySession(session: unknown, csrf?: unknown): Promise<ActiveSession | { active: false }> {
  if (typeof session !== 'string' || !session || session.length > 200) return { active: false };
  const found = await sessionByCookie(session);
  if (!found) return { active: false };
  // The core may have ended the grant: a refused refresh ends the session here too (logout propagation).
  const s = await ensureFresh(found);
  if (!s) return { active: false };
  const user = await getUser(s.user_id);
  if (!user) return { active: false };
  const c = sessionClaims(s);
  const { workspaces, defaultOrg } = await withSystemScope('session verify', async (db) => {
    const rows = await workspaceRepo.myWorkspaceRows(db, s.user_id);
    const def = await workspaceRepo.defaultWorkspaceOf(db, s.user_id);
    const maps = new Map((await authorityRepo.orgMapsOfWorkspaces(db, rows.map((w) => w.id))).map((m) => [m.workspace_id, m]));
    const out: ActiveSession['workspaces'] = [];
    for (const w of rows) {
      const m = maps.get(w.id);
      if (!m) continue;
      out.push({
        id: m.org_id,
        org_id: m.org_id,
        workspace_id: w.id,
        name: w.name,
        role: w.role,
        kind: m.kind === 'personal' ? 'personal' : 'team',
        status: m.org_status === 'closing' || m.org_status === 'closed' ? 'closing' : 'active',
      });
    }
    return { workspaces: out, defaultOrg: (def && maps.get(def)?.org_id) || null };
  });
  return {
    active: true,
    session_id: s.id,
    sub: s.core_sub,
    sid: s.core_sid ?? c.sid ?? null,
    user: { id: user.id, name: user.name, email: user.email, email_verified: user.emailVerified },
    auth_time: typeof c.authTime === 'number' ? c.authTime : null,
    acr: c.acr ?? null,
    amr: Array.isArray(c.amr) ? c.amr : [],
    expires_at: s.expires_at,
    workspaces,
    default_org_id: defaultOrg,
    ...(csrf !== undefined ? { csrf_valid: typeof csrf === 'string' && csrfTokenFor(csrf, s.id) } : {}),
    cache_ttl_s: SESSION_VERIFY_TTL_S,
  };
}
