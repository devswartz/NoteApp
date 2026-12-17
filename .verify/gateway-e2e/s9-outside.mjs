import crypto from 'node:crypto';
import { callTool, text, browser, ensureSignedIn, snap, coreLogin } from './lib.mjs';
for (const n of ['lists_list_lists', 'notivelo_list_pages', 'mail_send', 'docsx_list']) {
  const r = await callTool(n, {});
  console.log('gateway', n, r.status, JSON.stringify(r.error ?? { isError: r.result?.isError, text: text(r).slice(0, 160) }));
}
const s = await callTool('slides_rename_deck', { workspace: '01a27112-a0c5-7709-8880-c5d52171b818', id: '00000000-0000-4000-8000-000000000000', title: 'x' });
console.log('slides write while docs capped:', text(s).slice(0, 90));
// At the core: the gateway client asking for a resource outside its four.
const { b, page } = await browser();
await ensureSignedIn(page);
const CB = 'https://staging.notiveloapp.com/api/mcp-gateway/callback';
for (const extra of ['https://staging.notiveloapp.com/mcp', 'https://app.notiveloapp.com/mcp', 'https://lists-staging.notiveloapp.com/mcp', 'https://evil.example/mcp']) {
  let landed = null;
  await page.unroute('**/api/mcp-gateway/callback**').catch(() => {});
  await page.route('**/api/mcp-gateway/callback**', async (route) => { landed = route.request().url(); await route.fulfill({ status: 200, body: 'intercepted' }); });
  const v = crypto.randomBytes(48).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: 'notivelo-mcp-gateway-staging', redirect_uri: CB, scope: 'docs:write', state: 'e2e-outside', code_challenge: crypto.createHash('sha256').update(v).digest('base64url'), code_challenge_method: 'S256' });
  q.append('resource', 'https://docs-staging.notiveloapp.com/mcp'); q.append('resource', extra);
  const resp = await page.goto('https://id-staging.notiveloapp.com/auth?' + q, { waitUntil: 'networkidle' }).catch(e => null);
  await coreLogin(page);
  const tag = extra.replace(/https?:\/\//, '').replace(/[^\w]+/g, '_');
  await snap(page, `09-outside-${tag}`);
  const radios = await page.locator('input[type=radio]').evaluateAll(es => [...new Set(es.map(e => e.name))]).catch(() => []);
  const cbq = landed ? Object.fromEntries(new URL(landed).searchParams) : null;
  if (cbq) delete cbq.code;
  console.log('core', extra, '→', landed ? 'redirected to callback ' + JSON.stringify(cbq) : `page ${page.url().split('?')[0]} rows=${JSON.stringify(radios)} text=${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
  if (radios.length) { await page.getByRole('button', { name: 'Cancel' }).click().catch(() => {}); await page.waitForTimeout(1500); console.log('  cancelled →', landed ? JSON.stringify(Object.fromEntries(new URL(landed).searchParams)) : page.url().split('?')[0]); }
}
await b.close();
