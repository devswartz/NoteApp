# One-step Suite consent: one Allow for Notivelo and the Suite apps

Status: Notivelo side built behind `MCP_GATEWAY_ONE_STEP` (default **off**), not deployed. Builds on the MCP gateway
(D′, docs/design/mcp-gateway.md). A true single screen also needs the Core change in [Request for Core](#request-for-core-core-v1164).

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
   gateway authorize link. That link goes to Core `/auth` with one `resource=` and `<app>:write` per ticked app.
3. Core signs the user in if needed and shows its consent screen (today's Core, see below), then returns to
   `/api/mcp-gateway/callback`. The grant is stored as before, with the unticked apps stored as `off`.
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

### Edge cases
| Case | Behaviour |
|---|---|
| Flag off, gateway off, or account not linked to Core (`users.external_sub` null) | No Suite section; `suiteApps` in the POST is ignored. Plain Notivelo grant. |
| Gateway already connected | The section says "Already connected to your AI apps"; no checkboxes, no Core hop. Reconnect stays on `connect_suite_apps`. |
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
- `server/mcpGateway/config.ts`: `oneStepConfig()` (the flag plus a complete gateway config), `pickApps()`.
- `server/mcpGateway/connect.ts`: `startConnect(user, {apps, then})`; the authorize URL and the token exchange use the
  picked apps; `completeConnect` stores `off` for the rest and returns `then`.
- `server/mcpGateway/tokens.ts`: `AppState = Access | 'off'`; `refresh()` refuses `off` apps without calling Core;
  `grantStatus().off`.
- `server/oauth/routes.ts`: `GET /api/oauth/requests/:id` adds `suite: {apps, connected}`; the POST takes
  `suiteApps`; new `finishOAuthRequest()`.
- `server/routes/mcpGateway.ts`: the callback finishes the waiting Notivelo request.
- `src/pages/OAuthConsent.tsx`: the checkboxes.
- `shared/types.ts`: `OAuthConsentInfo.suite`.
- Tests: `tests/mcp-gateway-one-step.test.ts`, with a fake Core plus mock app servers. It covers the flag off, an
  unlinked account, ticked or unticked apps (resources, scopes, `off`, tool list, no refresh for `off`), already
  connected, Core deny / wrong account / Core error, a request answered twice, and Deny.

## Environment
| Variable | Value |
|---|---|
| `MCP_GATEWAY_ONE_STEP` | `on` to enable; needs the gateway itself on (`MCP_GATEWAY=on` + its config). Unset = today's behaviour. |

Prod stays unset until staging is verified with a real Core and Devon OKs it (env changes for CT115 go through UPB).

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

**Notivelo needs no change when Core ships Ask 1:** the same authorize request simply stops showing Core's screen.

## ETA
- Notivelo side: done in this PR (behind the flag). Staging verification with a real Core: about an hour once UPB
  sets `MCP_GATEWAY_ONE_STEP=on` on staging.
- Core Ask 1: small (one config option, one branch in the consent interaction, audit field, tests). Estimated 0.5–1
  day for the Core team, including review and the core-v1.16.4 release.
- For filming before Core ships: the two-screen version (Notivelo with checkboxes → Core once) works with today's Core.
