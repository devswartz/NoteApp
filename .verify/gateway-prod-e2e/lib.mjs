// Prod /mcp gateway end-to-end helpers (headless Playwright + fetch). Password only from env PW, never printed.
import crypto from 'node:crypto';
import { chromium } from 'playwright';
export const BASE = 'https://app.notiveloapp.com';
export const USER = process.env.E2E_USER;
const PW = process.env.E2E_PW;
export const CHATGPT_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

export async function launch() {
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext();
  return { b, ctx };
}

async function signInIfNeeded(page) {
  const sso = page.getByText('Sign in with Notivelo account');
  if (page.url().includes('/login') && (await sso.count())) { await sso.click(); await page.waitForLoadState('networkidle'); }
  if (await page.locator('input[type=password]').count()) {
    await page.fill('input[type=email]', USER);
    await page.fill('input[type=password]', PW);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForLoadState('networkidle');
  }
}

/** Register a DCR client, run the authorization-code flow in ctx, return its access token. Redirect is intercepted, never followed. */
export async function mcpToken(ctx, { name, redirect }) {
  const reg = await (await fetch(`${BASE}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) })).json();
  if (!reg.client_id) throw new Error('register failed: ' + JSON.stringify(reg).slice(0, 200));
  const verifier = crypto.randomBytes(48).toString('base64url'), state = crypto.randomBytes(8).toString('hex');
  const page = await ctx.newPage();
  let code = null;
  const ru = new URL(redirect);
  const grab = (req) => { const u = new URL(req.url()); if (u.origin === ru.origin && u.pathname === ru.pathname && u.searchParams.get('state') === state) { code = u.searchParams.get('code'); } };
  page.on('request', grab);
  await page.route(ru.origin + '/**', (r) => r.abort());
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, scope: 'notes:read notes:write', state, resource: `${BASE}/mcp`, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  page.on("framenavigated", (f) => { if (f === page.mainFrame() && process.env.DBG) console.error("nav", f.url().split("?")[0]); });
  await page.goto(`${BASE}/oauth/authorize?${q}`, { waitUntil: "networkidle" }).catch((e) => process.env.DBG && console.error(String(e).slice(0, 150)));
  for (let i = 0; i < 6 && !code; i++) {
    await signInIfNeeded(page);
    const btn = page.getByRole('button', { name: /^(allow|approve|continue|authori[sz]e|connect)/i }).first();
    if (!code && (await btn.count())) { await btn.click(); await page.waitForLoadState('networkidle').catch(() => {}); }
    for (let j = 0; j < 15 && !code; j++) await page.waitForTimeout(200);
  }
  if (!code) throw new Error('no code; stopped at ' + page.url().split('?')[0]);
  const t = await (await fetch(`${BASE}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: reg.client_id, code_verifier: verifier, resource: `${BASE}/mcp` }) })).json();
  if (!t.access_token) throw new Error('token failed: ' + (t.error ?? '?'));
  await page.close();
  return t.access_token;
}

let rid = 1;
export async function rpc(token, method, params = {}) {
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: rid++, method, params }) });
  const text = await r.text();
  let msg; try { msg = JSON.parse(text); } catch { msg = JSON.parse(text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop() ?? 'null'); }
  return { status: r.status, msg };
}
export const call = async (token, name, args = {}) => { const r = await rpc(token, 'tools/call', { name, arguments: args }); return r.msg?.result ?? { isError: true, content: [{ text: JSON.stringify(r.msg?.error ?? r.msg) }] }; };
export const txt = (res) => (res?.content ?? []).map((c) => c.text).join('\n');
