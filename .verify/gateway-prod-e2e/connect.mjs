// Sign in, get a token for a client, call connect_suite_apps, open the link, consent (write for all) per app.
import { launch, mcpToken, call, txt, BASE } from './lib.mjs';
const { b, ctx } = await launch();
const tok = await mcpToken(ctx, { name: 'Connect check', redirect: 'http://127.0.0.1:53991/cb' });
const r = txt(await call(tok, 'connect_suite_apps', {}));
console.log(r.replace(/ticket=[^\s"&)]+/g, 'ticket=<redacted>').slice(0, 600));
const url = r.match(/https?:\/\/[^\s"<>)]+\/api\/mcp-gateway\/authorize\?[^\s"<>)]+/)?.[0];
if (!url) { console.log('no link'); await b.close(); process.exit(1); }
const page = await ctx.newPage();
await page.goto(url, { waitUntil: 'networkidle' });
console.log('landed', page.url().split('?')[0]);
if (await page.locator('input[type=password]').count()) {
  await page.fill('input[type=email]', process.env.E2E_USER); await page.fill('input[type=password]', process.env.E2E_PW);
  await page.getByRole('button', { name: 'Sign in' }).click(); await page.waitForLoadState('networkidle');
}
const radios = await page.locator('input[type=radio]').evaluateAll((els) => els.map((e) => `${e.name.replace(/^access:/, '')}=${e.value}${e.checked ? '*' : ''}`));
console.log('radios', radios.join(' | '));
for (const e of await page.locator('input[type=radio][value=write]').all()) await e.check();
await page.getByRole('button', { name: 'Allow' }).click();
await page.waitForLoadState('networkidle');
console.log('after', page.url().split('?')[0], (await page.locator('body').innerText()).slice(0, 200).replace(/\s+/g, ' '));
const list = await (async () => { const out = []; let cursor; for (let i = 0; i < 10; i++) { const { rpc } = await import('./lib.mjs'); const x = await rpc(tok, 'tools/list', cursor ? { cursor } : {}); out.push(...x.msg.result.tools); cursor = x.msg.result.nextCursor; if (!cursor) break; } return out; })();
console.log('tools', list.length, ['docs', 'sheets', 'slides', 'files'].map((a) => `${a}:${list.filter((t) => t.name.startsWith(a + '_')).length}`).join(' '));
const ws = await call(tok, 'docs_list_workspaces', {}); console.log('docs_list_workspaces', ws.isError ? 'ERR ' + txt(ws).slice(0, 200) : 'ok');
await b.close();
