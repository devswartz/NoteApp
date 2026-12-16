import { mcp, callTool, text, redact, tok, browser, api, snap } from './lib.mjs';
import fs from 'node:fs';
const t = tok(); console.log('token fields', Object.keys(t).join(','), 'has_refresh', !!t.refresh_token);
const l = await mcp('tools/list'); const tools = l.msg?.result?.tools ?? [];
const by = {}; for (const x of tools) { const m = x.name.match(/^(docs|sheets|slides|files)_/); if (m) by[m[1]] = (by[m[1]] ?? 0) + 1; }
console.log('tools/list', l.status, tools.length, JSON.stringify(by));
for (const n of ['docs_list_workspaces','files_list_workspaces']) { const r = await callTool(n); console.log(n, r.status, r.result?.isError ? 'ERR' : 'ok', redact(text(r)).slice(0,300)); }
const ws = await callTool('list_workspaces'); console.log('list_workspaces', ws.status, redact(text(ws)).slice(0,300));
const { page, b, save } = await browser();
await page.goto('https://staging.notiveloapp.com/', { waitUntil: 'networkidle' });
console.log('status', JSON.stringify((await api(page,'GET','/api/mcp-gateway')).body));
await b.close();
