# Notivelo's review of "Core ↔ Notivelo contract v0"

Status: draft, 2026-12-08. Reviewer: the Notivelo team (server `feat/core-auth`, PR #241; native
`rewrite/core-auth-native`). Contract reviewed: Church-Platform
`docs/09-design/implementation/core-notivelo-contract-v0.md` (branch `casa/f01e751c-core-notivelo-contract-v`,
updated 2026-12-08), cited as **[C §n]**. Our design: `docs/design/core-auth-migration.md`, cited as **[NV §n]**.

## Summary

We accept the contract's direction. Both of our branches now follow it: absolute-URI audiences, no org, role,
ent or email claims in our tokens, a membership projection fed by `/v1/memberships` and webhooks, `/v1/accounts/{sub}`
for unknown subs, the new webhook envelope, type names and signature, and `sid` handling. Our mock core is
configured to the §9 checklist. The points below are objections (**O**) and requests (**R**). Each has a reason
and a proposed fix. The first one is the only one that could hurt users.

| # | Kind | Point | Priority |
|---|---|---|---|
| R1 | objection + request | No refresh-reuse grace: offline-first apps and connectors can revoke themselves | **high** |
| R2 | request | Connector impact: grace for connectors, refresh lifetime, ChatGPT document, first use | high |
| R3 | request | `/v1/accounts/{sub}` must answer for a sub that consented to Notivelo but has no org yet | high |
| R4 | request | `sid` in web and native access tokens must be committed, not "assumption until tested" | medium |
| R5 | request | Register our back-channel URI on the native client too (`sid` in native ID tokens, logout reaches native) | medium |
| R6 | request | Bulk or delta membership read for the hourly sweep | low |
| R7 | request | Webhooks: dead-letter replay keeps `id`; a `ping` type; 5xx and 503 are retried | low |
| R8 | objection | CIMD `private_key_jwt` preference: fix it in general, not per host | medium |
| R9 | position | Open items 4, 5, 7 and 8: our answers | info |

## R1. No refresh-reuse grace (objection, high)

**What the contract says.** Every refresh rotates, any reuse revokes the whole grant, and the 30-second grace
we run today is "not replicated in v0" [C §4, §8.2 row "30 s reuse grace", §11 item 2].

**Why that is a problem for us.** Notivelo's native apps are offline-first and run on phones, on trains and on
café Wi-Fi. The failure is simple:

1. The app sends `grant_type=refresh_token` with token *A*.
2. The core rotates: it marks *A* used and issues *B*.
3. The response is lost (the connection drops, the app is suspended, a 15 s timeout fires on a slow link).
4. The app still holds only *A*. When it next refreshes, it presents *A* again. That is reuse, so the core
   revokes the grant. The user is signed out of every device that shares the grant, and nothing they did
   caused it.

The same happens when two processes share one sign-in. Examples: a share extension or widget next to the main
app, or two windows on Windows. It also happens when the app crashes between receiving *B* and writing it to
the keychain. With 15-minute access tokens, a user refreshes about 30 times in a working day, so even a small
per-refresh loss rate signs people out every week. Today's 30 s grace exists because we saw exactly this.

**Proposed fix, core side (preferred).** A short reuse grace in glue, without patching the library. Two options;
we prefer (a):

- **(a) Idempotent replay.** A Koa middleware before `/token` caches the *successful response* of every
  `refresh_token` grant for 30 s, keyed by `SHA-256(client_id + presented refresh token)`. The cache is
  encrypted at rest and lives in the same store as the outbox. A second request with the same key within 30 s
  gets the **same** response (the same *B* and the same access token), and the library never sees the reuse.
  After 30 s, or once *B* has been used, the library's normal reuse rule applies (revoke). This is what Okta
  ("grace period for token rotation") and Auth0 ("reuse interval") do. Nothing new is issued, so a stolen *A*
  gains an attacker at most the same *B* the client already holds, and only for 30 s.
- **(b) Wrap the grant.** Catch the library's `invalid_grant` for a consumed token. If the consumption was
  less than 30 s ago and its successor is unused, issue a fresh pair from the same grant. This takes more code
  and has more edge cases than (a).

Scope: native clients and connectors (R2). The web BFF does not need it, because it is server-to-server and
single-flighted.

**Proposed fix, our side (built, whatever the core decides).** It reduces the risk but cannot remove it.
`crates/nv-api` (native branch) and `server/identity/sessions.ts` (web BFF) do the following:

- **Single flight.** One refresh at a time per client. Concurrent callers wait for it and use its result
  (`Client::refreshing`; per-session promise in the BFF). A 401 retry reuses a token another thread already
  got and doesn't refresh a second time.
- **Persist before use.** The rotated refresh token is handed to secure storage (`on_rotated`, the keychain or
  Credential Locker) **before** any other network call and before the new access token is used. Before this
  change, a restore called `GET /me` before saving *B*; if `/me` failed offline, *B* was lost and the next
  launch reused *A*. The BFF now writes *B* to its row before it verifies the new access token.
- **Never retry a refresh automatically.** A refresh POST goes out exactly once. A network error is reported as
  "offline" and the stored token is kept. The next attempt only happens when the app needs it, never in a
  retry loop.
- **Don't refresh when the device says it is offline** (`set_reachable(false)`): there is no point sending a
  refresh whose answer is likely to be lost. The cached access token is used while valid, and the app shows
  offline state.
- **A generous timeout** (30 s) for the refresh POST, longer than other requests. Then a slow answer is waited
  for instead of abandoned.
- **Refresh early,** with 2 minutes left instead of 30 s. Then a refresh that fails on a bad network is retried
  while the old access token still works, rather than at the moment it is needed.

Residual risk without a core grace: a response lost after the core committed the rotation still signs the user
out. We ask the lead to decide open item 2 in favour of (a) before Phase 2. Phase 2 is when native users start
signing in with the core.

## R2. Connectors: Claude and ChatGPT (request, high)

1. **The grace matters even more for connectors.** Claude and ChatGPT refresh on their own servers, and we can't
   control how they retry or whether two of their workers refresh at once (open item 2 plans to test it; we
   haven't measured it). With no grace, a retried or concurrent refresh revokes the connection, and the user sees
   "reconnect Notivelo" in the middle of a chat. Our own AS has a 30 s grace to cover exactly this [NV §2].
   **Request:** apply R1(a) to connector clients as well.
2. **Refresh lifetime (open item 1).** We support **30 d idle / 365 d absolute**. A 90 d absolute limit would
   make every connector user reconnect each quarter. Today they never have to.
3. **ChatGPT's CIMD document (§8.2 risk, and R8).** Test the real document against the mock before Phase 2. Our
   mock has a CIMD test with a Claude-style document (jwt-bearer in `grant_types`, auth method `none`). It passes.
4. **First use of a connector by someone who never signed in to Notivelo with the core.** MCP tokens carry no
   email, so `/mcp` resolves the `sub` through `GET /v1/accounts/{sub}` and links by verified email (built).
   That needs R3.
5. **During the switch.** In `both`, our RFC 9728 metadata lists the core first and our AS second. Existing
   `nvo_` connections keep working and refreshing until they are unused for 30 days. New ones go to the core. A
   connector that reads only the first `authorization_servers` entry moves to the core on its next connect. A
   rollback to `local` points new connections back at our AS, and core-issued connections keep working in every
   mode. Nothing forces users to reconnect at the switch. Agreed with [C §10.6]; the cohort link must not revoke
   our `nvo_` grants.
6. **Scope rules.** As built in the mock: unknown scopes ignored, none → `notes:read`, write implies read,
   refresh narrows only. **Request:** apply the expansion before the consent screen as well, so the screen
   shows "read and write" for a `notes:write` request.
7. **The `client_id` of a CIMD client is a URL.** We show it as the connection's name until the core exposes
   `client_name`. **Request (low):** add an optional `client_name` claim to MCP tokens. It is not personal data,
   and it would make our audit log readable.

## R3. `/v1/accounts/{sub}` for subs without an org (request, high)

[C §5] limits the `/v1` data to "organizations where the calling app is installed and the account has a
membership", and unknown ones get `404`. A first-time user who connects Claude, or signs in on a phone before
any org exists, has a grant for Notivelo but may have no org with Notivelo installed (open item 7). `/v1/accounts`
would then answer 404, and we could not create or link their account.

**Proposed fix:** `/v1/accounts/{sub}` answers for any account that **has a grant (consent) for the calling
app** or a membership in an org where it is installed. That is still need-to-know.

## R4. `sid` in web and native access tokens (request, medium)

[C §1 Q4] says emitting `sid` into JWT access tokens is glue and an "assumption until tested". We rely on it:
a back-channel logout of one sign-in must end the native tokens of that sign-in, not every device. Our mock
emits it through `extraTokenClaims` from the library's `AccessToken.sid`. The value is the same as the ID
token's and survives refresh (tested).

**Our fallback (built):** a web or native access token *without* `sid` is treated as part of every sign-in of its
`sub`, so a sid-scoped logout still reaches it (over-revoking rather than missing). MCP tokens are recognised by
`client_id` and are not affected. **Request:** commit to `sid` in web and native access tokens, and add a test
for it in the core.

## R5. Back-channel logout and `sid` for the native client (request, medium)

Verified in `oidc-provider` 9.16.1 `lib/models/client.js`: `includeSid()` is true only when the client has a
`backchannel_logout_uri` **and** `backchannel_logout_session_required`. A native public client registered
without a back-channel URI therefore gets **no `sid` in its ID token or authorization code**, so none reaches
its access tokens either. That contradicts [C §1 Q4] ("`sid` is in the id_token (library default)").

**Proposed fix:** register `notivelo-native` with
`backchannel_logout_uri = https://app.notiveloapp.com/api/auth/oidc/backchannel-logout` and
`backchannel_logout_session_required: true`. Our server is where native tokens are enforced, so the logout
should reach it. The server already accepts logout tokens whose `aud` is the native client id. The mock is
configured this way.

## R6. Bulk membership read for the sweep (request, low)

The hourly sweep (built) re-reads `GET /v1/memberships?sub=` for every linked account, at most 100 per run,
oldest first. That is fine for today's ~9 users, but at a few thousand it becomes a steady load. **Request:**
`GET /v1/memberships?changed_since=<as_of>` (or a paged per-app list), so the sweep reads only what changed.
Until then, the per-sub call is enough.

## R7. Webhooks (request, low)

The envelope, the type names, HMAC `Core-Signature` with several `v1=` values, the 300 s window and the retries
are all accepted and built [C §6]. Details:

- **Dead-letter replay must keep the original `id`,** so our de-duplication (kept 72 h) still works. We also
  ignore stale `membership_version`/`version` values, so a late replay cannot undo a newer state.
- **We answer `503` when we can't act on an event** (our `/v1` re-fetch failed) and record nothing, so the core's
  retry delivers it again. Please confirm that 503 is retried like any non-2xx.
- **A `ping` (or `app.webhook_test`) event type,** sent when the webhook URL is registered or its secret rotated,
  so both sides can check signing before real events depend on it. Unknown types get `202`, so it is harmless
  today.
- `membership.removed` with `reason: app_disabled` arrives once per member. An org-level `app.uninstalled`
  (subject = org) would let us act once. Low priority: re-fetching per member converges anyway.
- We can hold two secrets during *our* side of a rotation (`CORE_WEBHOOK_SECRET=new,old`), in addition to the
  core sending two `v1=` values.

## R8. ChatGPT CIMD and `private_key_jwt` (objection, medium)

[C §8.2] proposes, if ChatGPT's document fails, rewriting the fetched document for the `chatgpt.com` host only.
A host-specific rewrite is brittle (ChatGPT has used more than one host), and the same problem will appear with
the next connector. **Proposed fix:** a general rule in the CIMD `fetch` glue. When a CIMD document lists `none`
among its methods and carries no `jwks`/`jwks_uri`, treat it as a public client (`none` + PKCE). Only documents
that publish keys get `private_key_jwt`.

## R9. Positions on the open items

- **Item 1 (connector refresh lifetime):** 30 d idle / 365 d absolute (R2.2).
- **Item 2 (reuse grace):** grace by idempotent replay, 30 s, for native and connector clients (R1, R2.1).
- **Item 3 (ChatGPT CIMD):** test it, then apply the general rule in R8.
- **Item 4 (web client auth):** `client_secret_basic` in v0 is fine (built), `private_key_jwt` later. The same
  credentials get our `client_credentials` service token for `/v1` (`CORE_SERVICE_CLIENT_ID`/`_SECRET` can
  name a separate service client if the core prefers one; please say which).
- **Item 5 (password drift):** re-import changed hashes once, just before Phase 2. Our ~9 users are told the
  date.
- **Item 7 (sign-up gate):** yes, a first-time core user may use Notivelo. We create their own personal
  workspace as on sign-up today (we never map the core's personal org to a workspace). Entitlements gate
  features per workspace, not access.
- **Item 8 (introspection):** agreed, not on the request path.

## What we changed to match the contract (for the record)

- **Audience:** `OIDC_AUDIENCE` now defaults to `<PUBLIC_URL>/api` (absolute), and startup refuses a
  non-absolute value. Web and native send `resource=<audience>` on authorize, code exchange and refresh. MCP
  stays `<PUBLIC_URL>/mcp`.
- **No org claims:** the `org`/`role`/`ent` reading is removed. Memberships come from `/v1/memberships`
  (projection `core_memberships`), with reconcile on every sign-in, on `membership.*` webhooks, and in an hourly
  sweep. Entitlements come from `/v1/entitlements` (`core_entitlements`, per workspace via the org mapping),
  refreshed on `entitlement.changed`.
- **Accounts:** the userinfo fallback is removed. Unknown subs on `/mcp` go through `/v1/accounts/{sub}` (with a
  5-minute negative cache).
- **Webhooks:** the §6 envelope, `membership.added|removed|role_changed`, `account.suspended`,
  `entitlement.changed`; the old names now get `202`. Events are recorded only once handled.
- **sid:** sid-scoped back-channel logout ends only that sign-in. MCP tokens (no `sid`) survive it, and
  `account.suspended` ends everything.
- **Native:** single-flight refresh that persists the new refresh token before any other step, no automatic
  retries, no refresh while offline, a 30 s refresh timeout, early refresh, and `resource` sent.
- **Mock:** reconfigured to the §9 checklist (see the header of `tests/fixtures/mockCore.ts`).
