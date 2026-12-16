import { callTool, text } from './lib.mjs';
const ws = '01a27112-a0c5-7709-8880-c5d52171b818';
const bogus = '00000000-0000-4000-8000-000000000000';
const t0 = Date.now(); const seen = {};
let first429 = null;
for (let i = 1; i <= 62; i++) {
  const r = await callTool('docs_rename_document', { workspace: ws, id: bogus, title: 'cap test' });
  const m = text(r).slice(0, 120);
  const k = /Too many changes/.test(m) ? 'CAP' : m.slice(0, 60);
  seen[k] = (seen[k] ?? 0) + 1;
  if (k === 'CAP' && !first429) first429 = { i, m };
}
console.log('elapsed s', ((Date.now() - t0) / 1000).toFixed(1), JSON.stringify(seen, null, 1), JSON.stringify(first429));
