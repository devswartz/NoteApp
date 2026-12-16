# MCP gateway (D′): one connector for Notes, Tasks and the Suite apps

Status: WIP (branch casa/3b45cefc-mcp-gateway-d-one-connec). Off by default (`MCP_GATEWAY` unset). Prod stays off
until the core and Devon OK it. Design source: handoffs/adr-0023-review.md MUST 7(b) "D′"; core-v112 design §3, §7.

## Flow (summary; detail follows with the implementation)
1. User opens Settings → "Connect Suite apps to AI" (or a suite tool call answers with a connect link).
2. Notivelo redirects to the core `/auth` as the confidential client `notivelo-mcp-gateway-<env>` (authorization
   code + PKCE S256, `private_key_jwt`), with one `resource` per suite app (`https://<app>/mcp`) and scopes
   `<app>:read <app>:write`. The user picks Read / Read and edit per app on the core consent screen.
3. Callback `/api/mcp-gateway/callback`: code exchanged (one resource), refresh token sealed (AES-256-GCM, key derived
   from JWT_SECRET, server/auth.ts sealSecret) and stored per user (sqlite + postgres twin migration).
4. Per suite tool call: per-user single-flight refresh with `resource=<app>/mcp` (one resource per request), the
   rotated refresh token is stored at once; access tokens cached in memory (min(300 s, exp) − 30 s).
5. Proxy: JSON-RPC `tools/call` to the app's bearer /mcp over the LAN (`MCP_GATEWAY_URL_<APP>`), with a `trace_id`.
   Apps verify with `verifyUserAccessToken` exactly as for Claude.
6. Tools: each granted app's `tools/list` re-exposed under its own `<app>_` names; write cap 60/min per (sub, app);
   one audit line per proxied call. `invalid_grant` on refresh drops the stored token (user reconnects).

## Environment (Notivelo server)
| Variable | Staging value | Notes |
|---|---|---|
| `MCP_GATEWAY` | `on` | anything else = off (default) |
| `MCP_GATEWAY_CLIENT_ID` | `notivelo-mcp-gateway-staging` | prod: `notivelo-mcp-gateway-prod` |
| `MCP_GATEWAY_KEY_FILE` | `/etc/notivelo/notivelo-mcp-gateway.key` | PKCS#8 PEM P-256, own key (never the notivelo-core or session.verify key) |
| `MCP_GATEWAY_KEY_ID` | `nmg-stg-2026-12` | kid in the core's appKeys |
| `MCP_GATEWAY_REDIRECT_URI` | `https://staging.notiveloapp.com/api/mcp-gateway/callback` | default `<PUBLIC_URL>/api/mcp-gateway/callback` |
| `MCP_GATEWAY_APPS` | `docs,sheets,slides,files` | apps offered |
| `MCP_GATEWAY_RESOURCE_<APP>` | `https://<app>-staging.notiveloapp.com/mcp` | exactly the app's MCP_RESOURCE (to confirm per app) |
| `MCP_GATEWAY_URL_<APP>` | LAN URL of the app's /mcp, e.g. Sheets `http://<CT130>:8089/mcp` | never /x/sheets |
The core issuer and token endpoint come from the existing OIDC settings (CORE issuer discovery).

## Key pair
`node scripts/core-key-gen.mjs <private-key-path> --kid nmg-stg-2026-12` (prod: `--kid nmg-prod-2026-12`). Prints only
the public JWK. The private key never goes into git.
