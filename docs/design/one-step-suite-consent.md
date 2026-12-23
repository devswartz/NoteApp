# One-step Suite consent: one Allow for Notivelo and the Suite apps

Status: Notivelo side built behind `MCP_GATEWAY_ONE_STEP` (default **off**). Two modes:
- **`two-screen`**: works with today's Core (core-v1.16.3).
- **`single`**: the true single screen. It needs Core's delegated consent (core-v1.16.4). Core approved it with
  conditions, listed in [Core conditions](#core-conditions-and-how-notivelo-meets-them).

Builds on the MCP gateway (D′, docs/design/mcp-gateway.md).

## Problem
Today the user adds Notivelo to Claude or ChatGPT (Notivelo's own OAuth, `app.notiveloapp.com/mcp`) and allows it.
The Suite tools (`docs_*`, `sheets_*`, `slides_*`, `files_*`) only appear after a second, separate step: the AI calls
`connect_suite_apps`, the user opens the link, and Core shows its connector consent screen. Core's screen also has no
per-app opt-out, so the user gives all four apps (Read or Read and edit) or nothing.

## What one-step does
With the flag on, the Notivelo consent page (`/oauth/consent`) gets a section **"Also connect the Notivelo apps"**
with one **pre-ticked checkbox per Suite app** (the configured gateway apps: Docs, Sheets, Slides, Files). The user can
untick any of them.

On **Allow**:
1. If no app is ticked, nothing changes: the Notivelo code is issued and the browser goes back to the AI app.
2. If any app is ticked, the Notivelo code is **not** issued yet. The server starts a gateway connect for the
   **ticked apps only** (`startConnect(user, {apps, then: {requestId, scopes, origin}})`) and the page goes to the
   gateway authorize link. That link asks Core for one `resource=` and `<app>:write` per ticked app, with
   `login_hint` = the user's linked Core `sub`.
   - **two-screen**: a plain GET to Core `/auth`, as today.
   - **single**: a pushed authorization request (PAR, RFC 9126). See [Single screen](#single-screen-par-replace-grant).
3. Core signs the user in if needed. In two-screen mode it shows its consent screen. In single mode it doesn't
   (delegated consent). Core then returns to `/api/mcp-gateway/callback`. The returned `sub` must equal the linked
   `external_sub`, as before. The grant is stored with the unticked apps, and any app Core didn't allow, as `off`.
4. **Then** the callback answers the waiting Notivelo request (`finishOAuthRequest`): code, `state`, `iss`, and a 302
   back to the AI app. The code is issued at the end because its TTL is 120 s and the Core step can take longer. The
   pending request itself lives 30 min.

**Deny** never goes to Core.

### Unticked apps get nothing
- Core is asked only for the ticked apps' resources and scopes, so it grants nothing for the others.
- Unticked apps are stored as `off` in the grant's `apps` map. `refresh()` answers `not_granted` for an `off` app
  **before** any Core call. So no access token is ever fetched for it, even if an older Core grant (node-oidc-provider
  keeps grants per client and account) would still cover it.
- Their tools are not listed. `connect_suite_apps` reports them as "not allowed (unticked when connecting)", and
  `GET /api/mcp-gateway` returns them in `off`.
- To add an app later, the user reconnects through `connect_suite_apps` (all configured apps).
- **two-screen**: Core v1.16.3 *extends* grants. Unticking an app on Notivelo's page therefore does not take away
  Core access given earlier; Notivelo only never uses it. The page says so, and points to Disconnect or Core's
  Connected apps (`<CORE_ISSUER>/account/apps`) to remove it. Nothing ticked: Core is not called at all.

### Single screen (PAR, replace-grant)
- **PAR.** Notivelo POSTs the authorization parameters to Core's `pushed_authorization_request_endpoint` (from
  discovery). The request is authenticated with the gateway's `private_key_jwt` client assertion
  (aud = Core's token endpoint). The browser goes to `/auth?client_id=…&request_uri=…` only; a plain `/auth` with
  parameters is never sent. If Core has no PAR endpoint or refuses the push, Core is not asked: the Notivelo request
  is answered (code issued, back to the AI app) and the Suite is reported `core_error`.
- **Subject binding.** `login_hint` = the linked `external_sub`. Single mode refuses to start a connect for an
  account without a Core link (`not_linked`). The returned-`sub` check stays.
- **Replace-grant.** Core v1.16.4 replaces the delegated grant with exactly the pushed set. Notivelo always pushes
  exactly the ticked apps. Unticked apps are stored `off` and never get a token.
- **Already connected.** The page shows the boxes ticked as currently granted (`granted: false` for `off` apps). The
  user can change them; the new ticked set replaces the old one. Unticking every app disconnects the Suite
  (`disconnect`: revoked at Core, row deleted), then the Notivelo code is issued.
- **Settings / `connect_suite_apps`** (not started from Notivelo's consent page) also use PAR, with
  `prompt=consent`, so Core shows its own screen there.
- **Core's per-app "Don't allow" (Ask 2).** Core refuses the code exchange or a refresh for an app the user
  disallowed with `invalid_target` (or `invalid_scope` / `access_denied`). It doesn't spend the code. Notivelo tries
  the code for each ticked app in turn, and marks the refused ones `off`. After a one-step connect it probes each
  other ticked app once (one refresh) and marks `not_granted` ones `off`. So the tool list matches what Core granted.

### CSRF and framing (both modes)
- `POST /api/oauth/requests/:id` now also starts the Suite grant (single: with no Core screen after it). It needs a
  signed-in user. Cookie sessions already pass the double-submit CSRF check (`server/identity/authenticate.ts`
  `csrfRefusal`; `src/api.ts` sends `X-CSRF-Token`). On top of that the route refuses (403 `csrf`) a request with
  `Sec-Fetch-Site: cross-site`, an `Origin` of `null`, or an `Origin` other than `PUBLIC_URL`'s or the request's host.
  The old hosts still serve the page, which is why the request's host is accepted.
- `/oauth/consent` is unframeable: `X-Frame-Options: DENY` and `frame-ancestors 'none'`. Both are global already
  (server/security.ts); `oauthRoutes` sets them again for `/consent`, and that path gets no CORS header.
- The Suite section shows each app's access ("Read and edit") and links Core's Connected apps page.

### Edge cases
| Case | Behaviour |
|---|---|
| Flag off, gateway off, or account not linked to Core (`users.external_sub` null) | No Suite section; `suiteApps` in the POST is ignored. Plain Notivelo grant. |
| Gateway already connected, two-screen | The section says it is already connected, with a link to Connected apps for changes; no checkboxes, no Core hop. Reconnect stays on `connect_suite_apps`. |
| Gateway already connected, single | Checkboxes show the current grant. The ticked set replaces it; none ticked disconnects. |
| Single, Core has no PAR endpoint or refuses the push | Core is not asked; the Notivelo code is still issued. |
| Core allows only some of the ticked apps (Ask 2) | The others are stored `off`. |
| User denies at Core, Core errors, code exchange fails | Nothing stored for the Suite; the Notivelo code is **still issued** and the user lands back in the AI app. `connect_suite_apps` is the fallback. |
| A different Core account approves (`sub` ≠ `external_sub`) | Same: nothing stored (`wrong_account`), the Notivelo code is still issued. |
| The Notivelo request was answered meanwhile (another tab) or expired | The Suite grant is kept if it succeeded. The callback shows a plain 400: "…your AI app's connection request expired or was already answered. Go back to the AI app and connect Notivelo again." A request is never answered twice. |
| Server restart during the Core hop | The gateway flow is in memory, so the callback answers `bad_state`. The Notivelo request is left pending and expires. The user adds the connector again. Rare (deploys only), accepted. |
| User not in any Core org that has the Suite apps | Core still grants; tool calls then fail per call as today. (Hiding the section in that case was considered; not done, it needs a Core org lookup on the consent page.) |

### Revocation (unchanged, independent)
- Removing Notivelo in the AI client, or Settings → Connected apps → Disconnect, revokes the **Notivelo** grant
  only. The Suite gateway grant stays (it belongs to the user, not to one AI client) and is used again by the next
  Notivelo connection.
- `DELETE /api/mcp-gateway` revokes the Suite grant at Core.
- Account suspension or deletion at Core drops both.

### Logging
- `mcp.gateway_connected` gains `oneStep` and `apps`.
- New `mcp.gateway_one_step` with `suite` (connected / denied / wrong_account / core_error / …) and `notivelo`
  (approved / expired).

## Code
- `server/mcpGateway/config.ts`: `oneStepMode()` (`off` / `two-screen` / `single`), `oneStepConfig()` (the mode plus
  a complete gateway config), `usesPar()`, `pickApps()`.
- `server/mcpGateway/core.ts`: PAR endpoint from discovery; form posts with repeated `resource`.
- `server/mcpGateway/connect.ts`: `startConnect(user, {apps, then})`; `authorizeConnect` (PAR in single mode,
  `login_hint`, `prompt=consent` for Settings connects); `completeConnect` tries the code per ticked app, stores `off`
  for unticked and refused apps, probes the others (one-step), and returns `then`.
- `server/mcpGateway/tokens.ts`: `AppState = Access | 'off'`; `refresh()` refuses `off` apps without calling Core;
  `grantStatus().off`; `markAppsOff()`.
- `server/oauth/routes.ts`: `GET /api/oauth/requests/:id` adds `suite: {mode, apps: [{id, name, access, granted?}],
  connected, accountAppsUrl}`; the POST takes `suiteApps` and checks the origin; `/consent` framing headers;
  `finishOAuthRequest()`.
- `server/routes/mcpGateway.ts`: the callback finishes the waiting Notivelo request; an authorize that can't reach
  Core (single: no PAR) finishes it too.
- `src/pages/OAuthConsent.tsx`: the checkboxes, per-app access text, mode-specific hints, Connected apps link.
- `shared/types.ts`: `OAuthConsentInfo.suite`.
- Tests: `tests/mcp-gateway-one-step.test.ts`, with a fake Core (token, PAR, revocation, per-app refusal) plus mock
  app servers. It covers the mode parsing; mode off; an unlinked account; two-screen ticked/unticked apps (resources,
  scopes, `login_hint`, no PAR, `off`, tool list, no refresh for `off`) and nothing ticked (no Core call); single
  mode PAR (front channel carries only `client_id` + `request_uri`), Ask 2 refusals (middle app, first app, all),
  replace while connected, untick-all disconnect, missing/refused PAR, Settings connect with `prompt=consent`; Core
  deny / wrong account / Core error; a request answered twice; Deny; cross-origin POSTs refused; framing headers.

## Environment
| Variable | Value |
|---|---|
| `MCP_GATEWAY_ONE_STEP` | `off` (default, also unset or unknown), `two-screen` (`on` too: today's Core), or `single` (core-v1.16.4 delegated consent, PAR). Needs the gateway itself on (`MCP_GATEWAY=on` + its config). |

Prod stays unset until the joint staging smoke test with Core passes and Devon OKs it (env changes for the app container go
through UPB). Staging: `MCP_GATEWAY_ONE_STEP=single` once Core staging runs v1.16.4.

## What the user sees, today's Core vs after the Core change
- **Today (core-v1.16.3), two screens in one browser trip:** Notivelo consent (with the app checkboxes) → Core
  connector consent (per app: Read / Read and edit, listing only the ticked apps) → back in the chat. Core's screen
  shows only the first time per account. It comes back after a revoke, or when an app that wasn't granted before is
  ticked, because node-oidc-provider skips consent when the existing grant already covers the request.
- **After the Core change: one screen.** Notivelo consent → (a Core sign-in only if there is no Core session) →
  back in the chat.

## Request for Core (core-v1.16.4)
Repo Church-Platform, `core/service`. Reason: Core v1.16.3 always shows its connector consent screen for
`clientClass: "connector"`. `firstParty: true` on a connector is refused (`src/deploy/client-config.ts:214`, "a
connector client is always third-party"), and the consent screen (`interaction/pages.ts` `renderConnectorConsent`)
has no per-app opt-out.

**Ask 1 (needed for one screen): delegated consent for the Notivelo gateway client.**
1. New client-config option `consentDelegatedTo: "notivelo"`. Allowed **only** with `clientClass: "connector"`,
   `token_endpoint_auth_method: "private_key_jwt"`, and an allow-list of client IDs:
   `notivelo-mcp-gateway-prod` and `notivelo-mcp-gateway-staging`. Config validation refuses it anywhere else.
2. In the consent interaction for such a client: **skip the connector consent screen** and create or extend the grant
   with **exactly the requested resources and scopes**, provided each requested `resource` is in the client's
   registered resources and each scope is in its allowed scopes. Otherwise fall back to today's screen (or
   `invalid_target` / `invalid_scope` as today). Never grant anything that wasn't requested.
3. Still require a Core session. With no session, show the login prompt as today (`prompt=login` behaviour is
   unchanged). `prompt=consent` from the client keeps forcing the screen.
4. Audit `core.connector.consented` as today, plus `consent_source: "notivelo"`, the resources and the scopes, so
   the account's "Connected apps" (`/account/apps`) shows the grant and can disconnect it as for any connector.
5. Everything else unchanged: RT rotation, no replay grace, `refreshParallelPolicy: revoke`, revocation,
   `account.*` back-channel.

Acceptance: an authorize request from `notivelo-mcp-gateway-staging` with `resource=https://sheets-staging…/mcp`,
`scope=sheets:write` and a live Core session returns straight to the redirect URI with a code. The resulting tokens
have `aud` = that resource and `scope` = `sheets:write`. A request with an unregistered resource still gets
`invalid_target`. The same config on any other client fails validation.

**Ask 2 (optional, for Core's own screen): a per-app "Don't allow" option** on `renderConnectorConsent`, next to
Read / Read and edit, so a connector that requests several resources can be narrowed at Core too. Unchosen apps get
no resource in the grant. Notivelo does not depend on it: it already asks only for the ticked apps.

Notivelo handles Ask 2 (see Single screen above).

## Core conditions and how Notivelo meets them
Core approved Ask 1 (assessment in Church-Platform `core-delegated-consent-assessment.md`) with these conditions:
| Condition | Notivelo |
|---|---|
| PAR only for delegated clients; no plain `/auth` | Single mode pushes every connect (one-step and Settings); no PAR endpoint → Core not asked. |
| Subject binding | `login_hint` = linked `sub`; returned `sub` must match; unlinked accounts can't start. |
| Replace, not merge | Exactly the ticked set is pushed each time; unticked = `off`, no token; untick all = disconnect. |
| CSRF on the consent answer | Double-submit (cookie sessions) + origin / `Sec-Fetch-Site` check on the route. |
| Unframeable consent | `X-Frame-Options: DENY`, `frame-ancestors 'none'`. |
| Per-app access text + Connected apps link | "Read and edit: …" per app; link to `<CORE_ISSUER>/account/apps`. |
| `max_age` (should) | Not sent yet. |

What Core must provide for staging (then prod):
- Discovery advertises `pushed_authorization_request_endpoint` (node-oidc-provider default `<issuer>/request`).
- Clients `notivelo-mcp-gateway-staging` / `-prod`: delegated consent + `require_pushed_authorization_requests`,
  `private_key_jwt` with the existing gateway key (kid unchanged), redirect `<PUBLIC_URL>/api/mcp-gateway/callback`,
  resources = the four Suite `/mcp` URLs, scopes `<app>:read` / `<app>:write`.
- The PAR endpoint accepts a client assertion whose `aud` is the token endpoint.
- `login_hint` = Core `sub`; `prompt=consent` still forces Core's screen.
- Ask 2: a refused app's code exchange / refresh answers `invalid_target` without consuming the code.

## ETA
- Notivelo side: done in this PR (behind the flag). Staging verification with a real Core: about an hour once UPB
  sets `MCP_GATEWAY_ONE_STEP=single` on staging (Core staging on v1.16.4).
- Core Ask 1: small (one config option, one branch in the consent interaction, audit field, tests). Estimated 0.5–1
  day for the Core team, including review and the core-v1.16.4 release.
- For filming before Core ships: the two-screen version (Notivelo with checkboxes → Core once) works with today's Core.
