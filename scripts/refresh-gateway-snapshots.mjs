#!/usr/bin/env node
// Regenerate (or check) the /mcp gateway's checked-in Suite tool snapshots from the LIVE apps, through the gateway.
// Docs: docs/design/mcp-gateway.md, section "Refreshing the snapshots".
//
//   node scripts/refresh-gateway-snapshots.mjs --env staging            show what changed (dry run)
//   node scripts/refresh-gateway-snapshots.mjs --env staging --write    rewrite server/mcpGateway/schemas/*.tools.json + SHA256SUMS
//   node scripts/refresh-gateway-snapshots.mjs --env prod --check       exit 1 when a snapshot differs from the live app (drift check)
//   options: --apps docs,files   only these apps (default: all four; the others keep their files)
//            --version-<app> X   version label written for that app (e.g. --version-docs suite-docs@3ed0835)
//
// Why through the gateway: the apps' /mcp is not public (LAN only), the gateway reaches it with a connected user's
// grant. The script signs in as a throwaway user of that environment who has connected the Suite apps with write
// access (Settings, AI connector), gets a Notivelo /mcp token (OAuth, PKCE, headless browser), calls one read tool per
// app (which makes the gateway fetch and remember the app's live list when MCP_GATEWAY_STATIC_LIVE is on; with static
// tools off the listing is live anyway), then reads tools/list and turns it back into snapshot shape: the "[Label] "
// description prefix and "Label: " title prefix are removed, tools the gateway hides (HIDDEN_TOOLS in
// server/mcpGateway/tools.ts, copied below) are kept from the old file. The gateway's wording fixes (descriptions.ts)
// are applied in what it lists, so a snapshot refreshed from an app that is not reworded yet holds the patched text;
// a reworded app's text is the app's own. The patch stays either way.
// A dry run on an unchanged app reports "unchanged": that is the check that the round trip is faithful.
//
// Credentials, never on a command line or in the repo:
//   SNAPSHOT_USER / SNAPSHOT_PASSWORD   the throwaway account (core sign-in). Staging: the Suite E2E staging user.
//   or GATEWAY_TOKEN                    a Notivelo /mcp access token (skips the browser)
//   CHROME                              optional path to a Chromium if Playwright's own isn't installed
// Playwright is loaded from this repo (@playwright/test) or from ./.verify (npm i there).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'server', 'mcpGateway', 'schemas');
// Same list as HIDDEN_TOOLS in server/mcpGateway/tools.ts (tests/mcp-gateway.test.ts checks they match).
const HIDDEN = new Set(['files_quota', 'files_get_activity', 'files_list_starred', 'files_star', 'slides_get_snapshot', 'sheets_autofit_columns']);

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (n) => args.includes(`--${n}`);
const env = opt('env');
if (env !== 'staging' && env !== 'prod') { console.error('usage: refresh-gateway-snapshots.mjs --env staging|prod [--apps docs,files] [--write|--check]'); process.exit(2); }
const LABEL = { docs: 'Docs', sheets: 'Sheets', slides: 'Slides', files: 'Files' };
const apps = (opt('apps') ?? Object.keys(LABEL).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
for (const a of apps) if (!LABEL[a]) { console.error(`unknown app ${a}`); process.exit(2); }
const BASE = env === 'staging' ? 'https://staging.notiveloapp.com' : 'https://app.notiveloapp.com';

async function chromium() {
  for (const base of [import.meta.url, pathToFileURL(path.join(root, '.verify') + path.sep).href]) {
    for (const m of ['playwright', '@playwright/test']) {
      try { const mod = await import(pathToFileURL(createRequire(base).resolve(m)).href); const c = mod.chromium ?? mod.default?.chromium; if (c) return c; } catch { /* next */ }
    }
  }
  throw new Error('Playwright not found: run `npm ci` here, or `npm i` in .verify');
}

/** A Notivelo /mcp access token: public client registered on the fly, PKCE, sign-in and consent clicked through. */
async function gatewayToken() {
  if (process.env.GATEWAY_TOKEN) return process.env.GATEWAY_TOKEN;
  const user = process.env.SNAPSHOT_USER, pw = process.env.SNAPSHOT_PASSWORD;
  if (!user || !pw) throw new Error('set SNAPSHOT_USER and SNAPSHOT_PASSWORD (or GATEWAY_TOKEN)');
  const PORT = 53990, redirect = `http://127.0.0.1:${PORT}/cb`;
  const reg = await (await fetch(`${BASE}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Gateway snapshot refresh', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) })).json();
  if (!reg.client_id) throw new Error(`client registration failed: ${JSON.stringify(reg).slice(0, 200)}`);
  const verifier = crypto.randomBytes(48).toString('base64url'), state = crypto.randomBytes(8).toString('hex');
  const browser = await (await chromium()).launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
  try {
    const page = await (await browser.newContext()).newPage();
    let code = null;
    await page.route(`http://127.0.0.1:${PORT}/**`, async (r) => { const u = new URL(r.request().url()); if (u.searchParams.get('state') === state) code = u.searchParams.get('code'); await r.fulfill({ status: 200, body: 'ok' }); });
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, scope: 'notes:read notes:write', state, resource: `${BASE}/mcp`, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    await page.goto(`${BASE}/oauth/authorize?${q}`, { waitUntil: 'networkidle' });
    for (let i = 0; i < 6 && !code; i++) {
      const sso = page.getByText('Sign in with Notivelo account');
      if (page.url().includes('/login') && (await sso.count())) { await sso.click(); await page.waitForLoadState('networkidle'); }
      if (await page.locator('input[type=password]').count()) {
        await page.fill('input[type=email]', user);
        await page.fill('input[type=password]', pw);
        await page.getByRole('button', { name: 'Sign in' }).click();
        await page.waitForLoadState('networkidle');
      }
      const btn = page.getByRole('button', { name: /^(allow|approve|continue|authori[sz]e|connect)/i }).first();
      if (!code && (await btn.count())) { await btn.click(); await page.waitForLoadState('networkidle'); }
      for (let j = 0; j < 15 && !code; j++) await page.waitForTimeout(200);
    }
    if (!code) throw new Error(`no authorization code (stopped at ${page.url().split('?')[0]})`);
    const t = await (await fetch(`${BASE}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: reg.client_id, code_verifier: verifier, resource: `${BASE}/mcp` }) })).json();
    if (!t.access_token) throw new Error(`token request failed: ${t.error ?? '?'}`);
    return t.access_token;
  } finally { await browser.close(); }
}

let rid = 1;
async function rpc(token, method, params = {}) {
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: rid++, method, params }) });
  const text = await r.text();
  let msg;
  try { msg = JSON.parse(text); } catch { msg = JSON.parse(text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop() ?? 'null'); }
  if (r.status !== 200 || !msg?.result) throw new Error(`${method}: HTTP ${r.status} ${JSON.stringify(msg?.error ?? text).slice(0, 200)}`);
  return msg.result;
}

/** A listed gateway tool back in snapshot shape. */
function unlist(t, app) {
  const label = LABEL[app];
  const strip = (x) => (typeof x === 'string' ? x.replace(new RegExp(`^${label}: `), '').replace(new RegExp(` \\(${t.name}\\)$`), '') : x);
  const out = { ...t, description: typeof t.description === 'string' ? t.description.replace(`[${label}] `, '') : t.description };
  if (out.title !== undefined) out.title = strip(out.title);
  if (out.annotations?.title !== undefined) out.annotations = { ...out.annotations, title: strip(out.annotations.title) };
  return out;
}

const token = await gatewayToken();
// One read call per app so the gateway fetches (and remembers) the app's live list; the result is not used.
for (const a of apps) await rpc(token, 'tools/call', { name: `${a}_list_workspaces`, arguments: {} }).catch((e) => console.error(`${a}: ${e.message}`));
const listed = [];
let cursor;
for (let i = 0; i < 10; i++) {
  const r = await rpc(token, 'tools/list', cursor ? { cursor } : {});
  listed.push(...r.tools);
  cursor = r.nextCursor;
  if (!cursor) break;
}

const sums = new Map(fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split(/\r?\n/).map((l) => /^([0-9a-f]{64}) [ *]?(\S+)$/i.exec(l.trim())).filter(Boolean).map((m) => [m[2], m[1]]));
let drift = 0;
for (const a of apps) {
  const file = `${a}.tools.json`;
  const old = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const live = listed.filter((t) => t.name.startsWith(`${a}_`) && t.description?.startsWith(`[${LABEL[a]}] `)).map((t) => unlist(t, a));
  if (!live.length) { console.error(`${a}: the gateway lists no ${a} tools (is the user connected with write access? is the app off?)`); drift++; continue; }
  const liveNames = new Set(live.map((t) => t.name));
  const hidden = old.tools.filter((t) => !liveNames.has(t.name) && HIDDEN.has(t.name)); // kept as they were
  // Keep the old file's tool order where it has the tool, new tools after.
  const order = new Map(old.tools.map((t, i) => [t.name, i]));
  const tools = [...live, ...hidden].sort((x, y) => (order.get(x.name) ?? 1e6) - (order.get(y.name) ?? 1e6));
  const prev = new Map(old.tools.map((t) => [t.name, t]));
  const now = new Map(tools.map((t) => [t.name, t]));
  const added = [...now.keys()].filter((n) => !prev.has(n)), removed = [...prev.keys()].filter((n) => !now.has(n));
  const changed = [...now.keys()].filter((n) => prev.has(n) && JSON.stringify(prev.get(n)) !== JSON.stringify(now.get(n)));
  const same = !added.length && !removed.length && !changed.length;
  console.log(`${a}: ${now.size} tools; ${same ? 'unchanged' : `+${added.length} -${removed.length} ~${changed.length}`}${added.length ? ` added: ${added.join(' ')}` : ''}${removed.length ? ` removed: ${removed.join(' ')}` : ''}${changed.length ? ` changed: ${changed.join(' ')}` : ''}`);
  if (same) continue;
  drift++;
  if (flag('write')) {
    const version = opt(`version-${a}`) ?? `${old.version.split('+')[0]}+live-${new Date().toISOString().slice(0, 10)}`;
    const bytes = `${JSON.stringify({ app: a, version, tools }, null, 2)}\n`;
    fs.writeFileSync(path.join(dir, file), bytes);
    sums.set(file, crypto.createHash('sha256').update(bytes).digest('hex'));
  }
}
if (flag('write')) {
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), [...sums].sort((x, y) => x[0].localeCompare(y[0])).map(([f, h]) => `${h}  ${f}`).join('\n') + '\n');
  console.log('written. If a tool count changed, update the per-app counts in tests/mcp-gateway.test.ts, then run the tests.');
} else if (drift) console.log(flag('check') ? 'DRIFT: the live apps differ from the checked-in snapshots.' : 'dry run: add --write to update the snapshots.');
process.exit(flag('check') && drift ? 1 : 0);
