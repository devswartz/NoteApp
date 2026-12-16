import { browser, ensureSignedIn, api, snap, callTool, text, redact } from './lib.mjs';
import { coreApps } from './coreapps.mjs';
const { b, page } = await browser(); await ensureSignedIn(page);
await coreApps(page, '18a-core-apps-connected', snap);
page.on('dialog', d => d.accept());
const btn = page.getByRole('button', { name: 'Disconnect' }).first();
await btn.click(); await page.waitForLoadState('networkidle');
// a confirm step may follow
const confirm = page.getByRole('button', { name: /disconnect|yes|confirm/i });
if (await confirm.count()) { await confirm.first().click().catch(() => {}); await page.waitForLoadState('networkidle'); }
await snap(page, '18b-core-apps-after-core-disconnect');
console.log(new Date().toISOString(), 'core page:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300));
for (const a of ['docs', 'sheets', 'slides', 'files', 'docs']) {
  const r = await callTool(`${a}_list_workspaces`);
  console.log(a, r.result?.isError ? 'refused: ' + redact(text(r)).slice(0, 110) : 'ok (served)');
}
await page.goto('https://staging.notiveloapp.com/', { waitUntil: 'networkidle' });
const s = (await api(page, 'GET', '/api/mcp-gateway')).body;
console.log('status', s.connected, JSON.stringify(s.apps));
await b.close();
