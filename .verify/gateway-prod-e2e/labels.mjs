import { launch, mcpToken, call, txt } from './lib.mjs';
const { b, ctx } = await launch();
const clients = [
  ['verified', await mcpToken(ctx, { name: 'ChatGPT', redirect: 'https://chatgpt.com/connector_platform_oauth_redirect' })],
  ['unverified', await mcpToken(ctx, { name: 'ChatGPT', redirect: 'https://example.invalid/cb' })],
];
const ws = JSON.parse(txt(await call(clients[0][1], 'docs_list_workspaces', {})));
const wid = (ws.workspaces ?? ws.items ?? ws)[0]?.id ?? (ws.workspaces ?? ws)[0];
console.log('workspace', typeof wid);
for (const [label, tok] of clients) {
  const c = await call(tok, 'docs_create_document', { workspace: wid, title: `E2E label check (${label})`, markdown: '# Test\n\nHello.' });
  if (c.isError) { console.log(label, 'create ERR', txt(c).slice(0, 300)); continue; }
  const doc = JSON.parse(txt(c)); const id = doc.id ?? doc.document?.id;
  const e = await call(tok, 'docs_edit_document', { workspace: wid, id, ops: [{ type: 'append', markdown: 'Edited by the label check.' }] });
  console.log(label, 'edit', e.isError ? 'ERR ' + txt(e).slice(0, 300) : 'ok');
  const v = await call(tok, 'docs_list_versions', { workspace: wid, id });
  console.log(label, 'versions', txt(v).slice(0, 900));
  const t = await call(tok, 'docs_move_to_trash', { workspace: wid, id });
  console.log(label, 'trash', t.isError ? 'ERR ' + txt(t).slice(0, 200) : 'ok');
}
await b.close();
