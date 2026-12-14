// Who may call GET /api/admin/metrics (server/routes/metrics.ts, docs/api/admin-metrics.md): only a core service token,
// never a user. The caller is the Stavro admin app, pulling nightly server to server with a client_credentials token
// from the identity core (e.g. client `stavro-admin-metrics`, private_key_jwt).
//
//   METRICS_API=on          the switch (default off: every request answers 403 metrics_disabled). Needs the core
//                           configured (OIDC_ISSUER); without it the route stays off too.
//   METRICS_CLIENT_IDS      optional comma-separated allow-list of client ids; when set, any other client gets 403.
//   METRICS_AUDIENCE        optional: the `aud` the token must carry, default OIDC_AUDIENCE (<PUBLIC_URL>/api, the
//                           Notivelo API resource the core issues the token for).
//
// The token is checked strictly (core.ts, typ 'service'): signed by the core (JWKS from discovery), alg allow-list,
// iss = the core issuer, header typ at+jwt, aud exactly the one audience, exp/nbf (60 s skew), client_id and scope
// present, sub = client_id (a client, not a person) and no sid. It must carry the scope notivelo:metrics.read.
// Our own access tokens (HS256), the web session cookie and every user token are refused: nothing here looks at
// cookies, and a user token's sub is the account, never its client id.
import { oidcSettings } from './config.ts';
import { looksLikeCoreJwt, verifyCoreJwt } from './core.ts';

export const METRICS_SCOPE = 'notivelo:metrics.read';

export interface MetricsConfig {
  audience: string;
  /** Empty = any client the core issued a notivelo:metrics.read token to. */
  clientIds: string[];
}

/** The configuration, or null when the route is off (METRICS_API not on, or no core configured). */
export function metricsConfig(env: NodeJS.ProcessEnv = process.env): MetricsConfig | null {
  if (!/^(on|1|true|yes)$/i.test((env.METRICS_API ?? '').trim())) return null;
  const s = oidcSettings(env);
  if (!s) return null;
  return {
    audience: (env.METRICS_AUDIENCE || s.audience).trim().replace(/\/+$/, ''),
    clientIds: (env.METRICS_CLIENT_IDS ?? '')
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean),
  };
}

export type MetricsAuthResult =
  | { ok: true; clientId: string }
  | { ok: false; status: 401 | 403; error: 'metrics_disabled' | 'invalid_token' | 'insufficient_scope' | 'client_not_allowed' };

/** Check the Authorization header of a metrics request. */
export async function verifyMetricsRequest(authorization: string | undefined, cfg: MetricsConfig | null = metricsConfig()): Promise<MetricsAuthResult> {
  if (!cfg) return { ok: false, status: 403, error: 'metrics_disabled' };
  const m = /^Bearer\s+(\S+)$/i.exec((authorization ?? '').trim());
  if (!m) return { ok: false, status: 401, error: 'invalid_token' };
  const token = m[1]!;
  if (!looksLikeCoreJwt(token)) return { ok: false, status: 401, error: 'invalid_token' };
  const v = await verifyCoreJwt(token, { audience: cfg.audience, typ: 'service' });
  if (!v.ok) return { ok: false, status: 401, error: 'invalid_token' };
  const scopes = String(v.claims.scope ?? '').split(/\s+/);
  if (!scopes.includes(METRICS_SCOPE)) return { ok: false, status: 403, error: 'insufficient_scope' };
  const clientId = v.claims.client_id as string; // present: checked by verifyCoreJwt (typ 'service')
  if (cfg.clientIds.length && !cfg.clientIds.includes(clientId)) return { ok: false, status: 403, error: 'client_not_allowed' };
  return { ok: true, clientId };
}
