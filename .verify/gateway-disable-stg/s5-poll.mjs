// usage: node s5-poll.mjs <minutes> <intervalSec>   (E2E_PW in env). Logs one block per cycle to poll-log.txt (no secrets).
import fs from 'node:fs';
import { chromium } from 'playwright';
import { callTool, text, redact, tok, api, BASE, SECRETS, DIR, EMAIL, snap } from './lib.mjs';
const [mins, every] = [+process.argv[2] || 15, +process.argv[3] || 45];
const log = (s) => { const l = `${new Date().toISOString().slice(11,19)}Z ${s}`; console.log(l); fs.appendFileSync(DIR + 'poll-log.txt', l + '\n'); };
const short = (s) => redact(s).replace(/\s+/g, ' ').slice(0, 220);
let shots = 0;
async function cycle(n) {
  // 1. gateway tool calls with the existing MCP access token
  for (const name of ['docs_list_workspaces', 'files_list_workspaces', 'sheets_list_workspaces', 'list_workspaces']) {
    try { const r = await callTool(name); log(`#${n} call ${name} http=${r.status} ${r.result?.isError ? 'ERR' : (r.error ? 'RPCERR' : 'ok')} ${short(r.error ? JSON.stringify(r.error) : text(r)).slice(0, 160)}`); } catch (e) { log(`#${n} call ${name} threw ${e.message}`); }
  }
  // 2. refresh with the existing refresh token (rotate and save if it works)
  try {
    const t = tok();
    const r = await fetch(BASE + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.client_id, resource: BASE + '/mcp' }) });
    const j = await r.json().catch(() => ({}));
    if (j.access_token) { fs.writeFileSync(SECRETS + 'notivelo-token.json', JSON.stringify({ ...t, ...j })); log(`#${n} refresh http=${r.status} ok (rotated, saved)`); }
    else log(`#${n} refresh http=${r.status} ${short(JSON.stringify(j))}`);
  } catch (e) { log(`#${n} refresh threw ${e.message}`); }
  // 3. existing browser session + gateway status, then a brand-new sign-in
  const b = await chromium.launch({ headless: true });
  try {
    const st = SECRETS + 'state.json';
    const c1 = await b.newContext({ storageState: st }); const p1 = await c1.newPage();
    await p1.goto(BASE + '/', { waitUntil: 'networkidle' });
    const g = await api(p1, 'GET', '/api/mcp-gateway');
    log(`#${n} old-session landing=${p1.url().split('?')[0].replace(/\/[0-9a-f-]{36}/g, '/<id>')} /api/mcp-gateway http=${g.status} ${short(JSON.stringify(g.body))}`);
    await c1.close();
    const c2 = await b.newContext(); const p2 = await c2.newPage();
    await p2.goto(BASE + '/login', { waitUntil: 'networkidle' });
    await p2.getByText('Sign in with Notivelo account').click(); await p2.waitForLoadState('networkidle');
    if (p2.url().startsWith('https://id-staging.notiveloapp.com') && await p2.locator('input[type=password]').count()) {
      await p2.fill('input[type=email]', EMAIL); await p2.fill('input[type=password]', process.env.E2E_PW);
      await p2.getByRole('button', { name: 'Sign in' }).click(); await p2.waitForLoadState('networkidle'); await p2.waitForTimeout(1500);
    }
    const u = p2.url().split('?')[0].replace(/\/[0-9a-f-]{36}/g, '/<id>');
    const body = (await p2.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 200);
    const ok = u.startsWith(BASE) && !u.includes('/login');
    log(`#${n} new-signin ${ok ? 'SUCCEEDED' : 'REFUSED'} url=${u} page="${short(body)}"`);
    if (n === 1 || (n % 3 === 0) || !ok) await snap(p2, `04-poll-newsignin-${String(n).padStart(2, '0')}`);
    await c2.close();
  } catch (e) { log(`#${n} browser step threw ${short(e.message)}`); }
  await b.close();
}
const end = Date.now() + mins * 60000; let n = 1;
log(`poll start (${mins} min, every ${every}s)`);
while (true) { const t0 = Date.now(); await cycle(n++); if (Date.now() + 1000 > end) break; const w = every * 1000 - (Date.now() - t0); if (w > 0) await new Promise(r => setTimeout(r, w)); }
log('poll end');
