// The Suite apps' tools on Notivelo's /mcp (docs/design/mcp-gateway.md §Tools). attachGateway wraps the McpServer's
// tools/list and tools/call handlers:
//
// - tools/list: Notivelo's own tools, then each granted app's tools (its tools/list, cached 5 min per app) renamed
//   <app>_<name> (a name that already starts with "<app>_" is kept, e.g. docs_create), plus connect_suite_apps.
//   Write tools (annotations.readOnlyHint not true) are left out when the app was granted read only, or the Notivelo
//   token itself is read only. A name that clashes with a Notivelo tool is skipped.
//   Every listed name and title is unique (OpenAI's review rejects a repeated one): a Suite tool's title gets its app's
//   label ("Docs: List workspaces"; the apps share titles such as "List workspaces"), and a final pass drops a repeated
//   name and makes a repeated title unique. Annotations get the gateway's overrides (annotations.ts), descriptions its
//   wording fixes (descriptions.ts).
//   HIDDEN_TOOLS are never listed and are refused when called (OpenAI caps a connector at 128 tools, and a callable tool
//   missing from the list is itself a review finding).
//   With MCP_GATEWAY_STATIC_TOOLS=on: every configured app's tools from the checked-in snapshot (snapshot.ts), for
//   every caller, granted or not (only a read-only Notivelo token still hides write tools, like Notivelo's own). The
//   apps aren't asked; names, schemas and annotations are the apps' own. Grants are checked when a tool is called.
// - tools/call <app>_*: an access token for that app (server/mcpGateway/tokens.ts), then the app's tools/call over the
//   LAN with X-Trace-Id. Errors are tool errors with a clear next step (a connect link when the user must act).
//   Writes are capped at 60 a minute per (user, app). One audit line per call ("mcp gateway call"): never arguments,
//   results or tokens.
//   A tool with `_meta["openai/fileParams"]` (ChatGPT hands the user's file over as { download_url, file_id, … }):
//   the gateway downloads each file within its guards (files.ts) and forwards it as `content_base64` in the same
//   object; the apps never fetch outside URLs. `_meta` is listed as the app serves it.
//
// The SDK's McpServer registers its tools/list and tools/call handlers privately; the originals are read from the
// protocol's handler map (pinned by tests/mcp-gateway.test.ts, so an SDK change fails CI, not production).
import crypto from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { log } from '../log.ts';
import type { GatewayAppConfig, GatewayConfig } from './config.ts';
import { startConnect } from './connect.ts';
import { callApp } from './proxy.ts';
import { withAnnotationOverride } from './annotations.ts';
import { withDescriptionFix } from './descriptions.ts';
import { fileParamsOf, resolveFileArgs } from './files.ts';
import { appSnapshot, DEFAULT_SNAPSHOT_DIR } from './snapshot.ts';
import { accessToken, dropAccessToken, grantStatus, onForgetUser, type Access, type TokenFailure } from './tokens.ts';

export const CONNECT_TOOL = 'connect_suite_apps';
export const WRITES_PER_MINUTE = 60;
/** OpenAI's function-calling cap: tools/list must stay at or under this (tests/mcp-gateway.test.ts, prod-shaped list). */
export const MAX_LISTED_TOOLS = 128;
/**
 * Suite tools left out of this connector (names as listed here), to keep the full list (Notivelo, Flow, four apps) under
 * MAX_LISTED_TOOLS: the least needed by an assistant. Not listed and refused when called; the apps themselves keep them.
 */
export const HIDDEN_TOOLS: ReadonlySet<string> = new Set(['files_quota', 'files_get_activity', 'files_list_starred', 'files_star', 'slides_get_snapshot', 'sheets_autofit_columns']);
const LIST_TTL_MS = 5 * 60_000;
/** A call that carries files (an import) may take longer than the usual 30 s at the app. */
const FILE_CALL_TIMEOUT_MS = 120_000;

export interface GatewayCaller {
  userId: string;
  clientId: string | null;
  clientName: string | null;
  /** The end client counts as verified (see X-Notivelo-End-Client-Verified in docs/design/mcp-gateway.md). */
  clientVerified?: boolean;
  /** The Notivelo token allows writes (notes:write). */
  canWrite: boolean;
}

type Handler = (request: unknown, extra: unknown) => Promise<unknown>;

// ── Caches and the write cap ──

// Keyed by (app, access): the Suite apps filter their tools/list by the token's scope, so a read-only user's list must
// never be served to a write user. `by` is who filled the entry; a connect, reconnect or revoke drops those entries.
const lists = new Map<string, { tools: Tool[]; exp: number; by: Set<string> }>();
const listKey = (app: string, access: Access) => `${app}\u0000${access}`;
onForgetUser((userId) => {
  for (const [k, v] of lists) if (v.by.has(userId)) lists.delete(k);
});
const writes = new Map<string, number[]>();
// The newest tools/list seen with a full-access (write) grant, per app: the same for every full-access user (the apps
// filter by scope only), so it can stand in for the snapshot when MCP_GATEWAY_STATIC_LIVE is on. Never filled from a
// read-only list. Memory only: a restart goes back to the checked-in snapshot until the next call.
const observed = new Map<string, Tool[]>();
const driftLogged = new Map<string, string>();

/** Tests: forget the tool lists and the write counts. */
export function resetGatewayTools() {
  lists.clear();
  writes.clear();
  observed.clear();
  driftLogged.clear();
}

/** Compact fingerprint of what a listing shows (name, description, schema, annotations), to compare lists. */
const fingerprint = (tools: Tool[]) =>
  crypto.createHash('sha256').update(JSON.stringify([...tools].sort((a, b) => a.name.localeCompare(b.name)).map((t) => [t.name, t.description, t.inputSchema, t.annotations, t._meta]))).digest('hex');

/** Remember a full-access live list and log (once per distinct list) when it differs from the checked-in snapshot. */
function observe(app: GatewayAppConfig, raw: Tool[], snapshotDir: string | null) {
  // The checked-in snapshots carry the gateway's annotation overrides, so compare (and list) with them applied.
  const tools = raw.map((t) => {
    const annotations = withAnnotationOverride(namespaced(app.id, t.name), t.annotations);
    return { ...t, name: namespaced(app.id, t.name), ...(annotations ? { annotations } : {}) };
  });
  observed.set(app.id, tools);
  let snap = appSnapshot(app.id, snapshotDir ?? DEFAULT_SNAPSHOT_DIR);
  const live = fingerprint(tools);
  if (snap) snap = { ...snap, tools: snap.tools.map((t) => ({ ...t, name: namespaced(app.id, t.name) })) };
  if (!snap || fingerprint(snap.tools) === live || driftLogged.get(app.id) === live) return;
  driftLogged.set(app.id, live);
  const have = new Map(snap.tools.map((t) => [t.name, t]));
  const names = new Set(tools.map((t) => t.name));
  log.warn('mcp gateway snapshot drift', {
    app: app.id,
    snapshot: snap.version,
    added: tools.filter((t) => !have.has(t.name)).map((t) => t.name),
    removed: snap.tools.filter((t) => !names.has(t.name)).map((t) => t.name),
    changed: tools.filter((t) => have.has(t.name) && fingerprint([have.get(t.name)!]) !== fingerprint([t])).map((t) => t.name),
    hint: 'node scripts/refresh-gateway-snapshots.mjs --write',
  });
}

/** Take one write for (user, app): 0 when allowed, else the seconds to wait. */
export function takeGatewayWrite(userId: string, app: string, t = Date.now()): number {
  const k = `${userId}\u0000${app}`;
  const recent = (writes.get(k) ?? []).filter((x) => x > t - 60_000);
  if (recent.length >= WRITES_PER_MINUTE) {
    writes.set(k, recent);
    return Math.max(1, Math.ceil((recent[0] + 60_000 - t) / 1000));
  }
  recent.push(t);
  writes.set(k, recent);
  if (writes.size > 10_000) for (const [key, v] of writes) if (!v.some((x) => x > t - 60_000)) writes.delete(key);
  return 0;
}

// ── Naming ──

/** The name an app's tool gets here: "<app>_<name>", or the name itself when it already starts with "<app>_". */
export function namespaced(app: string, name: string): string {
  return name.startsWith(`${app}_`) ? name : `${app}_${name}`;
}

const isWrite = (t: Tool) => t.annotations?.readOnlyHint !== true;

/** "<label>: <title>", so the same title in two apps (or in Notivelo) lists as two. */
const labelled = (label: string, title: unknown) => (typeof title === 'string' && title.trim() ? `${label}: ${title.trim()}` : undefined);

/**
 * The listed tools with no repeated name (the first is kept) and no repeated title (a later repeat gets its name in
 * brackets). Titles are compared on `title` and on `annotations.title` (clients show either).
 */
export function uniqueTools(tools: Tool[]): Tool[] {
  const names = new Set<string>();
  const titles = new Set<string>();
  const out: Tool[] = [];
  for (const t of tools) {
    if (names.has(t.name)) {
      log.warn('mcp gateway: a repeated tool name was left out of tools/list', { tool: t.name });
      continue;
    }
    names.add(t.name);
    let tool = t;
    const shown = (tool.title ?? tool.annotations?.title) as string | undefined;
    if (shown !== undefined && titles.has(shown.toLowerCase())) {
      const title = `${shown} (${tool.name})`;
      tool = { ...tool, ...(tool.title !== undefined ? { title } : {}), ...(tool.annotations?.title !== undefined ? { annotations: { ...tool.annotations, title } } : {}) };
    }
    for (const x of [tool.title, tool.annotations?.title]) if (typeof x === 'string') titles.add(x.toLowerCase());
    out.push(tool);
  }
  return out;
}
const VALID_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

const fail = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });

// ── The app's own tool list ──

async function appTools(app: GatewayAppConfig, token: string, access: Access, userId: string, snapshotDir: string | null, endClient?: string | null, endClientVerified?: boolean): Promise<Tool[] | null> {
  const lk = listKey(app.id, access);
  const hit = lists.get(lk);
  if (hit && hit.exp > Date.now()) {
    hit.by.add(userId);
    return hit.tools;
  }
  const tools: Tool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await callApp(app.url, token, 'tools/list', cursor ? { cursor } : {}, crypto.randomUUID(), 10_000, endClient, endClientVerified);
    const result = r.message?.result as { tools?: unknown; nextCursor?: unknown } | undefined;
    if (r.status !== 200 || !result || !Array.isArray(result.tools)) {
      log.warn('mcp gateway tools/list failed', { app: app.id, status: r.status, userId, error: r.message?.error?.message });
      if (r.status === 401) dropAccessToken(userId, app.id);
      return null;
    }
    for (const t of result.tools as Tool[]) if (t && typeof t.name === 'string' && t.inputSchema && typeof t.inputSchema === 'object') tools.push(t);
    cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
    if (!cursor) break;
  }
  lists.set(lk, { tools, exp: Date.now() + LIST_TTL_MS, by: new Set([userId]) });
  if (access === 'write') observe(app, tools, snapshotDir);
  return tools;
}

// ── Messages ──

const connectHint = (userId: string) => {
  const { url } = startConnect(userId);
  return `Ask the user to open this link in their browser to connect (it works once, for 15 minutes): ${url}`;
};

function tokenMessage(err: TokenFailure, app: GatewayAppConfig, userId: string, staticTools = false): string {
  switch (err) {
    case 'not_connected':
      // Static listing: anyone sees the tools, so a call before connecting is normal; no link is issued per call.
      if (staticTools) return `${app.label} isn't connected yet; call ${CONNECT_TOOL} to get a link for the user to open, then try again.`;
      return `${app.label} isn't connected to this connector yet. ${connectHint(userId)}`;
    case 'revoked':
      return `The connection to ${app.label} has expired or was revoked. ${connectHint(userId)}`;
    case 'not_granted':
      return `The user didn't allow access to ${app.label} when connecting. To allow it, reconnect and tick ${app.label}. ${connectHint(userId)}`;
    default:
      return `${app.label} can't be reached right now. Try again in a minute.`;
  }
}

// ── Attaching ──

export function attachGateway(server: McpServer, who: GatewayCaller, cfg: GatewayConfig): void {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, Handler> })._requestHandlers;
  const origList = handlers?.get('tools/list');
  const origCall = handlers?.get('tools/call');
  if (!origList || !origCall) {
    log.error('mcp gateway: the MCP SDK no longer exposes the tools handlers; suite tools are off');
    return;
  }

  // Notivelo's own tool names (computed once per request: one server per request).
  let own: Promise<Set<string>> | null = null;
  const ownNames = (extra: unknown) =>
    (own ??= origList({ method: 'tools/list', params: {} }, extra).then((r) => new Set(((r as { tools?: Tool[] }).tools ?? []).map((t) => t.name))));

  /**
   * The app's tools as listed here (renamed, titled with the app's label, annotation overrides applied). `access` null =
   * the static listing (all tools, no grant needed). `seen` holds the names listed so far and gets this app's.
   */
  function listed(app: GatewayAppConfig, tools: Tool[], access: Access | null, seen: Set<string>): Tool[] {
    const out: Tool[] = [];
    for (const t of tools) {
      const name = namespaced(app.id, t.name);
      if (!VALID_NAME.test(name) || seen.has(name) || name === CONNECT_TOOL || HIDDEN_TOOLS.has(name)) continue;
      if (isWrite(t) && ((access !== null && access !== 'write') || !who.canWrite)) continue;
      seen.add(name);
      const title = labelled(app.label, t.title ?? t.annotations?.title);
      const annotations = withAnnotationOverride(name, t.annotations);
      out.push({
        ...t,
        name,
        ...(title ? { title } : {}),
        description: `[${app.label}] ${withDescriptionFix(name, t.description) ?? ''}`.trim(),
        ...(annotations ? { annotations: title && annotations.title !== undefined ? { ...annotations, title } : annotations } : {}),
      });
    }
    return out;
  }

  server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const base = (await origList(request, extra)) as { tools: Tool[] };
    const taken = await ownNames(extra);
    // A copy: `taken` (Notivelo's own names) also routes tools/call, so it must not get the apps' names.
    const seen = new Set([...taken, ...base.tools.map((t) => t.name)]);
    const extraTools: Tool[] = [];
    if (cfg.staticTools) {
      for (const app of cfg.apps) extraTools.push(...listed(app, (cfg.staticLive ? observed.get(app.id) : undefined) ?? appSnapshot(app.id, cfg.snapshotDir ?? DEFAULT_SNAPSHOT_DIR)?.tools ?? [], null, seen));
    } else if ((await grantStatus(who.userId)).connected) {
      const per = await Promise.all(
        cfg.apps.map(async (app) => {
          const t = await accessToken(who.userId, app, cfg);
          return t.ok ? { app, access: t.access, tools: (await appTools(app, t.token, t.access, who.userId, cfg.snapshotDir, who.clientName, who.clientVerified)) ?? [] } : null;
        }),
      );
      // Renamed in config order, after every fetch, so `seen` is filled in one fixed order.
      for (const r of per) if (r) extraTools.push(...listed(r.app, r.tools, r.access, seen));
    }
    if (!seen.has(CONNECT_TOOL)) extraTools.push(connectTool(cfg));
    return { ...base, tools: uniqueTools([...base.tools, ...extraTools]) };
  });

  server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    const taken = await ownNames(extra);
    if (taken.has(name)) return origCall(request, extra) as Promise<CallToolResult>;
    if (name === CONNECT_TOOL) return connectResult(who, cfg);
    const app = cfg.apps.find((a) => name.startsWith(`${a.id}_`));
    if (!app) return origCall(request, extra) as Promise<CallToolResult>;
    if (HIDDEN_TOOLS.has(name)) {
      log.info('mcp gateway call', { action: 'mcp.gateway_call', trace_id: crypto.randomUUID(), userId: who.userId, clientId: who.clientId, app: app.id, tool: name, access: 'read', outcome: 'denied', errorCode: 'hidden_tool', durationMs: 0 });
      return fail(`${app.label} has no tool called ${name} on this connector. List the tools again to see what's available.`);
    }
    return callTool(app, name, request.params.arguments ?? {});
  });

  async function callTool(app: GatewayAppConfig, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const started = Date.now();
    const traceId = crypto.randomUUID();
    let write = false;
    let fileBytes = 0;
    const audit = (outcome: 'success' | 'denied' | 'error', errorCode?: string, status?: number) =>
      log.info('mcp gateway call', {
        action: 'mcp.gateway_call',
        trace_id: traceId,
        userId: who.userId,
        clientId: who.clientId,
        clientName: who.clientName,
        app: app.id,
        tool: name,
        access: write ? 'write' : 'read',
        outcome,
        ...(errorCode ? { errorCode } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(fileBytes ? { fileBytes } : {}),
        durationMs: Date.now() - started,
      });

    let t = await accessToken(who.userId, app, cfg);
    if (!t.ok) {
      audit('denied', t.error);
      return fail(tokenMessage(t.error, app, who.userId, cfg.staticTools));
    }
    const tools = await appTools(app, t.token, t.access, who.userId, cfg.snapshotDir, who.clientName, who.clientVerified);
    if (!tools) {
      audit('error', 'unavailable');
      // (With the static listing the tool is still listed: the app is down, not gone.)
      return fail(`${app.label} can't be reached right now. Try again in a minute.`);
    }
    const tool = tools.find((x) => namespaced(app.id, x.name) === name);
    if (!tool && t.access !== 'write') {
      // The app leaves write tools out of its list for a read-only token, so "not listed" can mean "a write tool".
      audit('denied', 'read_only_grant');
      return fail(`The user allowed ${app.label} read-only access. To allow changes, reconnect and allow editing for ${app.label}. ${connectHint(who.userId)}`);
    }
    if (!tool) {
      audit('denied', 'unknown_tool');
      return fail(`${app.label} has no tool called ${name}. List the tools again to see what's available.`);
    }
    write = isWrite(tool);
    if (write && !who.canWrite) {
      audit('denied', 'insufficient_scope');
      return fail(`This connector may only read. To let it change things in ${app.label}, reconnect it and allow editing.`);
    }
    if (write && t.access !== 'write') {
      audit('denied', 'read_only_grant');
      return fail(`The user allowed ${app.label} read-only access. To allow changes, reconnect and allow editing for ${app.label}. ${connectHint(who.userId)}`);
    }
    if (write) {
      const wait = takeGatewayWrite(who.userId, app.id);
      if (wait) {
        audit('denied', 'rate_limited');
        return fail(`Too many changes in ${app.label} in a short time. Try again in ${wait} seconds.`);
      }
    }
    if (fileParamsOf(tool).length) {
      const f = await resolveFileArgs(tool, args, cfg.files);
      if (!f.ok) {
        audit('denied', 'file_refused');
        return fail(f.message);
      }
      args = f.args;
      fileBytes = f.bytes;
    }
    const params = { name: tool.name, arguments: args };
    const timeout = fileParamsOf(tool).length ? FILE_CALL_TIMEOUT_MS : undefined;
    let r = await callApp(app.url, t.token, 'tools/call', params, traceId, timeout, who.clientName, who.clientVerified);
    if (r.status === 401) {
      // The token may have been revoked or the app's keys rotated: one fresh token, one retry.
      dropAccessToken(who.userId, app.id);
      t = await accessToken(who.userId, app, cfg);
      if (!t.ok) {
        audit('denied', t.error, 401);
        return fail(tokenMessage(t.error, app, who.userId));
      }
      r = await callApp(app.url, t.token, 'tools/call', params, traceId, timeout, who.clientName, who.clientVerified);
      if (r.status === 401) {
        dropAccessToken(who.userId, app.id);
        audit('denied', 'unauthorized', 401);
        return fail(`${app.label} didn't accept the connection. ${connectHint(who.userId)}`);
      }
    }
    if (r.status === 403) {
      const scope = /insufficient_scope/.test(r.wwwAuthenticate ?? '');
      audit('denied', scope ? 'insufficient_scope' : 'forbidden', 403);
      return fail(
        scope
          ? `The user allowed ${app.label} read-only access. To allow changes, reconnect and allow editing for ${app.label}. ${connectHint(who.userId)}`
          : `${app.label} refused this request${r.message?.error?.message ? `: ${r.message.error.message}` : '.'}`,
      );
    }
    if (r.status === 429) {
      audit('denied', 'rate_limited', 429);
      return fail(`${app.label} is getting too many requests. Try again in ${r.retryAfter ?? 60} seconds.`);
    }
    if (r.status === 0 || r.status >= 500 || r.status !== 200 || !r.message) {
      audit('error', 'unavailable', r.status);
      return fail(`${app.label} can't be reached right now (${r.status || 'no answer'}). Try again in a minute.`);
    }
    if (r.message.error) {
      audit('error', `rpc_${r.message.error.code ?? 'error'}`, 200);
      return fail(`${app.label}: ${r.message.error.message ?? 'the request failed'}`);
    }
    const result = r.message.result as CallToolResult | undefined;
    if (!result || !Array.isArray(result.content)) {
      audit('error', 'bad_result', 200);
      return fail(`${app.label} sent an answer this connector can't read.`);
    }
    audit(result.isError ? 'error' : 'success', result.isError ? 'tool_error' : undefined, 200);
    return result;
  }
}

function connectTool(cfg: GatewayConfig): Tool {
  const names = cfg.apps.map((a) => a.label).join(', ');
  return {
    name: CONNECT_TOOL,
    title: 'Connect the Suite apps',
    description: cfg.staticTools
      ? `Reports which Notivelo Suite apps (${names}) the user has authorised, and returns a sign-in link for the user to open to authorise them or change their permissions. It runs no Suite operations itself: the docs_, sheets_, slides_ and files_ tools are listed separately, and each reports when its app isn't connected yet. Only the user can open the link.`
      : `Shows which Notivelo Suite apps (${names}) are connected to this connector, and returns a link that connects them (or changes what they may do). Their tools (docs_*, sheets_*, …) appear once the user has opened the link and connected them. Only the user can open the link.`,
    inputSchema: { type: 'object', properties: {} },
    // Not read-only: every call issues a new single-use connect link (server state), which points at an outside consent page.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  };
}

async function connectResult(who: GatewayCaller, cfg: GatewayConfig): Promise<CallToolResult> {
  const s = await grantStatus(who.userId);
  const apps = cfg.apps.map((a) => ({ app: a.id, name: a.label, access: s.apps[a.id] ?? (s.off.includes(a.id) ? 'not allowed (unticked when connecting)' : s.connected ? 'unknown until first use' : 'not connected') }));
  const { url } = startConnect(who.userId);
  log.info('mcp gateway call', { action: 'mcp.gateway_call', trace_id: crypto.randomUUID(), userId: who.userId, clientId: who.clientId, app: null, tool: CONNECT_TOOL, access: 'read', outcome: 'success', durationMs: 0 });
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            connected: s.connected,
            apps,
            connect_url: url,
            note: cfg.staticTools
              ? 'Give the user connect_url to open in their browser (single use, 15 minutes). After approving, call the Suite tool again.'
              : 'Give the user connect_url to open in their browser (single use, 15 minutes). After approving, list the tools again.',
          },
          null,
          1,
        ),
      },
    ],
  };
}
