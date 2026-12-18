import fs from 'node:fs';
import { launch, mcpToken, rpc } from './lib.mjs';
const { b, ctx } = await launch();
const tok = await mcpToken(ctx, { name: 'Wording scan', redirect: 'http://127.0.0.1:53992/cb' });
const out = []; let cursor;
for (let i = 0; i < 10; i++) { const x = await rpc(tok, 'tools/list', cursor ? { cursor } : {}); out.push(...x.msg.result.tools); cursor = x.msg.result.nextCursor; if (!cursor) break; }
fs.writeFileSync(process.env.TEMP + '/prod-tools.json', JSON.stringify(out, null, 1));
console.log(out.length);
await b.close();
