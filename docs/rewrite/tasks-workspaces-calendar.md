# Tasks across workspaces, user-level saved views, Calendar inside Tasks

Design, 2026-12-12. Ships **before 2.0**: on `main` (server, MCP, web) first, then on the native apps (`rewrite/native`).
Decisions A (workspace-aware Tasks, saved views above workspaces) and B (Calendar merges into Tasks) are Devon's.

> **No database migration.** This needs no schema change and fits the Postgres schema freeze (rollback window until
> about 2026-12-23, `docs/design/postgres-cutover-runbook.md`). The workspace filter and the List/Calendar choice go in
> the existing `task_views.query` JSON. "User-owned" means listed per user: a personal view keeps its `workspace_id` as
> an anchor (its home), and a new user-level endpoint lists it across all the user's workspaces. `scripts/pg-cutover`
> (copy, verify, reverse) needs no change. §3 has a fallback migration, which is **not recommended**.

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
- **Apps rebuild the query and drop fields they don't know.** This is why the server merge in §2.1 is needed:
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

## 2. Data model and API (no schema change)

### 2.1 The query JSON (`TaskViewQuery`, `shared/types.ts:440`)
| Field | Status | Meaning |
|---|---|---|
| `filters.workspaces: string[]` | **exists** (web, chunk D) | Workspace filter, `[]` = all of my workspaces, absent = legacy view (only its home workspace for native clients; web leaves the chips as they are). This is the canonical field; we do **not** add a second top-level `workspaceIds`. Two places for one fact would drift, and current web clients already read and write this one. |
| `presentation: 'list' \| 'calendar'` | **new**, top level | The view opens as a list or a calendar (absent = list). |
| `calendarMode: 'week' \| 'month'` | **new**, optional | The calendar's period when `presentation` is `calendar`. |
| `layout` | exists, always `'list'` | Left as it is. Old web writes `layout:'list'` on every save, so it can't carry the choice without being reset. |
| `filters.tagsAny/tagsNone/teamId/assignee/notebookId/sectionId/pageId` | exist | Ids as today. Tags and teams **match by name** across the selected workspaces (§4). User ids are global already. |

Server changes in `viewQuery()`:
- Keep `presentation` (`list|calendar`) and `calendarMode` (`week|month`).
- **Merge on PATCH (and on an idempotent re-POST):** keep the stored value of each of these fields when the incoming
  query lacks it: `presentation`, `calendarMode`, `filters.workspaces`, `base`, `order`. Old clients rewrite the whole
  query; Apple, Windows and Android all rebuild it and drop fields they don't know (§1). Without the merge they would
  turn a calendar view into a list or drop the workspace filter. This also fixes today's Windows save, which drops
  `base`, `workspaces` and `order`. A new client that wants to clear a field sends it explicitly (`workspaces: []` = all).
- **Shared views:** when `shared` is true, the server sets `filters.workspaces = [workspace_id]` (§2.3).
- Drop ids in `filters.workspaces` that are not workspaces the owner belongs to (the list call does this too).

### 2.2 Endpoints
| Call | Change |
|---|---|
| `GET /task-views` (**new**, account scope) | The caller's personal views from **every** workspace, plus shared views of every workspace they are a member of. Rows are the existing `TaskView` shape (`workspaceId` = home), in `position` order: personal first, then shared, grouped by workspace. SQL: `WHERE (owner_id = @me AND workspace_id IN my memberships) OR (shared = 1 AND workspace_id IN my memberships)`. |
| `POST /task-views` (**new**) | Body `{id?, name, query, homeWorkspaceId?}`, personal only. The home is `homeWorkspaceId`, else the single workspace in `filters.workspaces`, else the user's default workspace (`users.default_workspace_id`), else the first membership. The caller needs viewer or higher there. The 200-per-home cap stays. Sharing stays on the per-workspace POST and PATCH. |
| `GET/POST /workspaces/:id/task-views` | Unchanged, so old clients see the views anchored in that workspace exactly as today. |
| `PATCH /task-views/:id` | Same permissions; merge rules above. A new optional body field `homeWorkspaceId` re-anchors a personal view. Personal views get position across all of the user's views, which is fine because positions are REAL. |
| `DELETE /task-views/:id` | Unchanged. |
| `/api/health` `features` | Add `task-views-user`. New clients use `GET /task-views` only when they see it, otherwise they fall back to the per-workspace list for each of their workspaces (merged client-side). |

Realtime: unchanged event `{type:'task-views', workspaceId}`, with the same recipients. New clients reload the user-level
list on any `task-views` event (debounced). Old clients reload that one workspace as today.

### 2.3 Shared views: they stay workspace-anchored
A shared view belongs to its workspace (owners and admins create it for *that* workspace's members). It is listed for
every member of that workspace, **when the Tasks workspace filter includes that workspace** (All counts). Opening it sets
the workspace chips to its workspace. Its `filters.workspaces` is pinned to `[home]`.
*Why:* a shared view that spans workspaces would show other members a filter for workspaces they are not in. It would
also leak those workspaces' ids and names, and its tag and team ids would not be theirs. Anchoring keeps today's meaning,
so old clients and the `verify --api` comparison see no difference. If a user shares a personal multi-workspace view,
the UI says "Sharing limits this view to <Workspace>" and the server narrows it.

### 2.4 Lifecycle without a schema change
- **Workspace deleted** (FK cascade would delete personal views anchored there). Before the delete, in the same
  transaction, `repo.rehomeViews(wsId)` moves each member's personal views to another of their workspaces (default
  first) and strips `wsId` from `filters.workspaces`. A view whose filter becomes empty because its only workspace went
  is deleted, just as it is today. Shared views go with the workspace, also as today.
- **Member removed or leaves**: the same re-homing for that user, in `server/data/identity/repo.ts:112`'s path.
  Otherwise the view would stay hidden until they rejoin.
- **Export/import** (`server/export.ts`): export is unchanged (views anchored in the workspace). Import keeps `base`,
  `layout`, `showCompleted`, `order`, `presentation` and `calendarMode`, and sets `filters.workspaces` to `[target]`
  (other workspaces' ids are meaningless there). This also fixes the existing bug where those fields were dropped.

### 2.5 Tasks for a view
No new task endpoint. `GET /tasks?workspace=<filter>` plus `GET /tasks/completed?workspace=` already do it. Members,
teams and tags come from each selected workspace (`/workspaces/:id/members|teams|tags`, cached). An optional later
optimisation is `GET /task-facets?workspace=a,b` returning `{members, teams, tags}` in one call (a read only, no
schema change).

## 3. Migration: none (fallback described, not recommended)

**Recommended: no migration.** Everything above is JSON inside `query`, routes, and UPDATEs of existing rows. Nothing
changes in SQLite, the PG twin, `cutover copy/verify/reverse`, or the rollback (R2 reverse copies `task_views` as today,
`query` is TEXT on both sides). Existing views are untouched. A legacy view without `filters.workspaces` means "my home
workspace" for new native clients (web keeps today's behaviour: chips unchanged) and is upgraded to `[home]` the next
time it is saved. That needs no backfill. *Optional, after the freeze:* `cutover verify --api` can add `task-views`
at account level (`GET /task-views`) to its URL list.

**Fallback (only if Devon wants real user-owned rows, e.g. views with no home workspace at all).** This would be migration
`0NN-task-views-user.sql` plus a twin in `pg/0NN-task-views-user.sql`, additive only. It makes `workspace_id` nullable,
which SQLite cannot do with ALTER, so the alternative is a new `user_task_views` table (`id, owner_id, name, query,
position, created_at`) with dual reads. It also needs `cutover.ts` and `lib.ts` table lists, `reverse`, the CI
rehearsal and a fresh pg_dump before release, like 036. Old clients would no longer see moved views unless they are
mirrored. Cost: two tables or a mirror, a second rehearsal during the freeze, and no user-visible gain over §2.4.
**Not recommended.**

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
  `wsPeople` for the selected workspaces (merged by name). `TasksPanel.tsx`: views from `GET /task-views`, a "My views"
  list (always shown) and "Shared in <Workspace>" groups (filtered by the chips). `canEdit` checks are per task.
- **Web mobile** (`MobileChrome.tsx:186`): the bottom tabs become Notes · Tasks · Search (no Calendar). The Tasks top bar
  title menu lists bases and views. The toggle is an icon button in the top bar, and the workspace chips scroll in the
  filter row (as today). Week mode only on phones.
- **Apple (Mac, iPad, iPhone).**
  - Remove Calendar from `Rail.swift`, `PhoneShell.swift` (iPhone tabs become Notes · Tasks · Search), the Sidebar
    `CalendarPanel`, the Mac ⌘6 menu item (renumber the rest; ⌘⇧C toggles the presentation) and the palette `G C` (now
    toggles), and map `NavMemory` and `PageLinks` `tasks/calendar` → Tasks + calendar.
  - `TasksScreen` hosts `CalendarScreen` as a body when `tv.presentation == .calendar`, and `TaskViewState` gets
    `presentation` and `calendarMode`.
  - The toggle is a segmented control in the Tasks header on Mac and iPad and a toolbar icon on iPhone.
  - The workspace chips stay where they are (`TaskViews.swift:359`). On iPhone they become a "Workspaces" menu button
    in the filter row when there are more than 3 workspaces.
  - Delete the calendar route's own `calWho`/`calStatus` state (`Shell.swift:18-25,148-156`).
  - Calendar-mode ribbon groups go into the Tasks ribbon (`Ribbon.swift`).
  - `SavedViews.swift` writes `presentation` and keeps unknown fields (edit the stored JSON in place, as `saveOrder` does).
- **Windows.**
  - Remove `AppRoute.Calendar` and its rail button (`RailView.cs`), and remap `ShellKey.Calendar` to the toggle.
  - `TasksView` hosts `CalendarMonthView` as a body.
  - The toggle sits in the Tasks header next to the title, and its calendar ribbon group moves into the Tasks ribbon.
  - `SavedViews.cs` `ToQueryJson` keeps the stored JSON and overwrites only the fields it owns, adding `presentation`
    and `workspaces`. Chips: `WorkspaceChips.cs` (finish PARITY 321).
- **Android (phone and tablet)**, last:
  - Remove the Calendar phone tab (`PhoneShell.kt`) and tablet rail entry (`TabletShell.kt`), and drop `goCalendar`
    as a destination (`AppState.kt`).
  - `TasksScreen` shows `CalendarScreen` content by presentation, using an icon toggle in the top bar.
  - `SavedViews.kt` keeps unknown fields and writes `workspaces` and `presentation`.
- **Docs:** update LOOK §3.2, §4.1-4.3 and §4.10, and the Calendar screenshots, together with the UI change. Mark
  PARITY rows 50 and 176 as "Calendar inside Tasks" per platform.
- **Realtime on native:** nv-core handles `task-views` from the event feed and calls the app's existing views-changed
  callback (today there is none, so views only refresh on screen open).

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
listing unaffected): a `list_task_views` tool (read: id, name, home workspace, shared, workspaces, presentation) and
`list_tasks({view_id})`, which applies a view's base, workspaces and simple filters (assignee, tags by name, status,
due) on the server with the shared predicates moved from `src/lib/taskViews.ts` into `shared/`. Update
`plugins/notivelo/skills` text. No write tools for views.

## 7. Rollout and workstreams
Order: **server (+MCP) → web → Rust core → Apple / Windows → Android**. Each step stays compatible with the previous
clients, so nothing needs a flag day.

| # | Stream | Branch base | Files | Runs alongside |
|---|---|---|---|---|
| 1 | Server + MCP | `main` | `server/routes/teams.ts`, `server/data/teams/repo.ts`, `server/routes/health.ts`, `server/export.ts`, `server/data/identity/repo.ts` + workspace delete (re-home), `server/mcp/*`, `shared/types.ts`, tests `tests/*task-views*` | first; others code against §2 contract |
| 2 | Web | `main` | `src/pages/TasksView.tsx`, `src/pages/tasks/*`, `src/lib/taskViews.ts`, `src/components/shell/{TasksPanel,CalendarPanel,SectionRibbons,MobileChrome,Rail,navRules,navState}.tsx/ts`, `src/App.tsx`, `src/store/unified.ts`, `src/i18n/en.json`, e2e `05,31,37,60,64` | with 1 (merge after 1) |
| 3 | Rust core | `rewrite/native` | `crates/nv-api/src/{saved_views,types}.rs` (`account_task_views()` → `GET /task-views`, `create_account_task_view`, feature `task-views-user`, fallback loop), `crates/nv-core/src/saved_views.rs` (new uniffi calls, no new fields on records Kotlin constructs), `nv-core` feed (`task-views` → callback), `crates/nv-core/tests/server.rs`, `apps/i18n/en.json` + generated files | with 1–2 (against the §2 contract and a local server) |
| 4 | Apple | `rewrite/native` | `apps/apple/Sources/Shared/Shell/{TasksScreen,TaskViews,TaskViewState,TaskViewUI,SavedViews,CalendarScreen,Rail,Sidebar,Ribbon,Shell,NavMemory,PageLinks,PaletteCommands}.swift`, `iOS/Phone/PhoneShell.swift`, `macOS/MacCommands.swift`, `Shared/Unified/WorkspaceChips.swift` | after 3 merges |
| 5 | Windows | `rewrite/native` | `apps/windows/Notivelo.Windows/Views/{TasksView*.cs,CalendarMonthView.cs,RailView.cs,SavedViewsUi.cs,WorkspaceChips.cs}`, `ShellView.xaml.cs`, `Data/{SavedViews.cs,CoreNotesSource.Left4.cs,CoreNotesSource.Unified.cs}` | with 4 |
| 6 | Android | `rewrite/native` | `apps/android-native/.../ui/{tasks,calendar,phone,tablet}/*`, `data/{AppState,AppViewModel,Backend,CalendarModel}.kt` | last (NOTES rule: only when other platforms have no buildable rows) |
| 7 | Docs | `rewrite/native` | `docs/rewrite/{LOOK,PARITY}.md` | with 4/5 |
| – | i18n | `rewrite/native` | `apps/i18n/en.json` (one owner: stream 3 adds all keys once) | with 3 |

Server release: a normal tag on `main` with no migration. It can ship during the freeze, but check with Devon because
it is a server release in the window. Web ships with it or after it.

## 8. Open questions and risks
1. **Shared-view visibility**: listed only when their workspace is in the filter (recommended), or always under
   "Shared in X"?
2. **Tag merge colour/case**: merge case-insensitively, one colour from the first workspace. Is that acceptable?
3. **Bulk tag into a workspace without that tag**: create it (recommended) or skip?
4. **Old clients**:
   - Shipped web, Tauri and Capacitor builds run today's web code. They keep listing views per workspace, so a
     personal view shows under its home workspace. They already honour `filters.workspaces`, and they open a calendar
     view as a list.
   - TestFlight 1.99.x and Windows prototypes PATCH whole queries. The server merge (§2.1) keeps `presentation` and
     `workspaces`, but an old client that edits a multi-workspace view's filters applies them to the home workspace only.
     That is acceptable for a prototype track.
   - New clients must not write `presentation` before the server with the §2.1 changes is live, because today's
     `viewQuery` strips unknown keys. Gate on the `task-views-user` feature.
5. **Default for "/tasks/calendar" redirect**: base `my` (matches today's Calendar `who=mine`). Confirm.
6. Re-homing on leave/delete is new server behaviour. It needs tests (`tests/unified-*`) and runs inside the delete transaction.
7. **Risk:** large "All workspaces" lists on phones. `/tasks` already limits completed tasks to 30 days, so this is fine at today's sizes.
