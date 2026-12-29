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
  the wait Notivelo erases nothing, so there is nothing to undo on a cancel. Nothing counts days here: the core's
  `final_at` is 30 days by default, an operator can bring it forward and a legal hold makes it later, so only the
  `account.deleted` event (or an open entry in `/v1/deletions`) starts the erasure.
* During the wait the core sets the organisations the person is alone in, the personal one included, to `closing`
  (`org.updated`); a cancel sets them back to `active`. In local authority these events are stored and not applied. In
  core authority `closing` caps every role in that workspace at viewer (`roleForCached`, `server/identity/orgSync.ts`),
  so it is read-only for as long as it lasts; `active` gives the roles back. `closing` deletes nothing and does not
  start the closed-organisation retention: `closed_at` is set only by status `closed`, and the retention job takes only
  closed organisations (`server/identity/orgRetention.ts`). `GET /v1/accounts/{sub}` says `deleting` meanwhile; it is
  read only to link an unknown subject, and anything but `active` links nothing. Tests: `tests/core-org-closing.test.ts`.
* Sign-out happens at the confirm, by the core (core-v1.17.0, `core/service/src/accounts/lifecycle.ts`
  `requestDeletion` calls `revokeAll`; `oidc/revoke.ts`): every core session, grant and refresh token ends, and one
  back-channel logout per app is queued. Notivelo's `/api/auth/oidc/backchannel-logout` ends its web sessions and
  sockets on delivery. An access token already issued lasts until it expires (5 minutes on the web, 15 in the native
  apps). A cancel does not restore sessions.
* Workspaces. In shared mode the card's preview (`deletionPreview` with `coreErasure`, `server/accounts.ts`) and the
  erasure (`deleteAccountWith` with `coreErasure`) use one rule, `coreErasurePlan`. A workspace not mapped to a core
  organisation follows the local plan (`planOwned`, `server/data/accounts/repo.ts`) with one difference: another
  owner = stays; else the longest-standing admin = handed over; else, with other people still in it, the
  longest-standing member = handed over (viewers are never promoted; with only viewers left it stays without an owner,
  the card lists it under "You leave", and one log line with the workspace id tells the operator to assign an owner);
  with nobody else in it = deleted. So an erasure never deletes a workspace anyone else is still in, viewers included
  (`tests/core-erasure-shared-workspaces.test.ts`). A mapped team workspace always stays and is never handed over locally: with other
  people in it and the person as its only owner, the core refuses the deletion at the confirm (admin or not), and the
  card names it under "Refused"; with nobody else in it, its organisation closes with the account and the card lists
  it as closed. A mapped personal workspace is deleted only when nobody else is in it. If an organisation is left
  without an owner at `final_at`, the core promotes the longest-standing admin, else member. Local (password and reauth) deletion follows the
  same rule through `planOwned`: admin, else longest-standing member, else (viewers only) the workspace stays
  without an owner and one log line names its id; only a workspace of one is deleted, listed as "deleted with your
  account" (`hasOthers` is always false in the preview).
* `CORE_ACCOUNT_ERASURE=off`: tasks are still recorded and access is still revoked on receipt, but erasing and
  confirming wait. No overdue alert is raised while it is off.

Notes, reported and not changed here:

1. Core v1.17.0 and v1.17.1 create `account.deleted` and the `/v1/deletions` entry only at `final_at`, never after a
   cancel (compared in code by the core's owners). v1.16.4 was not checked, so this must not reach production before
   core v1.17.0 does.
2. Erasure by the core's event is not the same as the local delete: it does not apply the "core owns this workspace"
   block, and it removes more (the core subject's rows: grants, feed and metrics rows).
3. The app shows no "deletion pending" notice during the wait, and raises no alert when a deletion is overdue while
   `CORE_ACCOUNT_ERASURE=off`.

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
