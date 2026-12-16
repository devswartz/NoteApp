// RT replay check for the Notivelo MCP gateway (docs/design/mcp-gateway-e2e.md, check (c)). STAGING ONLY.
// Run INSIDE the Notivelo staging container (it needs the server secret and the gateway key), from /app:
//   USER_ID=<notivelo user id> node --import tsx .verify/gateway-e2e/upb-rt-replay.ts   (steps: UPB-RT-REPLAY.md)
// It never prints a token. It:
//   1. reads the user's grant row and unseals the current refresh token (RT_old), kept in memory only;
//   2. waits (up to 30 min) until the gateway rotates it (the tester triggers a refresh by calling a tool);
//   3. sends RT_old to the core token endpoint once more (a replay), with the gateway's client assertion;
//   4. prints only the HTTP status and the OAuth error code.
// Expected: 400 invalid_grant, and the core revokes the whole grant (the tester then sees "expired or was revoked").
import { withSystemScope } from '../../server/data/db.ts';
import * as repo from '../../server/data/mcpGateway/repo.ts';
import { openSecret } from '../../server/auth.ts';
import { gatewayCore } from '../../server/mcpGateway/core.ts';
import { gatewayConfig } from '../../server/mcpGateway/config.ts';

const userId = process.env.USER_ID;
if (!userId) throw new Error('set USER_ID');
const cfg = gatewayConfig();
if (!cfg) throw new Error('gateway not configured in this container');

const row = () => withSystemScope('rt replay check', (db) => repo.grantFor(db, userId));
const first = await row();
if (!first) throw new Error('no grant for this user: connect first');
const rtOld = openSecret('mcp-gateway-refresh', first.refresh_enc);
if (!rtOld) throw new Error('cannot unseal (different secret?)');
console.log(new Date().toISOString(), 'grant found; waiting for the gateway to rotate it - trigger a refresh now');

const deadline = Date.now() + 30 * 60_000;
for (;;) {
  const r = await row();
  if (!r) throw new Error('grant disappeared before the replay');
  if (r.refresh_enc !== first.refresh_enc) break;
  if (Date.now() > deadline) throw new Error('no rotation within 30 min');
  await new Promise((res) => setTimeout(res, 1000));
}
console.log(new Date().toISOString(), 'rotated; replaying the old refresh token once');

const { token_endpoint } = await gatewayCore().endpoints();
const res = await gatewayCore().post(token_endpoint, { grant_type: 'refresh_token', refresh_token: rtOld, resource: cfg.apps[0].resource }, cfg);
console.log(new Date().toISOString(), 'replay status', res.status, 'error', res.body?.error ?? '(none)');
process.exit(0);
