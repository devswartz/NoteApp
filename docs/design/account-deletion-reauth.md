# Account deletion without a password: re-authentication at Notivelo ID

Status: built (branch `fix/account-delete-oidc-reauth`, 2026-12-13). Server: `server/identity/accountDelete.ts`,
`server/routes/auth.ts` (`DELETE /auth/account`, `GET /auth/account/deletion-preview`), `server/identity/routes.ts`
(`reauth=1` on the web sign-in). Web: `src/components/DeleteAccount.tsx`. Tests: `tests/account-delete-reauth.test.ts`,
`tests/e2e/77-delete-account-oidc.spec.ts`.

## Why

In-app account deletion asked for the Notivelo password. Accounts **created** by a Notivelo ID (core, OIDC) sign-in get a
random, unusable local password (`server/identity/users.ts`), so they could never delete themselves, and after the switch
to `AUTH_MODE=oidc` nobody can use a password at all. Apple requires working in-app deletion (App Review guideline
5.1.1(v)).

## Rule: the server picks the confirmation per account

| Account | `AUTH_MODE` | `deleteConfirm` |
|---|---|---|
| any | `local` (or OIDC not configured: no core sign-in can be started) | `password` (unchanged) |
| password account (signed up with a password; also when linked to a core account later) | `both` | `password` (unchanged) |
| created by a core sign-in (web BFF login or native `/auth/oidc/link`) | `both` | `reauth` |
| any | `oidc` | `reauth` |

"Created by a core sign-in" = `users.external_sub` set in the same insert as the account, i.e. `external_linked_at =
created_at` (a password account linked later has a later `external_linked_at`). No migration.

`reauth` = the request carries a **core authentication at most 300 s old** (`DELETE_REAUTH_MAX_AGE_S`, 30–3600), read on the
server from the request's credential, never from a client field:

1. **Web session (BFF cookie):** the `auth_time` of the ID token of the sign-in that made the session (stored in
   `bff_sessions.claims.authTime`; a token refresh never moves it forward).
2. **Web page still on a password-made bearer session** (`AUTH_MODE=oidc` after cutover): the browser's core session cookie,
   only when it belongs to the same user.
3. **Native (core access token):** the access token's `auth_time`, or a fresh core ID token in the body
   (`reauthIdToken`), signed by the core, `aud` = a native client id (or the web client), same `sub` as the account.

`auth_time` up to 60 s in the future is accepted (clock skew). The core-mode rule of
[core-org-authority.md](core-org-authority.md) ("Account deletion with core writes": `409 core_owned_workspaces`) still
applies after the confirmation. Rate limit unchanged (`takeAccountDelete`: 5 per user, then 1 a minute, plus the
server-wide password-check budget), also for refused re-authentications. Nothing logs tokens; the deletion logs
`account deletion confirmed by re-authentication {userId, kind}`.

## Web flow

1. Settings → Delete account → the dialog. `deleteConfirm: "password"`: the password field, as before.
   `"reauth"`: no password field; the button **Confirm with your <provider>** (provider = `/auth/config` `oidc.name`).
2. It navigates to `/api/auth/oidc/login?reauth=1&return=<settings path>?delete=1&login_hint=<email>`. The server adds
   `max_age=0` and `prompt=login` (`login consent` when `offline_access` is asked, so the new session can still
   refresh) to the core's authorize request. The callback makes a new web session whose `auth_time` is fresh and goes
   back to the settings page.
3. With `?delete=1` the card reopens the dialog. When the preview's `reauthValidUntil` is in the future it says
   "Confirmed with your <provider>" and **Delete my account** deletes (one click, no body). If the sign-in didn't count
   (cancelled, or the core ignored `max_age`) it says so and offers the button again; a 403 `delete_reauth_required`
   (the five minutes ran out) does the same.

**Core requirement:** the core must honour `max_age=0` / `prompt=login` and put `auth_time` in the ID token (OIDC Core
§3.1.2.1). A core that doesn't makes deletion impossible for `reauth` accounts; the server logs
`step-up sign-in without a fresh auth_time` at the callback. Check this in the preprod rehearsal before `AUTH_MODE=oidc`.

The core account itself is not deleted (it belongs to Notivelo ID / the platform); the core session stays signed in, so
a later "Sign in with <provider>" creates a new, empty Notivelo account.

## Contract for the native apps (`rewrite/native` follow-up)

### `GET /api/auth/account/deletion-preview` (additive; older servers send none of these = `password`)

| Field | Type | Meaning |
|---|---|---|
| `deleteConfirm` | `"password"` \| `"reauth"` | how to confirm. Absent = `password`. |
| `reauthUrl` | string | web only: `/api/auth/oidc/login?reauth=1` (add `&return=`). Native apps don't use it. |
| `reauthMaxAgeS` | number | how long a re-authentication counts (default 300). |
| `reauthValidUntil` | ISO string \| null | until when **this request's** credential counts as re-authenticated; null = not now. |

The existing fields (`deletedWorkspaces`, `transferredWorkspaces`, `sharedOwnership`, `leftWorkspaces`,
`privateNotebooks`, `blockedWorkspaces?`) are unchanged.

### `DELETE /api/auth/account`

Body (JSON), one of:

| Method | Body | Notes |
|---|---|---|
| `password` | `{"password": "<password>"}` | as today |
| `reauth`, fresh access token | `{}` | after the app's own re-authentication the new core access token carries a fresh `auth_time` |
| `reauth`, ID token | `{"reauthIdToken": "<core ID token>"}` | use when the core's access tokens carry no `auth_time`; the ID token of the re-authentication (same `sub`, `auth_time` ≤ 300 s old, not expired) |

Native re-authentication: open the system browser (ASWebAuthenticationSession / Custom Tabs / the Windows loopback flow,
as for sign-in) with the app's own client, code + PKCE, **`max_age=0`** and **`prompt=login`** (plus `consent` if the app
needs a new refresh token from it), `login_hint` = the account email; exchange the code; call `DELETE /api/auth/account`
at once with the new access token (and `reauthIdToken` = the new ID token). Then sign out locally as after any deletion.

Answers:

| Status | `code` | When | App should |
|---|---|---|---|
| 200 `{"ok": true}` | | deleted | sign out locally, show "account deleted" |
| 401 `{"error": "Incorrect password"}` | none | `password` method, wrong password (unchanged) | show the error, stay in the dialog |
| 403 | `delete_reauth_required` | `reauth` method without a counting re-authentication. Extra fields: `deleteConfirm: "reauth"`, `reauthMaxAgeS`, `reauthUrl`, and `passwordNotUsed: true` when a password was sent | start the re-authentication (or show `error`) |
| 409 | `core_owned_workspaces` | core-mode rule (`workspaces: [{id, name}]`) | list them: hand over first |
| 429 | | rate limit (`Retry-After`) | wait |

**Older native builds** send `{"password": …}` and treat a 401 without a code as "wrong password" (and other 401s as
"signed out"). A `reauth` account therefore gets **403** (never 401) with `passwordNotUsed: true` and the sentence
"This account is confirmed with your <provider>, not a password. Delete it in the web app at app.notiveloapp.com:
Settings → Delete account." in `error`, which those builds show as the error text.

## Tests

`tests/account-delete-reauth.test.ts` (mock core): password accounts unchanged in `both` (also once linked); core-created
account in `both`: stale and missing `auth_time` refused, a client flag refused, a password gets the older-app sentence,
the `reauth=1` sign-in (asserts `max_age=0`, `prompt=login consent`) then deletes; a token refresh keeps `auth_time`;
native: access-token `auth_time`, `reauthIdToken` (stale, other `sub`, bad signature refused; fresh accepted); refusals
rate limited; `AUTH_MODE=oidc`: a password account's password no longer deletes, its bearer session plus the browser's
fresh core session does (another user's core session does not), a core-created account stale → refused, step-up →
deleted; `AUTH_MODE=local` → `password`. `tests/e2e/77-delete-account-oidc.spec.ts`: the web flow against the mock core
on its own `AUTH_MODE=oidc` server (sign in, dialog without password, confirm at the core, back with the dialog open,
delete, signed out). `tests/account-deletion.test.ts` and `tests/e2e/24-delete-account.spec.ts` cover password accounts
as before.
