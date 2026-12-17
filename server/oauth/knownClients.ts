// Known AI clients: the ones Notivelo shows as "verified" on the consent page.
//
// Dynamic client registration lets anyone register any client_name, so a name proves nothing. The only thing a
// client cannot fake is where the browser goes afterwards, so a client counts as known only when EVERY redirect
// URI it registered is https, on the exact host and the exact path of one allowlist entry (no substring, suffix,
// port, query or userinfo tricks). The name shown is the allowlist's own, never the client-supplied one.
//
// OAUTH_KNOWN_CLIENTS (optional JSON) replaces the defaults:
//   [{"name":"ChatGPT (OpenAI)","hosts":["chatgpt.com"],"paths":["/connector_platform_oauth_redirect"]}]
// `[]` turns verification off. A malformed value is logged and the defaults are used.
import { log } from '../log.ts';

export interface KnownClient {
  name: string;
  hosts: string[];
  paths: string[];
}

/**
 * Callbacks the vendors document: OpenAI (ChatGPT connectors / apps), Anthropic (Claude custom connectors),
 * Google (Gemini Enterprise custom MCP servers) and Microsoft (Microsoft 365 Copilot MCP plugins).
 *
 * Deliberately NOT listed (no fixed, documented callback): Copilot Studio MCP tools (the callback is per connector,
 * https://global.consent.azure-apim.net/redirect/<connector-id>, so exact path matching cannot cover it) and the
 * consumer Gemini app (oauth-redirect.googleusercontent.com/r/<id> is documented only as a wildcard).
 */
export const DEFAULT_KNOWN_CLIENTS: readonly KnownClient[] = [
  { name: 'ChatGPT (OpenAI)', hosts: ['chatgpt.com', 'chat.openai.com'], paths: ['/connector_platform_oauth_redirect'] },
  { name: 'Claude (Anthropic)', hosts: ['claude.ai', 'claude.com'], paths: ['/api/mcp/auth_callback'] },
  // Gemini Enterprise custom MCP server. Google: "Set the authorization redirect URL to
  // https://vertexaisearch.cloud.google.com/oauth-redirect"
  //   https://docs.cloud.google.com/gemini/enterprise/docs/connectors/custom-mcp-server/set-up-custom-mcp-server
  //   https://docs.cloud.google.com/gemini/enterprise/docs/connectors/custom-mcp-server/import-govern-mcp-server-agent-registry
  { name: 'Gemini Enterprise (Google)', hosts: ['vertexaisearch.cloud.google.com'], paths: ['/oauth-redirect'] },
  // Microsoft 365 Copilot MCP plugins: the redirect URI "is the same for every plugin and provider"
  //   https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/plugin-authentication-oauth
  { name: 'Microsoft 365 Copilot (Microsoft)', hosts: ['teams.microsoft.com'], paths: ['/api/platform/v1.0/oAuthRedirect'] },
];

export function parseKnownClients(raw: string | undefined): readonly KnownClient[] {
  if (raw === undefined || !raw.trim()) return DEFAULT_KNOWN_CLIENTS;
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) throw new Error('not an array');
    return v.map((e) => {
      const o = e as Partial<KnownClient>;
      const strs = (x: unknown) => Array.isArray(x) && x.length > 0 && x.every((s) => typeof s === 'string' && s);
      if (!o || typeof o.name !== 'string' || !o.name.trim() || !strs(o.hosts) || !strs(o.paths) || !o.paths!.every((p) => p.startsWith('/')))
        throw new Error('each entry needs name, hosts[] and paths[] (starting with /)');
      return { name: o.name.trim().slice(0, 60), hosts: o.hosts!.map((h) => h.toLowerCase()), paths: o.paths! };
    });
  } catch (e) {
    log.warn('OAUTH_KNOWN_CLIENTS ignored, using the defaults', { err: e instanceof Error ? e.message : String(e) });
    return DEFAULT_KNOWN_CLIENTS;
  }
}

let configured: readonly KnownClient[] | undefined;
const list = () => (configured ??= parseKnownClients(process.env.OAUTH_KNOWN_CLIENTS));
/** Tests only: replace the list (undefined re-reads the environment). */
export function setKnownClients(l: readonly KnownClient[] | undefined) {
  configured = l;
}

function entryFor(uri: string, entries: readonly KnownClient[]): KnownClient | null {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash) return null;
  return entries.find((k) => k.hosts.includes(u.hostname) && k.paths.includes(u.pathname)) ?? null;
}

/**
 * The allowlist name of the known client these redirect URIs belong to, or null (unverified). Needs at least one
 * URI, and all of them must match the same entry; a mixed set is unverified.
 */
export function verifiedClientName(redirectUris: readonly string[], entries: readonly KnownClient[] = list()): string | null {
  if (!redirectUris.length) return null;
  const first = entryFor(redirectUris[0], entries);
  if (!first) return null;
  return redirectUris.every((r) => entryFor(r, entries) === first) ? first.name : null;
}

/**
 * Verification for one authorization request: every registered redirect URI AND the one actually used must match
 * the same entry (so an edited or stale registration can't carry the badge to another destination).
 */
export function verifiedForRequest(registered: readonly string[], used: string, entries: readonly KnownClient[] = list()): string | null {
  const name = verifiedClientName(registered, entries);
  return name !== null && verifiedClientName([used], entries) === name ? name : null;
}
