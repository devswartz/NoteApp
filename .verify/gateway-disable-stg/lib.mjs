import { chromium } from 'playwright';
import fs from 'node:fs';
export const BASE = 'https://staging.notiveloapp.com';
export const DIR = new URL('.', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
export const SECRETS = DIR + '.secrets/';
const VAULT_ID = '7a7a211b-cf36-4dc5-b1ec-88843f8d0a06';
export const EMAIL = 'gw-disable-stg-20261216@rehearsal.notiveloapp.com';
const pw = () => { if (!process.env.E2E_PW) throw new Error('E2E_PW not set'); return process.env.E2E_PW; };

let shot = 0;
export async function snap(page, name) { await page.screenshot({ path: `${DIR}${name}.png`, fullPage: true }); }

/** Fill the core login form if we're on it. */
export async function coreLogin(page) {
  if (!page.url().startsWith('https://id-staging.notiveloapp.com')) return false;
  if (!(await page.locator('input[type=password]').count())) return false;
  await page.fill('input[type=email]', EMAIL);
  await page.fill('input[type=password]', pw());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForLoadState('networkidle');
  return true;
}

export async function browser() {
  const b = await chromium.launch({ headless: true });
  const statePath = SECRETS + 'state.json';
  const ctx = await b.newContext(fs.existsSync(statePath) ? { storageState: statePath } : {});
  const page = await ctx.newPage();
  return { b, ctx, page, save: () => ctx.storageState({ path: statePath }) };
}

/** Signed-in API call from the page (same origin, CSRF header from cookie). */
export async function api(page, method, path, body) {
  return page.evaluate(async ([method, path, body]) => {
    const csrf = document.cookie.split(';').map(s => s.trim()).find(s => s.startsWith('__Host-nv_csrf='))?.split('=').slice(1).join('=');
    const r = await fetch(path, { method, credentials: 'include', headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, body: j };
  }, [method, path, body]);
}

export async function ensureSignedIn(page) {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  if (page.url().includes('/login')) {
    await page.getByText('Sign in with Notivelo account').click();
    await page.waitForLoadState('networkidle');
    await coreLogin(page);
    await page.waitForURL(u => u.toString().startsWith(BASE), { timeout: 30000 });
    await page.waitForLoadState('networkidle');
  }
  return page.url();
}

// ── MCP client with the Notivelo token ──
export const tok = () => JSON.parse(fs.readFileSync(SECRETS + 'notivelo-token.json', 'utf8'));
let rid = 1;
export async function mcp(method, params = {}, token = tok().access_token) {
  const r = await fetch(BASE + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: rid++, method, params }) });
  const t = await r.text();
  let msg = null;
  try { msg = JSON.parse(t); } catch { const d = t.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5)).pop(); try { msg = JSON.parse(d); } catch { msg = t; } }
  return { status: r.status, msg };
}
export const callTool = async (name, args = {}) => { const r = await mcp('tools/call', { name, arguments: args }); return { status: r.status, result: r.msg?.result, error: r.msg?.error }; };
export const text = (res) => (res.result?.content ?? []).map(c => c.text).join('\n');
export const redact = (s) => String(s).replace(/(ticket=)[^\s"&]+/g, '$1<redacted>').replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>');
