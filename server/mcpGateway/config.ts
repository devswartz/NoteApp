// MCP gateway D′ settings (docs/design/mcp-gateway.md). Off unless MCP_GATEWAY=on and everything it needs is set:
//
//   MCP_GATEWAY                 on | off (default off)
//   MCP_GATEWAY_CLIENT_ID       the core client: notivelo-mcp-gateway-staging / notivelo-mcp-gateway-prod
//   MCP_GATEWAY_KEY_FILE        its private key, PKCS#8 PEM EC P-256 (default /etc/notivelo/notivelo-mcp-gateway.key;
//                               scripts/core-key-gen.mjs makes it). Never logged or returned.
//   MCP_GATEWAY_KEY_ID          the kid registered at the core for that key
//   MCP_GATEWAY_REDIRECT_URI    default <PUBLIC_URL>/api/mcp-gateway/callback
//   MCP_GATEWAY_APPS            which apps, comma-separated, a subset of docs,sheets,slides,files (the default; any
//                               other id is left out: the core only allows these four resources for this client)
//   MCP_GATEWAY_RESOURCE_<APP>  the app's resource indicator, e.g. https://docs-staging.notiveloapp.com/mcp (exact,
//                               no trailing slash: it is the `aud` the app checks)
//   MCP_GATEWAY_URL_<APP>       where Notivelo calls the app's /mcp over the LAN, e.g. http://suite.internal.example:8080/mcp
//   MCP_GATEWAY_EXTRA_SCOPES    scopes added to the authorization request (e.g. offline_access if the core wants it)
//   MCP_GATEWAY_STATIC_TOOLS    on | off (default off): list every app's tools for every caller from the checked-in
//                               snapshots (server/mcpGateway/snapshot.ts), not only after a grant
//   MCP_GATEWAY_STATIC_LIVE     on | off (default off): with static tools, an app's tools/list fetched with a full-access (read+write)
//                               grant replaces its snapshot in the listing (in memory, until a restart), so a Suite release
//                               shows without a Notivelo release; drift from the snapshot is logged either way
//   MCP_GATEWAY_SNAPSHOT_DIR    where the snapshots are (default server/mcpGateway/schemas; tests)
//   MCP_GATEWAY_FILE_HOSTS      host suffixes a tool's file download_url may use, comma-separated (default
//                               oaiusercontent.com,openai.com,chatgpt.com: ChatGPT's file links; server/mcpGateway/files.ts)
//   MCP_GATEWAY_FILE_MAX_BYTES  most bytes of files the gateway downloads for one tool call (default 20971520 = 20 MiB,
//                               also the most)
//   MCP_GATEWAY_ONE_STEP        off (default) | two-screen | single: the AI connector's own consent page (/oauth/consent)
//                               also offers the Suite apps, one checkbox each, and chains into the core authorization
//                               before going back to the AI app (docs/design/one-step-suite-consent.md).
//                               two-screen (also `on`): today's core (v1.16.3) shows its own connector screen after ours;
//                               the plain front-channel /auth as before; core grants extend, so unticking never revokes.
//                               single: core v1.16.4 delegated consent: every gateway authorization is pushed (PAR) with
//                               login_hint = the user's core sub, and the ticked set replaces the core grant.
//
// An app without both its RESOURCE and URL is left out (and logged once). The scope asked for is <app>:write for every
// app (the core's write implies read; core D′ spec §9); the user picks per app at the core's consent screen. Notivelo's
// own /mcp (MCP_RESOURCE, <PUBLIC_URL>/mcp, app.notiveloapp.com/mcp) is never requested as a resource.
import { PUBLIC_URL } from '../config.ts';
import { oidcSettings, isAbsoluteUri } from '../identity/config.ts';
import { log } from '../log.ts';
import { DEFAULT_FILE_HOSTS, DEFAULT_FILE_MAX_BYTES } from './files.ts';

export const DEFAULT_GATEWAY_KEY_FILE = '/etc/notivelo/notivelo-mcp-gateway.key';
export const DEFAULT_GATEWAY_APPS = ['docs', 'sheets', 'slides', 'files'];

const LABELS: Record<string, string> = { docs: 'Docs', sheets: 'Sheets', slides: 'Slides', files: 'Files' };

export interface GatewayAppConfig {
  /** Lowercase id: the tool prefix (`docs_create`) and the scope prefix (`docs:read`). */
  id: string;
  label: string;
  /** The resource indicator (and the access token's `aud`). */
  resource: string;
  /** The app's /mcp over the LAN. */
  url: string;
}

export interface GatewayConfig {
  clientId: string;
  keyFile: string;
  kid: string;
  redirectUri: string;
  apps: GatewayAppConfig[];
  /** Space-separated scopes of the authorization request. */
  scope: string;
  /** MCP_GATEWAY_STATIC_TOOLS: list the Suite tools from the snapshots for every caller. */
  staticTools: boolean;
  /** MCP_GATEWAY_STATIC_LIVE: with static tools, list an app's newest full-access live list (seen on a call) instead of its snapshot. */
  staticLive: boolean;
  /** The snapshots' directory (null = the default). */
  snapshotDir: string | null;
  /** File arguments (`openai/fileParams`): allowed download hosts and the bytes per call. */
  files: { hosts: string[]; maxBytes: number };
}

const MAX_FILE_BYTES_CAP = 20 * 1024 * 1024;

const isOn = (v: string | undefined) => /^(on|1|true|yes)$/i.test((v ?? '').trim());
const isHttpUrl = (v: string) => {
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.hash;
  } catch {
    return false;
  }
};

let warned = '';
function warnOnce(msg: string) {
  if (warned.includes(msg)) return;
  warned += `${msg}\n`;
  log.warn('mcp gateway config', { problem: msg });
}

/** The gateway's settings, or null when it is off or can't run (why: gatewayProblem). */
export function gatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig | null {
  const r = resolve(env);
  return typeof r === 'string' ? null : r;
}

export type OneStepMode = 'off' | 'two-screen' | 'single';

/**
 * MCP_GATEWAY_ONE_STEP: off (unset, off, 0, false, no), two-screen (two-screen, on, 1, true, yes) or single. Anything
 * else is off (logged once): a typo must never switch on the delegated single screen.
 */
export function oneStepMode(env: NodeJS.ProcessEnv = process.env): OneStepMode {
  const v = (env.MCP_GATEWAY_ONE_STEP ?? '').trim().toLowerCase();
  if (v === 'single') return 'single';
  if (v === 'two-screen' || v === 'two_screen' || isOn(v)) return 'two-screen';
  if (v && !/^(off|0|false|no)$/.test(v)) warnOnce(`MCP_GATEWAY_ONE_STEP: "${v}" is not off, two-screen or single (treated as off)`);
  return 'off';
}

/** The one-step consent (MCP_GATEWAY_ONE_STEP) with its mode and gateway settings, or null when either is off. */
export function oneStepConfig(env: NodeJS.ProcessEnv = process.env): (GatewayConfig & { mode: Exclude<OneStepMode, 'off'> }) | null {
  const mode = oneStepMode(env);
  if (mode === 'off') return null;
  const cfg = gatewayConfig(env);
  return cfg ? { ...cfg, mode } : null;
}

/**
 * Whether gateway authorizations are pushed (PAR) with login_hint: in the single-screen mode, where the core (v1.16.4,
 * delegated consent) refuses a plain /auth for this client. Two-screen and plain gateway connects keep today's flow.
 */
export const usesPar = (env: NodeJS.ProcessEnv = process.env) => oneStepMode(env) === 'single';

/** The apps of `cfg` whose ids are in `ids`, in cfg's order (unknown ids are ignored). */
export function pickApps(cfg: GatewayConfig, ids: readonly string[]): GatewayConfig {
  const want = new Set(ids);
  const apps = cfg.apps.filter((a) => want.has(a.id));
  const extra = cfg.scope.split(' ').filter((s) => !/^[a-z]+:write$/.test(s) || !DEFAULT_GATEWAY_APPS.includes(s.split(':')[0]));
  return { ...cfg, apps, scope: [...new Set([...apps.map((a) => `${a.id}:write`), ...extra])].join(' ') };
}

/** Null when the gateway is configured and on, else why not ("off" when MCP_GATEWAY isn't on). */
export function gatewayProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const r = resolve(env);
  return typeof r === 'string' ? r : null;
}

function resolve(env: NodeJS.ProcessEnv): GatewayConfig | string {
  if (!isOn(env.MCP_GATEWAY)) return 'off';
  const oidc = oidcSettings(env);
  if (!oidc) return 'the Universal Core is not configured (CORE_ISSUER, OIDC_CLIENT_ID)';
  const clientId = (env.MCP_GATEWAY_CLIENT_ID ?? '').trim();
  const kid = (env.MCP_GATEWAY_KEY_ID ?? '').trim();
  if (!clientId) return 'MCP_GATEWAY_CLIENT_ID is not set';
  if (!kid) return 'MCP_GATEWAY_KEY_ID is not set';
  const redirectUri = (env.MCP_GATEWAY_REDIRECT_URI ?? '').trim() || `${(env.PUBLIC_URL || PUBLIC_URL).replace(/\/+$/, '')}/api/mcp-gateway/callback`;
  if (!isAbsoluteUri(redirectUri)) return `MCP_GATEWAY_REDIRECT_URI ${redirectUri} is not an absolute URI`;
  const ids = (env.MCP_GATEWAY_APPS ?? '').trim() ? env.MCP_GATEWAY_APPS!.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : DEFAULT_GATEWAY_APPS;
  const own = new Set([oidc.mcpResource, `${(env.PUBLIC_URL || PUBLIC_URL).replace(/\/+$/, '')}/mcp`, 'https://app.notiveloapp.com/mcp'].map((u) => u.replace(/\/+$/, '').toLowerCase()));
  const apps: GatewayAppConfig[] = [];
  for (const id of [...new Set(ids)]) {
    if (!DEFAULT_GATEWAY_APPS.includes(id)) {
      // Core v1.16.3: the gateway client only ever asks for the four Suite app resources.
      warnOnce(`MCP_GATEWAY_APPS: "${id}" is not one of ${DEFAULT_GATEWAY_APPS.join(', ')}`);
      continue;
    }
    const key = id.toUpperCase();
    const resource = (env[`MCP_GATEWAY_RESOURCE_${key}`] ?? '').trim();
    const url = (env[`MCP_GATEWAY_URL_${key}`] ?? '').trim();
    if (!resource || !url) {
      warnOnce(`${id} left out: MCP_GATEWAY_RESOURCE_${key} and MCP_GATEWAY_URL_${key} are both needed`);
      continue;
    }
    if (!isAbsoluteUri(resource) || resource.endsWith('/')) {
      warnOnce(`${id} left out: MCP_GATEWAY_RESOURCE_${key} must be an absolute URI without a trailing slash`);
      continue;
    }
    if (own.has(resource.toLowerCase())) {
      warnOnce(`${id} left out: MCP_GATEWAY_RESOURCE_${key} is Notivelo's own /mcp`);
      continue;
    }
    if (!isHttpUrl(url)) {
      warnOnce(`${id} left out: MCP_GATEWAY_URL_${key} is not an http(s) URL`);
      continue;
    }
    apps.push({ id, label: LABELS[id] ?? id[0].toUpperCase() + id.slice(1), resource, url });
  }
  if (!apps.length) return 'no app has both MCP_GATEWAY_RESOURCE_<APP> and MCP_GATEWAY_URL_<APP>';
  const extra = (env.MCP_GATEWAY_EXTRA_SCOPES ?? '').split(/\s+/).filter(Boolean);
  const scope = [...new Set([...apps.map((a) => `${a.id}:write`), ...extra])].join(' ');
  return {
    clientId,
    keyFile: (env.MCP_GATEWAY_KEY_FILE ?? '').trim() || DEFAULT_GATEWAY_KEY_FILE,
    kid,
    redirectUri,
    apps,
    scope,
    staticTools: isOn(env.MCP_GATEWAY_STATIC_TOOLS),
    staticLive: isOn(env.MCP_GATEWAY_STATIC_LIVE),
    snapshotDir: (env.MCP_GATEWAY_SNAPSHOT_DIR ?? '').trim() || null,
    files: fileSettings(env),
  };
}

function fileSettings(env: NodeJS.ProcessEnv): GatewayConfig['files'] {
  const hosts = (env.MCP_GATEWAY_FILE_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter((h) => /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(h));
  const raw = (env.MCP_GATEWAY_FILE_MAX_BYTES ?? '').trim();
  let maxBytes = DEFAULT_FILE_MAX_BYTES;
  if (raw) {
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0) maxBytes = Math.min(n, MAX_FILE_BYTES_CAP);
    else warnOnce(`MCP_GATEWAY_FILE_MAX_BYTES: "${raw}" is not a positive whole number (default used)`);
  }
  return { hosts: hosts.length ? hosts : DEFAULT_FILE_HOSTS, maxBytes };
}

/** Tests: forget the logged warnings. */
export function resetGatewayConfigWarnings() {
  warned = '';
}
