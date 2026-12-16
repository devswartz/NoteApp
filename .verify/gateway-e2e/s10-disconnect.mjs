import { browser, ensureSignedIn, api, snap, callTool, text, redact, mcp } from './lib.mjs';
import { coreApps } from './coreapps.mjs';
const { b, page, save } = await browser();
await ensureSignedIn(page);
const before = await coreApps(page, '10a-core-apps-before-disconnect', snap);
console.log('core /account/apps before:', before.includes('Notivelo AI connector') ? 'lists Notivelo AI connector' : 'NO connector row', '|', before.slice(0, 700));
await page.goto('https://staging.notiveloapp.com/', { waitUntil: 'networkidle' });
const t0 = Date.now();
const d = await api(page, 'DELETE', '/api/mcp-gateway');
console.log('DELETE /api/mcp-gateway', d.status, JSON.stringify(d.body), (Date.now() - t0) + 'ms');
console.log('status after', JSON.stringify((await api(page, 'GET', '/api/mcp-gateway')).body));
const after = await coreApps(page, '10b-core-apps-after-disconnect', snap);
console.log('core /account/apps after:', after.includes('Notivelo AI connector') ? 'STILL lists Notivelo AI connector' : 'no connector row', '|', after.slice(0, 500));
for (const n of ['docs_list_workspaces', 'sheets_list_workspaces', 'slides_list_workspaces', 'files_list_workspaces']) {
  const r = await callTool(n); console.log(n, r.status, 'isError=' + !!r.result?.isError, redact(text(r)).slice(0, 200));
}
const l = await mcp('tools/list');
console.log('tools/list after', (l.msg?.result?.tools ?? []).filter(t => /^(docs|sheets|slides|files)_/.test(t.name)).length, 'suite tools');
await save(); await b.close();
