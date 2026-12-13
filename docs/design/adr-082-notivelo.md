# ADR-082 on Notivelo's side: AI connectors through the identity core

Status: **N1 built** (branch `feat/adr082-n1`, 2026-12-13). **Owner decision 2026-12-13: Notivelo stays on its own
authorization server.** The published AI connectors (Claude plugin and directory, ChatGPT) keep using Notivelo's own
`/oauth` permanently: `MCP_AS=own` is the production setting, there is no reconnect, and **N2, N3 and N4 are not
planned**. Prod will later flip `AUTH_MODE=oidc` (sign-in only through the identity core, "Notivelo ID") and core
workspace authority; that flip does not touch connectors (§0). The `both`/`core` settings and the N2–N4 runbook below
stay in the code and on this page for reference only.

## 0. Own AS under `AUTH_MODE=oidc` (owner decision 2026-12-13, branch `fix/oauth-own-under-oidc`)

With `MCP_AS=own` (or `MCP_AS` unset) and `AUTH_MODE=oidc`:

- `/.well-known/oauth-protected-resource[/mcp]` lists only our own AS, `resource` = `<origin>/mcp` (the resource our AS
  binds its tokens to; `MCP_RESOURCE` is only advertised while the core is listed), scopes `notes:read notes:write`;
  `/.well-known/oauth-authorization-server` is served.
- `/oauth/register`, `/oauth/authorize`, `/oauth/token` (code and refresh), `/oauth/revoke` and the consent API are
  open: every gate in `server/oauth/routes.ts` follows `oauthPhase()` (`server/identity/mcpAs.ts`), i.e. `MCP_AS`,
  never `AUTH_MODE` on its own.
- Consent sign-in: password sign-in is refused, so the consent page (`src/pages/OAuthConsent.tsx`) sends the person to
  `/login`, whose one "Sign in with Notivelo account" button starts the core's web sign-in
  (`/api/auth/oidc/login?return=/oauth/consent?request=…`, `src/pages/Login.tsx` `toCore` + `pendingOAuthPath`); the
  callback returns to the consent page, signed in with the cookie session.
- `nvo_at_` tokens are accepted at `/mcp` and the tools act as the user who consented; core tokens are accepted too
  (honoured by `AUTH_MODE`), but nothing sends a connector to the core.
- `GET /api/me` → `connectorReconnect.needed` is false (no banner, no Settings notice).

**Default changed:** `MCP_AS` unset used to mean `core` under `AUTH_MODE=oidc` (the v1.5.80 rule: PRM listing the core,
`/oauth/register|authorize` 404, new code exchanges refused). Since this branch it means `own` in every `AUTH_MODE`
(only `AUTH_MODE=both` + the old `MCP_CORE_AS=1` still gives `both`), so forgetting `MCP_AS` at the oidc flip cannot cut
the connectors. Set `MCP_AS=own` in prod anyway, explicitly. Tests: `tests/oauth-own-oidc.test.ts` (the whole flow
against the mock core: PRM → DCR → authorize → core sign-in → consent → code → token → `/mcp` → refresh → revoke),
`tests/e2e/76-oidc-signin.spec.ts` (the sign-in button returns to the consent URL).

Sources: ADR-082 "AI connectors through the core" and the core-v1.12 AI connectors design (v0.3, §3.2, §5, §5.1, §7.3,
§7.4, §7.6, §7.9), both in the core repository's shared docs, plus Notivelo's review of 2026-12-13 (corrections C1–C10)
and the Church Platform rulings on it:

- refusing a write tool at call time with `403 insufficient_scope` and a step-up is a MUST; hiding write tools from a
  read-only token is a SHOULD;
- `notes:*` is a **permanent** alias of `notivelo:*`, mapped both ways;
- directory reviewer accounts can sign in at the core without MFA;
- N4 is an **announced date**, with an in-app reconnect prompt from N2 on;
- the switch is a separate `MCP_AS`, not `AUTH_MODE`.

This page replaces the "no forced disconnect" plan in [core-auth-migration.md](core-auth-migration.md) §2 and §9.3
step 10 for AI connectors.

## 1. What N1 built

| Item | Where | Notes |
|---|---|---|
| Scope alias | `server/oauth/config.ts` (`parseScopes`, `canonicalScope`, `scopeNames`) | `notivelo:read` = `notes:read`, `notivelo:write` = `notes:write`, everywhere scopes are read: `/mcp` (core and own tokens), our `/oauth/authorize` and the consent page, refresh narrowing. Internally the names stay `notes:*`. Write implies read in either name. |
| Scope names out | `server/identity/mcpAs.ts` (`mcpAdvertisedScopes`, `mcpChallengeScope`), `server/mcp/index.ts` | The step-up (`403`, `WWW-Authenticate: Bearer error="insufficient_scope", scope=…`) uses the names of the server that issued the token: `notivelo:read notivelo:write` for core tokens, `notes:read notes:write` for ours. PRM `scopes_supported` and the 401 challenge follow `MCP_AS` (table §2). Our AS metadata lists all four names. |
| Strict core token check | `server/identity/core.ts` (`typ: 'mcp'`), `server/identity/mcpResource.ts` | ES256 (alg allow-list), signature from the core's JWKS (discovery), `iss` = the core issuer, header `typ` = `at+jwt` (required), `aud` **exactly** `MCP_RESOURCE` (a string or a one-element array), `exp` present and not passed, `nbf`, 60 s skew, UUID `sub` ≠ `client_id` (a service token is refused), `client_id`, `jti`, `scope` present, no `nonce`, not revoked (account-wide revocations; `connector.*` events are not handled yet, see §6). |
| Unknown `sub` | `server/identity/mcpResource.ts`, `server/mcp/index.ts` | `sub` → `users.external_sub`; else `GET /v1/accounts/{sub}` and link by verified email when `CORE_API_URL` is on (service token: the legacy web-client token in `WORKSPACE_AUTHORITY=local`, which a core-v1.13 core refuses; set `CORE_SERVICE_AUTH=private_key_jwt` there, docs/design/core-org-authority.md). Still unknown (or the core answers 404, or no verified email): `401` with `error="invalid_token"`, an `error_description` and the JSON-RPC message "Open Notivelo once at <PUBLIC_URL> and sign in with your Notivelo account to finish setting up, then connect again." No local account is created without an email; a 404 is remembered per sub for 5 minutes and is not logged as an error |
| Write tools hidden | `server/mcp/index.ts` | A **core** token without write does not see the 13 + Flow write tools in `tools/list`. Our own `nvo_` tokens list every tool as before (unchanged behaviour for today's connectors). The 403 step-up applies to both. |
| `client_name` | `server/identity/mcpResource.ts` (`clientDisplayName`) | Activity ("… via Claude") and the audit log use the token's `client_name` claim (display only, never for authorization); without it, the host of a CIMD client id (`claude.ai`), else the id. `client_verified` is logged. |
| Audit | `server/mcp/index.ts` (`audit`) | One log line `mcp tool` per `tools/call` with the design §7.6 fields: `action: mcp.tool_called`, tool, access (read/write), userId, clientId, clientName, clientVerified, issuer (`core`/`notivelo`), outcome (`success`/`denied`/`error`), errorCode, durationMs. Never arguments, results or tokens. |
| `MCP_AS` switch | `server/identity/mcpAs.ts`, `server/oauth/routes.ts` | §2. |
| Reconnect prompt | `src/components/ConnectorReconnect.tsx`, `GET /api/me` → `connectorReconnect` | §3. |

## 2. The switch: `MCP_AS` and `MCP_OAUTH_END_DATE`

Both are read from the environment on each request; changing them means editing the env and restarting the container (there is no runtime file).
`MCP_AUTHORIZATION_SERVER` (default: the core issuer) is still the URL listed for the core.

| Setting | Step | PRM `authorization_servers` | PRM `scopes_supported` / 401 `scope=` | `/oauth/register`, `/oauth/authorize` | `/oauth/token` (code / refresh), `/oauth/revoke` | `nvo_at_` tokens at `/mcp` | Our AS metadata | Reconnect prompt |
|---|---|---|---|---|---|---|---|---|
| unset, `AUTH_MODE=local` or `both` (**default = today**) | before N2 | ours | `notes:read notes:write` | open | open | yes | served | no |
| unset, `AUTH_MODE=both`, `MCP_CORE_AS=1` (v1.5.80 flag) | = `both` | core, ours | all four / `notivelo:read notivelo:write` | open | open | yes | served | no |
| unset, `AUTH_MODE=oidc` | = `own` (since 2026-12-13; was `core`) | ours | `notes:read notes:write` | open | open | yes | served | no |
| `MCP_AS=own` (alias `notivelo`) | N1, **the production setting** | ours | `notes:read notes:write` | open (in every `AUTH_MODE`) | open | yes | served | no |
| `MCP_AS=both` | staging / rollback | core, ours | all four / `notivelo:read notivelo:write` | open | open | yes | served | no (Settings links the core's apps page) |
| `MCP_AS=core` | **N2 / N3** | core | `notivelo:read notivelo:write` | **410** `invalid_request` + pointer (register); authorize → `/oauth/consent?error=connector_moved` (the reconnect guide) | code refused (`unsupported_grant_type`), **refresh and revoke open** | yes | served | **yes** |
| `MCP_AS=core` + `MCP_OAUTH_END_DATE` in the future | N3 with the date announced | core | `notivelo:read notivelo:write` | as above | as above | yes | served | yes, with the date |
| `MCP_AS=core` + `MCP_OAUTH_END_DATE` passed | **N4** | core | `notivelo:read notivelo:write` | as above | **everything `invalid_grant`**; revoke still answers 200 | **refused (401)** | **404** | yes, "ended on <date>" |

Rules:
- `MCP_AS` is independent of `AUTH_MODE` (which only decides how people sign in to the app). With `MCP_AS` unset the
  server behaves as v1.5.80 except under `AUTH_MODE=oidc`, which now means `own` instead of `core` (§0).
- `MCP_AS=both|core` needs `CORE_ISSUER`; `MCP_OAUTH_END_DATE` must be `YYYY-MM-DD` (00:00 UTC) or an ISO date-time
  and is only allowed with `MCP_AS=core`. The server refuses to start otherwise (`checkIdentityConfig`).
- Core tokens are accepted at `/mcp` whenever the core is configured and either honoured by `AUTH_MODE` (as before)
  or listed by `MCP_AS`.
- The `/mcp` resource URL never changes: `MCP_RESOURCE` (default `<PUBLIC_URL>/mcp`, prod
  `https://app.notiveloapp.com/mcp`, staging `https://staging.notiveloapp.com/mcp`). It must equal the resource the
  core registers (N0) byte for byte.

## 3. Reconnect prompt

`GET /api/me` now carries `connectorReconnect: { needed, endDate, appsUrl, connectorUrl }` (`shared/types.ts`
`ConnectorReconnect`), for the web now and the native apps later:
- `needed`: `MCP_AS` resolves to `core` **and** the user has a live connection made with our own `/oauth` (an unrevoked,
  unexpired `nvo_` refresh token, the same rows Settings → Connected apps lists).
- `endDate`: `MCP_OAUTH_END_DATE` (ISO), only with an explicit `MCP_AS=core`; else null.
- `appsUrl`: `<core issuer>/account/apps` while the core is listed (`both`, `core`); null with `own`.
- `connectorUrl`: the address to add in the AI app.

Web: a dismissible banner (closing it hides it for 7 days; "How to reconnect" opens Settings → Connected apps) and, in
Settings → Connected apps, a notice with the steps for Claude, Claude Code and ChatGPT (remove the old connector, add it
again with the same address, sign in with the Notivelo account, allow), the date when announced, and a link to the
core's Connected apps page (also shown alone while `MCP_AS=both`). Strings: `connectorReconnect.*` in
`src/i18n/en.json`. The consent page shows the same steps for `?error=connector_moved`.

## 4. Runbook

**Not planned (owner decision 2026-12-13, §0).** Kept for reference only; do not run N2–N4 without a new decision.

### N2: new connections through the core (`MCP_AS=core`)

Preconditions (core / ops):
1. Core v1.12 in production with Notivelo's connector resource registered **exactly** as `MCP_RESOURCE`
   (`connector: true`, `notivelo:read|write`, alias `notes:*`), CIMD on (ChatGPT's package declares CIMD), core
   discovery with `registration_endpoint`, `client_id_metadata_document_supported`, `none`, the `iss` flag.
2. Core v1.11 in production (open sign-up, personal org on every sign-in path).
3. N1-pre: `CORE_API_URL` on in Notivelo prod (otherwise a core-only account gets the "No Notivelo account is linked"
   401), or an accepted decision that people open Notivelo once first.
4. This build (N1) deployed for at least one release, so `notivelo:*` scopes are understood before any core token arrives.
5. Staging dry run: `MCP_AS=core` on staging; connect Claude (web + Claude Code) and ChatGPT fresh through the core;
   check read, a write (or the step-up from read-only), Activity "via Claude"; an existing `nvo_` connection keeps
   working and refreshing (N3 behaviour of real clients is still `inference`: if a client re-reads the PRM on refresh,
   the forced reconnect happens at N2 instead of N4).
6. Reviewer accounts for the ChatGPT and Claude directories exist at the core with a password and no second factor.

Steps:
1. Count live own connections (no names):
   `SELECT count(DISTINCT g.user_id), count(*) FROM oauth_grants g WHERE g.revoked_at IS NULL AND EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = g.id AND t.kind = 'refresh' AND t.revoked_at IS NULL AND t.used_at IS NULL AND t.expires_at > <now>);`
2. Pick and announce the N4 date (suggested: at least 30 days after N2). Owner's message to current users goes out now,
   with the date.
3. Set `MCP_AS=core` and `MCP_OAUTH_END_DATE=<date>` in the prod env; restart. (Remove `MCP_CORE_AS` and any
   `MCP_AUTHORIZATION_SERVER=https://app.notiveloapp.com` stop-gap: with `MCP_AS` set they are ignored or wrong.)
4. Check: `GET /.well-known/oauth-protected-resource/mcp` lists only the core and `scopes_supported: ["notivelo:read", "notivelo:write"]`;
   `POST /oauth/register` answers 410; one fresh connect in Claude goes through the core; an existing connection still
   refreshes; a user with an old connection sees the banner.
5. Ship plugin 1.3.0 (`plugins/notivelo/.mcp.json` scopes `notivelo:read notivelo:write`) and the directory text in
   `docs/store/` (marked "N2" there). Not before: an older server would not know the new names.

Rollback: `MCP_AS=both` (both servers listed, both take new connections) or `MCP_AS=own`. Nothing is lost: connections
made through the core keep working whatever the switch says, as long as the core is configured.

### N3: overlap

Watch the count from N2 step 1 go down. The prompt stays until a user's last own connection is gone (they remove it in
the AI app, revoke it in Settings → Connected apps, or it lapses after 30 days unused).

### N4: the announced date

Nothing to do: at `MCP_OAUTH_END_DATE` our `/oauth/token` answers `invalid_grant` (Claude and ChatGPT then ask to
reconnect, which goes to the core through the PRM), `nvo_at_` tokens are refused at `/mcp` (instead of up to 1 h more),
and our AS metadata answers 404. Check those three after the date. To postpone: move the date (before it passes).
To undo after it passed: remove the date (connections whose refresh token did not expire in the meantime work again).

### N5 (later, separate change)

Remove `server/oauth/*`, `server/data/oauth/repo.ts`, the consent page, the `nvo_` path, the connected-apps API, and
drop the `oauth_*` tables (migration with its Postgres twin). The `notes:*` alias stays (permanent).

## 5. What the core must still confirm

1. Connector tokens: header `typ: at+jwt`, `aud` a single string equal to the registered resource, `jti` and `scope`
   always present (even when only `notivelo:read` was granted), `client_id` present and never equal to `sub`. Notivelo
   now refuses tokens that miss any of these.
2. `client_name` and `client_verified` claims in connector access tokens (design §3.3, "proposal"); without them
   Activity shows the CIMD host ("via claude.ai") instead of "via Claude".
3. The alias at the core accepts `notes:read` / `notes:write` at `/auth`, consent and refresh (tokens carry
   `notivelo:*` only), so plugin 1.2.0 (hard-coded `notes:*`) keeps write access.
4. The design's 401 challenge and PRM asked for `notivelo:read` only (least privilege). On Church Platform's
   recommendation Notivelo asks for `notivelo:read notivelo:write` up front in `core` and `both` (`mcpAdvertisedScopes`,
   `mcpChallengeScope`), so a new core connection can edit from the start. The 403 `insufficient_scope` step-up is kept
   for tokens that were granted read only.
5. Staging test of N3 client behaviour (a client keeps refreshing at the AS it registered with).

## 6. Not in N1 (open)

- `connector.*` webhook events (`grant_revoked`, `client_blocked`, `all_blocked`) → deny list in `verifyMcpToken`
  (design §7.9 item 7). Until then a disconnect at the core leaves the access token valid up to 900 s.
- `policies.connectors` filter (church orgs blocked by default; §7.9 item 4). Not enforced for Notivelo yet (stated gap).
- problem+json error bodies (§7.7) for new HTTP errors; JSON-RPC error bodies are unchanged.
- `MCP_ENABLED` / `MCP_WRITES` kill switches (§6.6).
- Core account lookup (core v1.13.x patch): core-v1.13 has no `GET /v1/accounts/{sub}` (404 for every account), so a
  core-only account's first /mcp call gets the "Open Notivelo once at <PUBLIC_URL> ..." 401 until the person has signed
  in to Notivelo. The call stays in place and starts working by itself once the core ships it (service scope
  `core:accounts.read`, email only with `core:members.email`; shape `{sub, display_name, status, email, email_verified}`;
  404 without a membership in an installed org or a grant to the app). Then: UPB grants the scope, and
  `core:accounts.read` is added to `CORE_SERVICE_SCOPES` (not in the default: an ungranted scope fails the whole token
  request with `invalid_scope`). Linking needs `status` active and `email_verified` true.
