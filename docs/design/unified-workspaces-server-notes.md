# Unified workspaces: server phase 1 notes

Branch `feat/unified-workspaces-server` (from `origin/main` + `design/unified-workspaces` 87f46314), built 2026-12-07.
Design: [unified-workspaces.md](unified-workspaces.md). Devon's decisions of 2026-12-07 override the design where they
differ (listed at the end). Phase 1 is invisible to users: everyone keeps what they could see and edit, and old
clients (web app, TestFlight 1.99.x, Rust core) work unchanged.

## What phase 1 built

| Piece | Where |
|---|---|
| Migration | `server/migrations/029-unified-workspaces.sql` |
| Access reads (grant-based) | `server/access.ts` |
| Grant writes + compatibility layer | `server/grants.ts` (new) |
| Locked pages on grants | `server/locks.ts` (`notebookPrivateTo`, `assertWorkspaceMayGrow`) |
| Routes changed | `server/routes/tree.ts` (PATCH/DELETE notebook), `server/routes/workspaces.ts` (notebook shares, member removal, admin list), `server/routes/pageLinks.ts`, `server/trash.ts` |
| Task audience | `server/tasks.ts`, `shared/types.ts` (`Task.audience`, `TaskAudience`) |
| Tests | `tests/unified-migration.test.ts`, `tests/unified-permissions.test.ts`, `tests/authz-audit.test.ts` (rows updated + new route) |

## Schema (migration 029)

```sql
notebook_grants (notebook_id → notebooks ON DELETE CASCADE,
                 principal_kind 'user' | 'team' | 'workspace',
                 principal_id,            -- users.id | teams.id | workspaces.id (no FK; triggers clean up)
                 role 'view' | 'edit' | 'manage',
                 created_by, created_at,
                 PRIMARY KEY (notebook_id, principal_kind, principal_id))
INDEX notebook_grants_principal (principal_kind, principal_id)
tasks.audience TEXT NOT NULL DEFAULT 'workspace' CHECK IN ('workspace','team','private')
workspace_invites.grants TEXT            -- JSON, unused until phase 2
users.default_workspace_id → workspaces ON DELETE SET NULL
```

Triggers (all in 029):

| Trigger | Does |
|---|---|
| `notebooks_initial_grants` | Every new notebook: creator gets `manage`; if inserted with `visibility='shared'` also a `workspace` grant (`edit`). Covers every insert path (routes, seed, demo, import, OneNote) without touching them. |
| `users_drop_grants`, `teams_drop_grants` | Remove grants whose principal is deleted. |
| `tasks_audience_insert`, `tasks_audience_private`, `tasks_audience_on_page` | Keep `audience` in step with code that only writes `private_owner_only` (detaching from a private notebook, subtasks, recurrence history, export import): `poo=1` → `private`; cleared while on a page → `workspace`. |
| `members_default_workspace_join/leave` | Set `default_workspace_id` on first join; move it when the user leaves that workspace. |

**Nothing is dropped or rewritten** that an old server or client reads: `notebooks.visibility`, `notebook_shares`,
`tasks.private_owner_only` all stay and are still written (see compatibility).

## Migration (backfill) and its safety

The part after `-- ── BACKFILL` is idempotent (`INSERT OR IGNORE`, guarded `UPDATE`s) and runs in the migration's
transaction (`server/db.ts` wraps each migration in `BEGIN IMMEDIATE`; a failure rolls everything back and retries
next start).

1. Shared notebook (Trash included): a user grant for every current member: creator/owner/admin → `manage`, everyone
   else → `edit`. Viewers get `edit` too, capped to view by their role exactly as today; promoting them later gives edit,
   as today. (Design said viewers → View; see deviations.)
2. Private notebook: creator → `manage` (even if they left: rejoining gives it back, as today).
3. `notebook_shares` → `edit` grants.
4. `private_owner_only = 1` → `audience = 'private'`.
5. `default_workspace_id`: oldest workspace the user created and is in, else first joined; NULL if none.

No "everyone" grant is created. Joins on `users`/`notebooks` skip orphan rows (deleted users, notebooks of deleted
workspaces, shares of missing users).

Evidence (`tests/unified-migration.test.ts`): a fixture at 028 with 8 users over 4 workspaces (one personal, one
empty), a team, 17 notebooks (shared, private, shared-with, by a departed creator, by `deleted-user`, trashed, in a
missing workspace), notebook shares (incl. one on a shared notebook and one to a missing user), locked pages (in a
private notebook and in a single-member workspace), page shares (outsider, member, trashed page), a share link, 19
tasks (standalone, private, private+team, team, on private/shared/locked/trashed pages, assigned, subtask, completed,
orphaned). For every user the test computes, with the **frozen pre-029 SQL** and with the **new** predicates:
visible notebooks (+ edit right), notebooks incl. Trash, who may delete each formerly shared notebook, visible pages,
visible tasks. All identical. A mutation check (viewer/member grants as `view`) makes it fail. The backfill is then run
twice more and a second `migrate()` is a no-op: grants, audiences, defaults, visibility and shares unchanged. Also: empty
DB, users-only DB, and the triggers.

## Authorization helpers (server/access.ts)

| Name | Meaning |
|---|---|
| `NOTEBOOK_VISIBLE_ANY` / `NOTEBOOK_VISIBLE` | SQL (alias `n`, param `@userId`): a matching grant (user, team incl. parent-of-my-team, workspace). Membership still checked by callers, as before. |
| `NOTEBOOK_GRANT_RANK` | SQL: best grant rank 1/2/3 (view/edit/manage). A `workspace` grant ranks 3 for the workspace's owners/admins (old "shared" meaning). |
| `MY_GROUPS_SQL(ws)` | SQL: team ids in workspace `ws` the user is in, directly or via a subteam. |
| `notebookGrant(nb, user)`, `capGrant(grant, role)`, `GRANT_RANK`, `GrantRole` | TS versions; viewers are capped at `view`. |
| `Access.notebookRole`, `Access.manage` | New fields on every `Access` (null/false for page-share-only access). `canEdit` = effective ≥ edit; `canManage` keeps its old meaning (notebook-level edit: move/copy/delete pages). |
| `canSharePage(a)` | Now `a.manage` (page shares, share links, page invites). |
| `TASK_VISIBLE` | Standalone: `audience='workspace'`, or `'team'` and `team_id IN MY_GROUPS_SQL`, or creator/assignee. Page tasks follow the page (grants). Page-share and locked-page clauses unchanged. |
| `isSharedWith` | Now "has a personal grant". |

`server/grants.ts`: `grantsOf`, `putGrant`, `dropGrant`, `shareWithWorkspace`, `makePrivate`, `legacyShareIds`,
`setLegacyShares`, `memberLeft`, `ensureManagers`, `adminNotebookList`.

Permission changes (deliberate): deleting/restoring a notebook needs Manage (was creator or admin); sharing pages and
share links need Manage (was any editor in a shared notebook, the creator in a private one); PUT notebook shares needs
Manage (was creator); PATCH visibility stays creator-only (and Manage).

## Compatibility layer (old clients)

| Old call | Now |
|---|---|
| `POST /workspaces/:id/notebooks {visibility}` | `'private'` → creator only. `'shared'` **or omitted** → creator + `workspace` grant (old clients send `'shared'` or nothing and mean the whole workspace). New clients must send `'private'` and share afterwards. |
| `PATCH /notebooks/:id {visibility:'shared'}` | Adds the `workspace` grant (`edit`), sets stored `visibility='shared'`. Refused while it holds a locked page. |
| `PATCH /notebooks/:id {visibility:'private'}` | Removes every grant except the creator's (`manage`) and personal grants of people in `notebook_shares` (old semantics: private keeps its share list). Drops page shares others granted, as before. |
| `GET /notebooks/:id/shares` | `userIds`: private → every personal grant but the creator's; shared → `notebook_shares` rows still backed by a grant (what old clients prefill when making it private). |
| `PUT /notebooks/:id/shares {userIds}` | Newcomers get `edit` grants, removed people lose their personal grant; mirrored into `notebook_shares`. The caller is never removed. |
| `notebook.visibility` in responses | **Stored flag, not derived** (see deviations): `'shared'` = has a workspace grant or was shared before 029. Old clients show exactly what they showed before. |
| `/workspaces/:id/tree`, `/tasks`, `/search`, trash, activity, export, MCP tools | Unchanged shape; filtered by the grant predicates. Identical results right after migration (test above). |
| `Task.audience` | New optional field in task JSON; old clients ignore it. `POST`/`PATCH /tasks` accept `audience`. |
| Teams endpoints | Unchanged (Teams keep their name everywhere). |

Rollback safety: an older server reads `visibility`, `notebook_shares`, `private_owner_only`. New notebooks are stored
`'shared'` only with a workspace grant; personal grants given in phase 2 are not mirrored (narrower on rollback); a task
with audience `team` or `private` has `private_owner_only = 1` (narrower on rollback).

Admin list (decision 3): `GET /workspaces/:id/notebooks/all` (owner/admin) → `{ notebooks: [{ id, name, color,
createdBy, mine, inTrash, grants }] }`. No page titles or content. (The design had it in phase 2; it was needed to test
decision 3.)

Membership: removing a member deletes their personal grants in that workspace (except on notebooks they created,
which stay inert). `ensureManagers` then promotes remaining personal Edit holders (members, not viewers) to Manage when
no member manages a notebook any more. Owners/admins are never handed content automatically (decision 3); a notebook
with nobody to promote waits for a phase 2 "take over". `assertWorkspaceMayGrow` stays: it now refuses growth only when
a locked page sits in a notebook with any grant besides its locker's (in practice: an old-client "shared" notebook in a
single-member workspace).

Locked pages: `notebookPrivateTo(nb, user)` = only `user` holds a grant, or (single-member workspace) only `user` and
the workspace grant. Sharing paths call `assertNoLockedPages` as before; phase 2's grant API must too.

## What phase 2 should build on

- **Grants API** `GET/PUT /notebooks/:id/grants`: use `grantsOf`/`putGrant`/`dropGrant`; require `Access.manage`; call
  `assertNoLockedPages` before adding any non-creator grant; validate team/user principals belong to the notebook's
  workspace; keep ≥1 Manage holder; after changes call `accessChanged()`, `publish({type:'tree'})`,
  `refreshTasksForNotebook`. Decide how the stored `visibility` flag follows: suggest `'shared'` iff a workspace grant
  exists **or** it was `'shared'` and still has non-creator grants (so migrated team notebooks don't flip to a lock icon
  in old clients).
- **Admin take-over**: `ensureManagers` returns orphans it couldn't fix implicitly; add `POST
  /notebooks/:id/take-over` (admin, only when no member holds Manage), logged in Activity.
- **Invite grants**: `workspace_invites.grants` exists (JSON, unused).
- **Account-wide calls** (`/tree`, `/tasks`, `/search`): reuse `NOTEBOOK_VISIBLE` / `PAGE_VISIBLE` / `TASK_VISIBLE`
  with a `workspace_id IN (my workspaces)` filter instead of one id. `default_workspace_id` is set for everyone.
- **Health**: add `"unified"` to `/api/health` `features` only when the account-wide calls exist (not done in phase 1).
- **`grants` event**: none yet; access changes still go through `accessChanged()` + `tree` events.
- **Detaching tasks** (`keepPrivateWhenDetaching`) and template visibility still read the stored `visibility` flag
  (old semantics). For notebooks shared only by personal/team grants this errs private; revisit when new clients share
  that way.
- **Flow** (decision 5): untouched, workspace-wide. To add per-graph grants later, either a `resource_kind` column on
  `notebook_grants` or a sibling `flow_graph_grants` with the same `GRANT_MATCHES` shape (it is a local helper in
  access.ts; export it then).
- **MCP**: reads already go through the predicates; making `workspace_id` optional is phase 2. `create_task` without a
  page now makes a private task (decision 2) — tell the AI connector docs.

## Notes for the client phases (web, Rust core, native)

- Old clients keep working; nothing they send changed meaning except: standalone tasks created without `audience`
  are private to creator + assignee (decision 2), or go to the team when `teamId` is set. Old UIs that rely on
  everyone seeing a new standalone task should send `audience: 'workspace'` until their redesign.
- Members can no longer share pages or delete notebooks they don't manage: old UIs get a 403 with a message; new UIs
  should hide those actions unless `canShare` (page) / `Access.manage`.
- New clients: create notebooks with `visibility: 'private'`, then share (grants API, phase 2).
- `Task.audience` is optional in JSON (absent from older servers) — default to `'workspace'` when missing.

## Deviations from the design doc

1. `notebooks.visibility` is a **stored compatibility flag**, not derived from grants. Deriving it ("private when only
   the creator has a grant") would show every personal-workspace notebook as private, turn private-with-shares
   notebooks into "shared" in old UIs (hiding their share list), and — if written to the column — widen access on a
   rollback.
2. Migrated viewers get `edit` grants (capped to view), not `view`, so promoting them behaves as today.
3. A `workspace` grant gives owners/admins Manage (old "shared" meaning: admins could delete any shared notebook).
4. Omitted `visibility` on notebook create still means shared (old clients omit it). Devon's decision 1 is honoured
   by new clients sending `'private'`; the server can't tell an old client's omission from a new one's.
5. Last manager leaving: remaining personal editors get Manage, not owners/admins (decision 3 beats the design's
   "owners/admins get Manage").
6. Rename/move/colour a notebook stays at Edit (design lists rename under Manage; only delete and page sharing were
   named as tightenings).
7. Admin notebook list endpoint built in phase 1 (design: phase 2).
8. `notebook_shares` is still written (mirror) by PUT shares, for rollback; design said read-only.
9. Teams keep their name (decision 4): grants use `principal_kind = 'team'` and the task audience is `'team'` (the design said groups).
