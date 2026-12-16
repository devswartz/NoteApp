import { callTool, text } from './lib.mjs';
const W = '01a27112-a0c5-7709-8880-c5d52171b818';
const wb = JSON.parse(text(await callTool('sheets_list_workbooks', { workspace: W, limit: 50 })));
console.log('workbooks', wb.workbooks.length);
for (const w of wb.workbooks.slice(0, 6)) {
  const g = await callTool('sheets_get_workbook', { workbook: w.id, workspace: W });
  const r = await callTool('sheets_read_range', { workbook: w.id, workspace: W, range: 'A1:B2' });
  console.log(w.title.value, '| get:', text(g).replace(/\s+/g,' ').slice(0, 120), '| read:', !!r.result?.isError, text(r).replace(/\s+/g, ' ').slice(0, 160));
}
