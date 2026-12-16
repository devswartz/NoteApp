import { browser, ensureSignedIn, api, snap, BASE } from './lib.mjs';
const { b, page, save } = await browser();
try {
  console.log('landed', (await ensureSignedIn(page)).split('?')[0]);
} catch (e) { console.log('signin error', String(e).slice(0,200)); console.log('url', page.url().split('?')[0]); console.log((await page.locator('body').innerText()).slice(0,400)); }
await snap(page, '01-signed-in');
await save();
console.log('GET /api/mcp-gateway', JSON.stringify(await api(page, 'GET', '/api/mcp-gateway')));
await b.close();
