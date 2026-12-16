// usage: node s20-probe.mjs <tag> [apps,comma] [--status]  -> one tool call per app with timestamp; optional gateway status
import { callTool, text, redact, browser, ensureSignedIn, api } from './lib.mjs';
const [tag, appsArg, flag] = process.argv.slice(2);
const apps = (appsArg && appsArg !== '--status' ? appsArg : 'docs,sheets,slides,files').split(',');
for (const a of apps) {
  const t0 = Date.now();
  const r = await callTool(`${a}_list_workspaces`);
  console.log(new Date().toISOString(), tag, `${a}_list_workspaces`, r.status, 'isError=' + !!r.result?.isError, (Date.now() - t0) + 'ms', redact(text(r) || JSON.stringify(r.error)).replace(/\s+/g, ' ').slice(0, 260));
}
if (flag === '--status' || appsArg === '--status') {
  const { b, page, save } = await browser();
  await ensureSignedIn(page);
  console.log(new Date().toISOString(), tag, 'status', JSON.stringify((await api(page, 'GET', '/api/mcp-gateway')).body));
  await save(); await b.close();
}
