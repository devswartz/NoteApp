# Request access to a notebook

Status: **built (web + server), draft PR, not released.** A follow-up to `unified-workspaces.md`. Migration 033.

## What it does

Someone who meets a notebook they can't open can ask for it:

- **Where**: the notebook access dialog (owners/admins see other notebooks by name in the grouped dropdown), and a page
  they can't open (a link, a page link in another page, a share email): its "Page not found" screen offers
  **Request access**. Missing page links in pages are now links to that screen.
- **Who may ask**: members of the notebook's workspace (any role; a viewer is still capped at View) who can't open it.
  Everyone else gets 404, as if it didn't exist: grants only go to workspace members, and nobody learns about
  notebooks of workspaces they aren't in. A locked page can't be asked for.
- **Who is told**: the notebook's owner and every Manage holder, in the app (bell, live toast) and by email when they
  have email notifications on. The link opens the request (`/w/<ws>/requests/<id>`).
- **Deciding**: Approve with View / Edit / Manage (preselected: what was asked for) creates the user grant (through the
  same code as the Share dialog, so events, activity and the "keep a manager" rules apply); a better grant they already
  have is kept. Decline closes it. Either way the requester is told (app + email if on).
- **Deduplicated**: one pending request per notebook and person; asking again returns it without notifying anyone.
- **Rate limited**: 10 new requests per person per hour; no new request for a notebook within 24 h of a decline there
  (429 with `Retry-After`).
- **Withdraw**: the requester can withdraw a pending request. A request from someone who left the workspace can't be
  approved (409 `not_member`) and is closed.

## Server

`server/routes/accessRequests.ts`: `POST /access-requests {notebookId | pageId, role?, message?}`,
`GET /access-requests` (`incoming` I can decide, `outgoing` mine), `GET /access-requests/:id`,
`POST /access-requests/:id/approve {role}`, `POST /access-requests/:id/decline`, `DELETE /access-requests/:id`.
Events: `access-request` (to the requester and deciders). Health feature `access-requests`.

Also here: `PUT /me/workspace-order {order}` and `GET /tree` → `workspaceOrder`, so the workspace order (v1.5.35, kept
per device until now) is kept with the account. Health feature `workspace-order`; event `workspace-order`.

## Migration 033

`access_requests` (new table, a partial unique index for one pending request per notebook and person) and
`users.workspace_order` (new nullable column). Additive only: nothing existing changes, so rolling the code back
alone is safe. One transaction, recorded in `schema_migrations`: an interrupted start re-runs it, a second start
skips it. Tests: `tests/access-requests-migration.test.ts`, `tests/access-requests.test.ts`, the authz audit.
