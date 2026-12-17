// Checked-in schema snapshots of the Suite apps' tools (docs/design/mcp-gateway.md §Static Suite tools). With
// MCP_GATEWAY_STATIC_TOOLS=on, tools/list shows every configured app's tools from these files for every caller, with
// or without a grant, so OpenAI's scan (which never grants the Suite apps) sees and can approve them.
//
// One file per app, `<app>.tools.json`, shaped like Suite's per-release tools.json (an MCP tools/list result):
//   { "app": "sheets", "version": "…", "tools": [ { name, title, description, inputSchema, annotations }, … ] }
// pinned by sha256 in `SHA256SUMS` (sha256sum format: "<hex>  <file>"), like the vendored Suite packages. A file whose
// hash doesn't match, or that is missing or malformed, is left out (logged): that app then lists no static tools.
// Swapping in Suite's published file = replace `<app>.tools.json` and its line in SHA256SUMS.
//
// Snapshot only (Suite, 2026-12-16): the apps refuse an unauthenticated tools/list (their kill switch needs every
// method to answer 401 without a token), and lists fetched for one user are never reused for another.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { log } from '../log.ts';

export const DEFAULT_SNAPSHOT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'schemas');

export interface AppSnapshot {
  app: string;
  version: string;
  tools: Tool[];
}

const VALID_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const cache = new Map<string, Map<string, AppSnapshot | null>>();

/** Tests: forget the loaded snapshots. */
export function resetSnapshots() {
  cache.clear();
}

function sums(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  let text = '';
  try {
    text = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *]?(\S+)$/i.exec(line.trim());
    if (m) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}

function load(dir: string, app: string): AppSnapshot | null {
  const file = `${app}.tools.json`;
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(dir, file));
  } catch {
    log.error('mcp gateway snapshot', { app, problem: `${file} is missing`, dir });
    return null;
  }
  const want = sums(dir).get(file);
  const got = crypto.createHash('sha256').update(bytes).digest('hex');
  if (!want || want !== got) {
    log.error('mcp gateway snapshot', { app, problem: want ? 'sha256 mismatch' : 'not in SHA256SUMS', file, sha256: got });
    return null;
  }
  let j: { app?: unknown; version?: unknown; tools?: unknown };
  try {
    j = JSON.parse(bytes.toString('utf8'));
  } catch {
    log.error('mcp gateway snapshot', { app, problem: 'not JSON', file });
    return null;
  }
  if (!j || j.app !== app || !Array.isArray(j.tools)) {
    log.error('mcp gateway snapshot', { app, problem: 'not a tools.json for this app', file });
    return null;
  }
  const tools: Tool[] = [];
  for (const t of j.tools as Tool[]) {
    if (t && typeof t.name === 'string' && VALID_NAME.test(t.name) && t.inputSchema && typeof t.inputSchema === 'object' && t.inputSchema.type === 'object') tools.push(t);
    else log.warn('mcp gateway snapshot', { app, problem: 'tool left out (no valid name or inputSchema)', name: (t as { name?: unknown })?.name });
  }
  return { app, version: typeof j.version === 'string' ? j.version : 'unknown', tools };
}

/** The app's snapshot (loaded and verified once per dir), or null when it is missing or doesn't verify. */
export function appSnapshot(app: string, dir = DEFAULT_SNAPSHOT_DIR): AppSnapshot | null {
  let byApp = cache.get(dir);
  if (!byApp) cache.set(dir, (byApp = new Map()));
  if (!byApp.has(app)) {
    const s = load(dir, app);
    byApp.set(app, s);
    if (s) log.info('mcp gateway snapshot', { app, version: s.version, tools: s.tools.length });
  }
  return byApp.get(app) ?? null;
}
