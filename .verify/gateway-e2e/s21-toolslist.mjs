// tools/list through Notivelo /mcp: count of gateway tools per app
import { mcp } from './lib.mjs';
const t0 = Date.now();
const r = await mcp('tools/list');
const tools = r.msg?.result?.tools ?? [];
const by = {};
for (const t of tools) { const p = t.name.split('_')[0]; by[p] = (by[p] || 0) + 1; }
console.log(new Date().toISOString(), 'tools/list', r.status, (Date.now() - t0) + 'ms', 'total', tools.length, JSON.stringify(by), r.msg?.error ? JSON.stringify(r.msg.error) : '');
