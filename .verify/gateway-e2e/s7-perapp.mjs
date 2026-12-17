import { callTool, text, redact } from './lib.mjs';
for (const a of ['docs', 'sheets', 'slides', 'files']) {
  const r = await callTool(`${a}_list_workspaces`);
  console.log(`${a}_list_workspaces`, r.status, 'isError=' + !!r.result?.isError, redact(text(r) || JSON.stringify(r.error)).replace(/\s+/g, ' ').slice(0, 400));
}
for (const n of ['sheets_create_workbook', 'sheets_write_range', 'sheets_create']) {
  const r = await callTool(n, { workspace: '01a27112-a0c5-7709-8880-c5d52171b818', title: 'x' });
  console.log(n, r.status, 'isError=' + !!r.result?.isError, redact(text(r) || JSON.stringify(r.error)).slice(0, 300));
}
