import { callTool, text, redact, browser, snap } from './lib.mjs';
import { coreApps } from './coreapps.mjs';
const r = await callTool('docs_create_document', { workspace: '01a27f26-9866-7879-a865-cce8d45bf511', title: 'gw-disable test doc', markdown: 'created before core disable' });
console.log('docs_create_document', r.status, r.result?.isError ? 'ERR' : 'ok', redact(text(r)).slice(0,300));
const { page, b, save } = await browser();
console.log('core apps:', (await coreApps(page, '02-core-apps-before', (p,n)=>snap(p,n))).slice(0,500));
await save(); await b.close();
