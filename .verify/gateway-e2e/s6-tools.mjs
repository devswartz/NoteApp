import { mcp } from './lib.mjs';
const t0 = Date.now();
const l = await mcp('tools/list');
const tools = l.msg?.result?.tools ?? [];
const by = {};
for (const t of tools) { const m = t.name.match(/^(docs|sheets|slides|files)_/); if (m) (by[m[1]] ??= []).push(`${t.name}${t.annotations?.readOnlyHint ? '' : '*'}`); }
console.log('tools/list', l.status, tools.length, 'ms', Date.now() - t0);
for (const [a, n] of Object.entries(by)) console.log(a, n.length, n.join(' '));
const schema = Object.fromEntries(tools.filter(t => /^(docs|sheets|slides|files)_/.test(t.name)).map(t => [t.name, t.inputSchema]));
(await import('node:fs')).writeFileSync(new URL('./tool-schemas.json', import.meta.url), JSON.stringify(schema, null, 1));
