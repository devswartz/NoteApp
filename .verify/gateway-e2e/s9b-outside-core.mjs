import crypto from 'node:crypto';
import { browser, ensureSignedIn } from './lib.mjs';
const { b, page } = await browser();
await ensureSignedIn(page);
const CB = 'https://staging.notiveloapp.com/api/mcp-gateway/callback';
for (const extra of [null, 'https://staging.notiveloapp.com/mcp', 'https://app.notiveloapp.com/mcp', 'https://lists-staging.notiveloapp.com/mcp', 'https://evil.example/mcp']) {
  const hops = [];
  const on = (r) => { if (r.url().includes('id-staging')) { const loc = r.headers()['location']; hops.push(`${r.status()} ${r.url().split('?')[0]}${loc ? ' → ' + loc.replace(/code=[^&]+/, 'code=<x>').replace(/^https:\/\/staging\.notiveloapp\.com/, '') : ''}`); } };
  page.on('response', on);
  const v = crypto.randomBytes(48).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: 'notivelo-mcp-gateway-staging', redirect_uri: CB, scope: 'docs:write', state: 'e2e-outside', code_challenge: crypto.createHash('sha256').update(v).digest('base64url'), code_challenge_method: 'S256' });
  q.append('resource', 'https://docs-staging.notiveloapp.com/mcp'); if (extra) q.append('resource', extra);
  await page.goto('https://id-staging.notiveloapp.com/auth?' + q, { waitUntil: 'networkidle' }).catch(() => {});
  const radios = await page.locator('input[type=radio]').evaluateAll(es => [...new Set(es.map(e => e.name))]).catch(() => []);
  console.log('resource docs +', extra ?? '(none: control)', '\n  ', hops.join('\n   '), '\n   consent rows:', JSON.stringify(radios));
  page.off('response', on);
  if (radios.length) await page.getByRole('button', { name: 'Cancel' }).click().catch(() => {});
  await page.waitForTimeout(800);
}
await b.close();
