// usage: node connect.mjs <tag> [app=read ...]
import { browser, ensureSignedIn, api, snap, coreLogin } from './lib.mjs';
const [tag, ...lower] = process.argv.slice(2);
const { b, page, save } = await browser();
await ensureSignedIn(page);
const s = await api(page, 'POST', '/api/mcp-gateway/start');
let cb = null;
page.on('response', r => { if (r.url().includes('/api/mcp-gateway/callback')) cb = r.status(); });
await page.goto(s.body.url, { waitUntil: 'networkidle' });
await coreLogin(page);
for (const l of lower) { const [app, acc] = l.split('='); await page.check(`input[name="access:https://${app}-staging.notiveloapp.com/mcp"][value="${acc}"]`); }
await snap(page, `${tag}-consent`);
await page.getByRole('button', { name: 'Allow' }).click();
await page.waitForURL(u => u.toString().includes('/api/mcp-gateway/callback'), { timeout: 30000 }).catch(() => {});
await page.waitForLoadState('networkidle');
await snap(page, `${tag}-callback`);
console.log('callback', cb, (await page.locator('body').innerText()).slice(0, 300));
await page.goto('https://staging.notiveloapp.com/', { waitUntil: 'networkidle' });
console.log('status', JSON.stringify((await api(page, 'GET', '/api/mcp-gateway')).body));
await save(); await b.close();
