import fs from 'node:fs';
import { callTool, text } from './lib.mjs';
const W = '01a27112-a0c5-7709-8880-c5d52171b818';
const cf = new URL('./created.json', import.meta.url);
const created = JSON.parse(fs.readFileSync(cf, 'utf8'));
const r = await callTool('sheets_read_range', { workbook: '0eda1e67-5952-4754-bf68-2d37fab7e4b0', workspace: W, range: 'A1:C3' });
console.log('sheets_read_range', 'isError=' + !!r.result?.isError, text(r).replace(/\s+/g, ' ').slice(0, 400));
const s = await callTool('slides_create', { workspace: W, title: 'gateway-e2e demo deck 2026-12-16', subtitle: 'staging MCP gateway test', slides: [{ title: 'Why', bullets: ['One connector', 'Four apps'], notes: 'synthetic' }, { title: 'Next', bullets: ['Prod after Devon OK'] }] });
console.log('slides_create', 'isError=' + !!s.result?.isError, text(s).replace(/\s+/g, ' ').slice(0, 500));
try { created.deck = JSON.parse(text(s)); } catch {}
fs.writeFileSync(cf, JSON.stringify(created, null, 1));
