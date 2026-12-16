import { browser, ensureSignedIn, api } from './lib.mjs';
const { b, page } = await browser(); await ensureSignedIn(page);
console.log('DELETE', JSON.stringify((await api(page, 'DELETE', '/api/mcp-gateway')).body)); await b.close();
