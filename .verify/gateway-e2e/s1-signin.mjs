import { browser, ensureSignedIn, api, snap } from './lib.mjs';
const { b, page, save } = await browser();
console.log('landed', (await ensureSignedIn(page)).split('?')[0]);
await snap(page, '02-signed-in');
await save();
console.log('GET /api/mcp-gateway', JSON.stringify(await api(page, 'GET', '/api/mcp-gateway')));
console.log('GET /api/me', JSON.stringify((await api(page, 'GET', '/api/me')).status));
await b.close();
