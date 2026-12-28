# Delete account on the shared login: the whole account, at the core

Status: built for web (2026-12-28), not merged. Native apps not built yet (see "Native"). Server:
`server/identity/config.ts` (`coreAccountDeleteUrl`), `server/identity/accountDelete.ts`, `server/routes/auth.ts`.
Web: `src/components/DeleteAccount.tsx`. Tests: `tests/shared-account-delete.test.ts`,
`tests/e2e/78-delete-shared-account.spec.ts`.

## Decision

An account on the shared login (the Notivelo account, core, OIDC) is one account for every app that uses it. Delete
account in Notivelo therefore deletes the whole account, in all those apps, and it is done on the core's own page.
Notivelo does not delete such an account itself any more.

## Rule: the server picks the confirmation per account

| Account | Setup | `deleteConfirm` |
|---|---|---|
| any | `AUTH_MODE=local`, or OIDC not configured | `password` (unchanged) |
| not linked to a core account (`users.external_sub` empty) | `both` | `password` (unchanged) |
| linked to a core account, however it was made | `both` or `oidc` | **`shared`** |
| any | `oidc`, account not linked yet | `reauth` (unchanged, [account-deletion-reauth.md](account-deletion-reauth.md)) |
| any | `CORE_ACCOUNT_DELETE_APP=off` | as before this change (`password` or `reauth`) |

Changed for existing users: a password account that was later linked to a core account (`AUTH_MODE=both`) used to
delete with its password. It is `shared` now, because its sign-in is the shared account.

`shared`:

* `GET /auth/account/deletion-preview` returns `deleteConfirm: "shared"` and `sharedDeleteUrl`.
* `DELETE /auth/account` answers `409` with code `delete_at_core`, plus `deleteConfirm` and `sharedDeleteUrl`, whatever
  the body holds (password, fresh sign-in, client flag). Nothing is deleted.
* The web card says, before the person leaves Notivelo, that the whole account goes in every app that uses it, how the
  core's page works, and when it refuses. The dialog's button is a full-page navigation to `sharedDeleteUrl`.

## The core's page

`<CORE_ISSUER>/account/delete?app=<app id>&return_to=<url>`

| Setting | Default | Meaning |
|---|---|---|
| `CORE_ACCOUNT_DELETE_APP` | `notivelo` | The app id the core knows us by. `off`, `none` or `-`: no shared deletion, the behaviour before this change |
| `CORE_ACCOUNT_DELETE_RETURN_TO` | `PUBLIC_URL` + `/` | Where the core's page links back to. `off`, `none` or `-`: no `return_to` |

Values confirmed by the core's operators on 2026-12-28 (computed from source and live config, not exercised):
`app=notivelo` on staging and production, for web and native. Registered `return_to` origins are the web app's https
origin on each. Any path and query is accepted, at most 2000 characters. Custom schemes, localhost and loopback are
dropped silently, and so is any unregistered origin. The way back is a link on the core's page, not a redirect.

Our side sends `return_to` only when it is an absolute https URI (http for localhost in development) of at most 2000
characters. Neither setting needs to be set on staging or production: the defaults are the confirmed values.

The core's flow, from its code: a sign-in at most 5 minutes old, typing DELETE, then a 30-day grace period with a
cancel link by mail. It refuses the sole owner of an organisation that has other active members.

## How Notivelo's own data goes

By the core's events, [core-account-erasure.md](core-account-erasure.md) (`server/identity/accountErasure.ts`):

* The `account.deleted` webhook (every authority mode), plus a poll of `GET /v1/deletions?status=open` at start-up and
  every 15 minutes. Access is revoked on receipt; then the data is erased and the erasure confirmed to the core.
* `account.deletion_requested` and a cancel event are not handled: the webhook answers 202 and nothing changes. During
  the 30 days Notivelo erases nothing, so there is nothing to undo on a cancel.
* Sign-out happens at the confirm, by the core (core-v1.17.0, `core/service/src/accounts/lifecycle.ts`
  `requestDeletion` calls `revokeAll`; `oidc/revoke.ts`): every core session, grant and refresh token ends, and one
  back-channel logout per app is queued. Notivelo's `/api/auth/oidc/backchannel-logout` ends its web sessions and
  sockets on delivery. An access token already issued lasts until it expires (5 minutes on the web, 15 in the native
  apps). A cancel does not restore sessions.
* Workspaces. The preview on the card (`deletionPreview`, `server/accounts.ts`) uses the local plan
  (`planOwned`, `server/data/accounts/repo.ts`): another owner = stays; else an admin = handed over; else deleted for
  everyone. The erasure (`deleteAccountWith` with `coreErasure`) uses that plan only for workspaces not mapped to a core
  organisation. A mapped team workspace always stays and is never handed over locally; a mapped personal workspace is
  deleted only when nobody else is in it. For mapped team organisations the core decides: the only owner of one with
  other active members is refused at the confirm (admin or not); an organisation of one closes; if an organisation is
  left without an owner at the 30 days, the core promotes the longest-standing admin, else member. So in shared mode
  the card's "deleted for everyone" and "handed over" lists are right only for unmapped workspaces. Open: make the
  preview follow the erasure's rule in shared mode.
* `CORE_ACCOUNT_ERASURE=off`: tasks are still recorded and access is still revoked on receipt, but erasing and
  confirming wait. No overdue alert is raised while it is off.

Open points, reported and not changed here:

1. This relies on the core sending `account.deleted`, and listing a deletion as `open`, only after the 30 days. If
   either happens at the request, Notivelo erases at once and a later cancel finds the data gone. To be confirmed by
   the core's owners.
2. Erasure by the core's event is not the same as the local delete. It does not apply the "core owns this workspace"
   block; workspaces mapped to a team organisation always stay and are not handed over; only the personal
   organisation's workspace is deleted. The lists on the delete card come from the local preview, so they can be wrong
   for mapped workspaces.
3. Erasure removes more than the local delete (the core subject's rows: grants, feed and metrics rows).

## Native

Not built. Until the native apps handle `shared`, Delete account in them gets the 409 above, whose message sends the
person to the web app. Apple requires working in-app deletion, so production should get this together with the native
change, or with `CORE_ACCOUNT_DELETE_APP=off` until then. What native needs:

* Read `deleteConfirm: "shared"` and `sharedDeleteUrl` from the preview; show the same card and dialog text (same i18n
  keys under `account.delete.*`); no password field and no "Confirm with your Notivelo account" step.
* Open `sharedDeleteUrl` in the system browser. `return_to` stays the web app's https origin: the core drops custom
  schemes and loopback.
* Handle `409 delete_at_core` from `DELETE /auth/account` the same way.
* When the account is gone (401 on refresh, or `/me`), sign out and clear local data as for any ended session.
