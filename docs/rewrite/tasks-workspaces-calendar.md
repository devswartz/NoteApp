# Tasks across workspaces, user-level saved views, Calendar inside Tasks

Design, 2026-12-12. Ships **before 2.0**: on `main` (server, MCP, web) first, then on the native apps (`rewrite/native`).
Decisions A (workspace-aware Tasks, saved views above workspaces) and B (Calendar merges into Tasks) are Devon's.

> **Recommendation: a new user-owned table, `saved_task_views`, created by migration 037 (or the next free number)
> with a Postgres twin. The migration copies every existing view.** A personal view belongs to its owner, not to a
> workspace, and it has a workspace scope: all of the owner's workspaces, or the ones picked, kept in a join table
> whose foreign keys tidy up after a workspace is deleted. List or calendar is a column. A shared view is the same row
> with `shared_workspace_id` set. `/workspaces/:id/task-views` keeps working as a compatibility layer over the new
> table. `task_views` is no longer written after 037, and migration 038 drops it before 2.0 reaches production (§3).

## 1. Current state

**Server (`main`).**
- `task_views` (migration `014-tags-teams-views.sql`; PG twin in `pg/034-baseline.sql`): `id, workspace_id, owner_id,
  shared, name, query TEXT, position, created_at`, FK cascade on workspace and user, index `(workspace_id, owner_id)`.
- Routes in `server/routes/teams.ts:270-395`, repo in `server/data/teams/repo.ts:118-141`:
  `GET|POST /workspaces/:id/task-views` lists the caller's own views plus shared ones. `PATCH|DELETE /task-views/:id`
  works on the caller's own views; on shared views it needs owner or admin. Each user can have 200 views per workspace
  (`MAX_VIEWS`). A client may choose the id, so uploads are idempotent.
- `viewQuery()` (`teams.ts:280`) **whitelists** the query: `filters` (any object, stored as given), `sort`, `group`,
  `base`, `layout`, `showCompleted` and `order`. It drops any other top-level key, and the whole query is limited to 8 KB.
- Realtime: `{type:'task-views', workspaceId}` goes to everyone for a shared view, otherwise only to its owner (`teams.ts:301`).
- **Tasks across workspaces already exist** (unified workspaces phase 2, `server/routes/unified.ts`). These calls are
  `GET /tasks?workspace=a,b` (default: all of the caller's workspaces), `GET /tasks/completed?workspace=&before=&limit=`,
  `GET /tree` and `GET /search`. The repo functions are `listTasksIn` and `listCompletedIn` (`server/data/tasks/core.ts:144`).
  `/api/health` advertises `features: ['unified','tasks2','access-requests','workspace-order']`.
  `GET /workspaces/:id/tasks` is unchanged and still used for chips on pages and by older clients.
- Export (`server/export.ts:94`) exports the views of a workspace (yours plus shared ones). Import (`:373`) remaps ids in
  `filters`, but it **drops `base/layout/showCompleted/order`** and does not remap `filters.workspaces` (an existing bug).
- MCP (`server/mcp/index.ts:180`): `list_tasks` already works across workspaces (`workspace_id` optional), and
  `create_task` uses the default workspace. There are no tools for saved views.
- `scripts/pg-cutover/cutover.ts:391` `verify --api` compares `task-views` for each workspace.

**Web (`main`), unified workspaces chunk D (`docs/design/unified-workspaces-web-plan.md` §D).**
- The Tasks list already spans workspaces. `src/store/unified.ts` `taskWorkspaceFilter` (device-local, `[]` = all) feeds
  `GET /tasks?workspace=`. `src/pages/tasks/WorkspaceChips.tsx` shows chips (All + one per workspace) when the user is
  in more than one workspace, and rows name their workspace (`useRowsNameWorkspace`).
- Saved views can remember the chips: `query.filters.workspaces` (`savedViewsCore.ts:20-33`, `viewSetup.ts:70`
  `queryOf`). Opening a view applies them (`taskViewState.ts:55-90`). **But views are still listed per route
  workspace**: `useSavedViews(wsId)` loads `/workspaces/:wsId/task-views` (`savedViews.ts`), and `TasksPanel` and the
  ribbon list only that workspace's views.
- Gaps when several workspaces are shown: filter pickers use the current workspace's lists (`FilterChips.tsx:51-54`
  and `SectionRibbons.tsx:342` read `s.members/s.teams/s.tags`). `ListViews.tsx` group-by-team uses `s.teams`. The
  `canEdit` checks in `BulkBar.tsx:51`, `commands.tsx` (`canEditWorkspace()`) and `CalendarView.tsx:70` use the role
  in the *current* workspace. `wsPeople.ts` already fetches another workspace's members, teams and tags for rows and pickers.
- Quick-add: `newTask.ts` → `newTaskWorkspace()`. That is the single chip if exactly one is on, else the last used
  workspace, else the default. Bulk "Move to workspace" exists (`BulkBar.tsx:144`, `taskActions.ts:101`).
- Calendar is its own rail view and route. `Rail.tsx:24`, `MobileChrome.tsx:186` (phone tab), `navRules.ts:11,16`
  (`/tasks/calendar`) and `App.tsx:184` (reopen last rail view) all treat it that way. `TasksView.tsx:76` renders
  `CalendarView` instead of the list. `lib/taskViews.ts` `VIEWS` has `calendar` (`G C`). `CalendarPanel.tsx` is the side
  panel and `SectionRibbons.tsx:337` `CalendarRibbon` has Today/Prev/Next/Week/Month. Calendar has **its own filters** in the URL
  (`?who=mine|all|none|<id>`, `?tags=`, `?team=`, `?d=`, `mode`; `CalendarView.tsx:36-43`), separate from the list's `Filters`.
- i18n: `src/i18n/en.json` covers only part of the UI. Most Tasks strings are inline.

**Native (`rewrite/native`).**
- **Rust core.** Views are fetched per workspace and the query is raw JSON. `nv-api/src/saved_views.rs` calls
  `GET/POST /workspaces/:id/task-views` and `PATCH/DELETE /task-views/:id` (the PATCH sends only the fields given).
  `nv-api/src/types.rs:1136` `TaskView.query: serde_json::Value`. `nv-core/src/saved_views.rs` `TaskViewInfo.query_json`
  passes it through untouched (test `nv-core/tests/server.rs:2683`). Views are online only with no realtime: no
  `task-views` event handling in nv-sync, feed or the apps. Tasks across workspaces already exist:
  `nv-api/src/unified.rs` (`tasks_in`, `completed_tasks_in`, `unified_tree`) and `nv-core/src/unified.rs`
  (`account_tasks`, `cached_account_tasks`, `sync_all`). `account_tasks` falls back to a per-workspace loop without
  the "unified" feature.
- **Apps rebuild the query and drop fields they don't know.** This is why the compatibility PATCH in §2.3 only replaces the fields old clients own:
  - Apple `Shell/SavedViews.swift:144-160` hard-codes `layout:"list"` but keeps `filters.workspaces`.
  - Windows `Data/SavedViews.cs` `ToQueryJson` writes only filters, group, showCompleted and sort, so today it
    already drops `base`, `workspaces` and `order` on save.
  - Android `ui/tasks/SavedViews.kt` drops unknown fields and doesn't write `workspaces`.

  All three load views for the "current" workspace (`session.workspaceId`, `_wsId`, `AppViewModel.kt:907`).
- **The workspace chips already exist** on Tasks in all three apps, and on Calendar in Apple and Android:
  - Apple: `TaskViews.swift:359`, `Shared/Unified/WorkspaceChips.swift`
  - Windows: `Views/WorkspaceChips.cs`, `CoreNotesSource.Unified.cs:47`
  - Android: `ui/tasks/WorkspaceChips.kt`

  PARITY rows 56 and 321 cover them; the Windows filter bar is a blocker.
- **Calendar is still its own route:**
  - Apple: `Shell/CalendarScreen.swift`, rail `Rail.swift:21`, phone tab `PhoneShell.swift:128`, `Sidebar.swift:14`
    `CalendarPanel`, `Ribbon.swift:446,483`, Mac ⌘6 `MacCommands.swift:211`, palette `PaletteCommands.swift:37,99`,
    `NavMemory.swift:117,223`, `PageLinks.swift:128`
  - Windows: `Views/CalendarMonthView.cs`, `RailView.cs:11,49` (`AppRoute.Calendar`), `ShellView.xaml.cs:72,122,288,425,571`
  - Android: `ui/calendar/*`, `data/CalendarModel.kt`, phone tab `PhoneShell.kt:85,216`, tablet rail
    `TabletShell.kt:110,165,304`, `AppState.kt:155,410`
- **Docs:** PARITY rows 50, 175-181 and 187, and LOOK §3.2 (phone tabs), §4.1 (Calendar ribbon), §4.2 (rail), §4.3
  (Calendar panel) and §4.10 (calendar grid) all describe the separate Calendar and must be updated with this change.

## 2. Data model and API

### 2.1 Tables (migration 037, SQLite and Postgres twin)
```sql
-- A saved task view, owned by a user. Personal unless shared_workspace_id is set (then every member of that workspace
-- sees it, and its scope is that workspace alone; only owners/admins share).
CREATE TABLE saved_task_views (
  id TEXT PRIMARY KEY,                       -- old task_views ids are kept (links ?view=<id> and client caches stay valid)
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shared_workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  workspace_scope TEXT NOT NULL DEFAULT 'all' CHECK (workspace_scope IN ('all', 'picked')),
  presentation TEXT NOT NULL DEFAULT 'list' CHECK (presentation IN ('list', 'calendar')),
  calendar_mode TEXT CHECK (calendar_mode IN ('week', 'month')),
  name TEXT NOT NULL,
  query TEXT NOT NULL,                       -- {filters, sort, group, base?, showCompleted?, order?} as today, no workspaces
  position REAL NOT NULL,                    -- the owner's order (shared views: the order set by owners/admins)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX saved_task_views_owner ON saved_task_views(owner_id, position);
CREATE INDEX saved_task_views_shared ON saved_task_views(shared_workspace_id) WHERE shared_workspace_id IS NOT NULL;

-- The picked workspaces of a personal view (workspace_scope = 'picked'). Rows go with the view and the workspace.
CREATE TABLE saved_task_view_workspaces (
  view_id TEXT NOT NULL REFERENCES saved_task_views(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY (view_id, workspace_id)
);
CREATE INDEX saved_task_view_workspaces_ws ON saved_task_view_workspaces(workspace_id);
```
The PG twin uses `text COLLATE "C"`, `double precision`, and FKs `DEFERRABLE INITIALLY IMMEDIATE`, as
`pg/036-catch-up.sql` does. Column names and order match SQLite exactly, because `cutover` compares them.

Why this shape:
- **A join table, not a JSON column, for the scope.** Deleting a workspace removes it from every view through the
  cascade, so there is nothing to re-home and no stale ids. "Which views include workspace X" (the compatibility list)
  is an indexed join.
- **Membership is not stored.** Reads intersect the scope with the caller's current memberships. If someone leaves a
  workspace and comes back, their view is still there.
- **The view is never deleted when its workspaces go.** A `picked` view whose picks have all gone is kept and opens
  with "This view's workspaces are gone. Pick workspaces." No data is lost.
- **`presentation` and `calendar_mode` are columns.** The server owns them, so old clients that rewrite `query` can't
  reset them.
- **Shared views are the same row, with `shared_workspace_id`.** They behave as today (§2.4). Their scope is
  implicitly `[shared_workspace_id]`, and the server ignores or clears their join rows.

`query` keeps today's client-validated JSON (`viewQuery()` rules, 8 KB, `order` ≤ 1500 ids), with one change: the server
moves `filters.workspaces` out of it into the scope on write, and puts it back in compatibility responses.

### 2.2 New API (feature `saved-views` in `/api/health`)
```ts
interface SavedTaskView {
  id: string; ownerId: string;
  sharedWorkspaceId: string | null;          // null = personal
  workspaces: 'all' | string[];              // personal: 'all' or picked ids (only ones the caller is in); shared: [sharedWorkspaceId]
  presentation: 'list' | 'calendar'; calendarMode: 'week' | 'month' | null;
  name: string; query: TaskViewQuery;        // no filters.workspaces
  position: number; createdAt: string; updatedAt: string;
  canEdit: boolean;                          // own view, or shared and caller is owner/admin there
}
```
| Call | Behaviour |
|---|---|
| `GET /saved-views` | Account scope. Returns the caller's personal views and the shared views of every workspace they belong to. A shared view whose owner left still shows. |
| `POST /saved-views` `{id?, name, query, workspaces, presentation, calendarMode?}` | Creates a personal view. The id may be chosen by the client (idempotent, as today). Limit: 500 per owner. |
| `PATCH /saved-views/:id` `{name?, query?, workspaces?, presentation?, calendarMode?, position?, sharedWorkspaceId?}` | Owner, or an owner/admin of the workspace for shared views. Setting `sharedWorkspaceId` shares the view: it needs admin there and narrows the scope to that workspace. Setting it to `null` unshares (owner only). |
| `DELETE /saved-views/:id` | Same rights as PATCH. |

"Save as new" on a shared view is a plain `POST /saved-views` (a personal copy).

Realtime: a new event `{type:'saved-views'}` goes to the owner for a personal view, and to the members of the workspace
for a shared view. Clients on the new API reload `GET /saved-views` (debounced).

### 2.3 Compatibility layer (old clients: shipped web/Tauri/Capacitor, TestFlight 1.99.x, Windows prototypes)
`/workspaces/:id/task-views` and `/task-views/:id` keep their shapes. They now read from and write to the new tables:
- **GET `/workspaces/:id/task-views`** returns two kinds of view:
  - The caller's personal views whose scope includes `:id` (scope `all`, or `:id` among the picks).
  - The shared views of `:id`.

  Each one is mapped to the old `TaskView` shape: `workspaceId = :id`, `shared = sharedWorkspaceId != null`,
  `query = {...query, layout: 'list', filters: {...filters, workspaces: <scope as ids, or [] for all>}}`. Old web
  reads `filters.workspaces`, so it still applies the scope. A view with scope `all` appears in each workspace's list,
  which is right for a view above workspaces.
- **POST `/workspaces/:id/task-views`** creates a personal view. Its scope comes from `query.filters.workspaces`
  (`[]` → all, a list → picked) when present, otherwise `[:id]`. With `shared:true` it creates a shared view of `:id`
  (admin). Idempotent ids work as today, but a 409 now only happens when the id belongs to another owner.
- **PATCH `/task-views/:id`** updates `name`, `position`, `shared` and `query`. Setting `shared: true` shares the view
  to the view's single picked workspace if it has exactly one; otherwise the server returns 409 and the client must
  pick a workspace in a new app. On `query`, the server **only replaces what the old client owns**: `filters` except
  `workspaces`, `sort`, `group`, `showCompleted` and `order`. It keeps `base` when the client omits it. It updates the
  scope only if `filters.workspaces` is present. It never touches `presentation`. All three native apps rebuild the
  query and drop fields they don't know (§1: Apple forces `layout:'list'`; Windows drops `base`, `workspaces` and
  `order`), so without this rule they would reset new views.
- **DELETE `/task-views/:id`** deletes the view everywhere (it's one view), with today's rights.
- **Realtime**: every change also publishes the old `{type:'task-views', workspaceId}` for each workspace whose
  compatibility list changed: the owner only for personal views, the members for shared ones. Old web reloads that
  workspace.
- **Export/import** (`server/export.ts`):
  - Export writes the old `taskViews` list (compatibility shape) plus a new `savedViews` list with the fields from §2.2.
  - Import prefers `savedViews` and falls back to `taskViews`. Personal views get scope `[target workspace]`.
    `presentation`, `calendarMode`, `base`, `showCompleted` and `order` are kept, which fixes today's import that drops them.

### 2.4 Shared views stay anchored to a workspace
A shared view is made by an owner or admin *for one workspace's members*. It stays that way:
- Its scope is `[sharedWorkspaceId]`.
- It is listed for every member of that workspace, under "Shared in <Workspace>", **only while the Tasks workspace
  filter includes that workspace** (All counts).
- Opening it sets the workspace filter to that workspace.

*Why:*
- A cross-workspace shared view would show members workspaces they aren't in, or leak their names and ids.
- Its tag, team and member ids belong to that workspace.
- Old clients already understand "shared = this workspace".

Sharing a personal multi-workspace view narrows it after a confirmation: "Sharing limits this view to <Workspace>".
Members can "Save as new" to get a personal copy that they can widen.

### 2.5 Query fields (unchanged in meaning)
`filters` (assignee, assignedBy, priority, due, source, notebookId, sectionId, pageId, teamId, includeSubteams, tagsAny,
tagsNone, status, q), `sort`, `group`, `base` (today/upcoming/my/team/all), `showCompleted`, `order`. Tag and team ids
**match by name** across the scope (§4). User ids are global already. `layout` is no longer stored; compatibility
responses send `'list'`.

### 2.6 Tasks for a view
No new task endpoint: `GET /tasks?workspace=<scope>` and `GET /tasks/completed?workspace=` already do it. Members,
teams and tags come per workspace (`/workspaces/:id/members|teams|tags`, cached). An optional
`GET /task-facets?workspace=a,b` → `{members, teams, tags}` would save round trips on phones.

## 3. Migration

**037 `saved-task-views.sql`** (SQLite) and **`pg/037-saved-task-views.sql`** (twin, same number and name):
1. Create the two tables and indexes (§2.1). Use `IF NOT EXISTS`, as 036 does.
2. **Backfill every row of `task_views`**, keeping its `id`, `owner_id`, `name`, `created_at` (also as `updated_at`)
   and `position`:
   - `shared = 1` → `shared_workspace_id = workspace_id`, `workspace_scope = 'picked'`, no join rows.
   - `shared = 0` with `query.filters.workspaces` an array:
     - `[]` → scope `all`.
     - Otherwise → `picked`, with join rows for the ids that still exist as workspaces the owner belongs to (SQLite
       `json_each`, PG `jsonb_array_elements_text`). If none of the picks survive, the join gets the old
       `workspace_id`, so the view never ends up empty.
   - `shared = 0` with no `filters.workspaces` (a legacy view) → `picked` = `[workspace_id]`. Native and old clients
     showed it inside that workspace, so its meaning is preserved.
   - `presentation = 'calendar'` if `query.layout = 'calendar'`, else `'list'`.
   - `query` is copied with `filters.workspaces` and `layout` removed (SQLite `json_remove`, PG `jsonb - / #-`).
   - Personal `position` is renumbered per owner, because positions from different workspaces collide:
     `ROW_NUMBER() OVER (PARTITION BY owner_id ORDER BY ws.created_at, tv.position, tv.id)`. Both engines support it.
   - `INSERT ... ON CONFLICT(id) DO NOTHING` makes the backfill idempotent. A test runs it twice, like
     `tests/unified-migration.test.ts`.
3. `task_views` is **left in place, read-only** (no code writes it after 037). If the app has to be rolled back to the
   previous image, it still finds its old views. Views created after 037 would be missing there, which is acceptable
   for a rollback.

**038 `drop-task-views.sql`** (+ twin) drops `task_views`. It ships in a later release, once 037 is verified in
production, and before 2.0 goes to production (Devon wants all schema changes done before 2.0).

**Tests**: migration test (counts before and after; every old id present; the old GET returns the same set and
filters for each user and workspace; shared stays shared). There is also a SQLite-vs-PG schema parity check (the
cutover `tableInfos` check fails on any column mismatch), and API tests for both route families on both drivers
(`DB_DRIVER=postgres` CI job).

**pg-cutover** (`scripts/pg-cutover`):
- `copy`, `verify` and `reverse` discover tables and columns from the live schemas (`lib.ts` `tableInfos`), and FK
  order comes from `PRAGMA foreign_key_list`. The new tables are therefore copied, checksummed and reversed with **no
  table list to edit**, provided the twin's columns match.
- Changes needed:
  - `seed-test-db.ts` seeds a personal view with scope `all`, a picked two-workspace view, a calendar view and a
    shared view, so the CI rehearsal (`ci.yml:126`, copy → verify → API → reverse) covers them.
  - `cutover.ts` `verify --api` adds the account URL `/saved-views` when 037 is applied (as it does for 036 catch-up,
    `cutover.ts:385,538`). The workspace URL `task-views` stays on the list.
  - Update the runbook's expected `schema 37` line.
- Rollback: reverse copies the new tables. App rollback to before 037 works because `task_views` is still there
  until 038.

## 4. Cross-workspace semantics (every Tasks control)
"Selected" = the workspaces in the filter (All = every membership). One rule for all platforms:

| Control | Rule |
|---|---|
| Workspace chip/menu | All, or pick several (toggle). Picking every workspace equals All. Shown only with ≥2 workspaces. Rows show a workspace label when more than one is selected. |
| Base views (Today, Upcoming, My, Team, All) | Same predicates (`lib/taskViews.ts` `inBase`) over the selected workspaces. "Mine" uses the global user id. |
| Assignee / Assigned by | Union of members of the selected workspaces, deduped by user id (ids are global). |
| Tags (any/none) | Pickers list **tag names**: the union, merged case-insensitively by trimmed name, using one colour (that of the first workspace in the user's order). A pick stores the ids of every tag with that name in the selected workspaces. Matching expands a stored id to its name, then to every id with that name in the selected workspaces, so a workspace added later matches too. Old clients see only the ids of their own workspace, which still works there. |
| Team (+ subteams) | Same as tags: merged by name. A parent team with the same name in two workspaces matches its own subteams in each. |
| Notebook / Section / Page | Ids are unique; the picker groups by workspace. |
| Priority, Due, Status, Source, Search | No workspace dimension. |
| Group by | Due/priority/none: unchanged. Assignee: by user id. Team and tags: by merged name (the "add task in this group" target team is resolved in the target workspace by name, or no team if it has none). Place (workspace & page): workspace headings already exist. |
| Sort, incl. Manual | Unchanged. The manual `order` holds task ids, which are global. |
| Counts and badges (side panel, phone top bar, page task count) | Computed over the selected workspaces with the same predicate as the list (`baseCount`). The app-icon or rail badge counts **all** workspaces, regardless of the filter. |
| Quick-add / add in group / double-click a calendar day | Target = the single selected workspace if there is one. Otherwise there is a **workspace picker in the quick-add row** (defaults to `newTaskWorkspace()`: last used, else default, and is remembered). Viewer-role workspaces are not offered. Group values (team or tag by name, assignee if a member there) carry over when they exist in the target. |
| Bulk complete, due, priority, delete | For each task. Tasks the caller can't edit (viewer role, view-only grant) are skipped and counted: "3 not changed: view only". |
| Bulk assign | The list is the intersection of the members of the selected tasks' workspaces. A person who is not in every one of those workspaces is shown disabled with "Not in <Workspace>". |
| Bulk tag / team | Pick a name. Each task gets the tag of that name in its own workspace. If one is missing: tags are **created** in that workspace (members may create tags), teams are skipped and counted (only admins create teams). |
| Bulk move to workspace | Exists already. Clears team and tags not present in the target (tags remapped by name), and keeps the assignee only if they are a member there. Tasks on pages move with their page only via Move (page). |
| Permissions | Per task: role in the **task's** workspace plus grants (`taskVisible`, notebook grants). Never the route's workspace. Viewer-only workspaces: rows read-only, not offered as quick-add targets. |
| Completed toggle | `GET /tasks/completed?workspace=`. |
| Calendar | Same set and filters as the list. Dated tasks go on the grid; the undated open tasks of the set go in the side tray. Drag-to-reschedule follows the edit rule per task. Its old `?who/tags/team` map onto `Filters` (`who=mine` maps to base `my`). |

## 5. UI per platform
Common: **the Calendar tab, rail entry and nav entries are removed**. The Tasks header gets a **List | Calendar
segmented toggle** (icons `ListChecks` and `CalendarDays`), and a **workspace chip/menu** in the filter bar. The toggle
is part of the view state: changing it on a saved view marks the view edited (Save / Save as), like any filter. In
calendar mode the ribbon adds Today, Prev, Next and Week|Month after the toggle.

- **Web desktop** (`main`). `TasksView.tsx`: the toggle sits in the view header next to the title. `ListViews`
  or `CalendarView` is chosen by `presentation` (URL `?show=calendar`, plus `mode` and `d`). `/w/:ws/tasks/calendar`
  redirects to `/w/:ws/tasks/my?show=calendar` (bookmarks, links in reminder emails, Tauri last-view). Remove the
  calendar entries in `Rail.tsx:24`, `navRules.ts` (`calendar` view → `tasks`; the reopen key maps `calendar` to `tasks`),
  `VIEWS` (`G C` toggles the presentation), and `CalendarPanel.tsx` (its mini-month moves into the Tasks panel in calendar
  mode). `SectionRibbons.tsx`: `CalendarRibbon` becomes the calendar group of the Tasks ribbon, which adds the toggle
  and the workspace menu. The pickers in `FilterChips.tsx` and `ListViews.tsx` get their members, teams and tags from
  `wsPeople` for the selected workspaces (merged by name). `TasksPanel.tsx` and `savedViews.ts`: views from `GET /saved-views` (store keyed by account, not `byWs`), a "My views"
  list (always shown) and "Shared in <Workspace>" groups (filtered by the chips). `canEdit` checks are per task.
- **Web mobile** (`MobileChrome.tsx:186`): the bottom tabs become Notes · Tasks · Search (no Calendar). The Tasks top bar
  title menu lists bases and views. The toggle is an icon button in the top bar, and the workspace chips scroll in the
  filter row (as today). Week mode only on phones.
- **Apple (Mac, iPad, iPhone).**
  - Remove Calendar from `Rail.swift`, `PhoneShell.swift` (iPhone tabs become Notes · Tasks · Search), the Sidebar
    `CalendarPanel`, the Mac ⌘6 menu item (renumber the rest; ⌘⇧C toggles the presentation; since #604 ⌘6 toggles it, as on web and Windows) and the palette `G C` (now
    toggles), and map `NavMemory` and `PageLinks` `tasks/calendar` → Tasks + calendar.
  - `TasksScreen` hosts `CalendarScreen` as a body when `tv.presentation == .calendar`, and `TaskViewState` gets
    `presentation` and `calendarMode`.
  - The toggle is a segmented control in the Tasks header on Mac and iPad and a toolbar icon on iPhone.
  - The workspace chips stay where they are (`TaskViews.swift:359`). On iPhone they become a "Workspaces" menu button
    in the filter row when there are more than 3 workspaces.
  - Delete the calendar route's own `calWho`/`calStatus` state (`Shell.swift:18-25,148-156`).
  - Calendar-mode ribbon groups go into the Tasks ribbon (`Ribbon.swift`).
  - `SavedViews.swift` moves to the new API: `workspaces`, `presentation` and `calendarMode` become fields of the model, not parts of the query JSON.
- **Windows.**
  - Remove `AppRoute.Calendar` and its rail button (`RailView.cs`), and remap `ShellKey.Calendar` to the toggle.
  - `TasksView` hosts `CalendarMonthView` as a body.
  - The toggle sits in the Tasks header next to the title, and its calendar ribbon group moves into the Tasks ribbon.
  - `SavedViews.cs` moves to the new API (scope and presentation are fields), and `ToQueryJson` writes `base` and
    `order` too. Chips: `WorkspaceChips.cs` (finish PARITY 321).
- **Android (phone and tablet)**, last:
  - Remove the Calendar phone tab (`PhoneShell.kt`) and tablet rail entry (`TabletShell.kt`), and drop `goCalendar`
    as a destination (`AppState.kt`).
  - `TasksScreen` shows `CalendarScreen` content by presentation, using an icon toggle in the top bar.
  - `SavedViews.kt` and `Backend.kt` move to the new API (scope and presentation are fields).
- **Docs:** update LOOK §3.2, §4.1-4.3 and §4.10, and the Calendar screenshots, together with the UI change. Mark
  PARITY rows 50 and 176 as "Calendar inside Tasks" per platform.
- **Realtime on native:** nv-core handles `saved-views` from the event feed and calls a new views-changed callback.
  Today there is none, so views only refresh when the screen opens.

i18n keys (add to `apps/i18n/en.json`, then run `node scripts/i18n-native.mjs`; web `src/i18n/en.json` gets the same
keys where the string is translated):
`tasks.presentation.list` "List", `tasks.presentation.calendar` "Calendar", `tasks.presentation.toggle` "Show as",
`tasks.workspaces.all` "All workspaces", `tasks.workspaces.label` "Show tasks from", `tasks.workspaces.some` "{count} workspaces",
`tasks.views.mine` "My views", `tasks.views.sharedIn` "Shared in {workspace}", `tasks.views.shareNarrows`
"Sharing limits this view to {workspace}.", `tasks.quickAdd.workspace` "Add to", `tasks.bulk.skippedViewOnly`
"{count} not changed: view only", `tasks.bulk.notMember` "Not in {workspace}", `tasks.bulk.teamMissing` "{count} skipped: no
team named {name} in their workspace", `tasks.calendar.undated` "No date". Existing calendar strings (`Today`,
`Week`, `Month`, "Drag tasks between days…") move under `tasks.calendar.*`.

## 6. MCP connector (`server/mcp`)
Nothing is required: `list_tasks` and `create_task` already work across workspaces. Small, additive (directory
listing unaffected): a `list_task_views` tool (read: id, name, shared workspace, workspaces, presentation) and
`list_tasks({view_id})`, which applies a view's base, workspaces and simple filters (assignee, tags by name, status,
due) on the server with the shared predicates moved from `src/lib/taskViews.ts` into `shared/`. Update
`plugins/notivelo/skills` text. No write tools for views.

## 7. Rollout and workstreams
Order: **server (+MCP) → web → Rust core → Apple / Windows → Android**. Each step stays compatible with the previous
clients, so nothing needs a flag day.

| # | Stream | Branch base | Files | Runs alongside |
|---|---|---|---|---|
| 1 | Server + MCP | `main` | `server/migrations/037-saved-task-views.sql` + `pg/037-…` (and 038 later), new `server/routes/savedViews.ts` + `server/data/savedViews/repo.ts`, compatibility layer in `server/routes/teams.ts` (task-views routes) and `server/data/teams/repo.ts`, `server/routes/health.ts`, `server/events.ts` + `shared/types.ts` (event, types), `server/export.ts`, `server/mcp/*`, `scripts/pg-cutover/{seed-test-db,cutover}.ts`, `docs/design/postgres-cutover-runbook.md` (expected schema line), tests (migration twice, compat GET equivalence, both drivers) | first; others code against §2 contract |
| 2 | Web | `main` | `src/pages/TasksView.tsx`, `src/pages/tasks/*`, `src/lib/taskViews.ts`, `src/components/shell/{TasksPanel,CalendarPanel,SectionRibbons,MobileChrome,Rail,navRules,navState}.tsx/ts`, `src/App.tsx`, `src/store/unified.ts`, `src/i18n/en.json`, e2e `05,31,37,60,64` | with 1 (merge after 1) |
| 3 | Rust core | `rewrite/native` | `crates/nv-api/src/{saved_views,types}.rs` (new `SavedTaskView` type; `saved_views()`, `create_saved_view`, `update_saved_view`, `delete_saved_view` on `/saved-views`; feature `saved-views`, fallback to the per-workspace calls merged by id), `crates/nv-core/src/saved_views.rs` (new uniffi calls and a new record type `SavedViewInfo`, no new fields on records Kotlin constructs), `nv-core` feed (`saved-views` → callback), `crates/nv-core/tests/server.rs`, `apps/i18n/en.json` + generated files | with 1–2 (against the §2 contract and a local server) |
| 4 | Apple | `rewrite/native` | `apps/apple/Sources/Shared/Shell/{TasksScreen,TaskViews,TaskViewState,TaskViewUI,SavedViews,CalendarScreen,Rail,Sidebar,Ribbon,Shell,NavMemory,PageLinks,PaletteCommands}.swift`, `iOS/Phone/PhoneShell.swift`, `macOS/MacCommands.swift`, `Shared/Unified/WorkspaceChips.swift` | after 3 merges |
| 5 | Windows | `rewrite/native` | `apps/windows/Notivelo.Windows/Views/{TasksView*.cs,CalendarMonthView.cs,RailView.cs,SavedViewsUi.cs,WorkspaceChips.cs}`, `ShellView.xaml.cs`, `Data/{SavedViews.cs,CoreNotesSource.Left4.cs,CoreNotesSource.Unified.cs}` | with 4 |
| 6 | Android | `rewrite/native` | `apps/android-native/.../ui/{tasks,calendar,phone,tablet}/*`, `data/{AppState,AppViewModel,Backend,CalendarModel}.kt` | last (NOTES rule: only when other platforms have no buildable rows) |
| 7 | Docs | `rewrite/native` | `docs/rewrite/{LOOK,PARITY}.md` | with 4/5 |
| – | i18n | `rewrite/native` | `apps/i18n/en.json` (one owner: stream 3 adds all keys once) | with 3 |

Server release: a tag on `main` carrying migration 037. Take a fresh pg_dump before deploying, as for 036. Run the
cutover rehearsal in CI and the migration test on a copy of production data (the homelab executor) first. Web ships
in the same tag or the next one. Migration 038 (drop `task_views`) goes in a later tag, once production has run 037
cleanly and no client uses the old table, and before 2.0 goes to production.

## 8. Open questions and risks
1. **Shared-view visibility**: listed only when their workspace is in the filter (recommended), or always under
   "Shared in X"?
2. **Tag merge colour/case**: merge case-insensitively, one colour from the first workspace. Is that acceptable?
3. **Bulk tag into a workspace without that tag**: create it (recommended) or skip?
4. **Old clients**:
   - Shipped web, Tauri and Capacitor builds run today's web code and use the compatibility layer (§2.3).
     - A personal view with scope `all` shows under every workspace, and one with picks shows under each picked
       workspace, with `filters.workspaces` set so old web applies the scope.
     - A calendar view opens as a list.
     - Deleting a view from any workspace deletes it everywhere.
   - TestFlight 1.99.x and Windows prototypes apply a view's filters to their current workspace only, which is
     acceptable for a prototype track. Their whole-query PATCHes can't reset scope or presentation (§2.3).
   - New clients use `/saved-views` only when `/api/health` lists `saved-views`, so a new client against an old server
     falls back to the per-workspace calls.
5. **Default for "/tasks/calendar" redirect**: base `my` (matches today's Calendar `who=mine`). Confirm.
6. **Picked workspaces that no longer exist.** If every picked workspace of a view is deleted, the view stays and
   asks the user to pick workspaces again (recommended), rather than being deleted or falling back to All.
7. **When to drop `task_views` (migration 038).** Recommended: the release after 037 is verified in production. Until
   then the table goes stale, and only an app rollback would read it.
8. **Shared views the sharer later leaves.** They stay owned by the sharer and editable by the workspace's admins, as
   today.
9. **Risk:** large "All workspaces" lists on phones. `/tasks` already limits completed tasks to 30 days, so this is fine at today's sizes.
