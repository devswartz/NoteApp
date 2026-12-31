# Notivelo login on the Universal Core (OIDC): migration design

Status: draft, 2026-12-08. Server work on `feat/core-auth` (from `main`), native work on
`rewrite/core-auth-native` (from `rewrite/native`). Nothing here changes production while
`AUTH_MODE` is unset (it defaults to `local`).

**Aligned with the core team's "Core ↔ Notivelo contract v0"** (Church-Platform
`docs/09-design/implementation/core-notivelo-contract-v0.md`, 2026-12-08). Our objections and requests are in
`docs/design/core-contract-review.md`; the most important is the missing refresh-reuse grace (R1).

The Universal Core ("core") is the Church Platform team's identity platform: an OIDC provider
(panva `oidc-provider` 9.x) plus orgs, entitlements and audit. Core-preprod doesn't exist yet,
so everything is built and tested against a mock provider (`tests/fixtures/mockCore.ts`) that is
configured to the same shape as the core spike.

Contents

1. Where we are today (local auth)
2. Our current `/oauth` authorization server, as built (for the core team)
3. What was agreed with the core team
4. Target architecture
5. Server design
6. Clients: web, Apple, Windows, Android, MCP connectors
7. Outbound webhooks and the public task API (own doc: `docs/design/task-webhooks-api.md`)
8. Mock provider and tests
9. Cutover and rollback
10. Open questions for the core team

---

## 1. Where we are today (local auth)

* Accounts: `users` row with `email` (unique, NOCASE) and a bcrypt hash (`bcryptjs`, cost 10,
  passwords 8–72 bytes). Email verification by emailed token (`server/verification.ts`), sign-up
  invite-only in production (`SIGNUP_MODE`).
* Sessions (`server/auth.ts`): access token = HS256 JWT `{sub, typ:'access', sid}`, 15 min
  (`ACCESS_TOKEN_TTL_S`, clamped 1–60 min in prod); refresh token = opaque random, SHA-256 hashed in
  `refresh_tokens`, 30 days, rotated on every use, a replay within 60 s returns the same
  replacement (sealed with the old token), later replay revokes the whole family (`sid`).
* No cookies anywhere. REST uses `Authorization: Bearer`; WebSockets (`/api/events`,
  `/collab/<page>`) carry the JWT in the subprotocol list `noteapp.v1, bearer.<jwt>`; sockets close
  with 4401 when the token lapses and the client reconnects with a fresh one.
* Native apps (Rust core, `crates/nv-api`) log in with email + password, store the refresh token in
  the platform keychain and refresh on 401.
* Password change/reset calls `revokeAllForUser`, which also revokes AI-connector grants.

## 2. Our current `/oauth` authorization server, as built (for the core team)

`server/oauth/*` is an OAuth 2.1 authorization server used only by AI connectors (ChatGPT, Claude,
any remote MCP client) to reach `/mcp`. It follows the MCP authorization spec (2026-07-28). Whatever
the core offers for connectors must accept every client that works here today.

### Endpoints and metadata

| | |
|---|---|
| `GET /.well-known/oauth-authorization-server` | RFC 8414; `issuer` = public origin (`PUBLIC_URL`) |
| `GET /.well-known/oauth-protected-resource` and `…/mcp` | RFC 9728; `resource` = `<origin>/mcp`, `authorization_servers` = `[origin]`, `bearer_methods_supported` = `["header"]` |
| `POST /oauth/register` | RFC 7591 DCR, JSON body, public clients only |
| `GET /oauth/authorize` | code + PKCE; `client_id` may also be a Client ID Metadata Document URL |
| `POST /oauth/token` | `authorization_code`, `refresh_token` (form or JSON body) |
| `POST /oauth/revoke` | RFC 7009 |
| `/oauth/consent?request=<id>` | web-app page: signs the user in (the app's own sign-in), shows the request, posts the decision |

Metadata advertises: `response_types_supported ["code"]`, `response_modes_supported ["query"]`,
`grant_types_supported ["authorization_code","refresh_token"]`, `code_challenge_methods_supported
["S256"]`, `token_endpoint_auth_methods_supported ["none"]`, `client_id_metadata_document_supported
true`, `authorization_response_iss_parameter_supported true`, `scopes_supported
["notes:read","notes:write"]`.

`/mcp` answers 401 with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="notes:read notes:write"`
(plus `error="invalid_token"` when a token was sent), and 403 `insufficient_scope` for a write tool
called with a read-only token.

### Token lifetimes

| Token | Lifetime | Format |
|---|---|---|
| Authorization code | 120 s, single use | opaque, hashed at rest |
| Pending authorize request (sign-in + consent) | 30 min | opaque id |
| Access token | 60 min | opaque `nvo_at_…`, SHA-256 hashed at rest, bound to resource `<origin>/mcp` |
| Refresh token | 30 days from issue (not sliding past rotation: each rotation issues a fresh 30-day token) | opaque `nvo_rt_…`, hashed |

### DCR fields we accept (`POST /oauth/register`)

* `redirect_uris` (required, 1–10): absolute, no fragment, no userinfo; `https`, or `http` on a
  loopback host (`127.0.0.1`, `[::1]`, `localhost`). Exact match at authorize time, except a
  loopback redirect may use any port (RFC 8252 §7.3). Custom schemes are not accepted today.
* `client_name` (control chars stripped, max 100, default "Unnamed app"), `client_uri` (https only,
  else dropped).
* `grant_types` must include `authorization_code` if present; `response_types` must include `code`
  if present. Anything else listed (e.g. Claude's `urn:ietf:params:oauth:grant-type:jwt-bearer`)
  is ignored, not refused.
* Any requested `token_endpoint_auth_method` is answered with `none`; no secret is ever issued.
* Every other field is ignored. Response: `client_id` (UUID), `client_id_issued_at`,
  `client_name`, `client_uri?`, `redirect_uris`, `grant_types ["authorization_code","refresh_token"]`,
  `response_types ["code"]`, `token_endpoint_auth_method "none"`.
* Rate limits: 10 registrations per IP (then 10/hour), 100 globally per hour. Clients never used are
  pruned after 7 days.

### Client ID Metadata Documents (CIMD)

`client_id` may be an https URL with a path (no fragment, no userinfo, no dot segments). We fetch it
over https only, refusing private/loopback/link-local/CGNAT/documentation addresses at connect time
(DNS-rebinding safe), no redirects, 5 s timeout, 64 KB cap, cached for its `max-age` clamped to
5 min–24 h. The document's `client_id` must equal the URL; `client_name` is required; no
`client_secret`. Quirks we depend on:

* **Claude**'s document lists `grant_types` including `urn:ietf:params:oauth:grant-type:jwt-bearer`;
  extra grant types are ignored (test: `tests/oauth.test.ts` "Shaped like Claude's real document").
* **ChatGPT**'s document says `token_endpoint_auth_method: "private_key_jwt"` but also
  `token_endpoint_auth_methods_supported: ["none","private_key_jwt"]`; we accept it as a public
  client because `none` is listed, and ChatGPT then picks `none` from our metadata
  (`server/oauth/clients.ts` `parseMetadataDocument`, test "Shaped like ChatGPT's real document").
* ChatGPT directory verification needs `/.well-known/openai-apps-challenge` (`OPENAI_APPS_CHALLENGE`),
  served as text/plain (`server/wellKnown.ts`). That stays on our origin whatever the AS is.

### Authorize request handling

* `response_type=code` only; PKCE required, `code_challenge_method=S256` only, challenge must be a
  43-char base64url string; repeated parameters are refused.
* `redirect_uri` may be omitted only when exactly one is registered.
* Unknown client or unregistered redirect never redirect: the browser lands on
  `/oauth/consent?error=…`. All other errors redirect back with `error`, `error_description`,
  `state`, `iss`.
* `state` up to 2000 chars, echoed with `iss` on success and error.
* `resource` (RFC 8707) optional; if present it must canonicalise to `<origin>/mcp` (lowercase
  scheme/host, trailing slash removed) else `invalid_target`. The token request may repeat it and
  must then match.

### Scope handling

* Scopes: `notes:read`, `notes:write`.
* Unknown scopes are **ignored**, not refused (clients send `openid`, `offline_access`, `profile` …).
* `notes:write` implies `notes:read`.
* Nothing recognised (or no `scope`) → `notes:read` (least privilege).
* The consent page lets the user grant less (e.g. read only), never more than asked.
* Refresh may narrow the access token's scopes (`scope` parameter), never widen (`invalid_scope`);
  the new refresh token keeps the grant's full scopes.
* Refresh tokens are issued without `offline_access` being asked for.

### Refresh rotation and revocation

* Every refresh returns a new access + refresh pair; the old refresh token is retired.
* Reuse of a retired refresh token within **30 s** (a retry after a lost response) returns another
  fresh pair; later reuse revokes the whole grant (connection). A replayed authorization code also
  revokes everything issued from it.
* The refresh token is bound to its `client_id` (public clients identify by `client_id` in the body
  or the user part of HTTP Basic).
* `/oauth/revoke`: a refresh token ends the whole connection, an access token only itself; unknown
  tokens and tokens of another client are silently ignored (200).
* Users see connections in Settings → Connected apps and can revoke them; a password change/reset
  revokes all of them.
* Rate limits: authorize 30/min/IP, token+revoke 60/min/IP.

### Decision: the core becomes the AS for connectors (Devon, 2026-12-08)

The core will be the authorization server for MCP/ChatGPT connectors (DCR + PKCE + resource
indicators, audience-bound JWT access tokens). The core team replicates the behaviour above,
**especially the scope rules** (unknown scopes ignored, write implies read, default read, refresh
may narrow but not widen), the CIMD/DCR leniency for Claude and ChatGPT, and the loopback-any-port rule.

Notivelo's `/mcp` becomes a **resource server** (`server/identity/mcpResource.ts`):

* Accepts core JWT access tokens validated locally via JWKS: `iss` = `CORE_ISSUER`, `aud` contains
  `MCP_RESOURCE` (default `<PUBLIC_URL>/mcp`, i.e. `https://app.notiveloapp.com/mcp`), alg in
  `OIDC_ALLOWED_ALGS` (ES256), `exp`/`nbf`, not revoked by back-channel logout.
* `scope` claim → app permissions with the same rules as `parseScopes` (`notes:write` implies
  `notes:read`; unknown ignored). A token with neither scope gets `notes:read` only if the core
  issued it for our audience **and** listed no scopes at all (mirrors our default); see open question.
* `sub` → user via §5.4; an unlinked `sub` is looked up with `GET /v1/accounts/{sub}` (MCP tokens carry no email).
* RFC 9728 metadata (`/.well-known/oauth-protected-resource[/mcp]`) lists
  `authorization_servers: [MCP_AUTHORIZATION_SERVER]` (default `CORE_ISSUER`). In `both` mode it
  lists the core first and our own origin second, and `/mcp` accepts both core JWTs and our
  `nvo_at_` tokens. In `oidc` mode the metadata names only the core and our AS takes no new connections
  (register/authorize 404), but connections made with it before the switch keep working and refreshing
  until unused for 30 days (no forced disconnects, §9).
  **Superseded for AI connectors (2026-12-13, ADR-082):** which AS `/mcp` lists is now the separate `MCP_AS` switch
  (`own|both|core`), the core's scope names `notivelo:*` are accepted as aliases of `notes:*`. **Owner decision
  2026-12-13:** the published connectors stay on our own AS for good (`MCP_AS=own`, the default in every `AUTH_MODE`):
  `oidc` mode no longer lists the core or closes our `/oauth`. See [adr-082-notivelo.md](adr-082-notivelo.md).
* Rollback: the runtime flag back to `both` (or `local`) brings our AS back at once; connections made
  through the core keep working in every mode.

Connected-apps management for core-issued grants lives at the core; Settings → Connected apps keeps listing
the `nvo_` connections until they lapse.

## 3. What was agreed with the core team

| Topic | Agreement |
|---|---|
| Protocol | OIDC code flow + PKCE (S256 only). Native apps are public clients; the web is a **confidential client behind a BFF**. |
| Web session | BFF: Notivelo keeps an HttpOnly cookie session; the browser never sees core tokens. Core access tokens for the BFF client live **5 min**. |
| Native tokens | Native apps call the Notivelo API with **core access tokens** (`aud` = `https://app.notiveloapp.com/api`, an absolute URI requested with `resource`; **ES256**, `sub` a UUID), validated locally via JWKS. Access **15 min**; refresh (`offline_access`, `prompt=consent`) **60 d sliding / 90 d absolute**, rotated on every use, **no reuse grace** (contract §4; review R1). |
| Claims | Notivelo tokens carry `sub`, `sid` (web and native, not MCP), `client_id`, `scope`, `acr`/`amr`/`auth_time`. **No** `org`, `role`, `ent` or email (contract §1 Q1, Q5). Memberships come from core `GET /v1/memberships` (a `client_credentials` service token) into our own projection, kept current by **signed webhooks** and an hourly sweep. Entitlements come from `GET /v1/entitlements`, and email and name for an unknown `sub` from `GET /v1/accounts/{sub}`. |
| Accounts | bcrypt hashes are imported into the core. Notivelo maps users by `sub` (`users.external_sub`), falling back to linking by **verified email**. |
| Logout | Back-channel logout supported; an introspection endpoint exists for urgent kills. |
| WebSockets | Validate at connect, re-validate when the client sends a refreshed token, close on back-channel logout or a membership-removed event. |
| After cutover | A core login is the only way in (no local password path when `AUTH_MODE=oidc`). |

### Redirect URIs (final list to register at the core)

| Client | Redirect URI(s) | Client type |
|---|---|---|
| Web (prod) | `https://app.notiveloapp.com/auth/callback` | confidential (BFF) |
| Web (staging) | `https://staging.notiveloapp.com/auth/callback` | confidential (BFF), own client |
| Web (local dev) | `http://localhost:3001/auth/callback`, `http://localhost:5173/auth/callback` | confidential, dev core only |
| Apple (iOS, iPadOS, macOS) | `com.devswartz.notivelo:/oauth/callback` | public, PKCE |
| Android | `com.devswartz.notivelo:/oauth/callback` | public, PKCE |
| Windows | `http://127.0.0.1:{any port}/oauth/callback` (RFC 8252 loopback) and `notivelo://oauth/callback` | public, PKCE |
| MCP AS login return (only needed if we ever go back to our own AS with core login; not used by the agreed design) | `https://app.notiveloapp.com/oauth/core-callback` | confidential (same client as web) |

Back-channel logout URI (web client): `https://app.notiveloapp.com/api/auth/oidc/backchannel-logout`
(staging likewise). Membership webhook URL: `https://app.notiveloapp.com/api/core/webhooks`.

## 4. Target architecture

```
                 ┌───────────────────────── Universal Core (OIDC, orgs, entitlements) ─────────────────────────┐
                 │  /auth  /token  /jwks  /v1/memberships  /v1/entitlements  /v1/accounts  webhooks  back-channel logout │
                 └──────▲───────────────────▲────────────────────────▲───────────────────────────┬────────────┘
     code+PKCE (conf.)  │                   │ code+PKCE (public)     │ JWKS (cached)             │ logout_token,
                        │                   │                        │                           │ membership webhooks
┌───────────────┐   ┌───┴─────────────── Notivelo server ────────────┴───────────────────────────▼──┐
│ Browser (SPA) │──▶│ BFF: /auth/login → core → /auth/callback → cookie session (bff_sessions)      │
│ HttpOnly cookie│   │ IdentityProvider: local | oidc | both                                        │
└───────────────┘   │ requireAuth: app JWT (local) | BFF cookie | core access token (JWKS)          │
┌───────────────┐   │ identity mapping: sub → users.external_sub (fallback verified email)         │
│ Native apps   │──▶│ org sync → workspace memberships; ent gate                                   │
│ core tokens    │   │ /api/events, /collab: same three credentials; re-auth message; kill on logout │
└───────────────┘   └──────────────────────────────────────────────────────────────────────────────┘
```

### AUTH_MODE

| Mode | Password sign-in / sign-up / reset | New core sign-ins (web BFF login, native linking, advertised in `/api/auth/config`) | Existing core credentials (web session cookies, core access tokens, core-issued MCP tokens) | Our connector AS (`/oauth`) | Use |
|---|---|---|---|---|---|
| `local` (default) | yes | no (404) | **honoured** while OIDC is configured (`OIDC_HONOUR_IN_LOCAL=0` turns that off) | yes | today; prod until cutover; last-resort rollback |
| `both` | yes | yes | yes | yes (metadata lists the core first) | migration window; **the rollback target** |
| `oidc` | **no** (`/auth/login`, `/auth/register`, `/auth/forgot`, `/auth/reset`, `/me/password` → 403 `local_auth_disabled`) | yes | yes | no new connections (register/authorize 404); existing ones still refresh and revoke | after cutover |

Two rules make every switch safe (§9):

* **Nothing already signed in is ever thrown out by a mode change.** Our own access/refresh tokens work in
  every mode (they are ours); core credentials work in every mode while OIDC is configured. Sessions end only
  when they expire naturally, the user signs out, or the core revokes them (back-channel logout / webhook).
* **The mode is a runtime flag.** `AUTH_MODE` (env) is the default; the file `<DATA_DIR>/auth-mode` (one word)
  overrides it, is re-read at most once a second, and is written atomically by `PUT /api/admin/auth-mode`
  (site admins) or by an operator in the container. No restart, no deploy, no dropped sockets.

## 5. Server design

### 5.1 Config (`server/identity/config.ts`)

| Env | Meaning |
|---|---|
| `AUTH_MODE` | `local` \| `oidc` \| `both`; default `local`. |
| `CORE_ISSUER` | **The one core value**: the issuer, a bare origin (`OIDC_ISSUER` is accepted as the older name). Endpoints and JWKS come from its discovery, the app API is `<issuer>/v1`, the apps learn it from us. Overridden at runtime by `<DATA_DIR>/core-issuer` (`PUT /api/admin/core-issuer`). |
| `OIDC_CLIENT_ID` | Web BFF confidential client id (default `notivelo-web`). The core authenticates it with `client_secret_basic`: the token and revocation calls send HTTP Basic, never the secret in the body. |
| `OIDC_CLIENT_SECRET_FILE` | **The web client secret, from a file** (production: `/etc/notivelo/oidc-client-secret`, 0400, uid 1000, on the read-only `/etc/notivelo` mount). First line, trimmed, like `DATABASE_URL_FILE`; re-read within a second when replaced. Never logged; errors name the variable, not the value. |
| `OIDC_CLIENT_SECRET` | The same secret inline (tests, dev). Prefer the file. If both are set they must be equal, or the server refuses to start (in every `AUTH_MODE`). |
| `OIDC_NATIVE_CLIENT_ID` | Public client id of the native apps (default `notivelo-native`). |
| `OIDC_NATIVE_PLATFORMS` | Where native "Sign in with …" is offered: `windows,apple,android` (default all). The rollout dial; no rebuild. |
| `OIDC_NATIVE_CLIENT_ID_WINDOWS` / `_APPLE` / `_ANDROID` | Optional per-platform client ids (default `OIDC_NATIVE_CLIENT_ID`). |
| `CORE_INTERNAL_URL` | Optional private base for **server-to-core** calls (discovery, JWKS, token, revocation, `/v1`), e.g. `http://<core-host>:<port>`. A URL under the issuer is rewritten to it and sent with the public `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto` (and, over https, SNI). Tokens are still validated against `CORE_ISSUER`, discovery must still name `CORE_ISSUER`, and browser redirects (authorize, end session) and the apps use the public issuer. `CORE_INTERNAL_HOST` overrides the Host sent (`-` = don't override). |
| `CORE_ISSUER_FILE` | Runtime issuer file (default `<DATA_DIR>/core-issuer`). |
| `OIDC_AUDIENCE` | Expected `aud` of core access tokens sent to our API: an **absolute URI**, default `<PUBLIC_URL>/api`. Clients send it as `resource`. Startup refuses a relative value. |
| `OIDC_PROVIDER_NAME` | Button label ("Sign in with …"): **`OIDC_PROVIDER_NAME="Notivelo account"`** in production and staging (default "Universal Core"). |
| `OIDC_SCOPES` | Default `openid email profile offline_access`. With `offline_access` the authorize request (web BFF and native) also sends `prompt=consent`: the core issues refresh tokens only then. |
| `OIDC_ALLOWED_ALGS` | Default `ES256` (tests may add `RS256`). |
| `OIDC_ORG_WORKSPACES` | `mapped` (default: only orgs in `org_workspaces` sync) \| `auto` (create a workspace for a new org). |
| `CORE_WEBHOOK_SECRET` | HMAC secret(s) for core webhooks; `new,old` during our own rotation. Unset: `/api/core/webhooks` refuses every delivery (401) and nothing else changes. |
| `CORE_API_URL` | The core's app API, default `<issuer>/v1`; also the `resource` of our service token. `off` (or `-`): the core has no app API (core-v1). Nothing asks for a service token or calls `/v1`; memberships stay Notivelo's own, the hourly sweep does nothing, an unlinked `sub` is not looked up, and accounts are linked by `POST /api/admin/core-links`. |
| `CORE_SERVICE_CLIENT_ID` / `CORE_SERVICE_CLIENT_SECRET` | Service client for `client_credentials` (default: the web client's credentials). |
| `ENTITLEMENTS_ENFORCE` | `1` enforces the entitlements gate; otherwise it only logs (default allow). |
| `BFF_COOKIE_NAME` | Default `__Host-nv_session` when `PUBLIC_URL` is https, else `nv_session`. |
| `AUTH_MODE_FILE` | Runtime flag file (default `<DATA_DIR>/auth-mode`); overrides `AUTH_MODE` without a restart (§9). |
| `OIDC_HONOUR_IN_LOCAL` | `0` = in `local` mode refuse existing core credentials too (default: honour them). |
| `MCP_RESOURCE` / `MCP_AUTHORIZATION_SERVER` | `aud` of connector tokens (default `<PUBLIC_URL>/mcp`) / the AS `/mcp` advertises (default: the issuer). |

Startup refuses `AUTH_MODE=oidc|both` without `CORE_ISSUER` (absolute) and the client secret (`OIDC_CLIENT_SECRET_FILE`
or `OIDC_CLIENT_SECRET`) in production, and refuses any mode when the secret file is unreadable or empty or the two
variables differ.

**The issuer is configuration only.** Nothing in the server, the web app or the native apps hard-codes a core
host: the server reads `CORE_ISSUER`, and the apps learn the issuer from `GET /.well-known/notivelo-auth` (or
`GET /api/auth/config` → `oidc.issuer`) and run discovery there. Core-preprod (Devon, 2026-12-08) is
**`https://id-preprod.example.com`**. It is temporary; the production hostname is still to be decided.

Example for staging against core-preprod (`/opt/noteapp/staging/.env`; secrets come from the core team, and the
client ids are the contract's §10 names). `deploy/.env.example` should get the same block; that file belongs to
the deploy owner:

```
# ===== Universal Core sign-in (docs/design/core-auth-migration.md) =====
# AUTH_MODE stays local until Phase 2; the runtime flag (/data/auth-mode) switches it without a restart.
AUTH_MODE=local
# core-preprod (temporary hostname; production TBD). Bare origin, no path.
CORE_ISSUER=https://id-preprod.example.com
OIDC_CLIENT_ID=notivelo-web-staging
# The web client secret from a mounted file (first line, trimmed); never put it in .env.
OIDC_CLIENT_SECRET_FILE=/etc/notivelo/oidc-client-secret
OIDC_NATIVE_CLIENT_ID=notivelo-native
# Rollout dial (Windows first, then Apple, then Android): widen this, no rebuild.
OIDC_NATIVE_PLATFORMS=windows
OIDC_PROVIDER_NAME="Notivelo account"
# Absolute URIs (RFC 8707). These are the defaults for PUBLIC_URL=https://staging.notiveloapp.com:
# OIDC_AUDIENCE=https://staging.notiveloapp.com/api
# MCP_RESOURCE=https://staging.notiveloapp.com/mcp
# The core's app API; default <CORE_ISSUER>/v1:
# CORE_API_URL=https://id-preprod.example.com/v1
CORE_WEBHOOK_SECRET=
# AUTH_MODE=oidc only: the core's hosted reset page the web links to (§6 "oidc-only sign-in pages").
# Default <CORE_ISSUER>/recover; off = no link.
# CORE_PASSWORD_RESET_URL=https://id-preprod.example.com/recover
# AUTH_MODE=oidc only: open (default) | invite; whether the core lets strangers sign up (§6).
# CORE_SIGNUP=open
# AUTH_MODE=oidc only: auto (default: follow the core's discovery) | off; off never sends prompt=create (§6).
# CORE_PROMPT_CREATE=auto
```

#### Swapping the core's domain (preprod → production)

The production hostname isn't known yet. Everything is ready so that the swap is **one value: the issuer**.

| What | Where it comes from | Changes at the swap? |
|---|---|---|
| Issuer | `CORE_ISSUER` (env), or the runtime file via `PUT /api/admin/core-issuer` | **yes: the one value** |
| Authorize, token, revocation, end-session, JWKS URLs | the new issuer's discovery (cached 1 h, keyed by issuer) | derived |
| App API (`/v1/memberships`, `/v1/entitlements`, `/v1/accounts`) | `<issuer>/v1` | derived |
| `authorization_servers` in `/mcp`'s RFC 9728 metadata | the issuer | derived |
| Audiences (`<PUBLIC_URL>/api`, `/mcp`) | ours | no |
| Client ids (`notivelo-web`, `notivelo-web-staging`, `notivelo-native`) | contract §10: stable names | no (if the production core registers the same names) |
| Web client secret, webhook secret | env | **only if the production core issues new ones.** Set them ahead of time: `CORE_WEBHOOK_SECRET` takes a list (`prod,preprod`), and `OIDC_CLIENT_SECRET` should be agreed equal, or changed in the same release |
| Native apps | learn the issuer from `/.well-known/notivelo-auth` at every sign-in, then run discovery | **no rebuild** |
| Native redirect URIs | fixed per app (`http://127.0.0.1/oauth/callback`, `notivelo://oauth/callback`, `com.devswartz.notivelo:/oauth/callback`) | no (registered once at each core) |

How: `PUT /api/admin/core-issuer {"issuer":"https://<prod>"}` (site admin). It checks the new issuer's discovery
and JWKS first and refuses a host that doesn't answer. It is effective within a second, with no restart and no
deploy. Then set `CORE_ISSUER` in the env at the next release and clear the override (`{"issuer": null}`).
Alternatively, edit `CORE_ISSUER` in the env and restart once.

What a swap does to existing sign-ins: tokens and web sessions from the *old* issuer stop working, because they
are signed by another core. Real users stay on local sign-in until the production domain is live (Devon,
2026-12-08), so only rehearsal accounts are affected. Native apps signed in at preprod get "signed out" at their
next refresh and sign in again at production.

**Nothing needs a rebuild.** The only rebuild case would be adding a new redirect URI or URL scheme, and the
domain swap doesn't need one.

### 5.2 Identity layer (`server/identity/`), as built

| Module | Role |
|---|---|
| `config.ts` | `authMode()` (env + runtime flag), `localEnabled()`, `oidcEnabled()` (new core sign-ins), `oidcHonoured()` (existing core credentials), `oidcSettings()`, startup check |
| `core.ts` | discovery (1 h cache), JWKS (cached; unknown `kid` → refresh, at most every 30 s), sync + async JWT validation (alg allow-list, iss, aud, exp/nbf ±60 s, RFC 9068 `typ`, UUID `sub`), token endpoint, revocation, `client_credentials` service token (cached, single flight), `/v1/memberships`, `/v1/entitlements`, `/v1/accounts/{sub}` |
| `memberships.ts` | the membership projection (`core_memberships`): sync per `sub` on sign-in, webhook and hourly sweep; unknown-sub resolution through `/v1/accounts` |
| `authenticate.ts` | the one place that turns a request or socket upgrade into a user: app JWT → core JWT → web session cookie (+ CSRF Origin check) ; socket re-auth |
| `sessions.ts` | BFF sessions (sealed core tokens, 5-min refresh, outage grace 1 h), socket watcher, back-channel revocations, socket kill |
| `users.ts` | `sub` → user, link by verified email, provision; memberships → workspace reconciliation |
| `routes.ts` | `/api/auth/oidc/*`, `/auth/callback`, back-channel logout, native link, core webhooks, `/auth/config` additions |
| `mcpResource.ts` | `/mcp` as a resource server for core JWTs; RFC 9728 metadata per mode |
| `entitlements.ts` | `core_entitlements` cache and `requireEntitlement()` per workspace (default allow) |

The "local provider" is the existing password code (`server/routes/auth.ts`), untouched except for the
`local_auth_disabled` guard. `requireAuth` (`server/auth.ts`) now calls `authenticateRequest`; sockets
(`server/events.ts`, `server/collab.ts`) call `authenticateUpgrade`.

### 5.3 Web: BFF login (confidential client)

```
GET  /api/auth/oidc/login?return=/path      → 302 core /authorize (code, S256, state, nonce, scope, prompt=consent if offline_access)
GET  /auth/callback  (also /api/auth/oidc/callback for dev)
       → validate state (single use, 10 min), exchange code with client secret + verifier,
         validate ID token, map/link user (5.4), sync orgs (5.5),
         create bff_sessions row, Set-Cookie (HttpOnly, Secure, SameSite=Lax, Path=/), 302 return path
POST /api/auth/oidc/logout  {for?}          → revoke core refresh token (best effort), delete session, clear cookie,
                                              return {endSessionUrl, session} for RP-initiated logout
POST /api/auth/oidc/backchannel-logout      → logout_token (JWT, JWKS-validated, events claim, no nonce) → kill sessions + sockets
```

`bff_sessions`: `id_hash` (SHA-256 of the cookie value), `user_id`, `core_sub`, `core_sid`,
`refresh_enc` (core refresh token, AES-256-GCM under a key derived from `JWT_SECRET`),
`access_expires_at` (5 min), `claims` (latest `sid`, `acr`, `amr`), `created_at`,
`last_seen_at`, `expires_at`, `revoked_at`.

A sign-out names the session it is meant for. `GET /api/me` gives a web session's name (`sessionRef`: a hash of
the session's row id, so it stays the same for the whole session, opens nothing and needs no column). The logout
request carries it as `for`. The server ends the browser's session only when its name is that one; otherwise it
answers `session: "other"`, ends nothing and leaves the cookies alone. So a sign-out that arrives late (it was made
without a network) never ends a session that started after it. `session` is `"ended"` or `"none"` otherwise. For
a session that has already ended, the answer carries `endSessionUrl` again only when the request comes with that
session's own cookie, its own valid CSRF token and its name (a sign-out whose answer was lost). A request without
`for` ends the browser's session as before (older clients). `GET /api/auth/oidc/login?fresh=1` asks the core for
a fresh login (`prompt=login`, `max_age=0`) and comes back as an ordinary sign-in.

`requireAuth` accepts the cookie when no `Authorization` header is present. When the session's
core access token is older than its 5-minute lifetime, the request first refreshes it at the core
(one in flight per session); a refused refresh (revoked, user disabled) ends the session (401). So a
core-side kill reaches the web within 5 minutes even without back-channel logout. CSRF: cookie is
`SameSite=Lax`, and every non-GET request authenticated by cookie must carry an `Origin` (or
`Referer`) equal to `PUBLIC_URL`'s origin, else 403.

WebSockets from the browser are same-origin, so the upgrade carries the cookie; the server checks
the `Origin` header on cookie-authenticated upgrades.

The SPA learns it is in cookie mode from `GET /api/me` succeeding without a bearer token; the
login page shows "Sign in with <provider>" when `/api/auth/config` has `oidc`, and hides the
password form in `oidc` mode.

### 5.4 Identity mapping and linking (`server/identity/users.ts`)

Migration `035-core-identity.sql` (additive, idempotent): `users.external_sub` (unique where not
null), `users.external_linked_at`, `core_memberships`, `core_membership_syncs`, `core_entitlements`, `bff_sessions`,
`oidc_login_states`, `org_workspaces`, `workspace_members.via_org`, `core_revocations`,
`webhook_*` (see webhook doc). SQLite has no `ADD COLUMN IF NOT EXISTS`; idempotence comes from the
migration runner (`schema_migrations`) plus `CREATE … IF NOT EXISTS` for tables and indexes.

Mapping a core identity (`sub`, plus `email`, `email_verified`, `name` from the ID token or `GET /v1/accounts/{sub}`):

1. `users.external_sub = sub` → that user.
2. Else, if `email_verified === true` and a user with that email exists and has no
   `external_sub` → **link** (set `external_sub`, `external_linked_at`; mark email verified).
   A user already linked to a different `sub` is never re-linked (409 `account_link_conflict`, logged).
3. Else → **provision** a new user (random unusable password hash, email verified if the core says
   so, personal workspace as on sign-up, pending invites accepted when verified).
   In `local` invite-only sign-up mode the core is trusted as the gate (it's the org's directory);
   see open questions.
4. Unverified email never links; it provisions a separate account only if the email is free.

**The address follows the core.** For a linked account, `users.email` is updated to the core's address at
sign-in (verified ID token) and on the webhook `account.email_changed`, which re-reads `GET /v1/accounts/{sub}`
(the event's own data is not used). Only the address changes: never the `sub`, sessions, memberships or roles;
outstanding email-verification links are dropped, password-reset links mailed to the old address stop working (a
reset link is bound to the password hash and the address; `server/auth.ts`), and invitations waiting for the new address are accepted.
Nothing is stored without a verified, non-empty address from an active account. If another account already holds
the new address, both stay as they are and one line is logged with the two user ids (no address). In rule 2's
conflict (the address belongs to a user linked to another `sub`), the holder's account is read from the core once:
only if the core says the holder is active and now has a different verified address is the holder moved and the
newcomer let in; no email in the reply, a failed read, or a holder that is not active leaves the 409.
A failed read after the webhook uses the retries that exist: 503 so the core sends again (`local`), or the
inbox's backoff (`shadow`/`core`); 401/403 is not retried.

### 5.5 Orgs → workspaces (membership projection; contract §1 Q1, §5)

* `org_workspaces(org_id PK, workspace_id UNIQUE, created_at)`.
* Tokens are **not** the membership source. `GET /v1/memberships?sub=` (service token) lists every org where
  Notivelo is installed and the account is a member: `org`, `org_kind`, `org_name`, `status`, `org_role`,
  `roles` (app roles), `membership_version`, `app_installation`. We store it in `core_memberships` (one row per
  sub and org) and reconcile:
  * on every web sign-in and native link (a failure doesn't block sign-in: the old projection stays);
  * on `membership.added|removed|role_changed` webhooks (re-fetch; skipped when `membership_version` is at or below ours);
  * in an **hourly sweep** (oldest first, at most 100 accounts a run), which heals lost webhooks.
* Reconcile: for each mapped org whose membership is `active` with Notivelo `enabled`, ensure a `workspace_members`
  row with `via_org = org` and the mapped role (`org_role` owner/admin or app role `notivelo.admin` → `admin`;
  `notivelo.editor` → `member`; `guest` or `notivelo.viewer` → `viewer`; owners are only made by Notivelo).
  Remove `via_org` memberships for orgs that are absent or not active. Memberships added inside Notivelo
  (`via_org IS NULL`) are never touched. `OIDC_ORG_WORKSPACES=auto` creates a workspace for a new team org
  (never for the core's personal org: everyone has their own personal space here).
* Removal publishes `members` events, closes that user's event sockets (4401: they reconnect and re-filter) and
  re-checks open pages (`accessChanged()`, collab closes with 4403).

### 5.6 Core access tokens on the API and sockets (native)

`requireAuth` tries, in order: app JWT (HS256, ours) → core JWT (header `alg` in
`OIDC_ALLOWED_ALGS`, `kid` in the cached JWKS, `iss` = issuer, `aud` contains `OIDC_AUDIENCE` (absolute URI),
`exp`/`nbf` with 60 s skew, `sub` a UUID) → BFF cookie. A native token whose `sub` isn't linked yet gets 401
`account_not_linked`: the app links with `POST /api/auth/oidc/link` (its ID token carries email). On `/mcp` an
unknown `sub` is resolved through `GET /v1/accounts/{sub}` (MCP tokens carry no email, and userinfo refuses
audience-bound tokens), with a 5-minute negative cache.

Revocation (`core_revocations`, `iat <= revoked_at`): an account-wide entry (`account.suspended`, a logout without
`sid`) refuses every token of the `sub`; a sid-scoped back-channel logout refuses tokens with that `sid`. MCP
tokens have no `sid` and so outlive a browser sign-out (contract §1 Q4, §7). A web/native token *without* a `sid`
is treated as part of every sign-in (review R4). `req.identity` records `{ kind: 'app'|'core'|'bff', claims: { sid, acr, amr } }`.

Sockets (`/api/events`, `/collab`): same verification at connect. New client → server text
message `{"type":"auth","token":"<fresh token>"}`: the server re-verifies, requires the same user,
moves the expiry timer, answers `{"type":"auth_ok","expiresAt":…}` or closes 4401. (On `/collab`
the message is a text frame; Yjs traffic stays binary.) Back-channel logout and
membership-removed events close affected sockets with 4401/4403.

### 5.7 Entitlements gate (`server/identity/entitlements.ts`)

Entitlements are per org (contract §5): `GET /v1/entitlements?org=` → `{ plan, version, values }`, cached in
`core_entitlements` and fetched for mapped orgs on sign-in and on `entitlement.changed` (skipped when the version
is at or below ours). `requireEntitlement(feature, workspaceOf)` finds the request's workspace, then its org, then
the values. Feature → key table in code (`FEATURE_KEYS`, e.g. `webhooks` → `notivelo.webhooks`). Rules: a
workspace not mapped to an org, or nothing fetched yet → **allow**; `ENTITLEMENTS_ENFORCE` unset → allow but log;
enforced and the key not true → 403 `{code:'entitlement_required', entitlement}`. Mounted on the outbound-webhook
routes (default allow).

### 5.8 Core webhooks (inbound; contract §6)

`POST /api/core/webhooks`, envelope `{id, type, specversion, source, time, app, org, subject, sequence, data}`.
Header `Core-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>`, with several `v1=` during the
core's rotation (any match), constant-time compare, refused when `|now − t| > 300 s`. De-duplicated on `id` (kept
72 h, longer than the core's ~24 h of retries), recorded only once handled: if a re-fetch fails we answer 503 and
the core retries.

| `type` | `subject` | Action |
|---|---|---|
| `membership.added`, `membership.role_changed`, `membership.removed` | sub | re-fetch `/v1/memberships`, reconcile (§5.5) |
| `account.suspended` | sub | revoke every sign-in of the sub (web sessions, native and MCP tokens), close sockets, revoke every connection made with Notivelo's own OAuth server (docs/design/mcp-gateway.md) |
| `entitlement.changed` | org | re-fetch `/v1/entitlements` |
| `account.email_changed` | sub | re-read `GET /v1/accounts/{sub}` and store the address (§5.4) |

Unknown types (including the old `membership.created|updated|deleted`, `user.*`) → 202 ignored.

## 6. Clients

### Web (`src/`)

* Login page: `GET /api/auth/config` → `oidc: { name, loginUrl }`. Shows a "Sign in with <name>"
  button (full-page navigation to `/api/auth/oidc/login?return=<current>`); hides the password
  form, sign-up and forgot-password when `localPasswords === false`.
* App start: if no stored refresh token, try `GET /api/me` with cookies; success → cookie session.
  API calls in cookie mode send no `Authorization`, `credentials: 'same-origin'`.
* Sign out: `POST /api/auth/oidc/logout`, then navigate to the returned end-session URL.
* A sign-out that got no certain answer (no network, a timeout, an error) is written down on the device before the
  request goes out (`noteapp.signOutPending`: a random id and the session's name) and removed only on a certain
  answer. While it is there the app stays on the login screen, sends no cookies with its API calls and does not adopt
  the cookie session; it sends the sign-out again when the network returns and at growing intervals (5 s to 5 min),
  without reloading. Pressing "Sign in" finishes it first and, when the core's own sign-out could not follow, asks
  the core for a fresh login (`fresh=1`). See `src/lib/signOutPending.ts` and `src/api.ts`.
* Which session a sign-out names: when Sign out is pressed the client asks `GET /api/me` (4 s at most) for the name
  of the session the cookie holds at that moment and names that one (`sure` in the entry), whatever the tab believed;
  another tab may have signed in again. Without an answer it names the newest one the browser's tabs stored
  (`noteapp.webSession` is shared). On `session: "other"` the entry is finished only when the name was sure or a
  sign-in was started since (then the other session is the newer sign-in, and it stays). Otherwise nobody can tell:
  the entry becomes one for a session without a name, the app stays signed out, nothing is ended unasked, and
  pressing "Sign in" ends whatever the cookie holds first.
* Only the server's own JSON finishes a sign-out: 2xx with `ok: true` and `session` one of `ended`, `none`,
  `other` (or, from a server before sessions had names, `ok: true` with an `endSessionUrl` key), or a 404 with the
  server's `error` body (no web sessions here). A page, an empty answer or a 204 from something on the way leaves it
  unfinished. An entry in another format (`v`) counts as a sign-out for a session without a name.
* `/oauth/consent` (connector consent) works unchanged: it uses whatever session the SPA has.

#### oidc-only sign-in pages (AUTH_MODE=oidc; `local` and `both` are unchanged)

With passwords off, the pages that used to hold a password form no longer end in a bare heading
(`src/pages/Login.tsx`, `src/pages/loginView.ts`, `src/components/sharing/InvitePage.tsx`). Core team answer
(core-v1.11, 2026-12-13): the hosted `/signup` takes no `return_to` (only an OIDC `interaction` uid) and a bare
`/signup` creates no SSO session, so the web never links it. Sign-up instead **starts the normal OIDC authorization**;
the user picks "Create an account" on the core's login page and comes back signed in. No email is prefilled
(`/signup` ignores `login_hint`/`email`; `login_hint` stays on the authorize request, where it is harmless).
`/recover` has no return parameter: after a reset the user signs in again.

* `/login?mode=register`: one primary button, "Create your Notivelo account", which starts the same core sign-in as the
  sign-in button (`/api/auth/oidc/login?return=/`, the invitee's address as `login_hint`), with one sentence saying that
  on the next page they choose "Create an account".
* The invite page does the same, with the invite remembered first (`return=/`, where `App.tsx` finishes it).
* **"Create account" on the first screen (2026-12-28).** `/login` in AUTH_MODE=oidc shows a secondary button
  "Create account" under "Sign in with …" (a new person saw only a sign-in before). What it does depends on the core:
  * The core's discovery lists `create` in `prompt_values_supported` (OIDC "Initiating User Registration"):
    `/auth/config` carries `signupDirect: true` and the button goes to `/api/auth/oidc/login?signup=1&return=…`. The
    server adds `prompt=create` (`create consent` with `offline_access`, as the refresh token needs consent) to the
    same authorization as any sign-in: same state, nonce, PKCE, browser cookie and `safeReturn`. The core shows its
    sign-up page and then finishes the authorization, so the person lands signed in on the page they came from.
    `/login?mode=register` then says "You'll create it on the next page" and its button sends `signup=1` too.
  * It does not (core-v1.16 and older): no `signupDirect`; the button opens `/login?mode=register` as described above.
    `signup=1` on the login route is then ignored (an unknown prompt is an error at the core), so nothing breaks in
    either order of deployment.
  * `CORE_SIGNUP=invite`: no button; the first screen says "New here? Sign-up is by invitation: open the invite link
    from your email." `signup=1` is ignored and `signupDirect` is never sent. Nothing on this side opens a closed
    sign-up; whether an account may be created is always the core's decision.
  `/auth/config` never waits for the core: it answers from the cached discovery (`promptCreateKnown`,
  `server/identity/core.ts`) and re-reads it in the background, so right after a start the button uses the explaining
  page until the first read is in. `silent=1` and `reauth=1` win over `signup=1`. local and both are unchanged.
  The native apps follow the server: they send `prompt=create` only while `/auth/config` says `signupDirect` (and the
  core's discovery lists the value), so the switch below reaches them too (`rewrite/native`).
  * What is sent: `prompt=create consent` when the scopes include `offline_access` (web and apps by default: the core
    drops the refresh token for a bare `create`), plain `create` otherwise; never with `none`.
  * Discovery lists `create` even while the core's sign-up is closed, so it never decides whether "Create account" is
    offered: `CORE_SIGNUP` does.
  * Someone the core already knows in that browser comes back signed in without seeing the sign-up page: the callback
    treats it as any sign-in.
  * Discovery is cached for 5 minutes (`DISCOVERY_TTL_MS`; the last answer stays in use while the core can't be read).
  * A core that lists `create` but refuses it (rolled back) redirects back with `error=invalid_request`. When the
    callback gets that for a login state that says the request carried `create` (state, browser cookie and, when
    sent, `iss` checked first; the description text is not looked at), the server stops sending `create` for
    5 minutes, re-reads discovery, and starts the normal sign-in once for the same page (`signup_retry=1`, remembered
    in the login state as `retried:`). A second failure is the usual sign-in error: there is never a second retry,
    and an `invalid_request` for a request without `create` is never retried. The native apps do the same (the core
    library answers `oidc_create_refused`, the app starts once more).
  * Sign-in and sign-up use no pushed authorization request (PAR); only the connector's authorization
    (`server/mcpGateway/connect.ts`) does, and it never sends `create`.
  * `acr_values` is never sent, by any of our sign-ins: a new account couldn't finish a second factor.
  * A browser that already has a core session continues as that account without seeing the sign-up page. So after
    every "Create account" round trip the app says "Signed in as <email>" with "Sign out" (web: a toast that stays
    until dismissed, `src/components/SignedInAsNotice.tsx`; the native apps show the same text). `create login` is
    not used: it shows the core's sign-in form without "Create an account".
* **`CORE_PROMPT_CREATE=auto|off`** (default `auto`): the off switch. `off` (also `false`, `0`, `no`) never sends
  `prompt=create`, whatever discovery lists; `/auth/config` drops `signupDirect`, so web and apps use the explaining
  page and the normal sign-in. Takes a restart with the setting, not a release.
* **`CORE_SIGNUP=open|invite`** (default `open`, as the core opens sign-up; set `invite` while it is invite-only).
  `/auth/config` carries `signup` only in AUTH_MODE=oidc. Config only: the core advertises no sign-up policy (discovery's
  `prompt_values_supported` only says whether `prompt=create` is understood, not whether sign-up is closed), so the server
  reads nothing from it; if the core ever publishes one, read it server-side, cache it and keep this setting as the
  override. With `invite` the two pages above change: `/login?mode=register`
  has no "Create account" button, only "Notivelo is invite-only right now. Ask a workspace owner to invite you; the
  invitation email lets you create your account." and "Already have an account? Sign in with …"; the invite page says
  "Check your email for an invitation from Notivelo ID to create your account" and offers the sign-in button for people
  who already have an account (the invite is still remembered). The invitation email's link (`<core>/invite/{token}`)
  creates the account and accepts the invite in one go. With `open` (default) the pages are as described above.
* `/login?mode=forgot` explains that passwords are managed at the core and that after resetting they come back here and
  sign in; it links to the reset page, `passwordResetUrl` in `/auth/config` (from **`CORE_PASSWORD_RESET_URL`**, default
  `<CORE_ISSUER>/recover`), with "Sign in with …" as the second action.
* `CORE_PASSWORD_RESET_URL` set to `off`, `none`, `-` or empty (or not an absolute https URI) drops the link; the page
  then offers "Sign in with …" only. The field appears in `/auth/config` only in AUTH_MODE=oidc. There is no
  `CORE_SIGNUP_URL` / `signupUrl` any more.
* App shells whose page isn't served by the server (old Tauri apps and the `.dmg`, the Capacitor Android APK and
  old iOS app) can't use the core's cookie sign-in. They used to show an empty card; with a bundle from this
  change on they say "Sign-in has moved to your <name>. Update the Notivelo app to continue." and link to the
  download page (`DOWNLOADS_URL`). Copies installed before keep their old bundle and still show the empty card.
* Old builds that still post a password get 403 `local_auth_disabled` (code unchanged, newer native builds act
  on it) with the sentence "Update the Notivelo app, then sign in with your <name>."
* Tests: `tests/core-auth.test.ts` ("oidc-only sign-in pages"), `tests/login-view.test.ts`,
  `tests/e2e/76-oidc-signin.spec.ts`.
* Settings → Delete account: accounts without a usable password (created by a core sign-in) and everyone in `oidc`
  confirm with a fresh core sign-in (`/api/auth/oidc/login?reauth=1`: `max_age=0`, `prompt=login`) instead of the
  password; see [account-deletion-reauth.md](account-deletion-reauth.md) (also the native contract).

### Native (Rust core: `crates/nv-api`, `crates/nv-core`; branch `rewrite/core-auth-native`), as built

* Flag: `GET /api/auth/config` → `oidc: { name, issuer, clientId, clients, scopes, audience }` (the same data as
  `/.well-known/notivelo-auth`); `audience` is sent as RFC 8707 `resource` on authorize, code exchange and refresh.
  `clients` maps `windows`/`apple`/`android` to a client id: a build shows "Sign in with …" only when its own
  platform is listed (the rollout dial `OIDC_NATIVE_PLATFORMS`). No build contains the core's domain.
* Refresh discipline (the core has no reuse grace; review R1), in `nv-api`: one refresh at a time, and a 401 retry
  reuses a token another thread already got; the rotated refresh token goes to `on_rotated` (secure storage)
  before `GET /me` or anything else; a refresh POST is sent once and never retried automatically; no refresh while
  `set_reachable(false)`; 30 s timeout for the core; core access tokens refresh 2 minutes early, and the held token
  is used on a network error; only `invalid_grant`, `invalid_client` or 401 sign out (and forget the discovered
  endpoints, so a swapped issuer is rediscovered at the next sign-in). No `oidc` (or no native
  `clientId`) → the apps show only the password form, exactly as today; `localPasswords:false` hides it.
* `nv-api::oidc` (Rust, no new crates: ring for PKCE/randomness, the existing ureq transport plus a
  `send_form` for the core's token/revocation endpoints): discovery, PKCE S256, `state`/`nonce`,
  `prompt=consent` for `offline_access`; callback parsing with single-use `state`, `error`
  (`access_denied` = cancelled) and RFC 9207 `iss` checks; code exchange as a public client; then
  `POST /api/auth/oidc/link` (bearer = core access token, body = ID token) so the server links/creates
  the account; refresh and revoke at the core.
* Tokens stored like today: the app keeps `refresh_token()` in the keychain. For a core sign-in it is
  `oidc1.<core refresh token>`, so `restore_session` and every refresh know to go to the core (the
  issuer is re-read from `/api/auth/config` after a restart). Core access tokens (15 min) are the bearer
  for REST and the collab socket; a 4401 on a socket reconnects with a fresh token (existing path).
  Sending the `{"type":"auth"}` re-auth message from nv-sync instead of reconnecting is a follow-up.
* uniffi API on `Core`: `sign_in_options() -> SignInOptions { core_name, passwords, signup_open }`,
  `begin_core_sign_in(redirect_uri) -> CoreSignInStart { authorize_url, state }`,
  `finish_core_sign_in(callback_url) -> SignedIn`.
* UI hooks (minimal "Sign in with <name>" button, only when advertised):
  * Apple: SwiftUI `webAuthenticationSession` (ASWebAuthenticationSession), callback scheme
    `com.devswartz.notivelo`, redirect `com.devswartz.notivelo:/oauth/callback`.
  * Android: opens the browser (Custom Tabs when `androidx.browser` is added; today a plain VIEW intent),
    `com.devswartz.notivelo:/oauth/callback` intent filter → `MainActivity` → `finishCoreSignIn`.
  * Windows (WinUI 3 desktop has no WebAuthenticationBroker): default browser + a one-shot loopback
    listener on `http://127.0.0.1:<random port>/oauth/callback` (RFC 8252 §7.3). `notivelo://oauth/callback`
    stays registered at the core as a fallback.

### MCP connectors

The core is the AS (§2). `/mcp` validates core JWTs (`aud = <origin>/mcp`) and advertises the
core in its protected-resource metadata. Our `/oauth` stays for `local`/`both` only.

## 7. Outbound webhooks and public task API

See `docs/design/task-webhooks-api.md` (per-workspace HMAC-signed webhooks with retries and a
delivery log; `/api/v1/tasks`, documented and versioned).

## 8. Mock provider and tests

`tests/fixtures/mockCore.ts` runs panva `oidc-provider` 9.16.1 in-process on a random port, configured to the
contract's §9 checklist:

1. `aud` is an absolute URI: `<app>/api` (web, native) and `<app>/mcp` (connectors), via resource indicators.
2. No `org`, `role` or `ent` in Notivelo tokens. Mocked `GET /v1/memberships`, `/v1/entitlements` and
   `/v1/accounts/{sub}` (contract §5 shapes) behind a `client_credentials` token with `aud = <issuer>/v1`.
3. Org-scoped claim names (`org_role`, `roles`, `ent`) only in `orgScopedAccessToken` (other apps).
4. `sid` in ID tokens and web/native access tokens; none in MCP tokens; logout tokens with
   `backchannel_logout_session_required` (the native client registers our back-channel URI too: review R5).
5. No email in access tokens; userinfo refuses audience-bound tokens (tested).
6. Lifetimes web 300 s, native 900 s, MCP 900 s.
7. `sendWebhook` / `webhookEvent` with the §6 envelope, the new types, `Core-Signature` with several `v1=`.
8. CIMD (`ack: 'draft-03'`, documents served through the provider's `fetch` option), DCR leniency and scope
   expansion as Koa middleware, refresh tokens without `offline_access` for connectors, no reuse grace (tested:
   a reuse revokes the grant).
9. Native client: `application_type: native`, loopback with any port, the two custom schemes.
10. Bare-origin issuer; both well-known paths (tested).

Interactions are auto-completed for a test-chosen account. Tests (`tests/core-auth*.test.ts`, node test runner,
real HTTP): web BFF login, linking by verified email (and no link when unverified), native core token on REST and
WS (re-auth message, back-channel logout closes the socket), sid-scoped logout (one sign-in only; MCP survives),
`account.suspended`, membership projection + webhooks + sweep, entitlements per workspace, webhook signature and
replay window and rotation, 503 → retry, `AUTH_MODE` rollback, the runtime flag, migration idempotence, and MCP
via the mock AS (DCR leniency, CIMD, scope rules, refresh narrowing, unknown sub → `/v1/accounts`).

## 9. Zero-downtime cutover and rollback runbook

Hard requirement (Devon, 2026-12-08): **Notivelo never goes offline.** It keeps running on today's login
until the switch; the switch is `local → both → oidc` with an instant rollback flag, no forced logouts, and
existing sessions honoured until they expire naturally.

How the design guarantees it:

* Every step below is either a normal release (already zero-downtime today: the new container starts and
  passes `/api/health` before traffic moves) or a **runtime flag flip** (no restart at all).
* Migration 035 is additive (nullable columns, new tables); old code ignores it, so the release can roll
  back without touching the schema.
* No mode change invalidates a credential (§4). Old app tokens live out their 30-day refresh window; web
  sessions from the core live out theirs (core refresh: 60 d sliding / 90 d absolute); native apps keep
  whichever session they hold and switch to the core at their next sign-in.
* If the core is down: users already signed in keep working (app tokens need nothing from the core; core
  access tokens validate against cached keys; web sessions ride a 1-hour outage grace), and the operator
  can flip back to `both` so people can sign in with passwords.

### Phase 0: ship dark (no user-visible change)

1. Release `feat/core-auth` with no new env: `AUTH_MODE` unset = `local`, OIDC unconfigured. Check
   `GET /api/health`, sign in with a password on web/iOS/Android/Windows, open a page (collab socket),
   watch the events socket reconnect normally, connect an AI app via `/oauth`.
2. Ship native builds whose "Sign in with …" button is hidden unless `/api/auth/config` advertises `oidc`.
   **Native rollout order (Devon, 2026-12-08): Windows first, then iOS and Mac, then Android.** Each platform's
   build with the core sign-in ships, and is checked against core-preprod on staging, before the next one starts.
   The server needs nothing per platform: the button follows `/api/auth/config`, so a platform whose build
   isn't out yet simply keeps the password form (in `local` and `both`).

### Phase 1: configure, still local

3. Core team registers the clients/URIs of §3 and gives us issuer, web client id + secret, native client id,
   webhook secret. Set `CORE_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET_FILE`, `OIDC_NATIVE_CLIENT_ID`,
   `OIDC_PROVIDER_NAME`, `CORE_WEBHOOK_SECRET`, `MCP_RESOURCE` (default `<PUBLIC_URL>/mcp`) and release
   (rolling, as in step 1). Mode is still `local`: nothing is advertised; startup warms the JWKS cache.
4. Import the core's `sub` ↔ user-id map (`users.external_sub`) for imported users, and map orgs to
   workspaces (`org_workspaces`). Pure data, no user impact; re-runnable.
5. Staging first: do phases 2–3 on `https://staging.notiveloapp.com` against core-preprod
   (`CORE_ISSUER=https://id-preprod.example.com`, §5.1; the checklist is §9.1 "Preprod rehearsal") and run the e2e
   checklist (web login, link by email, native login, socket re-auth, back-channel logout, MCP connect via
   the core, rollback flips).

### Phase 2: `both` (passwords and the core side by side)

6. Flip: `PUT /api/admin/auth-mode {"mode":"both"}` (or `echo both > /data/auth-mode`). Effective within 1 s,
   no restart, sockets stay up. Check `GET /api/admin/auth-mode` → `{"mode":"both"}`.
7. Verify: `/api/auth/config` shows `oidc`; web "Sign in with …" round trip; native "Sign in with …" in the
   rollout order (Windows loopback, then iOS and Mac, then Android); a password login still
   works; an existing session (web and native) is untouched; `/.well-known/oauth-protected-resource/mcp`
   lists the core first and our origin second; an existing AI connection (`nvo_` token) still works and a new
   one can connect through the core.
8. Soak (e.g. two weeks). Watch logs `oidc login` (outcome created/linked/existing), `core account link
   conflict`, `bff refresh failed`, `core jwks fetch failed`, 401 `account_not_linked` rates, webhook
   delivery failures. Rollback at any moment: §9 "Rollback".

### Phase 3: `oidc` (the core only)

9. Communicate the date. Flip: `PUT /api/admin/auth-mode {"mode":"oidc"}`. Effective within 1 s.
10. What changes: the password form, sign-up and reset are refused (403 `local_auth_disabled`; clients hide
    them because `localPasswords:false`). **AI connectors do not change** (owner decision 2026-12-13,
    [adr-082-notivelo.md](adr-082-notivelo.md)): `/mcp` keeps listing only our own AS and `/oauth` stays fully open
    (`MCP_AS=own`, also the default when `MCP_AS` is unset); the consent page signs people in through the core's web
    sign-in and comes back to the consent page (test: `oauth-own-oidc.test.ts`). What does **not** change: everyone
    already signed in stays signed in. Password-made app sessions keep refreshing; AI connections made with
    our AS keep working and refreshing (`/oauth/token` refresh + `/oauth/revoke` stay open, `nvo_` tokens stay
    valid on `/mcp`). Both end naturally after 30 days unused (rotating refresh tokens), at sign-out, or when
    the user revokes them (tests: `core-auth.test.ts` "runtime flag", `core-auth-mcp.test.ts` "zero downtime").
11. Sessions still active on the old path keep working; if product wants everyone on the core by a date,
    announce it and then revoke the remaining app refresh tokens and `nvo_` grants (a deliberate, separate step,
    not part of the switch).
12. Later: Optionally set `AUTH_MODE=oidc` in the env at the
    next release and delete the flag file (same mode, now the default).

### Rollback (instant, at any phase)

| From → to | How | Effect |
|---|---|---|
| `oidc` → `both` | `PUT /api/admin/auth-mode {"mode":"both"}` or `echo both > /data/auth-mode` | within 1 s: passwords, sign-up, reset and our `/oauth` are back; nobody is signed out |
| `both` → `local` | same with `local` | new core sign-ins stop and are no longer advertised; existing core sessions/tokens still honoured (no logouts) |
| hard stop of the core path | additionally `OIDC_HONOUR_IN_LOCAL=0` (env, rolling release) | core cookies/tokens refused; users sign in with passwords (kept: hashes are never deleted) |
| code rollback | redeploy the previous image | migration 035 is inert for old code; flag file ignored by old code (it reads only `AUTH_MODE`) |

If no admin can sign in (e.g. the core is down in `oidc` mode): an operator writes the flag file in the
container (`docker exec … sh -c 'echo both > /data/auth-mode'`), or sets `AUTH_MODE_FILE`/`AUTH_MODE` and
does a rolling restart. Existing admin sessions (app tokens) keep working in every mode, so the API route
normally works too.

Roll forward again is the same flip; linked accounts keep `external_sub`, so nothing is redone.

### 9.1 Preprod rehearsal (once `https://id-preprod.example.com` is live; it isn't yet)

Real users stay on local sign-in throughout. Production Notivelo is not touched. Everything below runs on
**staging** (`https://staging.notiveloapp.com`) against **core-preprod**, with synthetic and rehearsal accounts.

Before:
- [ ] Core-preprod answers `GET https://id-preprod.example.com/.well-known/openid-configuration` (issuer equals
      that URL exactly) and `/.well-known/oauth-authorization-server`, and publishes a JWKS.
- [ ] Church Platform has registered at preprod: `notivelo-web-staging` (confidential, redirect
      `https://staging.notiveloapp.com/auth/callback`, back-channel logout
      `https://staging.notiveloapp.com/api/auth/oidc/backchannel-logout`, `client_credentials` for `/v1`) and
      `notivelo-native` (native; the three fixed redirects; back-channel URI as in review R5). They hand over the
      web secret and the webhook secret, with the webhook URL `https://staging.notiveloapp.com/api/core/webhooks`.
- [ ] **Church Platform runs the 9-account import** into preprod (synthetic or rehearsal copies; contract §10.2
      and §10.7: the real users are *not* imported into preprod). They give us the `notivelo_user_id, sub,
      verified_by` CSV for the staging copies, and we load `users.external_sub`. The map org → workspace goes
      into `org_workspaces`.
- [ ] Staging env: the §5.1 example block (`CORE_ISSUER=https://id-preprod.example.com`,
      `OIDC_NATIVE_PLATFORMS=windows`), release, `GET /.well-known/notivelo-auth` shows the preprod issuer.

Run:
1. [ ] `PUT /api/admin/auth-mode {"mode":"both"}` on staging. The password login still works.
2. [ ] **Web login:** "Sign in with Church Platform" → preprod → back signed in; `GET /api/me` is the expected
       account; sign out ends it and the core's end-session.
3. [ ] **Account linking:** a rehearsal user whose email exists in staging links to the same account (verified
       email), and an unverified one doesn't. A pre-loaded `external_sub` signs in with no linking at all.
4. [ ] **Memberships:** the user sees the mapped org's workspace with the right role. Change the role at preprod:
       the webhook arrives (signature checks out), and the role changes in Notivelo within seconds. Remove them:
       the workspace disappears and open sockets close.
5. [ ] **MCP reconnect through the core AS:** in Claude (and ChatGPT), remove the staging connector and add it
       again. `/.well-known/oauth-protected-resource/mcp` lists preprod first, the connector registers (DCR or
       CIMD) at preprod, and `list_workspaces` works. An old `nvo_` connection still works alongside it.
6. [ ] **Windows build** (Windows is first in the rollout) pointed at staging: "Sign in with …" → browser →
       loopback → signed in; editing, the collab socket, and a restart restores the session. Airplane mode for
       20 minutes then back online: the session survives (refresh discipline, review R1).
7. [ ] **TestFlight build** (iOS and Mac), after `OIDC_NATIVE_PLATFORMS=windows,apple`: the same checks.
       (Android follows later in the rollout order.)
8. [ ] Back-channel logout: sign out at preprod. The web session ends at once, and native sockets close and
       refresh fails, so the app asks to sign in.
9. [ ] **Rollback to local:** `PUT /api/admin/auth-mode {"mode":"local"}`. The button disappears on web and
       native, password sign-in works, and core sessions already open keep working (no forced logout).
10. [ ] **Forward again:** `{"mode":"both"}`. Everything from steps 2–6 works without re-doing setup.
11. [ ] **Swap rehearsal:** `PUT /api/admin/core-issuer` to a second preprod hostname if Church Platform has one
        (otherwise to the same issuer through `CORE_ISSUER` + restart), and check that the native builds from
        steps 6–7 sign in without a rebuild.

After: write the results under this section with the date. Production stays `local` until the production core
domain is live.

### 9.2 Notivelo steps for Church Platform's domain-swap runbook

Ready to append to Church Platform's runbook. `<prod>` is the production core issuer (a bare https origin).

**Before the swap day**
1. Church Platform registers at `<prod>` the same client ids as at preprod (`notivelo-web`, `notivelo-web-staging`,
   `notivelo-native`, with redirects, back-channel URIs and `client_credentials` as in §3). They agree with
   Notivelo on whether the web client secret and the webhook secret are new.
2. If they are new: Notivelo sets them in its env before the swap (`CORE_WEBHOOK_SECRET=<prod>,<preprod>` accepts
   both), and stages `OIDC_CLIENT_SECRET` for the swap release.
3. Church Platform runs the real-user import at `<prod>` and sends the `sub` map. Notivelo loads
   `users.external_sub` (data only; users still sign in with passwords).
4. Church Platform registers the webhook URL `https://app.notiveloapp.com/api/core/webhooks` at `<prod>`.

**Swap (Notivelo, production)**
5. `PUT https://app.notiveloapp.com/api/admin/core-issuer {"issuer":"<prod>"}` as a site admin. It refuses if
   `<prod>`'s discovery or JWKS doesn't answer, and otherwise takes effect within 1 s, without a restart.
   (Alternative: `CORE_ISSUER=<prod>` in the env and one restart.)
6. Check: `GET /.well-known/notivelo-auth` → `"issuer":"<prod>"`; `GET /api/admin/core-issuer`;
   `/.well-known/oauth-protected-resource/mcp` lists `<prod>`.
7. Mode is still `local`: nobody is affected yet. Continue with §9 Phase 2 (`both`) when Devon says so.

**Rollback**
8. `PUT /api/admin/core-issuer {"issuer": null}` returns to the env value (preprod), or `{"mode":"local"}` stops
   new core sign-ins. Neither signs anyone out of a password session.

**Not needed:** no Notivelo deploy, no app rebuild, no change to redirect URIs, no change to audiences.

### 9.3 Production cutover, 2026-12-08 (5-user cohort; contract §15 waived by Devon)

Values (from Unified Platform Business): issuer **`https://id.notiveloapp.com`**, the production core server, reached from
the Notivelo server over the LAN at **`CORE_INTERNAL_URL=http://<core-host>:<port>`**. The core imported our orgs
and accounts **with our UUIDs** (contract v0.2): account `sub` = `users.id`, org id = `workspaces.id`.

**What core-v1 has (Church Platform, 2026-12-09):** `notivelo-web` (confidential, `client_secret_basic`, redirect
and back-channel logout), `notivelo-native` (public, PKCE, the three redirects of §3, 30 s refresh replay grace),
15-minute access tokens with `aud` `https://app.notiveloapp.com/api`, refresh 60 d sliding / 90 d absolute, and the
5-user import. **It has no webhooks, no `/v1` API (memberships, entitlements, accounts) and no MCP/DCR.** So:
`CORE_API_URL=off`, `CORE_WEBHOOK_SECRET` omitted. Workspace memberships stay Notivelo's own (nothing at sign-in
adds or removes any), accounts are linked only by the import below, connectors stay on our `/oauth`, and the
entitlements gate stays default-allow. Back-channel logout still works (it needs no `/v1`). A sign-in by a core
account that wasn't imported links only by verified email (§5.4), as before.

Refresh limits: a web session or native sign-in lasts until the core refresh token lapses (60 days unused, 90 days at
most), then the person signs in again with the core; nothing on our side needs changing (a refused refresh ends the
BFF session cleanly; the apps show the sign-in screen). Our own `nvo_` sessions from before the flip keep their own
30-day window.

Needs from Church Platform before the flip:
- At core-prod: `notivelo-web` (confidential; redirect `https://app.notiveloapp.com/auth/callback`; back-channel
  logout `https://app.notiveloapp.com/api/auth/oidc/backchannel-logout`) and `notivelo-native` (the three fixed
  redirects of §3). No webhook URL and no `client_credentials` needed for core-v1.
- The web client secret only, delivered as `/etc/notivelo/oidc-client-secret` on the app container (0400, owner uid 1000, next to
  `<db-url-file>`, so already inside the read-only `/etc/notivelo` mount; never in chat, git or `.env`).
- The list of imported account ids and org (workspace) ids, if not all accounts were imported.

Steps (production, `/opt/noteapp/prod/.env` on the app container; the release with this code is already deployed dark):
1. Env (no secret values in `.env`):
   ```
   AUTH_MODE=local
   CORE_ISSUER=https://id.notiveloapp.com
   CORE_INTERNAL_URL=http://<core-host>:<port>
   OIDC_CLIENT_ID=notivelo-web
   OIDC_CLIENT_SECRET_FILE=/etc/notivelo/oidc-client-secret
   OIDC_NATIVE_CLIENT_ID=notivelo-native
   OIDC_AUDIENCE=https://app.notiveloapp.com/api
   CORE_API_URL=off
   OIDC_PROVIDER_NAME="Notivelo account"
   ```
   `OIDC_AUDIENCE` is optional (it is the default for `PUBLIC_URL=https://app.notiveloapp.com`); it must match the
   core's `aud`. Don't set `OIDC_CLIENT_SECRET` as well (if it differs the server refuses to start). Omit
   `CORE_WEBHOOK_SECRET` (core-v1 sends no webhooks). `OIDC_NATIVE_PLATFORMS` defaults to all three platforms; set
   `windows` to offer native core sign-in on Windows only.
   Check the file is visible to the app: `docker compose exec -T app test -r /etc/notivelo/oidc-client-secret && echo ok`.
   Rolling restart. Check `GET /api/health`; from the container `curl -H 'Host: id.notiveloapp.com'
   http://<core-host>:<port>/.well-known/openid-configuration` shows `"issuer":"https://id.notiveloapp.com"`.
2. Map subs and orgs (site admin): `POST /api/admin/core-links` with
   `{"accounts":[{"userId":"<id>"},…],"orgs":[{"workspaceId":"<id>","name":"…"},…]}` (`sub`/`orgId` default to our
   ids). Re-runnable; check `conflicts`, `missingUsers`, `missingWorkspaces` are empty.
3. Flip: `PUT /api/admin/auth-mode {"mode":"both"}`; `GET /api/admin/auth-mode` → `both`.
4. Smoke: `GET /.well-known/notivelo-auth` → issuer `https://id.notiveloapp.com`; web "Sign in with …" round trip
   lands on the *same* account (`GET /api/me` id unchanged); a password login still works; an open page's socket
   stays up; Windows native sign-in; an existing AI connector still answers on `/mcp`.
5. Flip: `PUT /api/admin/auth-mode {"mode":"oidc"}`. Repeat the web sign-in smoke. Existing sessions continue;
   our `/oauth` keeps refreshing existing MCP connections (connectors move to the core AS in January).

Rollback: `PUT /api/admin/auth-mode {"mode":"both"}` (passwords back) or `{"mode":"local"}` (core sign-in off);
nobody is signed out. If no admin can sign in: `docker exec <container> sh -c 'echo local > /data/auth-mode'`.

### Health checks during the switch

* `GET /api/health` (unchanged), `GET /api/admin/auth-mode` (mode, runtime flag, env, OIDC configured).
* Sign-in smoke per client (web, iOS, Android, Windows, an MCP client), socket stays open across the flip
  (`/api/events` hello cursor unchanged).

## 10. Open questions for the core team

All ten were answered by the contract v0 (2026-12-08). What is still open, and our positions, are in
`docs/design/core-contract-review.md` (R1–R9).
