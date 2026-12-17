import fs from 'node:fs';
import { callTool, text, mcp } from './lib.mjs';
const W = '01a27112-a0c5-7709-8880-c5d52171b818';
const created = {};
const lw = await callTool('list_workspaces'); 
console.log('list_workspaces core_org_id present:', text(lw).includes(`"core_org_id": "${W}"`));
const d = await callTool('docs_create_document', { workspace: W, title: 'gateway-e2e demo doc 2026-12-16', markdown: '# Gateway e2e\n\nCreated by the staging MCP gateway test (synthetic account).' });
console.log('docs_create_document', d.status, 'isError=' + !!d.result?.isError, text(d).slice(0, 500));
try { created.doc = JSON.parse(text(d)); } catch {}
const wb = await callTool('sheets_list_workbooks', { workspace: W });
console.log('sheets_list_workbooks', 'isError=' + !!wb.result?.isError, text(wb).slice(0, 600));
fs.writeFileSync(new URL('./created.json', import.meta.url), JSON.stringify(created, null, 1));
