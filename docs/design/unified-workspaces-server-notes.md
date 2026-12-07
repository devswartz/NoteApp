# Unified workspaces: server notes (phases 1 and 2)

Branch `feat/unified-workspaces-server` (from `origin/main` + `design/unified-workspaces` 87f46314), built 2026-12-07
(phase 1) and 2026-12-07 (phase 2, [below](#phase-2-account-wide-calls-and-the-grants-api)). Draft PR #214 (CI only, not
for merging).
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
| `Task.audience` | New optional field in task JSON; old clients ignore it. `POST`/`PATCH /tasks` accept `audience`. **Omitted on create → `'workspace'`** (today's behaviour; a `teamId` alone stays a label). Only new clients send `'private'` or `'team'` (compat fix of 2026-12-07, see below). |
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
- **MCP**: reads already go through the predicates; making `workspace_id` optional is phase 2. `create_task` sends no
  audience, so its standalone tasks stay workspace-wide (compat fix, below).

## Notes for the client phases (web, Rust core, native)

- Old clients keep working; standalone tasks created without `audience` stay workspace-wide, as before (compat fix
  of 2026-12-07: an earlier build of this branch made them private, which would have hidden tasks created by today's
  web app, native 1.99.x and the MCP connector). Decision 2 (creator + assignee by default) is a **new-UI default**:
  the new task dialog sends `audience: 'private'` unless the user widens it.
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


---

# Phase 2: account-wide calls and the grants API

All additive: no existing route changed its response shape (two optional fields were added, see the end). New routes
live in `server/routes/unified.ts` (registered before `taskRoutes`, so `GET /tasks/completed` is not taken for a task id);
helpers in `server/grants.ts`, `server/tasks.ts` (`listTasksIn`, `listCompletedIn`) and `server/routes/search.ts`
(`searchIn`). Types in `shared/types.ts` (`UnifiedTree`, `TreeNotebook`, `OtherNotebook`, `NotebookGrant(s)`,
`GrantRole`, `GrantPrincipalKind`, `Health`, event `grants`).

## Routes

| Route | Who | Returns |
|---|---|---|
| `GET /api/health` | anyone | `{ ok, version, features: ['unified'] }` (new `features`) |
| `GET /tree` | signed in | `UnifiedTree` (below) |
| `GET /tasks?workspace=a,b` | signed in | `Task[]`, same shape and rules as `GET /workspaces/:id/tasks` (open + done in the last 30 days, locked-page redaction) |
| `GET /tasks/completed?workspace=&before=&limit=` | signed in | `Task[]`, done, newest first, `before` = `completedAt` cursor, `limit` 1–200 (default 100) |
| `GET /search?q=&workspace=&limit=` | signed in | `SearchResult`; page hits gain `workspaceId` |
| `GET /notebooks/:id/grants` | Manage | `NotebookGrants` |
| `PUT /notebooks/:id/grants {grants: NotebookGrant[]}` | Manage | `NotebookGrants` after replacing all grants |
| `POST /notebooks/:id/grants {principalKind, principalId, role}` | Manage | add or change one grant |
| `DELETE /notebooks/:id/grants/:kind/:principalId` | Manage | remove one (404 if there is no such grant) |
| `POST /notebooks/:id/take-over` | owner/admin | gives the caller Manage on a notebook nobody can manage any more |
| `PATCH /me {defaultWorkspaceId}` | signed in | one of your workspaces (404 otherwise): where new notebooks/standalone tasks land |
| `POST /workspaces/:id/members {…, teamIds?, notebooks?: [{id, role}]}` | admin (as before) | invite/add with Teams and notebooks |

`?workspace=` is a comma-separated list; empty means every workspace the caller is a member of. Any id the caller is
not a member of is a 404 (as the per-workspace routes). Account-wide lists cover member workspaces only: tasks and
pages reachable only through a page share in someone else's workspace stay in `GET /shared-pages`, as before.

### `GET /tree`

```ts
{
  defaultWorkspaceId: string | null,
  workspaces: [{                       // GET /workspaces order (created_at)
    id, name, role, createdAt, isDefault,
    notebooks: [{ id, workspaceId, name, color, visibility, createdBy, position,
                  myRole: 'view'|'edit'|'manage',   // effective: best grant, capped by the workspace role
                  onlyMe: boolean }],               // nobody else in the workspace can open it (lock-style icon)
    otherNotebooks?: [{ id, name, color, createdBy, createdByName }]  // owners/admins only (decision 3): names, no content
  }],
  sections: Section[],                 // every visible notebook's, as in /workspaces/:id/tree
  pages: PageMeta[],
  trashedPages: { id, title }[],       // workspaces where the caller is member or above
}
```

Same SQL predicates as `GET /workspaces/:id/tree`, so a notebook is in `/tree` iff it is in the per-workspace tree.
`otherNotebooks` never has sections or pages, and the notebooks in it still 404 on every content route.

### Grants

`NotebookGrants = { notebookId, workspaceId, createdBy, visibility, grants: [{ principalKind: 'user'|'team'|'workspace',
principalId, role: 'view'|'edit'|'manage', name }] }`.

Rules (`applyGrants` in `routes/unified.ts`, `replaceGrants` in `grants.ts`):

- **Manage** required for every grants route; no access is a 404 (admins included: they don't learn the notebook
  exists through this route), access without Manage a 403 `not_manager`.
- Principals must belong to the notebook's workspace: a member (`user`), one of its Teams (`team`; covers subteams'
  members), or the workspace itself (`workspace`). Anything else, including unknown users, is the same 400: no account
  probing, no cross-workspace grants. At most 500 grants.
- **Last manager**: the result must keep a personal Manage grant of a non-viewer member, else 400 `last_manager`. A
  workspace or team grant alone doesn't count (consistent with `ensureManagers`).
- **Locked pages**: a notebook holding a locked page can't have its grants changed (400 `has_locked_page`).
- **Visibility flag** (old clients): `syncVisibility` sets `'shared'` iff a workspace grant exists, or the notebook was
  `'shared'` and still has grants besides its creator's, unless this change removed the workspace grant (that is
  old clients' "Make private"). Personal grants are not mirrored into `notebook_shares`; removing a user grant also
  removes their `notebook_shares` row.
- After a change: `accessChanged()` when anything was removed or lowered, `tree` event to the workspace, `grants`
  event `{type:'grants', workspaceId, notebookId}` **only to the members whose effective access changed**,
  `refreshTasksForNotebook`, and an Activity entry (private, tied to the notebook: only its holders see it).
- Page shares are untouched by grant changes (a page share is its own grant, as before).

**Take-over**: allowed only when nobody can manage the notebook (no workspace grant, no non-viewer member with a
personal Manage grant), else 409 `has_manager`. Logged in Activity (`took-over`), visible to the notebook's holders.

**Invite grants**: `teamIds` must be the workspace's Teams; each notebook must be one the inviter **manages** (not
visible to them → 400, visible without Manage → 403) and holds no locked page. Stored as JSON in
`workspace_invites.grants` (`{teamIds, notebooks:[{id, role}]}`); applied when an existing user is added directly, on
`POST /invites/:token/accept`, and on email verification (`acceptPendingInvites`). Resending an invite keeps them. At
apply time, notebooks that were deleted or now hold a locked page are skipped; an existing higher grant is not lowered.

## MCP (AI connector) changes

| Tool | Change |
|---|---|
| `list_workspaces` | each workspace gains `default: boolean` |
| `list_sections` | `workspace_id` optional; without it, every workspace the user is in. Response `workspace_id` is `null` then; each notebook gains `workspace_id`, `workspace_name` |
| `list_tasks` | without `workspace_id` and `page_id`: tasks across all the user's workspaces (was a 400). Response `workspace_id` is `null` then; each task already names its `workspace_id` |
| `create_task` | without `workspace_id`, `page_id` or `parent_task_id`: lands in the user's default workspace (was a 400). Sends no `audience`, so standalone tasks are workspace-wide as before (compat fix); the description says so |
| `search_pages`, `flow_list_graphs`, `flow_search` | already optional `workspace_id` (unchanged) |
| Server instructions | start with `list_sections` / `search_pages`; notebooks are open to the people they are shared with |

No grant-management tools were added to the connector (sharing stays a deliberate in-app action). Flow tools are
unchanged (decision 5: graphs stay workspace-wide). `plugins/notivelo/skills/notivelo/SKILL.md` updated; it says
"Teams".

## Not built in phase 2 (and why)

- **Account-wide change feed `GET /changes?since=`**: depends on the M7 change feed (PR #199), which is unmerged and
  whose migration 025 collides with `025-flow`. When #199 is renumbered and merged, add the account-wide variant there.
- **Notebook create with grants in one call**: clients create with `visibility:'private'` and then `PUT …/grants`.
- **Workspace order** (design §4 "workspace order you set"): not stored yet; `/tree` uses `created_at` like
  `GET /workspaces`.
- **`GET /workspaces/:id/notebooks/all`** (phase 1) stays the Settings > Workspaces > Notebooks admin list (with grants).
- Activity, Trash and quiet hours are still per workspace.

## Client phases: what the clients must do

Detect support with `GET /api/health` → `features?.includes('unified')`. Without it (older server), keep today's
per-workspace behaviour (the Rust core loops `sync_workspace` over all workspaces).

**Both web and native**

1. **Create notebooks with `visibility: 'private'`** (decision 1), then share through `PUT /notebooks/:id/grants`.
   Omitting `visibility` still means shared (old clients), so new clients must always send it.
2. **Standalone tasks**: always send `audience`. Decision 2 is the new UI's default: `'private'` (creator +
   assignee); a Team is `teamId` + `audience: 'team'`; `'workspace'` for everyone. Omitting it means `'workspace'`
   (old clients) — a `teamId` without `audience` is only a label. On a page, tasks
   follow the page. Treat a missing `Task.audience` as `'workspace'`.
3. **Notebook list**: use `GET /tree`; one header per `workspaces[i]` (collapsible), `notebooks` under it, an "only
   you" icon from `onlyMe`, and "New notebook" per group (POST to that workspace). For owners/admins,
   `otherNotebooks` may be shown greyed ("Owned by X — ask them to share"), never openable.
4. **Rights in the UI** from `myRole` (tree) / `canShare` (page): hide Share, Delete notebook and page sharing unless
   Manage (members get 403 there since phase 1); hide editing for `view`.
5. **Share dialog** (Manage only): `GET /notebooks/:id/grants`; people from `GET /workspaces/:id/members`, Teams from
   `GET /workspaces/:id/teams`, plus an "Everyone in <workspace>" row (`principalKind:'workspace'`, `principalId` = the
   workspace id). Save with `PUT` (whole list) or `POST`/`DELETE` per row. Show `last_manager` / `has_locked_page`
   errors as messages. Keep the word **Teams** (decision 4).
6. **Tasks**: one list from `GET /tasks` (+ `/tasks/completed`), workspace chips → `?workspace=`; show a small
   workspace label per task when several are selected. Standalone task creation goes to the single selected
   workspace, else `defaultWorkspaceId`.
7. **Search**: `GET /search` with the same chips; page hits carry `workspaceId`.
8. **Default workspace** in Settings: `PATCH /me {defaultWorkspaceId}`; read it from `/tree` or `isDefault` on
   `GET /workspaces`.
9. **Invites**: Settings > Workspaces > People can send `teamIds` and `notebooks: [{id, role}]` (only notebooks the
   inviter manages).
10. **Admins**: Settings > Workspaces > Notebooks uses `GET /workspaces/:id/notebooks/all`; "Take over" button calls
    `POST /notebooks/:id/take-over` for notebooks no one manages (409 otherwise).
11. **Events**: on `grants` (and `tree`, `workspaces`) refetch `/tree`. Stop dropping events whose `workspaceId` isn't
    the current one (web: `src/store/events.ts`); unknown event types must keep being ignored.

**Web client (phase 3)**: replace `st().wsId`-scoped loads (`src/store/workspace.ts`, `tasks.ts`, `events.ts`) with
`/tree` and `/tasks`; remove the bottom-left `WorkspaceSwitcher` (Rail/Sidebar) and move its actions to Settings >
Workspaces. Flow keeps its own workspace picker (decision 5).

**Rust core + native (phases 4–5)**: add `tree_all()` / `tasks_all(filter)` / `search_all()` and grants calls in the
core (UniFFI); `sync_all()` can use `/tree` + `/tasks` per pull until an account-wide change feed exists (see "Not
built"). Store schema: keep rows per workspace, add an account-level cursor later. Apple `PhoneShell.swift`, Windows
`RailView`/`ShellView*`/`SettingsView.Workspace`/`TasksView.Filters`, Android `AppViewModel`/`PhoneDrawer`: drop the
current-workspace switcher, group the notebook list by workspace, add workspace chips to Tasks, Share dialog,
Settings > Workspaces. TestFlight 1.99.x first.

**Old clients** (web today, TestFlight 1.99.x, older Rust core) keep working unchanged: they never call the new routes,
and the only additions to existing responses are optional fields (`isDefault` on `GET /workspaces` items, `workspaceId`
on search page hits, `features` on `/api/health`, the `grants` event type, which they ignore).

## Compat fix (2026-12-07, before phase 3)

Phase 1 defaulted a standalone task created **without** `audience` to `'private'` (or `'team'` when `teamId` was set).
Old clients never send `audience`, so tasks made in today's web app, native 1.99.x and the MCP `create_task` tool would
have silently become invisible to the rest of the workspace. Now:

| Create call | Audience |
|---|---|
| no `audience` (old clients, MCP) | `'workspace'`, as before 029; a `teamId` stays a label (as it was) |
| `audience: 'private'` / `'team'` / `'workspace'` | as asked (new UI; `'team'` needs `teamId`) |
| subtask of a standalone task | its parent's audience (unchanged) |
| on a page | follows the page (unchanged) |

Notebooks were already compatible: omitted `visibility` means shared (workspace grant). The MCP connector sends neither
field. Tests: `tests/unified-permissions.test.ts` (standalone tasks), `tests/mcp.test.ts` (`create_task` default).
