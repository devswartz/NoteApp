import fs from 'node:fs';
import { callTool, text } from './lib.mjs';
const W = '01a27112-a0c5-7709-8880-c5d52171b818';
const cf = new URL('./created.json', import.meta.url);
const created = JSON.parse(fs.readFileSync(cf, 'utf8'));
const c = await callTool('sheets_create_workbook', { workspace: W, title: 'gateway-e2e demo workbook 2026-12-16', sheets: [{ name: 'Data', values: [['app', 'tools'], ['docs', 17], ['slides', 30]] }] });
console.log('sheets_create_workbook', 'isError=' + !!c.result?.isError, text(c).replace(/\s+/g, ' ').slice(0, 400));
let wb; try { wb = JSON.parse(text(c)); created.workbook = wb; } catch {}
fs.writeFileSync(cf, JSON.stringify(created, null, 1));
const id = wb?.workbook?.id ?? wb?.id;
const r = await callTool('sheets_read_range', { workbook: id, workspace: W, range: 'A1:B3' });
console.log('sheets_read_range (new wb)', 'isError=' + !!r.result?.isError, text(r).replace(/\s+/g, ' ').slice(0, 400));
