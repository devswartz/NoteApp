import { tok, BASE, mcp } from './lib.mjs';
const t = tok();
for (const [k, hint] of [['refresh_token', 'refresh_token'], ['access_token', 'access_token']]) {
  if (!t[k]) continue;
  const r = await fetch(BASE + '/oauth/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t[k], token_type_hint: hint, client_id: t.client_id }) });
  console.log('revoke', hint, r.status);
}
const after = await mcp('tools/list');
console.log('/mcp with revoked token', after.status);
