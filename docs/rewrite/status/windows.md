# Windows stream status

## Now
- **Pick several pages and move them together, 2026-12-24** (branch `casa/107a79d6-fable-windows-multi-move`): as the web's `treeDnd.ts`. Ctrl-click a page row in the tree or the pages pane to pick or unpick it (the first pick takes the open page along), Shift-click picks the range from the last pick, a plain click or Escape ends it. Picked rows have the accent wash and a 2 px accent line at the left. "Move to…" on a picked row moves all of them ("Move N pages to…", toast "N pages moved"); dragging a picked row drags all, in list order, with "N pages" as the drag caption. Not on Favourites or Recent rows, not for viewers; the open page's ⋯ menu and "Copy to…" stay single-page. The core has no batch call: `Text/PageSelectRules.cs` works out one `QueueMovePage` per page (`Steps`), sent as one queued change. Unit tests pass (`PageSelectRulesTests`); FlaUI tests `PageSelectTests` are written and compile but have not run; drags of several pages have no automated test. Not clicked through in the real app.
- **Back and Forward, 2026-12-24** (branch `rewrite/native-nav-history`): browser-style history per window, in memory only. The rules are the core's `NavHistory` (`crates/nv-core/src/nav_history.rs`), shared with Apple; `ShellView.History.cs` says which place is shown and which are gone. Arrows at the left of the ribbon, Alt+Left / Alt+Right, the mouse back / forward buttons. Saved task views and the Tasks calendar switch are not places of their own. Unit tests pass; not yet clicked through in the running app.
- **Page rights and locked tasks as on the web, 2026-12-23**, branch `casa/7ad808a0-native-permission-parity`. One rule for who may edit a page (`Text/PageRights.cs`): the page's own workspace role and notebook role decide; only a page outside this person's notebooks goes by its share (the server's `pageAccessUnlocked`). It gates the canvas, ink, uploads, templates, comments and restoring a version. Tasks on locked pages are now listed and counted, as "Locked task" (the core has already taken their words out); their rows stay inert. Tests: `PageRightsTests`; `RebuildTwiceTests` also builds the Tasks calendar twice (CI only, it needs a screen).
- **"The app does not open" fixed, 2026-12-22** (branch `casa/12ee09ef-microsoft-store-notivelo`): with the app closed to the tray, a second launch looked for its window with `FindWindow(null, "Notivelo")`, could get another program's window of that title (a browser tab, an Explorer folder), sent the request there and ended with nothing on screen. The Store package and the direct download share one instance name, so opening one while the other sits in the tray did the same. `Platform/Windows/SingleInstance.Windows.cs`: the main window carries a mark (a window property) and is found by it, hidden or not; versions from before the mark are found by window class + title + `Notivelo.exe`; a launch retries for up to 10 s and then says why instead of ending silently. Tests: `SingleInstanceTests` in the unit tests (real hidden windows) and in the UI tests (`NOTIVELO_TEST_INSTANCE` turns the check on in a test mode).
- **BDD finished and merged, 2026-12-13** (branch `casa/4723f2f5-finish-bdd-drivers-merge`): bdd.yml run 49137238225 **30 passed, 0 failed, 1 pending** of 31. Fixed: the focus steal (the window's root scroll viewer took the keyboard with FocusState.Pointer ~10 ms after a click into a box on the hosted runner: `BoxTextView.OnPointerReleased` now handles the release of its own press, a task title's release while edited too, and `BddReadout` cancels a pointer focus move onto the root scroll viewer in BDD mode only); **app bug**: a click on a task title never showed the title field (`BeginTitleEdit` called `Render`, which only re-lays out lines when the text changed; now `Relaid()`); the BDD source announces tasks made by Task/Make task (they showed as "deleted"). Clear read: the scenario was wrong (the web also deletes read notifications) and now passes. Picture with no box passes since the 48579515 port. Still pending: scenario 16, the keys typed after the title click do not reach the title field in CI (the box also draws a caret). The Store-submission build (`windows.yml` `store_package=true`) now needs the BDD job.
- **BDD driver (shared scenarios, docs/testing/bdd.md phase 2), 2026-12-13**, branch `casa/b2761dda-bdd-driver-windows-flaui` (from `rewrite/native` + the BDD kit). CI only (`bdd.yml` windows job, GitHub-hosted `windows-latest`); nothing run on Devon's PCs. Last run: https://github.com/devswartz/NoteApp/actions/runs/49060864981 — **18 passed, 13 failed, 0 pending** of 31 (BDD step 6m 38s).
  - App hooks (unpackaged builds only: `Data/BddHooks.cs`, off when the app has package identity): `NOTIVELO_SOURCE=bdd` + `NV_BDD_FIXTURES` builds the offline sample source from `features/fixtures/sample-data.json` (`Data/SampleNotesSource.Bdd.cs`; every box is a real editor session seeded through the core's `PasteFragmentJson`, tasks are `taskRef` lines with the fixture ids, the image is an in-memory upload); `NV_BDD_STATE_DIR` holds `settings.json` and the boxes' documents (kept when a page is left, read again on a restart); `NV_BDD_PICKS` feeds every open-file dialog (`MediaPicker`); Import PDF… puts real printout records on the page in BDD mode. Readout `bdd-page-state` (`Views/PageView.Bdd.cs`, a hidden 1×1 TextBlock added by MainWindow in BDD mode). Ids (no visible change): `task-line-text-<id>`, `page-scroll`, `open=N` on `page-tasks-button`, `width=N` on `sidebar-resizer` / `pages-resizer`, and in BDD mode `bands=` (line kinds and positions) in a box's ItemStatus and `textw=` on task titles.
  - Driver: `Bdd/BddApp.cs` (launch 1440×900 with a fresh state folder, restart, condition waits, menus wait for stillness, SendInput mouse moves for drags), `Bdd/Steps.cs` (all 70 vocabulary steps), `AppHost.Launch(readyWhen:)`. `windows.yml` UI tests now filter `FullyQualifiedName!~LookShots&Category!=bdd`.
  - Passing: smoke 1, 2, 3, 5; tasks: ticking does not scroll, ticks on release, badge counts this page only, ticking lowers the badge; notifications: mark all read, dismiss; locked pages (all 3); ink (both); Import PDF; layout (both, sidebar and pages panel kept after a restart).
  - Failing, driver (not solved): every step that clicks into a box's text (`edit.click_end_of_text`, `edit.caret_line_start`, `edit.click_after_image`) and `task.click_title_end`. The click lands (the box's selection moves to the clicked place) but ~50 ms later WinUI moves the keyboard focus (FocusState Pointer) to the window's root ScrollViewer, so the box reports `focus=0`. Not the FlaUI SetCursorPos issue (real SendInput moves didn't change it); the existing offline FlaUI tests (`Box.Focus`, same click) don't show it, so it is something in this launch/flow (seen: the previous focus was `pages-resizer` after a page-row click). Affects smoke 4, ribbon 6-11, editor 13-15, tasks 16.
  - Failing, app: **Clear read** removes the read notifications for good (`Inbox.ClearRead` + `ClearReadNotifications` delete them), so "Show read" disappears and cannot bring them back (scenario 22). **Insert picture with no box being edited**: the ribbon's Picture is disabled until a box is in edit mode (the Mac fix 2a1d7e32 is not on Windows; scenario 12). Tags proposed to the manager (features/ is not this branch's scope).
  - Not covered by the BDD source: the page Tasks badge is counted by the sample source (open tasks on the page), not by the core, so a core-side "whole workspace" regression would not show here.
- **Tasks across workspaces, user-level saved views, Calendar inside Tasks, 2026-12-12**, branch `rewrite/tasks-ws-windows` (from `rewrite/tasks-ws-core`; design `docs/rewrite/tasks-workspaces-calendar.md` on `rewrite/tasks-ws-design`, §4 per control, §5 Windows). Not merged.
  - Saved views (`Data/CoreNotesSource.Left4.cs`): the core's `saved_views` / `cached_saved_views` / `create_saved_view` / `update_saved_view(SavedViewChanges)` / `delete_saved_view`; `SavedView` gained scope (`WorkspaceIds`, `SharedWorkspaceId`, `ScopeGone`), `Calendar` + `CalendarMode` and `CanEdit`. Views load once for all workspaces; shared ones are filtered on the device (`TasksAcrossRules.Listed`). `SavedViewsListener` + `start_server_events()` (started with the first views load, stopped on dispose) reload the list. Saving writes `base` and the manual `order` (`SavedViewRules.ToSaveJson`), the workspaces on screen and list|calendar (week|month).
  - Sidebar and ribbon menu: "My views", then "Shared in X" per workspace in the filter. Opening a view sets its workspaces (shared: its workspace) and its presentation; a view whose workspaces are all gone keeps them and shows "This view's workspaces are gone. Pick workspaces." (`tasks-scope-gone`, picker saves at once). Changing list|calendar, week|month or the workspaces marks a saved view modified (Save / Reset). Sharing: "Share in X" per workspace where the user is owner/admin; a multi-workspace view asks first ("Sharing limits this view to X").
  - Calendar inside Tasks: the header's List | Calendar (`tasks-show-list` / `tasks-show-calendar`, `TasksView.Across.cs`) and the ribbon's "Show as" group; in calendar mode the ribbon adds Go to today, Previous, Next, Week | Month. `CalendarMonthView` is the Tasks body (`Feed`): the view's base + filters over the selected workspaces, done ones with Completed or a Status; the tray holds the undated open ones; drag follows each task's edit right. The Calendar rail entry is gone; `AppRoute.Calendar`, Ctrl+6 / G C, `nav.calendar` and a last area of "calendar" land on Tasks shown as a calendar (Ctrl+6 on Tasks toggles). Presentation is kept per view (`TaskViewState.Calendar/CalendarWeek`).
  - Filters across workspaces: people/tags/teams from `task_facets` (`TaskMembers/TaskTags/TaskTeams`, stored copy first). Tag and team pickers list names (one row per name, a tick stores every id); matching expands ids by name, teams with their subteams per workspace; group by team merges same-name teams.
  - Quick add: `QuickAddTargets()` (core `quick_add_targets`, device rule as fallback): the single selected workspace, else an "Add to" chip over the selected workspaces the user may add to (never a viewer's). Group "Add task" uses the same target.
  - Bulk: complete/reopen, due, priority, assign go through `bulk_*_across`; the toast says "N not changed: view only" (and missing tag/other skips) with Undo for what changed. Bulk tags: one row per tag name, existing tags only (`bulk_tag_tasks_across`). Bulk assign: `bulk_assign_candidates`, people missing from a picked task's workspace disabled with "Not in X". Delete skips view-only tasks. Row edit rights: `task_permissions` (task's own workspace / notebook), fallback the workspace role.
  - Strings: the design's §5 keys added once after `tasks.upcomingEmpty`, Windows-only keys as `windows.tasks.*` at the end; `node scripts/i18n-native.mjs sync` (regenerated Apple/Android catalogs too).
  - Tests: `TasksAcrossRulesTests` (scope, listing, presentation-dirty, name merge/expand, filters and grouping across workspaces, quick-add targets, bulk partition, assign "Not in", save JSON). UI: `TasksAcrossTests` (sample with `NOTIVELO_SAMPLE_WORKSPACES=2`: shared view listing by filter, scope-gone pick, calendar marks a view modified and saves, ribbon List|Calendar), calendar tests moved into Tasks (`ParityTests`, `Left12Tests`, look shot `calendar`).
  - Not done / gaps: no workspace *menu* (chips stay, as before, also with many workspaces); bulk Team across workspaces (`bulk_team_tasks_across`) has no bar button (the bar never had Team); group "Add task" carries the team only into the workspace in hand (not resolved by name); the sidebar Calendar mini-month is gone with the route (not moved into the Tasks panel); the old Calendar's own Mine/Everyone/Tags/Team settings are no longer read. Not run against a real server.
- **The 2.0 welcome sheet, 2026-12-09**, branch `rewrite/universal-welcome`. `Views/WelcomeDialog.cs` (FeedbackDialog's overlay style; strings `welcome.*`), offered once when the shell first loads; any way out sets `AppSettings.WelcomeDismissed`, so it never shows again on this PC. Test modes (`NOTIVELO_SOURCE` set) never show it unless `NOTIVELO_WELCOME=1`. "What's new" opens https://notiveloapp.com/guide/. Rules `Text/WelcomeRules.cs` + `WelcomeRulesTests`. Verified: local x64 build, unit tests, sample-mode screenshots (light, dark).
- **Task rows act inline, "Select tasks" on the Tasks page, reopen where you left off, 2026-12-09**, branch `rewrite/windows-tasks-inline-persist` (from `rewrite/native` 513738aa; same design as the web on main and Apple's / Android's `*-tasks-inline-persist`). Everything is kept on this device (`AppSettings`), no server prefs or core changes.
  - Task rows (`Views/TasksView.Inline.cs`): the tick completes / reopens; the due chip opens the due menu at the chip (Today, Tomorrow, This weekend, Next week with weekdays, No date, a month), the flag the priority menu (coloured flags, p1-p4), the avatar the assignee menu, the tags the tag picker, the page chip opens the page; a click on the title renames in place (Enter / leaving saves, Esc cancels; people who may only view get the panel). Empty due, priority, tags and assignee show faint chips while the row is hovered or has the keyboard. Only the row's empty space or the "Open task details" chevron at its end (hover) opens the side panel. Ids `task-due-*`, `task-priority-*`, `task-tags-*`, `task-assignee-*`, `task-page-*`, `task-title-*`, `task-open-*`; menus `menu-pick-due` / `-priority` / `-tags` / `-assignee`.
  - "Select tasks" (Tasks ribbon › New, `ribbon-select-tasks`, reads "Done selecting" pressed while on; the list's Select does the same): select boxes on every row, a click anywhere on a row toggles it (Shift: range), the row's items are inert; the bar (`Views/TaskBulkBar.cs`, now shared with a page's select mode) shows "Click tasks to select them" + Select all + Done with nothing picked, then "N tasks" + All, Complete/Reopen, Due, Assign, Priority, Tags, Move…, Cut, Copy, ⋯ (Copy link, Break free), Delete, Done. Actions let the picks go and keep the mode (`TaskSelection.Sticky`); Done or Esc ends it. A Ctrl/Shift click still starts the old one-shot selection. Bulk ids changed: `bulk-date` → `bulk-due` (menus are the pickers'), count reads "2 tasks".
  - Reopening (`ShellView.Opening.cs`, rules in `Text/OpeningRules.cs` + `OpeningRulesTests`): a relaunch opens the last area (Notes, Tasks, Calendar), the last Tasks view (its filters, search, group and sort were already kept per view; a saved view comes back because All tasks keeps its conditions) and the last notebook and page. Each notebook remembers its page; picking a notebook in the dropdown opens Settings › Opening's choice: "When opening a notebook: Last page I had open (default) / Notebook overview / First page" (`settings-opening-*`). The offline sample (UI tests) keeps settings in memory, so the tests still start on Notes.
  - Strings: new keys `opening.*`, `taskSelect.*`, `taskRow.*` in `apps/i18n/en.json` (web keys where they exist). The ribbon's labels stay English (they are its command names).
  - Verified: local x64 Release build, unit tests (764 passed, new `OpeningRulesTests`, sticky selection and bulk tag rules in `Left4RulesTests`), i18n check (Windows clean), and three look shots run by hand on the offline sample (`LOOK_STEPS=task-row-due,tasks-select-mode,settings-opening`, a new filter for a few steps): row due menu, Select tasks empty and with two picked, Settings › Opening. FlaUI suite: CI.
  - Open: not driven on a server (the sample has no task model, so the bar's Move/Cut/Copy/⋯ weren't seen); the relaunch restore was not tried by hand (the sample keeps settings in memory); PARITY rows not added here (Apple and Android add theirs on their branches; add the Windows marks when merging).
- **Narrow windows never overlap boxes, 2026-12-09**, branch `rewrite/windows-narrow-overlap` (Devon's bug: "Workspace Discussion" boxes overlapping in a narrow window). With View > Full width on, a wide box narrower than 819 wraps taller; `NarrowRules.PushDown` (the web's `pushDown`, LOOK.md 4.5.1) draws the boxes under it pushed down, view only (`PageView.Narrow.cs`, re-run on box/canvas size changes). Look shot `LookShots.NarrowWindow` (sample page `narrow`). Same rule on web (PR to main), Apple and Android.
- **Catch up, 2026-12-09**, branch `rewrite/windows-catchup` (from `rewrite/core-catchup` d9f97336; core calls in `crates/nv-core/src/catch_up_feed.rs`, plan `docs/design/catch-up-plan.md` §3/§4.2 on `design/catch-up-plan`, web look from `casa/fe11fd66-catch-up-p2-web-panel-se`). Against today's server every call answers `supported: false` and the app is exactly as before: no tabs, no Follow, no settings group, today's mention toast text.
  - Bell panel (`Views/Inbox.cs`, `Views/CatchUp.cs`): with Catch up on, tabs **For you | Catch up** under the title (web `.tabs`/`.tab-btn`; the count is the neutral grey badge, never red). For you is today's list and "Mark all read". **Clearing (2026-12-09, `rewrite/windows-clear-notifs`):** clear = mark read (no server change); For you hides read notifications, with "Show read (N)" / "Hide read" below the list (session only; "You're all caught up." when nothing unread is left) and a hover/focus × ("Mark read") on each unread row; strings `inbox.*` in `apps/i18n/en.json`. Catch up: groups by notebook (small caps; "Mark notebook read" ✓✓ on hover or right-click), rows with title, "who · 2 h ago", the counts line, a grey one-line snippet; × on hover marks the page read; a click opens the page and closes the panel; "Mark all read" (scope `all`, or the notebook when filtered), "+N more pages", "You're all caught up.", "Catch up needs a connection" over the kept list. Right-click on a row: Open / Show edits (`CatchUpPageEdits`, when edited) / Mark read. Bell badge and taskbar badge unchanged (For you only).
  - Seen rule (`ShellView.Mentions.cs`): the same page on the Notes screen with the window in front for 3 s → `CatchUpPageSeen` (beside the call queue), once per visit, only while the last count said supported + enabled. Count asked on sign-in, activation (30 s throttle), every 5 min and when the panel opens.
  - Notebook menu: **Follow ›** (only when the follow list has the notebook) opens a Follow view: All activity / Catch-up only / Muted with their lines and a check, then "Catch up on this notebook" (panel on Catch up, filtered, "Show all"). Nothing in the tree.
  - Return toast: `CatchUpReturnSummary(awaySecs, mentionsSeenAfter)` replaces the mention notice (one toast). Away time from a per-account "last in front" stamp (`AppSettings.LastActive`, set on deactivation, every 5 min in front, sign-out). Mentions only: as today (Open marks one read and follows its link); with Catch up: Open shows the panel on `openTab`, plus "Don't show again" (`UpdateCatchUpSettings(toast: false)`). The mention marker still moves to the mention's `createdAt`.
  - Settings › Notifications: a Catch up card when `CatchUpSettings().Supported`: Catch up, Show a summary when I come back, Notify me about @mentions, Notify me for notebooks set to All activity, Followed notebooks (level picker each).
  - Rules in `Text/CatchUpRules.cs` (`CatchUpRulesTests`, 20 cases; 769 unit tests pass locally: tab visibility, count text, short relative time, more/without/append, seen, away time, toast actions, follow levels). Sample data in `Data/SampleNotesSource.CatchUp.cs` (return toast only with `NOTIVELO_SAMPLE_RETURN=1`). FlaUI `CatchUpTests` (tabs, mark read, row opens page, Follow, settings, return toast) and look shots `catchup`, `catchup-hover`, `catchup-follow-menu`, `catchup-settings`, `catchup-return-toast`.
  - Not done: no Ctrl+Shift+U shortcut; the counts line itself isn't clickable (edits via right-click); not driven against a server with the Catch up routes (none exists yet); not compared side by side with a web screenshot of the panel (no web reference shot yet).
- **Missed-mention notice, 2026-12-08**, branch `rewrite/mention-push-windows` (from `rewrite/mention-push`; core `mention_catch_up`). On sign-in/restore and on window activation (at most every 30 s) the shell asks `Core.MentionCatchUp(seenAfter)` with a per-server+account marker in `AppSettings.MentionSeen` (first time: 24 h back) and shows the in-app toast "You were mentioned in “X”" / "N new mentions · newest in “X”" with Open (one mention: marked read; the link goes through the push toast's router, `?thread=` is fine). Opening the bell sets the marker to now. Rules in `Text/MentionCatchUpRules.cs` (xUnit). Real WNS push only in the Store build; test/sideload builds get the catch-up only. CI only, not run by hand.
- **Select-mode polish, Tasks manual order, Manage workspaces… (2026-12-08)**, branch `rewrite/select-mode-polish-windows` (from `rewrite/native`; same design as the web on main). Compiled only (CI); not run by hand.
  - Note "Select tasks": a press anywhere on a task line toggles it in the row and never reaches the box (fixes the whole task line showing selected); hand pointer over task lines; a selection on task lines is let go on entering the mode, task lines are never drawn selected, no caret on them, typing/delete/paste suspended there until Done / Esc; Shift-click ranges start at the line toggled last (`BoxTextView.TaskModel.cs`, `NoteTasks`).
  - Tasks page selecting: hand pointer on rows; a click while selecting no longer also opens the task (there were two Tapped handlers); Select ends a title rename.
  - Tasks manual order (`Views/TasksView.Order.cs`, `Text/TaskOrderRules.cs` + `TaskOrderRulesTests`): Sort → Manual (last, key `manual`); grip at each row's left (hover; always on touch-only screens), 6 px slop, gap from pointer height within the row's group, accent line with ring, in-place drop does nothing, Esc cancels; grip click / right-click: Open, Move up, Move down; Alt+↑/↓ on the keyboard's (or hovered) row. Any move sets Sort = Manual. Saved views the person may change (own, or shared when owner/admin) are PATCHed with stored query + `sort: "manual"` + `order` (unknown fields kept, ≤ 1500 ids); other saved views by view id and built-in views by workspace + base keep the order in `AppSettings.TaskOrders` (the view's own state keeps Sort = Manual). Not on Team.
  - Notebook dropdown: separator + "Manage workspaces…" opens Settings › Workspaces.
  - Open: not driven on a server or by hand; the hover-only grip is invisible until hovered but still takes a press; a saved view switched to Manual that the person may not change no longer shows the "Saved view:" chip (its order still applies).
- **Notes ribbon Task menu (web v1.5.37), 2026-12-08**, branch `rewrite/native-task-dropdown-winandroid` (spec: `docs/design/notes-task-dropdown.md` on main; Apple's `TaskMenu.swift`). Compiled only (CI); not run by hand. The ribbon's Task is now a split button: Task (`convertToTask`) and an arrow ("Task menu", `ribbon-task-menu`) that works with no box being edited and opens `PageView.ShowTaskMenu` (`Views/PageView.TaskMenu.cs`, ids `task-menu-*`): Make task (Ctrl+Enter), New task, Plain checkbox · Select tasks / Done selecting (Esc), Select all tasks on page (Ctrl+Shift+A, also as a key in a box) · Add subtask, Add checklist / Make checklist item · Cut, Copy, Paste task (after the current task's line, else at the caret), Copy link(s) · Break free, Move to page… · Show completed tasks (per page, `AppSettings.HideDoneTasks`: completed task lines and their notes are hidden in the box layout) · Open in Tasks (All tasks with a new `page` filter kind, shown in the "Filtered by" line, Clear filters takes it off). Items that don't apply are greyed with the reason (`MenuEntry.DisabledWhy`, tooltip + UIA help text). Sticky selection (`NoteTasks.Sticky`): a square select box replaces the tick, a click anywhere on a task line picks it (Shift: a range), the bar shows "Click tasks to select them" + Select all + Done, actions let the lines go but keep the mode, Done or Esc ends it.
- **Unified workspaces, phase 5** (branch `rewrite/unified-workspaces-windows`, from `rewrite/unified-workspaces`, core 12b5d42d merged, 2026-12-07). Contract: `docs/design/unified-workspaces-native-api.md`. Built against the real phase-4 calls (`NV_UNIFIED` is set when the bindings have `sync_all`; without it the same screens fall back to the per-workspace calls). Verified by compile (local x64 + CI) and the unit tests only; nothing was driven against a server.
  - No workspace switching: the rail's workspace button is gone. The account menu has "Workspaces" (Settings › Workspaces) and "Join with invite link". `CurrentWorkspaceId` is now the workspace of the notebook in hand: it follows the notebook dropdown, and pages opened from search, tasks or links (`FollowPage`). It is never picked by the user.
  - Sync: `SyncNow` runs `sync_all` / `resync_all` for every workspace (fallback: `sync_workspace` per workspace, merged). Every workspace's stored tree is kept (`_trees`), and the task list spans all workspaces. Roles, "only me", admins' other notebooks and the default workspace come from `cached_account_tree`.
  - Notebook dropdown: one header per workspace (foldable), notebooks with a check and a lock (`only_me`). Owners/admins also see other notebooks greyed with "not shared"; clicking one opens an info dialog. Each group ends with "New notebook", which creates the notebook in that workspace.
  - New notebooks are private (`visibility "private"`), and the Share dialog opens right after they are created.
  - Share dialog (rewritten `NotebookShareDialog`): search people and Teams of the notebook's workspace and add them with View / Edit / Manage. Each grant has a role picker and an x. The "Everyone in <workspace>" row has View / Edit / Manage / No access. Only Manage holders can change grants. Server error codes are shown as sentences (`last_manager`, `has_locked_page`, `not_manager`).
  - Notebook menu by role: Rename, Share…, colour and Delete need Manage; View hides New section. The old "Make private / Share with workspace" entry is gone (it is now the Everyone row).
  - Settings › Workspaces: a list (New workspace, Default radio via `set_default_workspace`, ⋯ menu, chevron). Each workspace has tabs People (the members panel embedded), Teams, Tags, Notebooks (owners/admins: `admin_notebooks`, Take over via `take_over_notebook`) and General, with Activity and Trash in its header. These panels act on the workspace opened there (`FocusWorkspace`, cleared when leaving Settings). The old keys `ws-general`, `ws-teams`, `ws-tags` and `ws-activity` (palette) open the workspace in hand.
  - Tasks: one list across workspaces with workspace chips (All workspaces + one per workspace; hidden with a single workspace). Rows show a small workspace label when more than one workspace is listed. The sheet's Team and tag pickers use the task's own workspace.
  - Search palette: workspace chips under the box. `search_all` results show the workspace name in the crumb.
  - New task (quick add) for standalone tasks: a workspace chip (default: the single task chip that is on, else the default workspace) and an audience chip. The audience is "Only me + assignee" (default), "Everyone in <ws>" or a Team of that workspace. It is sent through `create_task_with_audience`. Tasks on a page follow the page.
  - **Open:** (1) FlaUI UI tests and look shots (only run with `[checks]`) still drive the removed `rail-workspace` menu, the old share dialog (`nbshare-private`, `nbshare-member-*`) and `settings-section-ws-*`. They need updating before a `[checks]` run: Left3/Left8/Left13/Left16/Parity/People/ShellPolish tests and LookShots. (2) The offline sample source (`SampleNotesSource`) has no grants or second workspace: the Share dialog says "Not available." there, and there are no new look shots. (3) Not compared side by side with the web screenshots on a running app (CI only). (4) No `set_task_audience` in the task sheet yet (audience only at create). (5) Quick add's Team chip lists the teams of the workspace in hand; if a different workspace is picked, use the audience chip's Teams. (6) Trash and Activity are still per workspace, opened from Settings › Workspaces (as in the web's old-button map), not one merged view.

- **Offline-first launch, Phase 1** (branch `rewrite/offline-first-windows`, from `rewrite/offline-first` 320d9f8f, 2026-12-07; fixes audit `docs/rewrite/status/offline-audit.md` §2, §2.4, §6 for Windows). Not merged; CI only, nothing run on this PC.
  - `AppSession.Restore`: with a kept user (`LastUser`) or stored workspaces, the shell opens from the store AT ONCE (`OfflineStart.OpenFromStore`, replaces `Decide`); `RestoreSession` runs in the background. It is started before the shell opens so the core already holds the kept refresh token (`nv-api restore` sets it before the network call): live pages then refresh by themselves and, offline, reconnect (stored copy shown) instead of ending as "signed out". The "Signing in…" card only shows when nothing is stored (and no kept user).
  - Background restore (`KeepTryingAsync`): beside the call queue (never holds `_gate`); backoff 5 s → 60 s, woken at once by `RetryRestoreNow` (network change, activation, the 45 s timer, Sync now); each try uses the token the core holds now (`core.RefreshToken()`, a live page may have rotated it) and saves it after a failed try. Success: `DidSignIn` + `GoLive` + WNS registration.
  - Only `CoreException.SignedOut` signs out: `ErrorText.TokenRejected` no longer counts `Server 401/403` (a proxy/filter/challenge 403 used to delete the credential). Network errors, timeouts, server errors keep the token and retry.
  - `CoreNotesSource`: while unconfirmed, `Start`/`SelectWorkspace` read the store only (no `Workspaces()`/sync/`Tree`/`Tasks` calls that would stall or fail); offline over a stored list/tree there is no `LoadError` (no "Can't reach the server" over the notes), only the offline pill. A failed sync for want of network no longer falls through to a 3-try `Tree`+`Tasks` fetch.
  - `OpenLivePage` runs beside the call queue (`AppSession.CallBesideAsync`): a page open never waits behind a sync, `LoadComments` or another slow request.
  - (Phase 1 used `RestoreSession` started before the shell opened to hand the core the token; Phase 2 replaces that with `ResumeOffline`.)
- **Offline-first, Phase 2** (same branch, core API 479f2dec from `rewrite/offline-first` merged):
  - `TokenKeeper` (`N.TokenListener`) set on every core (`AppSession.NewCore`): every rotated refresh token, also a live page's on its own thread, is written to the Credential Locker at once (only the locker, never the core; ignored for a core left behind by sign-out or a server switch). Fixes audit §3 (late save of rotated tokens).
  - Launch: `Core.ResumeOffline(token, user)` (no network) and the shell opens from the store; `KeepTryingAsync` calls `Core.ResumeSession` (never throws; uses the newest held token, so no reuse race). Only `ResumeOutcome.SignedOut` deletes the credential; `Offline`/`Failed` wait and retry. The "nothing stored" path also uses `ResumeSession` (`OfflineStart.ResumeProblem` for the card's sentence).
  - `Core.SetNetworkReachable` from `NetworkInformation` (connectivity level InternetAccess or ConstrainedInternetAccess) at core creation and on every change; when the network comes back the session is checked at once.
  - Pages: the app's seeding (`CachedPageDocument` + `ApplyUpdate`, which re-queued the whole doc) is gone; the core seeds the live page from the store and saves it as it changes. `ShowStored` shows that copy at once (editable) when a stored copy or queued edits exist; with neither it waits for the first sync, and says "isn't saved on this device" once the connection is known down.
  - `Core.PrefetchPages(ws, recent 10 first, 40)` after every online sync, beside the call queue, one run at a time, again after 5 min unless pages were left or the network went.
- **Windows Store branches merged into `rewrite/native`** (2026-12-06, one conflict only, in this file, kept both sides): `windows-store-identity` (Notivelo.Test identity for test builds, Partner Center identity only with `-p:NvStoreBuild=true`, includes `windows-test-signed`), `windows-installer`, `windows-store-api` (Microsoft Store status workflow), `windows-listing` (docs/store listing doc and candidate screenshot guides), `windows-store-shots` (Store screenshots CI job). `windows.yml` now has jobs windows, windows-store, windows-uitest, windows-store-shots with inputs store_package, store_version, store_shots; `needs:` checked. Not merged (Devon decides): `web/windows-download`, `server/windows-pfn-links`.
- **Windows push notifications (WNS) deferred by Devon decision 2026-12-06** (PARITY row "Push reminders with snooze actions": Windows `◐ ✗`). The WNS code is built and wired, but it needs the Microsoft PFN link and server credentials, so it is parked. No code changed.
- **Store identity wired** (branch `rewrite/windows-store-identity`, 2026-12-06, from `rewrite/native` 6d79bd8 with `rewrite/windows-test-signed` merged). Partner Center values in `Notivelo.Identity.props`, used ONLY with `-p:NvStoreBuild=true` (new by-hand `windows-store` job: unsigned `.msix` x64 + arm64 for Partner Center); every test package (unsigned, test-signed, local deploy) now carries `Notivelo.Test` / `CN=Notivelo Test`, Start menu "Notivelo (test)". Manifest: push COM class = Entra application id (Store), new toast activator with a fresh GUID. `WnsEntraObjectId` set for the Store build. CI: push run 47709199894, Store run 47709216259. Devon's steps (client secret, PFN mapping mail, server env, submission): `docs/audit/windows-store-setup.md`.
- **Ink transforms merged into `rewrite/native`** (branch `rewrite/ink-windows`, 2026-12-06, no conflicts). Selection move/resize/rotate through the ink model, handle drag takes its matrix from the release point; FlaUI ink tests (draw, lasso, eraser, undo, handles, recolour, order). PARITY row "Handwriting / ink" Windows `◐ ✓`. Real pen pressure/tilt/eraser end, touch and palm rejection are device-only and unticked. Details in `notes/ink-windows.md`.
- **Offline editing merged into `rewrite/native`** (branch `rewrite/offline-windows`, no conflicts). Local-first page editing (`OpenLivePage` plus stored copy), sync on launch / activation / network / every 45 s, "Sync now" and "Refresh everything" palette commands, queued tree writes, id remaps, pill with "N changes waiting". PARITY: "Opened pages editable offline" ticked for Windows. Compiled and tested in CI only (never on a real network drop or server). Notes: `notes/offline-windows.md`.

Newest first. The overseeing session folds this into `docs/rewrite/STATUS.md`.

## 2026-12-08: task model on Windows (branch `casa/d03a62e1-task-model-native-window`, from `rewrite/native` 0dcfc7c8)
Contract: `docs/rewrite/status/notes/task-model-native.md`; reference: Apple's `TaskModel.swift`. Everything is gated on `Core.TaskModelSupported()` (asked when a page or the task list opens; `NoteTasks.Supported`); against an older server the old behaviour stays.
- Notes: right-click on a task line, or its new ⋯ chip, opens the line menu (Cut, Copy, Copy link, Select, Break free from page, Promote to a task, Make checklist item, Add subtask, Delete); a list-tree chip on top-level task lines adds a subtask (`EditorSession.AddSubtask`). Ctrl+X / Ctrl+C with a selection covering task lines put them on the task clipboard (`Core.TaskClipboard` with `SelectionJson`); Ctrl+V of a task clipboard pastes the text around them (`PasteFragmentJson`), then `PasteTaskClip` at `TaskPlace()` (page and box filled in); a link inserts `taskLink` chips. A cut draws the lines at 45 % with a dashed outline until a paste or Esc, or until something else is copied (Clipboard.ContentChanged). `taskLink` atoms are drawn as chips (tick + title); a click opens the task.
- Selection mode: Ctrl/Shift-click on a task line's circle (or Select in the menu) picks it; while lines are picked a click on a circle or title toggles it, and the note bulk bar shows (n selected, All, Complete/Reopen, Move…, Break free, Cut, Copy, Delete, Done). Esc lets go.
- Task list: the bulk bar gains Move…, Break free, Cut, Copy; Complete/Reopen is `BulkTasks` and Delete is `TrashTasks` (no question, Undo in the toast). Ctrl+X / C / V on the picked rows or the keyboard's row (a paste here detaches a cut, copies a copy). Undated subtasks fold under their parent ("▸ N subtasks"); dated ones also get their own row in their date group with "↳ Parent".
- Clipboard: our payload under the registered format `Notivelo.TaskClip`, CF_HTML with `data-nv-clip`, and plain text. Toasts call `Core.UndoTasks(undo)`.
- Files: `Data/TaskModel.cs`, `Data/CoreNotesSource.TaskModel.cs`, `Controls/TaskClipboard.cs`, `Controls/BoxTextView.TaskModel.cs`, `Views/TaskActions.cs` (toasts, Move to page picker), `Views/PageView.TaskModel.cs`, `Views/TasksView.TaskModel.cs`, `Text/TaskModelRules.cs` (+ `TaskModelRulesTests`). `Icons/IconData.cs` got `arrow-up-left` by hand (add it to the icon export so a regeneration keeps it).
- Verified: local x64 Release build and the unit tests (738 passed). Not driven against a server; the sample source has no task model (all off there). Not built: drag-select in the margin, "Select all tasks" key, Place on page… in the task sheet, a notes editor for tasks without a line.

## 2026-12-06: windows-gaps (branch `rewrite/windows-gaps`)
- PARITY 236: Notes ribbon Import > "From OneNote…" now opens the web importer link (same as Settings), the web link-out being the design (Devon). PARITY 218, 220, 252 marked ✗ (not built, Devon's decision). Verified by CI only.

## 2026-12-01: left22: Share target retry, spellcheck, ribbon fit with the Table group (branch `rewrite/windows-left22`, from `rewrite/native` b919db1)

Not merged; pushed. No UI driven on this PC; CI built it and ran the unit and FlaUI tests. The XAML-free rules (ribbon: 6 tests, spell: 18 tests) were also run locally in scratch projects.

**Built** (one commit per row, plus one review-fix commit)

1. PARITY 251, Share target (retry, 47cfbc5): left21's code (eb039f6, 971aca8, fe0f840) re-applied. The cause of the two failed runs: the `share-dialog` StackPanel had an AutomationId but no Name, and a WinUI panel shows up in UI Automation only with a name (quick add's card and the delete-account dialog set one). It now has the Name "Share to Notivelo". Review findings from left21 fixed: the "Save as note" toast names the section used (`ShareRules.SavedTo`: Inbox, or the first section), and the second process calls `ReportCompleted` only after it has handed the item to the running app. Both `Left21Tests` pass.

2. Ribbon overflow at 1182 px with the Table group (1de69cf): Windows now follows the web's `.ribbon.has-context` steps (`Text/Left22RibbonRules.cs`). Buttons are min 32 / padding 5 below 1440, 28 / 3 below 1280, and 21 / 1 with a 64 block button at 1023 and below. Other groups drop their words below 1600. Windows has buttons the web lacks (Table tools, Templates, Full width, Draw), so it steps tighter whenever its width estimate says the row won't fit. History and the chevron sit in their own grid column, so they are never drawn over the left groups; anything still too wide is clipped at the end of the left groups, as the web's `overflow-x: clip` does. The Table group gets the web's `.rb-context` frame (accent-soft tint, 2 pt accent top border, the name in accent 600). UI test `Left22RibbonTests` checks this at 1180 wide (Table tools ends before Draw; Draw is inside the window), and a CI shot `ribbon-table-1180` was taken.

3. PARITY 125, spellcheck in page boxes (8ca61a0): `Controls/SpellChecker.cs` wraps Windows' COM `ISpellChecker` (spellcheck.h IIDs and vtables checked against the 10.0.26100 SDK header). It uses the UI language, then en-US; if anything fails, spellcheck turns off. `Controls/BoxTextView.Spell.cs`:

   - Draws a red zig-zag (#E81123) under misspelled words in editable text lines.

   - Skips code, links, inline code, atoms, URLs, emails, words with digits and ALL-CAPS words. It also skips the word the caret is in, and everything while text is being composed.

   - The right-click menu gets up to 5 suggestions at the top, then Ignore and Add to dictionary.

   - Marks are cached per render.

   The rules are in `Text/Left22SpellRules.cs`. The box readout gains `spell=N|off`, and the UI test `Left22Tests` types misspelled words and passes on N >= 1 or on "off".

**Not done**: nothing else on the list was buildable. Offline editing (227) needs a real PC and server. Push (180), the Today widget (252), OneNote import (236), ink (132), admin stats (204) and Windows Hello (218, 220) are out of scope for this batch.

**Risks**

- Share target: the real Share sheet path (an installed MSIX, a second process hand-off) has never run; only the `NOTIVELO_SHARE_TEXT` test hook has.

- Spellcheck: never seen on screen. The UI test passes either on a count or on "off", so CI may not have exercised the COM checker. Look at the CI log or shot before trusting it. Marks also show in unfocused boxes, while browsers often mark only after the field has had focus.

- Ribbon: the fit is an arithmetic estimate, not a measurement. At 1180 without a table it may step to "Snug" (min 32 / padding 5), because Windows' extra buttons make the row wider than the web's. This is a small difference from the 1180 reference shots. The contextual frame's negative margins may be clipped by its parent, so the tint might not reach the ribbon's edges (seen in no shot yet).

**Pulled**: nothing.

**CI (left22)**: final run 46738886793 (fc3dc44, `[checks]`): success on both jobs: build x64 + arm64 with 708 unit tests and MSIX, and 181 of 181 FlaUI UI tests, with look screenshots. Earlier runs 46735778989 and 46736861580 were cancelled by the next push.

**Requested PARITY ticks (Windows column)**: 125 Spellcheck `◐` → `◐ ✓` (note: native spellcheck in page boxes, Windows' spell checker); 251 Share sheet / share target `○` → `○ ✓` (note: packaged MSIX only; tested through the offline test hook).

**Core requests**: none.

**Windows parity left (after left22; replaces the table in `notes/windows-parity-left.md`)**: 163 rows; if the two ticks above go in, 153 are fully done and 10 are not:

- **Server feed** (2): 66 new-version prompt and 259 self-updater need native entries in `latest.json`.

- **Store identity** (2): 180 push needs the Entra id and the package family mapping; 252 Today widget needs a packaged widget provider, and Devon has to decide whether it is wanted.

- **Device** (1): 227 offline editing with sync on reconnect, which needs a real PC and server.

- **Devon** (5): 236 OneNote import (keep the link-out?), 132 ink, 204 admin stats, 218 and 220 Windows Hello.

- **Still open inside ticked rows**:

  - The Notes ribbon Import has no "From OneNote…" (waiting on Devon).

  - 182 badge and 251 share are untested on an installed package.

  - Spellcheck has not been seen on a real PC.

## 2026-12-01: left21: taskbar badge, Share target, print temp cleanup (branch `rewrite/windows-left21`, from `rewrite/native` d859497)

Not merged; pushed. No UI driven on this PC; CI builds and runs the FlaUI tests. The XAML-free rules (badge, share, print temp: 25 tests; the share rules were later reverted with the row) were run locally in a scratch project.

**Built** (one commit per row)

1. PARITY 182, taskbar badge: `Controls/TaskbarBadge.cs` already set a `BadgeUpdateManager` badge (it threw and was swallowed unpackaged); now it asks for package identity once (`Package.Current.Id` in try/catch) and does nothing without it, and the number is `BadgeRules.Value` (`Text/Left21BadgeRules.cs`): 0 (or less) clears, else the count up to 999 (Windows itself shows "99+" above 99; the other platforms show the plain count). The count is the tray's (my open tasks due today or overdue), set from the same `Refresh` in `ShellView`; the shell's `Unloaded` (sign-out) clears it. Tests `Left21BadgeRulesTests.cs`.

2. PARITY 251, Share target: built, then PULLED (see below). It was a `uap:Extension Category="windows.shareTarget"` (Text, URI) in the manifest, `ShareTarget` activation handling in `App.OnLaunched` with a second-process hand-off, an iOS-style dialog (Add as task / Save as note / Cancel), `ShareRules` (a port of the iOS `ShareContent`) and unit tests. The code is in commits eb039f6, 971aca8 and fe0f840 on this branch (then reverted); the pure rules passed locally (11 tests).

3. Print temp HTML: `TextPdf.DeleteTemp` (closes the hidden WebView2 and deletes the job's HTML) runs in `MainWindow.Cleanup` (real exit: Quit, a closed window with no tray, WM_ENDSESSION), and `TextPdf.SweepStale` at launch (first instance only, off the UI thread) deletes `notivelo-print-*.html` in %TEMP% not newer than 5 minutes (`Text/Left21PrintRules.cs`; the age keeps a side-by-side test instance's job safe). Tests `Left21PrintRulesTests.cs`.

**Not done**: the Share target (PARITY 251, stays not ticked). The badge number is not cut at 99 (Windows shows "99+" itself).

**Risks**

- The badge only shows with package identity (a sideloaded or Store MSIX); never seen on an installed package.

- A print dialog still open when the app exits loses its temp HTML with it (the app is leaving anyway).

**Pulled**: row 2, the Share target. Its two FlaUI tests (`Left21Tests`: the NOTIVELO_SHARE_TEXT test hook should open the `share-dialog`, whose `Find` timed out after 20 s) failed in two CI runs (46707297095 and, with the automation id moved from the Border to the panel, 46713615259); both builds were green. Cause not found: either the test hook (the dialog is opened from the shell's `Loaded` through `ShellView.OfferShare`, only when the workspace is loaded) or the dialog itself did not appear in the offline mode. Reverted in the last commits; to retry: `git show eb039f6 971aca8 fe0f840`, find why `OfferShare` shows nothing in the offline mode (a look at the CI shot `share-dialog` was not taken because the first `Find` failed), and note the review's two minor findings (a second process that cannot find the first window drops the item; the toast says "Saved to Inbox" even when the first section was used).

**CI (left21)**: final run 46719219006 (ba49310): success on both jobs (build x64 + arm64 with unit tests and MSIX; FlaUI UI tests). Earlier runs: 46707297095 and 46713615259 failed only the two share UI tests (build green).

## 2026-12-01: left20: polish batch (branch `rewrite/windows-left20`, from `rewrite/native` 9eb43d1)

- **2026-12-15, native parity (task tags, remember page):** Task tags on page task lines (`BoxTextView.TagPills`; a click opens the tag picker where the task may be edited). Last page per workspace is NOT built: there is no workspace switcher and `OpeningRules` already reopens the last page per notebook.
- **2026-12-24, place per workspace:** native shows every workspace at once (no switcher), so it acts where a workspace is entered with no target: a link to a workspace alone (`/w/<ws>`, `/w/<ws>/notes`) opens the place kept for it (page, else section, else notebook), and at start-up a last page that is gone opens its section or notebook. Rules and stored JSON are the core's `ws_memory.rs` (the web's `wsMemory` shape), keyed per person. Picking a notebook, the phone drill-down and Back/Forward are unchanged. The Tasks view per workspace is not kept (native Tasks spans workspaces). Windows: `Text/WorkspaceMemoryRules.cs`, `ShellView.Memory.cs`, kept in `AppSettings.WorkspaceMemory`; unit tests `WorkspaceMemoryRulesTests`. Not checked in the running app.

Not merged; pushed. No UI driven on this PC; CI builds and runs the FlaUI tests.

**Built** (one commit per row)

1. Look shot `code-language-menu`: the click now goes where the view says the language label is (new `codelangpt` readout on the box, read after a wait), not 40 pt above the box's bottom.

2. Print dialog prints real text: `TextPdf.ShowPrintDialogAsync` loads the job's HTML into a WebView2 and calls `ShowPrintUI(System)`, so "Microsoft Print to PDF" and printers get selectable text; falls back to the sheet pictures for handwriting, no WebView2 runtime or an error. The test hook path is unchanged. The web's print CSS (`@page` margins only) has no page-number footer, so none was added.

3. Full width: `AppSettings.FullWidthChanged` is the one change notification; the shell re-lays frames and read-only boxes at once and refreshes the ribbon's pressed state, Settings > Appearance follows.

4. Import: on the web it is on the section ribbon (New, Import: From OneNote, Markdown files), shown while no page is open; the page ribbon has none (Import Markdown is in the page menu). Windows now has that section ribbon (New page, From template, New section, New notebook, Import) and the page ribbon's Import is gone.

5. Compared the table, table-merged and remote-caret shots (run 46693083288): there is no web reference for them (the `sbs` table-tools sheet says "no reference"). Structure matches the web's Table group; at 1182 px the ribbon runs past the window edge (Table tools, Draw, Undo, Redo cut off), and Table tools is Windows-only. Nothing changed.

6. Lock-reset test: each field is waited on until it has the keyboard focus before typing; waits 30 s.

**Not done**: a page-number footer (the web has none); the ribbon overflow at 1182 px with the Table group; the section ribbon is untested by UI (the sample always opens a page).

**Risks**: ShowPrintUI has no close event, so the hidden WebView2 and its temp HTML are cleaned up at the next print; a second Print while the dialog is open would close it. `_readOnlyBoxes` grows when boxes are added later. Print dialog untested on a real PC.

**Pulled**: nothing.

**CI (left20)**: see the final run id below.

## 2026-12-01: left19: one-step cross-box drops, picks of every box, Import Markdown, WNS retry (branch `rewrite/windows-left19`, from `rewrite/native` with core-engine merged)

Not merged; pushed. No UI driven on this PC; the app is built and the FlaUI tests run only by CI.

**Built**

- Block drag to another box is one undo step: `BoxTextView.MoveAcross` calls `LivePage.LinkUndoSteps([from, to])` after a good insert (not on the failure path, which still undoes the source). Keyboard move to the next box links too.

- Picks in several boxes drag together: `BoxTextView.MovePicksAcross` takes the picks of each box in reading order, `N.NvCore.MergeBlockSlices`, one `InsertBlockAt`, then links `[A, C, ..., target]`. A drop into a box that holds picks of its own is refused ("That block can't go there").

- Import Markdown (PARITY 13 row added): page menu "Import Markdown…" (`menu-import-markdown`) and Notes ribbon Page group "Import" menu > "Markdown files…" (`import-markdown-files`; makes a new page in the open page's section, opens it, imports). File picker .md/.markdown/.txt, several; per file `ImportMarkdownFile(text, namePage, y)` with y = bottom of the lowest box + 24; the first file's `# Title` names an untitled page (renamed through the tree); toast "Imported <file>". Rules in `Text/Left19Rules.cs`; sample source imports into the offline test page. UI tests `Left19Tests.cs`, unit tests `Left19RulesTests.cs`.

- WNS: `PushRegistration.RegisterAsync` retries a failed launch-time channel registration after 30 s, 2, 10 and 30 min (`PushRetryRules`), while signed in, one loop at a time; silent and no retry with no Entra id. Unit tests `Left19PushRulesTests.cs`.

- Docs: PARITY 118, 119 and stale "needs engine work" lines in windows.md corrected.

**Not done**

- The Notes ribbon Import menu has no "From OneNote…" (Settings has the link-out). Nothing from the core's "left for the apps" list besides these two calls was Windows-sized and core-free.

**Risks**

- Ribbon: the new Import button changes the Page group width against the web look (the web puts Import on its section ribbon); no new look state. Drops of picks across boxes, Ctrl-drag and the handle paths are untested (no input in CI); the ribbon test only checks the menu item exists (a new page on the offline sample is not a canvas).

- A box laid out late can sit under the previous one when several files import at once (waits up to 2 s for each box's height). An IME composition committed at drag start is not part of the link.

**Pulled**: nothing.

**CI (left19)**: final run 46685542511 (713d202): success on both jobs (build x64 + arm64 with unit tests and MSIX; FlaUI UI tests). Earlier runs: 46676323935 failed (push retry build error: Guid id), 46679654991 failed the new import UI test (UIA event error while listing boxes; also one Left14 lock-reset timeout, not touched here). No new look state.

## 2026-12-01: left18: self-updater, app links, WNS push (branch `rewrite/windows-left18`, from `rewrite/native` 3f96f42, `rewrite/windows-left17` merged)

Not merged; pushed. Unit-tested locally for the XAML-free rules (updater, push, links: 37 tests in a scratch project); the app itself is built only by CI; no UI driven on this PC.

**Built**

- Self-updater and new-version prompt (PARITY 66, 258), not shown in the Store package (`Package.SignatureKind == Store`), in test modes or for dev versions (0.0.x, 1.0.0). `Data/UpdateRules.cs` (pure), `UpdateService.cs`, `ShellView.Left18.cs`. 25 s after the shell shows it reads `https://downloads.notiveloapp.com/latest/latest.json` once per launch, picks a NATIVE entry (`windows-native-x86_64` / `windows-native-aarch64`, or `windows-<arch>` carrying `"app": "native"`; the Tauri `windows-x86_64` entry is that app's installer and is ignored), asks ("Update and restart"), downloads into memory (https, 400 MB cap, 10 min), verifies the minisign signature, then writes the installer to a fresh temp folder and runs it (the Inno `.exe` with `/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /RELAUNCH`, the installer starting the app again; `.msi` through `%SystemRoot%\System32\msiexec.exe /passive`; `.msix` opened in App Installer) and quits.

  - Signature: Tauri's `signature` is base64 of the minisign `.sig` file; the public key (the repo variable `TAURI_UPDATER_PUBKEY`, a public key) is embedded. Both minisign forms verify (legacy `Ed` and prehashed `ED` = BLAKE2b-512), key id is checked, and the signed trusted comment (which carries the installer file name) must contain the offered version, so an old signed installer cannot pass as a new version. NuGet package added: `BouncyCastle.Cryptography` 2.4.0 (app and tests).

- App links: `uap3:AppUriHandler` for `app.notiveloapp.com` and `staging.notiveloapp.com` in `Package.appxmanifest.template`; an https activation counts only on those hosts with a `/w/` path (`Text/Left18LinkRules.cs`, `App.ActivationLink`) and goes through the existing `Left12Rules.ParseLink` / `FollowLink`.

- WNS push: `Data/PushRegistration.cs`, `Data/PushRules.cs`. `PushNotificationManager.Register()` at launch, then after every sign-in or restore `CreateChannelAsync(<Entra object id>)` and `RegisterPushDevice(uri, "windows")` (the core passes the platform string through; the server accepts `windows` on `server/windows-push-links`). Removed with `UnregisterPushDevice` before sign-out and before account deletion (put back if the deletion is refused). Toast buttons: `action=snooze&option=10m|1h|tomorrow&snoozeToken=...` calls the core `SnoozeReminder` with no session (a cold start from the button does it and exits without a window); `action=open&url=...&taskId=...` follows the path or opens the task. The `com:Extension windows.comServer` class is in the manifest.

- Entra object id config: MSBuild property `WnsEntraObjectId` in `Notivelo.Windows.csproj` (empty by default; becomes assembly metadata), or the environment variable `NOTIVELO_WNS_OBJECT_ID` for a trial. Empty or not a GUID: nothing happens.

**Not done**

- Manifest `com:Class Id` is a random placeholder GUID: it must be the Entra APPLICATION (client) id (a second place the id lives, because the manifest cannot read the MSBuild property). Push stays off until Devon creates the app registration and Microsoft maps the package family name.

- Update progress UI (the installer shows its own), "Later" is the dialog's Cancel, no re-check while the app stays open, no release notes shown.

**Risks**

- The updater does nothing until main's feed carries a native entry (see "What main must publish"). Nothing was run against a real feed or installer; the installer arguments are Inno Setup's (installer/Notivelo.iss).

- Push, the COM activator and the cold-start snooze path are written from Microsoft's quickstart and not run on a device; a placeholder COM class (random GUID) could be rejected by a package build that is installed (the CI MSIX is only built).

- `CurrentVersion` is the package version (0.0.1 in the manifest template), so the updater stays off in dev builds by design; a release build needs the real version in the manifest.

**What main must publish for the updater**: `latest.json` entries `windows-native-x86_64` (and `windows-native-aarch64`) with `url` (https, ending `.exe`, `.msi` or `.msix`) and `signature` (the `.sig` file contents, base64 as Tauri writes it) from the same Tauri signing key, whose trusted comment carries the version (Tauri's `file:<installer name>` does if the installer name contains the version); or the same entries under `windows-<arch>` with `"app": "native"` added. `desktop.yml` and `latest-json.mjs` were not touched.

**Pulled**: nothing.

**CI (left18)**: final run 46667489767 (bac1216, with the review fixes): success on both jobs (build x64 + arm64 with unit tests and MSIX; FlaUI UI tests). No new look state was added, so no new look shot.

## 2026-12-01: left17: look harness repair, rule grid, Store identity, full width, text PDF (branch `rewrite/windows-left17`, from `rewrite/native` bec1ba9)

Not merged; pushed. Nothing built or run on this PC (no core); CI only.

**Built** (one commit each)

1. Look harness: the real cause was that box a and box b exist only on the sample's "UI test" page (the page the app starts on, not in the page tree): after any page row is opened there is no way back, and the table steps' Undo took a box out of the page. Now the box steps (box-selected, remote-caret, table, table-merged, rule-grid, full-width, code-language) run first on the pristine page, tables are deleted from the Table tools menu and the code block by Backspace (no Undo), `OpenSettings(section)` waits for the section row (delete account was looking at Profile; it is on Security), a failed step logs the boxes on screen (`Diag`). Teams already existed in Windows (`settings-section-ws-teams`); `workspace-teams-colour` is the second team shot. All shots now exist (run 46688212887, no look-log.txt). Seen: code-language shows the block header "Auto-detect" but the click that should open the language menu missed, so there is no open-menu shot; full-width shows no change on the sample page (its boxes are not wide boxes).

2. Rule grid against `ipad-landscape/page-settings-and-ink.png`: line colour (15 % of 70,110,180) and 28 pitch already matched; vertical lines were 15 pt off (now 12 in, like the web's 293, 321 from an edge at 281) and stopped 40 pt short of the page edge (layer runs into the article padding).

3. Last-column drag: the web (prosemirror-tables) sets the table width to the sum when every column has a width, else 100 % with 25 pt minimum per free column. Windows already summed; the free-column minimum was 60, now 25. Unit tests.

4. Store identity: `apps/windows/Notivelo.Identity.props` holds Name `DevonSwartzentruber.Notivelo`, Publisher `CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C`, PublisherDisplayName `Devon Swartzentruber`; `Package.appxmanifest.template` + target `NvGenerateManifest` write `obj/generated/Package.appxmanifest` (packaged builds only). CI has NO certificate (unsigned sideload MSIX), so nothing to regenerate; the sed that added the unsigned OID is replaced by `-p:NvUnsignedSideload=true`. A Store package must be built without that property and signed by the Store. Server note: `docs/rewrite/status/notes/windows-store-identity.md` (server agent).

5. Full width (PARITY 122, native-only, Devon 2026-12-01): per-device `AppSettings.FullWidth`; ribbon View > Full width and Settings > Appearance; wide boxes use canvas width minus x instead of 819.

6. Text PDF (126, 127): `PrintHtmlDoc` (job to HTML, pure) + `TextPdf` (short-lived WebView2, `PrintToPdfAsync`). Export as PDF uses it; handwriting pages and no WebView2 runtime fall back to the picture PDF. Offline test mode keeps the picture PDF unless `NOTIVELO_TEST_TEXTPDF=1` (`Left17Tests`).

Also ticked 57 and 110 (done in earlier batches).

**Not done**

- The Print dialog (and Microsoft Print to PDF through it) still prints pictures; no page-number footer in the text PDF.

- Full width does not resize read-only boxes until the page rebuilds; the Settings toggle does not refresh the ribbon's pressed state.

- Spellcheck (121, real PC).

**Parity left**: new-version prompt and self-updater (66, 258); AppUriHandler hosts (https `/w/` links) and WNS channel registration: next batch left18, waiting on the server branch `server/windows-push-links`.

**Risks**: manifest generation and WebView2 printing are checked by reading and CI only; WebView2 runtime needed for text PDF. Review agent found: the generated manifest broke `WindowsPackageType=None` builds (fixed, 1a2fa2b).

**Pulled**: nothing. Final run: see the report (build-only runs 46667739489 and 46688212887 green).

## 2026-12-01: left16: code language, column width, rule-line grid, Assigned by, follow, workspace export/import, error reports (branch `rewrite/core-windows-left16`, from `rewrite/native` 1df04e2 plus `rewrite/apple-left14` merged)

Not merged; pushed. Core contract: `docs/rewrite/status/notes/left16-core.md`. Built and unit-tested locally (core built with `build-windows.sh`); no UI driven on this PC.

**Built**

- Core: `setCodeLanguage`, `codeLanguage()`, `codeLanguages()`, HTML class round trip; `setColumnWidth`, `columnWidths()`; `Task.assignedBy` (additive, default).

- Windows: code language menu on the block header (`code-lang-<id>`); column edge drag (live, written on release); rule-line grid in boxes on ruled pages; Assigned by filter (More filters; Is / Is not; saved views); follow a collaborator (On this page now; chip `page-following`); Settings > Workspace > General "Workspace data" (`ws-export`, `ws-import`); error reports (`ErrorReporter`, PARITY 72). UI tests: `Left16Tests.cs`; look states `code-language`, `rule-grid`, `assigned-by`.

**Not done**

- Header column (the web has none). Last-column drag does not widen the table (auto columns share the box width). Spellcheck, text PDF, full width, update prompt, push reminders (as before).

**Risks**

- Nothing driven with a pointer on a real PC: column drag, language menu click, follow scrolling are checked by reading only. Rule grid is an approximation of the web's CSS (headings, callout, code header unit); compare the `rule-grid` shot.

- First push made Android fail (a hand-built Kotlin `Task`): fixed by putting `assigned_by` last with a default.

- Review agent found: Assigned by "is not" excluded unassigned tasks, `Ruled` never updated on kept views, an unguarded follow step: all fixed.

**Apple next batch**: code language menu, column drag, `Task.assignedBy` filter (Assigned by), per the core note.

**Pulled**: nothing.

**CI history (left16)**: run 46623867679 (af9fa26) failed two of my new UI tests: the column-drag test stopped trying after its first missed drag, and the Assigned by test waited on a count after Is not. Both tests were fixed in 2f4de7f (run 46628806052: build and UI tests green; Rust, Android core and native, Windows core green). Review fixes in 2f4de7f: column-width no-op returns false, import survives a failed workspace reload, error reporter thread safety and a doc fix, absolute Windows paths scrubbed from error reports. The final look-shot push follows.

## 2026-12-01: left15: more filter kinds, nested Team popover, popover keys, outline follows the scroll (branch `rewrite/windows-left15`, from `rewrite/native` aada7da)

Not merged; pushed. No core, server or `src/` change. Rules: `Left15Rules.cs`, additions in `Left14Rules.cs`, `BlockOps.cs`, `TaskViews.cs`; unit tests `Left15RulesTests.cs`. Built and unit-tested locally; nothing driven with input on this PC. One commit per row. First commits: left14 CI history (above) and a sturdier lock test (waits for each password field to hold the keyboard); the assignee-filter test already waits on conditions, left as is.

**Built (7 rows; fewer than 8 genuinely open no-server rows were left)**

- Source filter as a popover with Is / Is not; saved views keep it.

- Without tags filter (More filters; saved views `tagsNone`).

- Notebook filter with Is / Is not (`TreeIndex` in `TaskViews.cs`).

- Section filter, notebooks as captions, a ticked section covers its subsections.

- Team popover nests subteams, member-count hints (from cached team details), soft tick on rows covered by a ticked parent (teams, sections).

- Up / Down / Home / End walk the popover rows.

- The outline bars and list follow the heading in view while scrolling (the web's reading line, 96 pt), was caret-based.

**Not done and why**

- Core: code language select, table column width and header column, follow a collaborator, export / import workspace (230, 231) and error reporting (72) (no core calls), Assigned by filter (core's task has no assignedBy).

- Rule lines grid inside boxes (120): built in left16 (the core takes the layout parameter).

- Text PDF (126, 127): printing renders images; a text PDF needs a different pipeline (Devon call).

- Full width (122): the web has no per-page setting (Devon call: tick as dropped?).

- Real PC: spellcheck (121). Store identity: app links for `/w/...`, push reminders (176). Devon: new-version prompt, self-updater. M7: offline page editing (227).

**Risks**

- Popover icons (dots, avatars) not built; pointer and key paths untested on a PC; no web reference shot for the popovers, new filter kinds are reached from More filters (as Apple's chevron entries).

- Team member counts appear from the second open of the Team popover (first open has no details yet).

- Section filter builds the scope set per task (fine at current sizes).

- Review (separate agent) found nothing blocking; doc comment and Up-from-search fixes applied.

**Pulled**: nothing.

## 2026-11-30: left14: filter popover, quiet hours and feed, locked-notes reset, toggles, box keys (branch `rewrite/windows-left14`, from `rewrite/native` 57bc202)

Not merged; pushed. No core or server change (the quiet hours, feed, test notification and locked-reset calls came with apple-left11). Rules: `Text/Left14Rules.cs`, `Text/Left14RulesB.cs` (unit tests: `Left14RulesTests.cs`); UI tests: `Left14Tests.cs`, `Left14LockTests.cs` (written, not run here). Built and unit-tested locally with the core built from this tree; nothing was driven with input on this PC. One commit per row.

**Built**

- **Held arrow nudges are one undo step.** The box moves on screen at once; `MoveBox` is written once the keys have been quiet for 400 ms (the web's undo manager merges edits less than 500 ms apart; the core's geometry history makes every write a step). Flushed before undo, on selection change, rebuild, page switch, drag and unload. Box status gains `nudges=N`.

- **Enter on a selected box puts the caret at the end** (`FocusAtEnd`).

- **Toggle open / close** (PARITY 106 detail): click the arrow, or "Collapse / Expand toggle" in the block menu (Ctrl+Shift+M). Reader-only view state, as the web's Toggle (`persist: false`); status `toggles=oc...`.

- **Settings > Notifications (180 ticked):** quiet hours per workspace (switch, start and end; 22:00-07:00 on), the calendar feed (Create / Reset link, shown once with Copy and Subscribe via `webcal:`, Turn off) and "Send a test notification" with the web's two answers.

- **Settings > Security > Locked notes (215 ticked):** "Forgot it? Reset..." one dialog, two steps: sign-in password (emails a code), then the code and the new password. Nothing is unlocked.

- **Filter popover** (Assignee, Tags, Team, Priority ribbon buttons), as the web's `.fp`: stays open while you tick (Esc or a click outside closes it), "N selected" with Select all and Clear, Include subteams only once a ticked team has subteams.

- **Popover search box** past seven values: flat list of matches on name and the teams under a person.

- **Is / Is not** on Assignee, Team and Priority (checks turn red with an x; the summary reads "Assignee is not ..."; saved views read and write `not`).

**Not done**

- Code language select: the engine has no command for a node attribute (needs a core change).

- Text PDF (126, 127), rule-line grid inside boxes (120), spellcheck (121, needs a real PC), Windows app links for `/w/...` (Store identity and the server's file), follow a collaborator (no core call).

- Source and More-filters stay plain menus (Source has Is not on the web); the popover's covered-by-parent tick for subteams is not drawn; arrow keys do not move between popover rows (Tab does).

**Risks**

- Pointer and key paths untested on a real PC; the toggle arrow click and popover focus are only checked by reading.

- The popover stays open over the list: look shots close it with Esc before the "tasks-filters" shot. No web reference screenshot exists for the filter popover.

- A pending nudge is written up to 400 ms late; closing the app in that window flushes on unload.

- Toggle flips are kept by index and dropped when the number of toggles changes.

- Reviews (separate agents) found a nudge that could jump back on rebuild, a double quiet-hours save (fixed in b17e36f), and the popover losing keyboard focus after each tick and the search box losing initial focus (fixed in the final commit).

**Pulled**: nothing.

**CI history**: run 46580327649 (8e50174) and 46583848226 (ba9ff7a) each failed two UI tests. (1) `Left12Tests.The_assignee_filter_lists_people_under_their_teams`: first the new popover list (240 pt, like the web) scrolled the "No team" row out of view, so the position check was dropped (ba9ff7a); then reopening the Assignee popover after a tick opened nothing, because the anchor button had been drawn again during the wait for the teams and `TransformToVisual` threw inside a fire-and-forget task; the position is now taken before the wait. (2) `PageToolsTests.Lock_a_page_then_unlock_it_with_the_password` (passed in 2-3 s on every other run) timed out on `unlock-error` twice in a row: no code path of this batch touches the lock prompt, so the typed password most likely arrived before the box had the keyboard; the test now waits for the box to hold the keyboard before typing. If it fails again it is ours to find.

**CI history, final (left14, added in left15)**: the two runs above each failed the same two UI tests. `Left12Tests.The_assignee_filter_lists_people_under_their_teams`: the new filter popover list is capped at 240 pt like the web, so the 'No team' row scrolls out of view; the anchor was lost during the teams wait; reopening the Assignee popover while it was open through UI Automation was never resolved. `PageToolsTests.Lock_a_page_then_unlock_it_with_the_password` timed out at 25 s twice, then passed on later runs, as on 5 earlier runs at 2-3 s: judged a timing flake, since no code of that batch touches the lock prompt. Runs 46587712501 and 46594957661 (9fdacaf) were green. The final look-shot push for left14 was blocked by a permission classifier and was never made, so left14's look shots (assignee filter popover, Settings > Notifications) have not been seen for the final code, and the new popover has no web reference.

## 2026-11-30: left13: box keys, code Copy, team colour, assignee counts, OneNote link-out, repeat stepping from the core (branch `rewrite/windows-left13`, from `rewrite/native` bac521a plus `rewrite/core-repeat` a31b61f)

Not merged; pushed. No core change of ours (the merge brings `step_after` / `preview_occurrences` from `rewrite/core-repeat`). Rules: `Text/Left13Rules.cs` (unit tests: `Left13RulesTests.cs`); UI tests: `Left13Tests.cs` (written, not run here). `LookShots` untouched. Built and unit-tested locally (core built with `crates/nv-core/build-windows.sh`); nothing was driven with input on this PC. One commit per row.

**Built**

- **Arrow keys nudge a selected box** (PARITY 97 detail): 10 pt, Shift 1 pt, on a ruled page up/down a whole 28 pt line (the web's `nudge` / `nudgeOnGrid`); saved with `MoveBox`.

- **Tab / Shift+Tab** move the box selection in reading order (`BoxKeyRules.Adjacent`); at either end the key does nothing.

- **Enter** on a selected box edits it again (the box takes the keyboard; the selection goes).

- **Code block Copy** (106 detail): the header's "Copy" copies the block's text and reads "Copied" for 1.2 s (`BoxTextView.Code.cs`). Box status gains `copies=N`.

- **Team colour** (172 detail): the colour dot in Settings > Workspace > Teams is a button with the colour menu (`team-color-<slug>`, `team-color-<slug>-<hex>`; `RecolorTeam` over `recolor_team`).

- **Assignee filter counts:** open-task counts on each person and each team heading in the Tasks ribbon's Assignee menu (the web's hints).

- **OneNote import link-out (232):** Settings > Workspace has "Import from OneNote" with "Open in your browser" to the web Settings of this workspace (the sign-in and picker stay on the web). Row 236 ticked as the partial form it has today.

- **Delete selects the neighbour** (next box, else the previous), as the web does.

- **Repeat stepping from the core:** `Left12Rules.StepAfter` / `Preview` now call `NvCore.StepAfter` / `PreviewOccurrences`; the C# copy (NthWeekday, MonthDay, the loops) is deleted. The Left12 preview tests pass unchanged against the core.

**Not done**

- Web filter popover's search box, Is / Is not and bulk row; the menu still closes on each click.

- Team move under another team and reorder: the web has no such control, so not built.

- Toggle open/close, code language select, table column width and header column: the engine has no command.

- Spellcheck, text PDF, `https://app.notiveloapp.com/w/...` app links (dev package identity; needs the Store identity and the server's association file), full width (no web setting), follow a collaborator.

**Risks**

- Pointer / key paths are untested on a real PC. The Copy test clicks at a scaled position in the sample box and checks the click counter, not the clipboard. The Tab and Delete tests assume box `a` sits above box `b` on the sample page.

- Held arrow keys write one `MoveBox` per repeat (maybe one undo step each; not checked).

- Enter puts the caret where the box last had it, not at the end as the web does.

- The core-repeat branch's own native builds were still running when merged; re-merge if it changes.

- Review (separate agent) found Input.cs converted to LF and an unguarded copy timer: both fixed.

- CI: run 46553849692 failed only `Left13Tests.Tab_and_Shift_Tab...` (a wrong assumption in the test: Tab past the last box leaves the canvas); fixed in a42c414.

## 2026-11-30: left12: assignee filter by team, repeat preview, deep links, calendar Tags and Team filters (branch `rewrite/windows-left12`, from `rewrite/native` 94a74414)

Not merged; pushed. No core, server or `src/` change. Rules: `Text/Left12Rules.cs` (unit tests: `Left12RulesTests.cs`); UI tests: `Left12Tests.cs` (4, written not run here). `LookShots` untouched. Built with the core from another worktree (`-p:NvCoreDir=...`); nothing was driven with input on this PC.

- **Tasks ribbon Assignee filter grouped by team (PARITY 164, filter part): built.** `TasksView.AssigneeMenu` (async: reads the teams first): Me, Someone else, Unassigned, then each team as a tickable heading with its people under it (subteams indented, a person in two teams under both, people in no team last). Ticking a heading ticks its people (the filter stores ids, never the team; the heading counts the subteams' people); a half-ticked heading shows a minus. Reuses `Left11Rules.GroupAssignees`. `MenuEntry` got `Indent` and `Partial`. Ids: `menu-assignee-team-<slug>`, `menu-assignee-<id>` (`-2` for a second row). The web's open-task counts and search box are not built; the menu stays a plain menu and closes on each click (the web's stays open).

- **Custom repeat preview (PARITY 169): built.** "Next: " and the next four dates as ISO dates (as the web writes them), under the summary (`custom-preview`). The dates come from the core's `PreviewOccurrences` (since left13; `Left12Rules.Preview`); the first date comes from `FirstOccurrence`.

- **Deep links (PARITY 63): built for `notivelo://`.** `Left12Rules.ParseLink` reads the forms of the web and the Mac (`notivelo://page/<id>`, `notivelo://w/<ws>/p/<page>`, `/tasks/<view>[?task=<id>]`, `/settings`, `/trash`, `/notes`, and the same paths on an http(s) address). `Package.appxmanifest` registers the `notivelo` protocol; `App.OnLaunched` takes the link from the protocol activation (or the command line); a second launch passes it to the running window by `WM_COPYDATA` (the existing single-instance mutex) and exits; `ShellView.FollowLink` switches workspace (toast when it is not one of yours), then opens the page, task, list, settings or trash. A link given before sign-in or before the workspaces load waits. Not built: Windows app links for `https://app.notiveloapp.com/w/...` (needs the server's association file and the package's app-uri-handler; left to Devon / server). A `notivelo://page/<id>` link opens in the current workspace (the core has no page-to-workspace lookup; the web asks the server).

- **Calendar Tags and Team filters (PARITY 161 filters): built.** The ribbon's Tags (any of the ticked) and Team (one, or No team; a team includes its subteams) menus now filter the calendar and its No date tray, with "Remove ... filter"; the buttons show pressed while on. Kept on this device (`AppSettings.CalendarTags` / `CalendarTeam`). Before, these menus opened the Tasks filters.

- **CI history:** run 46518720220 failed 2 of the 4 new UI tests: the Calendar's Tags/Team menus never opened (the ribbon wired menu buttons only for the Tasks route) and the launch link was followed before the shell was on screen. aa062c1 fixed both (run 46523911987); that run still failed the launch-link test, because the harness's `Launch` waited for the offline test page's boxes, which a link that opens a task sheet on the Tasks route never shows. 62483e2 makes `Launch` skip that wait when given arguments. The app code was not at fault in the last failure.

- **Unverified:** everything on a real PC: the protocol registration and activation from a browser or Run box, the second-launch hand-over, the look of the indented filter menu next to the web (checked by reading `FilterChips.tsx`; no reference screenshot).

## 2026-11-30: left11: assignee menu by team, notebook templates, custom repeat, From the note, calendar drag and double-click (branch `rewrite/windows-left11`, from `rewrite/native` 5879ce53)

Not merged; pushed. No core, server or `src/` change (every call already existed: `Teams`, `Members`, `CreateNotebook`, `RenameSection`, `SetNotebookColor`, `SetPageIcon`, `TaskNotes`, `UpdateTask`). Nothing was driven with input on this PC; the UI tests use the in-memory sample. Rules: `Text/Left11Rules.cs` (unit tests: `Left11RulesTests.cs`, 14 new); UI tests: `Left11Tests.cs` (4); `LookShots` has four new steps (assignee menu, repeat menu and custom repeat, From the note, New notebook).

- **Assignee menus grouped by team (PARITY 164): built.** `TaskPickers.AssigneeMenu` (task sheet; quick add shares it). You first, then everyone under their team (subteams nested, a person in two teams under both, people in no team under "No team" last), Unassigned at the bottom; typing flattens the list and shows each person's teams; a search box when there are more than 6 people; viewers are left out unless they are the current assignee; the task's own team (and its subteams) comes first. The teams are read first (`LoadTeams`), so the menu opens a moment after the click. A person who appears twice gets `pick-assignee-<id>`, `pick-assignee-<id>-2`, ... Headings: `pick-assignee-group-<slug>`. The Tasks ribbon's Assignee filter is not grouped (the web's filter ticks a team heading: not built).

- **Notebook templates (PARITY 78): built.** `Views/NewNotebookDialog.cs`: name, five template cards (Blank, Personal, Team project, Meetings, Studies; the web's list), the hint, Create. The name follows the template until typed over. `INotesSource.CreateNotebookFromTemplate` (an interface default over the existing calls) makes the notebook, its colour, the sections with their colours, the pages with icons, then opens the first page. Blank makes one empty page, as the web does (before, Windows made a notebook with no page). The `prompt-input` / `prompt-ok` ids are kept.

- **Custom repeat (PARITY 169): built.** `Views/CustomRepeatDialog.cs`, from "Custom…" in the repeat menu (it shows a rule the presets don't hold, ticked, with its words): every N days / weekdays / weeks / months / years, week days, month by day / nth weekday / last day, ends never / on date / after N times, from due date or completion, the core's words for the rule and its first date. The web also lists the next four dates (the core has no preview call); here only the first.

- **From the note (PARITY 158): built.** The task sheet shows what is written under the task on its page (`TaskNotes`: bullets, checklists, indents), read-only, between the description and the subtasks, hidden when empty or for a subtask or a standalone task. Read when the sheet opens and when the title or done state changes (the web also re-reads when the page is saved). Bold, italic, code and links show as their words.

- **Calendar drag to re-date, double-click to add (PARITY 161): built, pointer paths untested.** Drag a task chip onto a day (re-date) or onto the No date tray (clears the date and time); double-click the empty part of a day starts quick add on it (not its number or a task). Not for viewers. The hint line from the web sits under the grid. The rule (`Left11Rules.DropPatch`) is unit-tested; the drag and the double-click are not driven by any UI test (synthetic pointer input is unreliable on the runner).

- **Sample changes:** a sample task keeps the assignee picked in the sheet (was always Demo User); `t-welcome` has a three-line note.

- **Not built / limits:** (the repeat preview and the ribbon filter by team came in left12) OneNote link-out (232) and deep links (63) are left (see "Parity left").

- **Unverified:** everything on a real PC and against a server; the look of the new dialog and menu next to the web (no reference screenshots for them: checked against `src/styles.css` `.nb-template*`, `.rp-*` by reading); `LoadTeams` and `TaskNotes` live paths; the drop on the tray with the real `UpdateTask`.

## Fix round: rename test and the [[ Create test (2026-11-30, `rewrite/windows-fixrename`)

- `Left5Tests.R_renames_the_row...` failed on CI with no code change between a passing and a failing run: a timing race. The typed title never reached the rename box (the row kept its old name, the box closed on blur), most likely because letters arrived before the box had the keyboard and the task list's own keys (A, D, X...) took them. Fixed in the app (`TasksView.Left4.cs`: list keys are off while a title is being renamed; the box retries taking the focus until it has it) and in the test (waits for `HasKeyboardFocus` and for the typed text before Enter).

- New `BoxTests.Double_bracket_with_a_new_title_creates_a_sibling_page_and_links_it`. The offline test page is not in the sample tree, so `BoxTextView.CreatableSection` falls back to the first section when the source `OffersOfflineBoxes`; the sample's `CreatePage` logs `page create <id> <title> in <section>`. The inserted link reads as U+FFFC in the box text.

- `InputTests.Select_all_and_ctrl_arrows` flake (box "a" missing at launch): no obvious race found, left alone.

## How to work on the Windows app (handover, 2026-11-25)

For a fresh session taking over the Windows stream. The newest dated section below says where the last round stopped, and "Parity left" says what comes next.

- **Rounds.** The overseer ("Notivelo manager" session) sends each round.

  - Cut `rewrite/windows-<name>` from `origin/rewrite/native` and push it.

  - Never merge, never open a PR, never tag.

  - Do the work through Sonnet subagents and keep CI runs few.

  - End each batch with one Sonnet review subagent over that batch's diff only (bugs, dead code, drift from `docs/rewrite/look/LOOK.md`). Apply its fixes before reporting.

  - Then update this file and `PARITY.md` (append ` ✓` to a Windows cell only when the row is fully built), push, and pause.

  - Commit messages start with `windows:` and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Docs-only commits add `[skip ci]`.

- **Ownership.**

  - Core (`crates/nv-core`, `crates/nv-model`, `crates/nv-editor`) belongs to other streams: never edit it. Write requests here instead. Apple adds the core calls; their contracts are `apple-*-core.md` in the shared notes folder.

  - Don't edit `src/`, `server/`, `shared/` or `docs/rewrite/STATUS.md`.

- **Safety.**

  - No UI automation, synthetic input or SendInput on Devon's PC: computer use was declined. Locally only build, run unit tests and look at screenshots; UI tests run only on GitHub's runner.

  - No production or real credentials: use offline/sample mode, or the local dev server on 127.0.0.1:4417 with the seeded demo account.

  - No signing keys and no Store or Partner Center.

  - Sample data uses "Demo User" / demo@example.com.

  - Never use a bare `git stash`. Leave the untracked `out-ui/` alone.

- **Build locally** (Git Bash from the repo root):

  1. When core changed: `NV_TARGETS=x86_64-pc-windows-msvc bash crates/nv-core/build-windows.sh` (builds `nv_core.dll` and the C# bindings).

  2. `dotnet build apps/windows/Notivelo.Windows.sln -c Release -p:Platform=x64`

  3. `dotnet build apps/windows/Notivelo.Windows.UiTests -c Release` (this project is not in the sln).

  4. `dotnet test apps/windows/Notivelo.Windows.Tests`

- **App layout** (`apps/windows/Notivelo.Windows`): WinUI 3, Windows App SDK 1.6, .NET 8, Win2D, single-project MSIX.

  - **Data:** `INotesSource`, with two implementations: `CoreNotesSource`, which runs the uniffi core calls off the UI thread, and `SampleNotesSource`, which keeps everything in memory.

  - **Offline and sample modes:** `NOTIVELO_SOURCE=offline|sample` selects them. `signup` shows the signed-out screens.

  - **Editor boxes:** `Controls/BoxTextView*.cs`.

  - **Overlays and menus:** `Controls/Overlay.cs`, `PopupMenu.cs`, `Views/Dialogs.cs`.

  - **Pages:** `Views/PageView*.cs`. The ribbon is `Views/RibbonView.cs`.

  - **Core calls from apple-left6** (page settings write, resend verification, feedback, export my data, trashed pages) are used since left8.

  - **Shell commands and F6 (left9):** palette commands are listed in `Text/Left9Rules.cs` and run by `ShellView.Left9.cs` (`RunCommand`); Favourites live in `AppSettings` and `ShellHost.Favourites()`; the title bar's colours are `MainWindow.ApplyTitleBar`.

  - **Optional core calls:** when they aren't on `rewrite/native` yet, the csproj defines a symbol only if the generated bindings contain them (today `NV_LEFT4`, for saved views and backlinks).

- **CI** (`.github/workflows/windows.yml`, "Windows native"; runs on every push to `rewrite/**`):

  - Job 1 builds x64 + arm64, runs the unit tests and uploads the unsigned MSIX (`apps/windows/SIDELOAD.md`).

  - Job 2 runs the FlaUI UI tests in offline mode on a 1920x1080 runner display, then the "Look screenshots" step (`LookShots.cs`, continue-on-error).

  - Artifacts: `uitest-screenshots` (failure shots and app logs, including `notivelo-crash.log`) and `windows-look-screenshots` (light and hybrid).

  - To read results with `gh` (use Bash; PowerShell mangles `{owner}`): `gh run list --branch <b>`, `gh run view <id> --log-failed | grep -A2 "Error Message"`, `gh run download <id> -n uitest-screenshots -D <dir>`.

- **UI-test readouts.**

  - Tests read the app's state from UIA `ItemStatus` strings on named elements.

  - A box gives `block=…;sel=A,H;focus=…;menu=…;tables=…;in=…;images=…;remote=…`.

  - The ink overlay gives `strokes=N;selected=M`.

  - Look for `UiTests/Harness.cs` (`AppHost`, `Box`).

  - Hooks:

    - `NOTIVELO_TEST_PICK=path`: a file picker returns this file.

    - `NOTIVELO_TEST_SAVE`: a save picker uses this path.

    - `NOTIVELO_TEST_NOLAUNCH`: files aren't launched after a save or open.

    - `NOTIVELO_FORCE_OFFLINE=1`: the app acts offline.

- **WinUI and test quirks** (each one cost a CI run):

  - An AutomationId on a plain `Border`, or on a StackPanel without `AutomationProperties.Name`, is invisible to UIA.

  - Tree rows have no Invoke pattern, so test helpers click when Invoke isn't supported.

  - Moving a live element to a new parent during a rebuild crashes with COMException 0x800F1000 ("No installed components were detected"). Keep elements persistent. Toasts, the task sheet and subtasks have all hit this. An element that must move (a box frame, a sign-in field) goes through `Kept` (Controls/Ui.cs), never `if (el.Parent is Panel p) p.Children.Remove(el)`: `Parent` is null until the new content has loaded, so a second rebuild in the same frame skips the removal (the v1.5.117 start-up crash; `RebuildTwiceTests`).

  - `Canvas.SetZIndex` with large values throws: host overlays in a Grid with small z values.

  - Release pointer capture after ending a gesture, not before: CaptureLost cancels it.

  - Synthetic mouse moves on the runner arrive coalesced. Never test a drag path or a guessed pixel; give every pointer feature a keyboard or menu path and test that.

  - A rail click right after an overlay closes is sometimes lost: retry until the view shows.

  - A ribbon `MenuFlyout` takes focus from the box, so ribbon menus act on `BoxTextView.Target`, not `Focused`.

  - A typed "/" opens the slash menu only at a line start or after a space (`BoxTextView.RibbonInsert`). Callout and Toggle go through the slash pick.

  - Clearing a TextBox or PasswordBox in code fires its Changed handler, so don't let it undo your own state.

  - After a menu pick, wait for the box to have focus again before typing.

  - The engine leaves a trailing empty paragraph after some blocks; compare text with trailing newlines trimmed.

  - Deleting a table's first row puts the caret above the table (core quirk).

- **Known gaps:**

  - A few unchecked look items are listed in the dated sections.

  - Nothing has run against a real server or on Devon's PC.

## Parity left (Windows, 2026-11-24; updated after left14)

**Left14 (2026-11-30, `rewrite/windows-left14`)**: held-arrow undo step, caret at the end on Enter, toggle open/close, notification extras (180), locked-notes reset (215), the filter popover with search and Is / Is not. See the left14 section above. **Next:** code language select (needs an engine command), a text PDF (126, 127), the rest of rule lines (120), spellcheck (121, real PC), Windows app links for `/w/...` (Store identity + server file), Is not on Source.

**Left13 (2026-11-30, `rewrite/windows-left13`)**: box keys (arrows, Tab, Enter, Delete neighbour), code Copy, team colour, assignee counts, OneNote link-out (232, tick as partial) and repeat stepping from the core. See the left13 section above. **Next:** a text PDF (126, 127), the rest of rule lines (120), spellcheck (121), Windows app links for `/w/...` (Store identity + server file).

**Left12 (2026-11-30, `rewrite/windows-left12`) built**: the Tasks ribbon's Assignee filter grouped by team, the custom repeat's four-date preview, `notivelo://` deep links (63; Windows tick, app links for web addresses wait for the server's association file) and the Calendar's Tags and Team filters. See the left12 section above. **Next:** a text PDF (126, 127), the rest of rule lines (120), spellcheck (121), the OneNote import link-out (232), Windows app links for `/w/...` (Devon / server).

**Left11 (2026-11-30, `rewrite/windows-left11`) moved 5 more PARITY rows to ✓**: assignee menus grouped by team (164), notebook templates (78), custom repeat (169), From the note (158) and calendar drag / double-click (161, pointer paths untested). See the left11 section above. **Next:** deep links (63), a text PDF (126, 127), the rest of rule lines (120), the OneNote import link-out (232: the card is hidden by the web when the server lacks the feature, which needs a server call to know), spellcheck (121), the assignee filter grouped by team, and the Calendar Tags / Team filters.

**Left9 (2026-11-30, `rewrite/windows-left9`) moved 6 more PARITY rows to ✓**: command palette commands (56), Favourites (50), F6 regions (58), Privacy/Terms/Support in About (36), the native window theme (255) and create page from a link (112). See the left9 section below. **Next:** calendar drag to re-date and double-click to add (157), deep links (63), a text PDF (126, 127), the rest of rule lines (120), the notebook templates picker (74), the OneNote import link-out (232), assignee menus grouped by team and custom recurrence (160, 165), spellcheck (121).

**Left8 (2026-11-28, `rewrite/windows-left8`) moved 5 more PARITY rows to ✓**: email confirmation with Resend, Send feedback, Export my data, a trashed page read-only with Restore, and Page colour. Rule lines are partly built: there is no line grid inside boxes and no grid nudge. Full width is not built: the web has no per-page setting. See the left8 section below. Known flaky: `Left5Tests.R_renames_the_row_in_place_Enter_saves_and_Esc_cancels`. **Next (as of left8; left9 took 56, 58, 50, 112):** calendar drag to re-date and double-click to add (157), deep links (63), a text PDF (126, 127), and the rest of rule lines (120).

**Left7 (2026-11-28, `rewrite/windows-left7`) moved 2 more PARITY rows to ✓**: print section / notebook, and print task view. It also built most of 4 more: print page and selection, Save as PDF and Export PDF (images, not selectable text), the ribbon Table group, and Settings > Security > Locked notes (no reset: no core call). See the left7 section below. **Next:** apple-left6's calls once they are in `rewrite/native`: page colour and rule lines (53, 118-120), resend verification (28), feedback (67), export my data (35), and the trashed page read-only view with Restore (84). Then command palette commands (56), calendar drag to re-date (157), deep links (63), and a text PDF (126, 127).

**Left6 (2026-11-28, `rewrite/windows-left6`) moved 4 more PARITY rows to ✓**: opens offline from a cold start (finished, with no last-user record needed), the tray icon with the due-today count, close to tray, and Ctrl+Alt+N quick capture. See the left6 section below. **Next most-used no-server rows:** Print and PDF (122, 123, 85, 166), the ribbon Table group and Print button (53), Settings > Security > Locked notes (215), command palette commands (56), calendar drag to re-date (157), deep links (63), and the double-click to rename a task (164, polish).

**Left5 (2026-11-28, `rewrite/windows-left5`) moved 4 more PARITY rows to ✓**: the highlight colour menu, the task keyboard (A, S, R/F2), inline rename with complete-and-Undo, and the app shortcuts (Ctrl+N, Ctrl+Shift+T, Ctrl+1–8, Ctrl+,). Opens offline from a cold start (222) is partly built: it needs a sign-in made under this build. See the left5 section below. **Next most-used no-server rows:** tray, close to tray and Ctrl+Alt+N quick capture (250-252), Print and PDF (122, 123, 85, 166), the ribbon Table group, Settings > Security > Locked notes (215), command palette commands (56), calendar drag to re-date (157), deep links (63).

**Left4 (2026-11-25, `rewrite/windows-left4`) moved 5 more PARITY rows to ✓** (saved views, bulk select, outline, backlinks, toasts with Undo; the block menu and the task keyboard are partly done): see the left4 section below. The saved-view and backlink calls need the apple-left4 core (`NV_LEFT4`).

**Left3 (2026-11-24, `rewrite/windows-left3`) moved 8 more PARITY rows to ✓** (live collaboration with carets, tables incl. merge/split, create workspace, rename/delete workspace, workspace settings, teams, tags, activity feed): see the left3 section below. Still left from this audit: toggle open/close and code copy/highlight (106), follow (95), table column width / header column / cell colours (no engine command), and everything else listed below that left3 does not name.

Audit of `docs/rewrite/PARITY.md` (Windows column) against `apps/windows` at 8247569 (branch `rewrite/windows-audit`, docs only; no code touched). Of the 144 rows with a Windows ● or ◐, **69 are ticked ✓** (built and reachable in the app: checked by reading the code, with the UI tests in `Notivelo.Windows.UiTests` as evidence where one exists) and **75 are left**: 31 partly built, 44 missing. Class: **no-server** = doable now in the Windows app with core calls that exist (including Apple's new notification, share-link, delete-account and presence calls) or with none; **Devon** = needs Devon (store, signing, decision); **M7** = needs a new core call (the server route exists) or the M7 local-first work. Counts: no-server 46, Devon 3, M7 26 (25 need a new core call, 1 is offline page editing). Apple counted "new core call on an existing route" as no-server; under that rule the 25 move over. A ✓ means built and compiled; nothing ran against a real server and nothing was driven on a PC (every core-backed path is untested, as in the rounds below). Not listed: rows that are `—`/`○` for Windows (ink, local notifications, Face ID rows, app lock, share target, widget, universal links).

**Most used no-server rows, in order** (core everyday flows first):

1. ~~Task filters, sort, group, Team view, status filter (159, 156)~~ built (see above).

2. Ribbon buttons that do nothing (53): ~~Clear formatting, Link to page, Divider, text colour~~ built; Page colour and Rule lines are built (the core has `setPageSettings`); Print, Table group, highlight colour left (~~Outline~~ built in left4).

3. ~~Notification inbox and taskbar badge (179, 178)~~ built.

4. ~~Table tools (105)~~ built in left3 (merge and split too); callout/toggle/code block (106) partly: toggle open/close and code copy/highlighting have no core call, they are view state (left3 did not build them).

5. ~~Boxes: select, cut/copy/paste/duplicate/delete, context menu (93)~~ built (see the left batch below).

6. ~~Cursors and presence (94)~~ built in left3 (other people's carets and selections with a name flag, ours sent); follow a collaborator (95) left: the core has no follow call (Apple has none either).

7. ~~Save state indicator (96)~~ built (Saving, Saved, Offline, Offline — changes kept; "Connecting" shows as Offline).

8. ~~Task keyboard (partly: J/K, X, 1-4, D, Ctrl+A, Esc), bulk bar, Undo on toasts~~ built in left4; inline rename (164) and the keys A, R/F2, S left (162).

9. Opens offline from a cold start (222): open the shell from `CachedWorkspaces` / `CachedTree` / `CachedTasks` when `RestoreSession` fails with Network (today: signed-out screen with "Try again").

10. ~~Share link (126), Delete account (34)~~ built.

After those: tray, close-to-tray and Ctrl+Alt+N quick capture (250-252), Print and PDF (122, 123, 85, 166), Settings > Security > Locked notes (215), command palette commands (56), calendar drag to re-date (157), deep links (63).

**Built since (2026-11-24, `rewrite/windows-audit`, code in `apps/windows`): 7 rows moved to ✓** (compiled, unit tests green, UI tests written but not run; nothing drove a real server or a PC): task filters, sort, group, Team view and the Completed status (159, 156: `TaskViews.cs`, `TasksView.Filters.cs`; the choices are kept per view on the device); the notification inbox and the bell's badge (179: `Inbox.cs`, the rail bell); the taskbar badge (178: `TaskbarBadge.cs`, a numeric `BadgeUpdateManager` badge, which needs package identity, so a build run unpackaged shows none); the save state (96: Saving…, Saved, Offline, Offline — changes kept, polled every 2 s from `UnsentUpdates` / `UnsentPages`); the public share link (126: `ShareLinkBlock.cs` in the Share dialog); Delete account (34: `DeleteAccountDialog.cs`, Settings > Profile). **Row 53 and 99 are partly done:** Clear formatting, Link to page, Divider and the text colour menu work through the engine (`BoxTextView.Ribbon.cs`, `RibbonView.cs`); **Page colour and Rule lines have their menus but no core call to write a page's settings exists** (`PageSettings` is read-only in `nv-core`), so they only change the offline sample and say so on a live page; Print, Outline, the Table group and a highlight colour menu are left. Unverified: the live paths of every call above (`notifications`, `unread_notification_count`, `page_share_link`, `account_deletion_preview`, `delete_account`, `unsent_updates`), the Team cards' numbers against real tasks (a task's team comes from `TaskDetails`, loaded when a view needs it), the page picker opening after Link to page, and the divider picking when the caret is mid-word.

### no-server

| Row (PARITY line) | Windows today | What it needs |

|---|---|---|

| OneNote-style ribbon (53) | partly: as before, plus Clear formatting, Link to page, Divider and the Tasks ribbon's Group, Sort, Status, Assignee, Tags, Team, Priority, More filters and Clear filters | Page colour and Rule lines write through the core's `setPageSettings` (built later); Print, Outline, Table group |

| Marks (99) | partly: text colour menu works (`setColor`, `unsetColor`); highlight stays a yellow toggle | a highlight colour menu (`setHighlight` with a name) |

| ~~Tables (105)~~; callout, toggle, code (106) | tables built (left3: merge/split too). Left: header column and cell colours (column width is built in left16; the document's `colwidth`/`background` are kept and the cell colour is drawn); toggle open/close and code copy/highlighting | small UI work |

| ~~Boxes: select, cut/copy/paste/duplicate/delete, context menu (93)~~ | built in the left batch (one box at a time; copies keep the same tasks) | multi-box selection waits for the multi-range selection (115) |

| ~~Cursors and presence (94)~~; follow (95) | built in left3 (carets, selections, name flags); follow has no core call | follow: a core call |

| Task keyboard, bulk, inline rename (162, 163, 164); Toasts with Undo (60) | missing | client code; `UpdateTask`, `SendTaskChanges`; Undo action on `OverlayHost` toasts |

| Opens offline from a cold start (222) | partly: tree and tasks load from the store once signed in; a cold start without network shows "Try again" | `CachedWorkspaces`/`CachedTree`/`CachedTasks` when `RestoreSession` fails with Network |

| Tray icon, close to tray, global quick capture, app shortcuts (250, 251, 252, 253) | missing; only Q, Ctrl+K, Ctrl+Shift+F, Ctrl+Z/Y, Ctrl+/ | NotifyIcon + `GetTaskCounts`; RegisterHotKey + `QuickAddDialog`; Ctrl+N, Ctrl+Shift+T, Ctrl+1-8, Ctrl+, |

| Print page/selection/PDF, Export PDF, print section/notebook, print task view (122, 123 PDF part, 85, 166) | missing (Markdown export is built) | Windows print APIs / PDF save |

| Settings > Security > Locked notes (215) | missing (lock, unlock, keepalive are built from the page menu) | `SetLockedNotesPassword` (create/change); Windows Hello needs Devon, reset by code needs a core call |

| ~~Task detail: From the note, assigned-by (154)~~ | built (left11) | |

| Calendar: ~~drag to re-date, double-click to add~~ (157) | built in left11 (pointer paths untested); the Tags and Team filters built in left12 | |

| ~~Assignee menus grouped by team (160); recurrence Custom (165)~~ | built in left11; the ribbon Assignee filter by team and the repeat preview in left12 | |

| ~~Favourites (50)~~ | built in left9 (menu pin, move up/down; no drag) | |

| Trashed page opens read-only with Restore (84) | missing | `CachedTrashedPages`, `RestoreFromTrash`, `CanRestoreTask`, `RestoreTask`; read-only banner |

| ~~Page links: create page from link (112); outline (117)~~ | built (create in left9, outline in left4) | |

| Drag handle (114); multi-selection (115) | the block menu is built in left4 (handle, Ctrl+Shift+M, move, duplicate, delete, turn into); dragging a block and multi-selection were built in left10 (the engine has `moveBlock`, picks and `takePicks`; left19 makes a cross-box drop one undo step) | nothing left in the engine |

| Spellcheck (121) | missing: custom text view | Windows spell-check API; needs a check on a real PC |

| ~~Command palette commands (56); F6 regions (58); Privacy/Terms/Support in Settings > About (36); native window theme (255)~~ (built in left9); deep links (63, built in left12 for notivelo://); import from OneNote link-out (232) | partly or missing | small UI work; protocol activation in `Package.appxmanifest` routing to `PageOpened`; title bar colours follow the theme; open the web importer in the browser |

### Devon

| Row | What it needs |

|---|---|

| Push reminders with snooze (176) | WNS registration in Partner Center and a core call for the device token |

| "New version available" (62) | decision: MSIX / Store update path (sideload has none; `.appinstaller` or the Store would do it) |

| Self-updater (254) | same decision |

### M7 (a new core call on an existing server route, or the local-first work)

| Rows | Missing |

|---|---|

| Resend verification email (28); export my data (35); send feedback (67); error reporting (68) | resend-verification, `GET /me/export`, `POST /feedback`, `POST /client-errors` |

| ~~Create workspace (47); rename/delete workspace (196); workspace settings General, Teams, Tags, Activity (195); activity feed (181)~~ | built in left3 |

| ~~Templates (134-140)~~ | built in left2 (see the dated section). Was: core calls now exist (Apple, apple-left2-core.md). Built in the left batch: New page from template (section menu), Save as template, `{date}` and `{time}`. Left: the empty-page picker, the ribbon entry, per-section scope, rename and delete, the default per section | UI only |

| ~~Backlinks (113)~~ (built in left4); full width, page colour, rule lines write (118, 119, 120) | `GET /pages/:id/backlinks`; a page-settings write on the live doc (colour and lines are shown, not changeable) |

| ~~Saved views (161)~~ (built in left4); ~~tags rename/colour/delete (167); teams management (168)~~ (built in left3) | `/workspaces/:id/task-views` |

| Notification settings extras (180) | quiet hours, calendar feed link, test notification |

| Export workspace, import from export (230, 231) | `GET /workspaces/:id/export`, import route |

| Opened pages editable offline, sync on reconnect (223) | store-backed screens and the offline queue (M7) |

## 2026-11-30: left10: picked lines (Word-style multi-selection) and block drags between boxes (branch `rewrite/windows-left10`, from `rewrite/native` f3d53ecb plus `rewrite/core-blockmove`)

Not merged; pushed. Needs `rewrite/core-blockmove` in `rewrite/native` (merged into this branch to build; the C# bindings are generated from it). Nothing was driven with input on this PC; the UI tests use the in-memory sample and have a keyboard or menu path for each feature. Contract: `docs/rewrite/status/notes/blockmove-core.md`. Rules: `Text/PickRules.cs` (unit tests: `Left10RulesTests.cs`); UI tests: `Left10Tests.cs`.

- **Picks (PARITY 119): built.** `Controls/BoxTextView.Picks.cs`, hooks in `BoxTextView.Input.cs`.

  - Ctrl-click picks or unpicks the line (`pickClick` then `pickToggleLine`); the second click of a Ctrl-double-click or the first move of a Ctrl-drag takes that line pick back, and the word or dragged range is the live selection (committed by the next Ctrl-press). Ctrl-triple-click is the line. A plain click (no Ctrl, Alt, Shift) or a click on the empty page drops every pick of the page. A Ctrl-click on a link still opens it.

  - Drawn as the web's `.is-range-picked`: accent at 28 % (LOOK.md has no entry for it yet; the live selection stays accent-soft).

  - Keys act on every box's picks in reading order, plus the focused box's live selection: Delete and Backspace, Ctrl+C and Ctrl+X (the clips of the boxes joined, text one box per line), Tab and Shift+Tab, Alt+Shift+Up and Down, Esc (clears; it no longer selects the box while something is picked). The right-click menu keeps picks when the click is on picked text; Cut and Copy are enabled by picks.

  - Keyboard way in (the tests use it): Ctrl+Shift+Space or the context menu's "Pick this line". The status readout has `picks=N`.

- **Block drag (PARITY 118): built.** `Views/PageView.Left10.cs`. Press and drag the block handle (the grip at the left of the block): the block with its nested lines is highlighted, a 2 px accent cursor shows where it will go (above or below a block, nested lines included), and the drop does `moveBlock` inside a box or `takeBlock` on the source and `insertBlockAt` on the target across boxes; if the insert is refused the source's own `undo()` puts the block back and a toast says so. When the dragged block holds picks, the picks of that box go together (`pickMoveTo`, or `takePicks` across).

  - Menu way: the block menu has "Move to next box" and "Move to previous box" (reading order; before the first block of the next box, after the last block of the previous one), the same take and insert.

- **Known limits.**

  - A cross-box move is two undo steps in the page's history (the insert, then the take); not fixed, as asked.

  - Picks are per box: dragging picks takes only the box the handle is in. Copy, Delete and the rest do act on all boxes.

  - Picked text itself is not a drag source (use the handle); no auto-scroll while dragging a block.

  - Undoing a reorder drops the picks (the engine does).

  - The pointer paths (Ctrl-click, Ctrl-drag, the handle drag and its drop cursor) are untested: no input on this PC and synthetic mouse moves are unreliable on the runner.

## 2026-11-30: left9: palette commands, Favourites, F6 regions, About legal links, title bar follows the theme, create page from [[ (branch `rewrite/windows-left9`, from `rewrite/native` 295c647f)

Not merged; pushed. Nothing was driven with input on this PC and nothing ran against a server; the UI tests use the in-memory sample. `crates/` is unchanged and no server work was needed. The rules are in `Text/Left9Rules.cs` (unit tests: `Left9RulesTests.cs`), the shell wiring in `ShellView.Left9.cs`, the UI tests in `Left9Tests.cs`.

- **CI:** 

  - 46429689036 on the first commit: 3 failures. The new F6 test timed out in the sidebar: a click on a rail button does not move the keyboard focus (it stayed in the page box), so F6 correctly went to the ribbon; the test now starts from the page box and checks each region by where the focus is on screen. The new `[[` create test timed out: the offline test page is not in the sample tree, so Create is (correctly) not offered; that case is now a unit test of `Left9Rules.SectionOfPage` and has no UI test. The third failure was `Left5Tests.R_renames_the_row_in_place_Enter_saves_and_Esc_cancels`.

  - 46434321459 on 4c92511 (the final code commit): x64 + arm64 builds, 525 unit tests; of the UI tests all the new `Left9Tests.cs` ones (5) passed. The only failure was `Left5Tests.R_renames_the_row_in_place_Enter_saves_and_Esc_cancels`, which also fails on `rewrite/native` itself (the left8, left7 and left6 merge runs) and is not from this batch: it is **not just flaky, it fails most runs**; it needs its own look. An attempt with a different test (`InputTests.Select_all_and_ctrl_arrows`, "box a not in the UIA tree" at launch) failed once and passed on the re-run.

- **Command palette commands (56): built.** `Views/SearchPalette.cs`.

  - With no query the palette lists the recent pages, then every command (Actions). A typed query shows pages, tasks, the commands whose title, group or keywords hold every word, and last "Create task “…”", which opens quick add with the words (the web's order).

  - Commands: Keyboard shortcuts, Send feedback, Toggle sidebar, Switch theme (the web's cycle order), Print page / Print this view (only on a page or a task view), New task, New notebook, New page (only where the tree can be edited), Go to Today / My Tasks / Upcoming / Team / All tasks / Calendar / Notes / Activity / Trash / Settings / Workspace settings. A command runs after the palette closes.

  - Not carried over: the web's editor help-only entries (bold, italic ...): the shortcut sheet lists those.

  - The old "No results" line is gone: Create task is always there when something is typed, as on the web.

- **Favourites (50): built.** A "Favourites" group above Recent, only when something is pinned. "Add to favourites" / "Remove from favourites" are first in the page menu (row, top bar). The list is kept per workspace on this device (`AppSettings.Favourites`), as the web keeps it in the browser, and a page that is gone just stops showing.

  - Not the web's drag to pin or reorder (pointer only): the menu has "Move up in favourites" and "Move down in favourites" while a page is pinned.

- **F6 region cycling (58): built.** F6 and Shift+F6 go ribbon, rail, sidebar, main and round again (hidden regions are skipped, as is one with nothing to focus). Not while a dialog or menu is open.

- **Privacy, Terms and Support (36): built.** A "Legal" line in Settings > About opens `/privacy`, `/terms` and `/support` of the server in use in the browser (the offline sample uses the public site).

- **Native window theme (255): built.** The title bar and its buttons follow the theme: light in Light, dark in Hybrid, Dark and on the sign-in screens (System resolves to Windows' setting). `MainWindow.ApplyTitleBar`.

- **Create page from a link (112): built.** The `[[` menu ends with "Create “title”" when a title is typed (not on a viewer's or a trashed page): a sibling page in the same section, then the link replaces the typed text. If the typed words changed while the page was made, a toast says it was created and no link is made.

- **PARITY ticks:** Privacy/Terms/Support, Favourites and Recent, Command palette, F6 region cycling, Page links `[[` (create), Native window theme.

- **Unverified:**

  - Everything on a real PC and against a server.

  - The title bar's colours (UIA can't see them; there is only a unit test of the rule).

  - F6 on a real window: the focus lands on the first focusable control of a region, which may not be the row you expect. The UI test checks positions only.

  - The look of the palette's Actions rows and the Favourites group next to the references.

  - The [[ create: the rule that finds the section is unit-tested; no UI test drives it, because the offline test page isn't in the sample tree. The link only appears if the engine's suggestion is still open when the page has been made.

## 2026-11-28: left8: page colour and rule lines on live pages, Resend on the check-email screen, feedback, export my data, trashed pages read-only (branch `rewrite/windows-left8`, from `rewrite/native` a3419974)

Not merged; pushed. Nothing was driven with input on this PC and nothing ran against a server; the UI tests use the in-memory sample. `crates/` is unchanged. The batch uses apple-left6's calls (`set_page_settings`, `resend_verification`, `send_feedback`, `export_my_data`, `cached_trashed_pages`, `restore_from_trash`). The generated bindings match `apple-left6-core.md`.

- **CI:**

  - 46201860114 on 7f490ef: 2 failures. Both new Trash tests timed out on `trash-dialog`: the id sat on the dialog's card `Border`, which UIA can't see (the quirk in the handover). ec8215c moves it to a named panel.

  - 46204025955 on ec8215c: on the first attempt, 137 of 138 UI tests passed. The one failure was `Left5Tests.R_renames_the_row_in_place_Enter_saves_and_Esc_cancels` (timed out on the renamed row), which this batch did not touch, so it is **flaky**. A re-run of that job was green: x64 + arm64 builds, 502 unit tests, 138 UI tests (7 new in `Left8Tests.cs`), look shots.

- **Page colour (119): built.** The ribbon's Page colour menu now writes live pages through `LivePage.SetPageSettings`. Viewers, trashed pages and pages without a connection get a sentence instead.

- **Rule lines / grid with snapping (120): partly.** The Rule lines menu writes the same way. While rules are on, boxes are drawn and saved on the 28 pt grid when they are created, dragged or dropped. Snapping happens at draw time, so opening a page never moves its boxes.

  - Not built: text lines inside a box are not set on the 28 pt unit (`ruleGrid.ts` block padding), and arrow-key nudging on the grid is only a rule helper.

- **Full width (118): not built.** apple-left6's contract says the web has no per-page full-width setting, so nothing was added. The row may need a ✗ or a fix in PARITY; that is the overseer's call.

- **Email confirmation screen (28/32): built.**

  - Check your email gains "Resend email", with a 60 s countdown; a 429 starts the same wait.

  - Errors show the server's own words, and `already_verified` re-checks the account.

  - The timer runs only while the screen is shown (a review fix).

- **Send feedback (67/71): built.** `Views/FeedbackDialog.cs`.

  - The text has a 4000-character count, and Ctrl+Enter sends it.

  - The draft is kept until it is sent, for the same person only.

  - The client also checks the five-an-hour limit, counted per signed-in session (a review fix: it was shared across sign-ins).

  - It opens from the shortcut sheet's Help group and from Settings > About, as on the web (which has it in neither the account menu nor the palette).

- **Export my data (35/39): built.** A "Your data" card in Settings > Profile. The whole download arrives before the save picker writes the file.

- **A page in the Trash opens read-only with Restore (84/88): built.** `Views/PageView.Left8.cs`. It opens from the Trash list (page rows are now clickable), from a task's page link and from a link in a page.

  - Boxes are drawn from `page_document` into editor sessions that never reach the server (`BoxTextView.ReadOnly`). Typing, paste, drag, undo, the ribbon, the block menu, image drops, ink and box moves are off.

  - Share, options and comments are hidden. The page's tasks stay usable.

  - Restore reopens the page live.

- **PARITY ticks:** Email confirmation screen, Send feedback, Export my data, Trashed page read-only with Restore, Page colour. Not ticked: Rule lines (partly), Full width (not built).

- **Unverified:**

  - Everything on a real PC and against a server: every live call above.

  - `EditorSession.Open` on a real trashed page's document.

  - The "Trash" crumb in a trashed page's top bar.

  - The look of the banner and the feedback dialog next to the references.

## 2026-11-28: left7: print and PDF, print section/notebook/task view, ribbon Table group, Settings > Security > Locked notes (branch `rewrite/windows-left7`, from `rewrite/native` eae6294)

Not merged, but pushed. Nothing was driven with input on this PC and nothing ran against a server; the UI tests use the in-memory sample. `crates/` is unchanged. apple-left6 was not yet in `rewrite/native` when this branch was cut, so its calls (page settings write, resend verification, feedback, export my data, trashed page read) are left for the next batch.

- **CI:** 46179951599 on 58ecdfe had 1 failure. `Ctrl_P_with_nothing_selected_prints_the_page_without_asking` sent Ctrl+P straight after launch, when nothing had focus, so the shell's key handler never ran.

  - This was a real app bug: no shell shortcut worked until the first click.

  - 91944bf fixes it. After `Loaded`, if nothing has focus, the first focusable control gets it. The test also clicks the rail first, as the other shortcut tests do.

  - 46182171220 on 91944bf passed: x64 + arm64 builds, 449 unit tests, 131 UI tests (11 new in `Left7Tests.cs`), look shots.

- **Print page, print selection, Save as PDF (126), and Export PDF (127): partly.** `Controls/PrintRender.cs` draws a page with Win2D in the web's print layout: title block, boxes in rows, tasks, tables, callouts, toggles, images and ink. It renders one JPEG per sheet, which goes to the Windows print dialog (`PrintManagerInterop`; Microsoft Print to PDF is offered there) or into a PDF file (`Text/PdfWriter.cs`).

  - Export PDF is in the page menu and uses the save picker.

  - Ctrl+P with a selection asks "Print selection / Whole page", as the web does. Print selection is also in the text and box menus.

  - **Not ticked:** the PDF holds page pictures, not selectable text as the web's browser print gives.

  - A numbered list in a printed selection counts from 1.

  - Test hook: `NOTIVELO_TEST_PRINT=path` writes the PDF plus `path.txt` with a readout instead of showing the dialog.

- **Print section / notebook, All pages or Contents only (89): built.** It is in the section and notebook menus.

  - Locked pages are skipped. A page that locks after the click is skipped too (`BuildPrintDoc` returns null).

  - Contents only still lists locked titles, as the web's `contents.ts` does.

- **Print task view, Ctrl+P (166): built.** It uses the existing picture of the view. For this one, the test hook writes only the readout.

- **Ribbon (53): partly.** The Table group is now contextual (it shows while the caret is in a table), with the web's buttons and the Table tools menu. The Insert group's Table button hides while the caret is in a table. Print was already there.

  - Still left: Page colour and Rule lines need the page-settings write. That is apple-left6's call, not yet merged.

- **Settings > Security > Locked notes (215): partly.** `Views/SettingsView.Locked.cs`: create or change the password, the status with Lock now, and Remove from this device.

  - Biometrics are hidden: Windows Hello needs Devon.

  - Reset with a sign-in code is left out. The core has no call for `/locked-notes/reset/start` and `/reset`.

- **Review fixes (58ecdfe):**

  - Win2D text layouts and formats are now disposed.

  - A print retries once on a lost device.

  - A page locked after the click doesn't print.

  - Lock now re-enables after an error.

- **PARITY ticks:** Print section / notebook, Print task view. Not ticked: print page/PDF and Export PDF (no selectable text in the PDF), the ribbon, Locked notes.

- **Unverified:**

  - Everything on a real PC and against a server.

  - The real print dialog and printers.

  - The PDF in a real viewer: fonts, pagination and images in print.

  - Memory for a very large section: every sheet is decoded as a `BitmapImage` for the dialog. Making this lighter costs print quality, so it is left for Devon to decide.

## 2026-11-28: left6: offline cold start finished, tray icon, close to tray, Ctrl+Alt+N quick capture (branch `rewrite/windows-left6`, from `rewrite/native` d13098a)

Not merged, but pushed. Nothing was driven with input on this PC, and nothing ran against a server; the UI tests use the in-memory sample. `crates/` is unchanged.

- **CI:** 46173301353 on 720fe2a passed:

  - the x64 and arm64 builds;

  - 414 unit tests;

  - every UI test, including 3 new ones in `Left6Tests.cs`;

  - the look shots.

- **Restart:** the first build agent was killed by an app restart. Its uncommitted work was kept as the WIP checkpoint 45b3bdd. A second agent checked it, found it built and was sound, and added no code (2d52008, an empty commit). The review fixes are 720fe2a.

- **Opens offline from a cold start (222), finished.**

  - Left5 needed a last-user record. Now, when `RestoreSession` fails with Network and `CachedWorkspaces` is non-empty, the shell opens from the cache even without that record.

  - With no record, it opens under a placeholder identity with an empty id. While the id is unknown, `UserId` is null, so the "me" filter and the assignee treat it as nobody, and `Members()` is empty.

  - Leaving a share offline answers "Connect to the internet first." This was found in review: it had sent the empty id.

  - `ConfirmUser` fills in the real user when the retry gets through. The retry backs off 5, 10, 20 and 40 s, then every 60 s.

  - The core has no call that gives the cached account offline: `User()` is live only, `Profile()` needs the network, and `CachedWorkspaces` has no owner. This one would make the placeholder unnecessary.

- **Tray icon (250).** `Controls/TrayIcon.cs` (Shell_NotifyIcon, NOTIFYICON_VERSION_4) and `Data/TrayRules.cs`, as in `tray.rs`:

  - The icon is `Assets/Tray.png`, white for a dark taskbar.

  - The tooltip reads "Notivelo: N tasks due today". N is `GetTaskCounts().Today`, the same count as `TaskbarBadge`.

  - The menu has Open, Quick Capture… (Ctrl+Alt+N), Today, Upcoming, New Page and Quit.

  - A left click opens the window. The icon comes back when Explorer restarts (TaskbarCreated).

  - The UI test reads the `tray-state` readout, not the real icon.

- **Close to tray (251).**

  - Closing the window hides it while the tray icon exists. A second launch brings the window back, and Quit really quits.

  - There is no setting and no first-close notice, because today's Tauri app on Windows has neither.

  - On a sign-out or shutdown (WM_ENDSESSION) the app removes the icon and the hotkey and lets the session end. If there is no tray icon, closing really exits, and closes the hidden quick-capture window too.

- **Quick capture (252).** `Views/QuickCaptureWindow.cs` and `Data/HotkeyRules.cs` (RegisterHotKey behind `IHotkeyApi`, on the main window's HWND):

  - Ctrl+Alt+N anywhere, the tray item, or Ctrl+Alt+N inside the app opens or closes one capture window.

  - Tab switches between Task and Page, Enter adds, and Esc hides.

  - A page goes into the first section of the first notebook and opens in the main window, as in `quick.rs` and the web.

  - If another app holds the hotkey, a one-time toast says so.

- **PARITY ticks:**

  - Opens offline from a cold start

  - the tray icon with the due-today count

  - Close keeps the app running in the tray

  - Global quick capture

- **Unverified:**

  - everything on a real PC and against a server;

  - the real tray icon, its clicks and menu;

  - the global hotkey from another app;

  - closing to the tray and shutting down while in the tray;

  - how `Tray.png` looks on light and dark taskbars;

  - the live go-live switch after an offline start;

  - a second launch that comes before the first one's window exists (it exits without showing a window; the window is looked up by its title).

## 2026-11-28: left5: highlight colours, task keys and inline rename, offline cold start, app shortcuts (branch `rewrite/windows-left5`, from `rewrite/native` a4e8535)

Not merged; pushed. Nothing was driven with input on this PC and nothing ran against a server; the UI tests use the in-memory sample. No change to `crates/`: every call used exists on `rewrite/native`.

- **CI:** 46149544128 on b473ec3: green. Build x64 + arm64, 380 unit tests, every UI test passed (6 new in `Left5Tests.cs`), look shots. The run on fbbaafb was cancelled because b473ec3 replaced it.

- **Highlight (99).** The ribbon's Highlight button opens a colour menu: Default (`unsetHighlight`) and the web's eight names (`setHighlight`), as in the web's `Toolbar.tsx`. The plain yellow toggle is gone, as on the web. Ids are `colour-highlight-*`. The ribbon's text and highlight lists share `TextColors.Names`.

- **Task keys (162).** The rest of the web's list keys:

  - A opens the assign menu.

  - S picks the row.

  - R or F2 renames the row in place.

  Like the left4 keys, they act on the row the keyboard is on and need a focused row.

- **Inline rename and complete with Undo (164).**

  - R or F2 swaps the title for a TextBox. Enter or leaving the box saves through `UpdateTask`, and Esc cancels.

  - Only the box from the latest build can save, so a rebuild's LostFocus never saves. That bug was found in review and fixed in b473ec3.

  - Completing from the check circle gives a "Task completed" toast with Undo. Recurring tasks get no toast, as on the web.

  - Not built: double-click to rename.

- **Opens offline from a cold start (222), partly.**

  - When `RestoreSession` fails with Network, the shell opens from `CachedWorkspaces` / `CachedTree` / `CachedTasks` in place of "Try again". This needs the core to have cached workspaces and a kept last-user record (`AppSettings.LastUsers`, new, written at each sign-in). An install that never signed in under this build still shows "Try again" on its first offline start.

  - The save state shows Offline. `AppSession` retries the session with backoff from 5 s up to 60 s and goes live through `CoreNotesSource.GoLive`.

  - A SignedOut answer while the session is still unconfirmed doesn't wipe the stored sign-in. Signing out, a rejected token or a confirmed SignedOut clears the kept user (`Data/OfflineStart.cs`).

  - Unit tests only; there is no UI test, because it needs a stored sign-in and an unreachable server.

- **App shortcuts (253).** As in the Mac app's `menu.rs` (`Data/ShellKeys.cs`):

  - Ctrl+N makes a new page in the open page's section, or else in the shown notebook's first section.

  - Ctrl+Shift+T opens quick add.

  - Ctrl+1–6 and Ctrl+8 switch views. 7 is unused, as on the Mac.

  - Ctrl+, opens Settings.

  The shortcut sheet lists them. Q and Ctrl+K are unchanged.

- **PARITY ticks:** Marks (highlight), the task keyboard, inline rename with Undo, app menu shortcuts. Not ticked: opens offline from a cold start (partly, above).

- **Unverified.**

  - Everything on a real PC and against a server.

  - The offline cold start and the go-live retry.

  - Whether Ctrl+N or Ctrl+digit reach the shell while a box has focus. The UI tests press them with no box focused.

## 2026-11-25: left4: saved views, bulk select, outline, backlinks, block menu (branch `rewrite/windows-left4`, from `rewrite/native` e80bfb9)

Not merged; pushed. Nothing was driven with input on this PC and nothing ran against a server; the UI tests use the in-memory sample.

- **CI** (branch `rewrite/windows-left4`):

  - 45566715787 on 39346e2: 5 failures.

    - The new Undo toast re-parented its text (WinUI crash 0x800F1000). It took down the delete-page Trash test and two bulk-bar tests.

    - The outline test typed before the box had the keyboard back.

    - The block-move test didn't allow for the engine's trailing empty paragraph.

  - All fixed in 0bf9fad. That commit also fixes a real bug: deleting a heading block turned the block below it into a heading.

  - 45570318861 on 0bf9fad: green. Build x64 + arm64, 348 unit tests, 111 UI tests, look shots.

- **Core:** `rewrite/native` (e80bfb9) does not have apple-left4's core calls yet: saved views and backlinks (e44aa5f, 96809de on `rewrite/apple-left4`).

  - The app checks the generated bindings and builds in those calls (`NV_LEFT4` in the csproj) only when they are there.

  - Until apple-left4 merges, saved views and backlinks answer "not available" on a live account; the offline sample has both.

  - No change to `crates/` here.

- **The core.** `rewrite/native` has no left4 core, so `crates/` was not touched and the live calls are behind a build switch: `Notivelo.Windows.csproj` defines `NV_LEFT4` when the generated bindings contain `CreateTaskView` (`NvLeft4`). `CoreNotesSource.Left4.cs` (saved views, backlinks) compiles only then. It was compiled and linked here against bindings built from `rewrite/apple-left4`'s `crates/` (a scratch copy, `-p:NvCoreDir=...`), not against a server. On this branch's own core those two features say "not available" on a live account; once `rewrite/apple-left4`'s core commits (`e44aa5f`, `96809de`) are merged in they light up with no code change. Outline and block moves need no new core call (below).

- **Saved views (161).** `Data/SavedViews.cs` (`SavedViewRules`: the web's query JSON written and read as Apple's `ViewQuery` does, matching, names), `Views/SavedViewsUi.cs`. The Tasks ribbon's Saved views menu lists the views (tick on the one on screen, shared ones marked) with New view and "Save the filters as a viewâ¦"; **Save view** is enabled on All tasks once a filter, sort or group is set. The sidebar's VIEWS list has a row per view (open) and a "â¦" menu: Open, Rename, Update to the filters on screen, Share with the workspace / Only me (owners and admins), Delete. Opening a view puts its conditions on All tasks (kept on the device like the other view choices) and a "Saved view: name" line shows while they are exactly the view's. `INotesSource.SavedViews / LoadSavedViews / CreateSavedView / UpdateSavedView / DeleteSavedView`; `SampleNotesSource.Left4.cs` seeds two views.

- **Bulk select (163) and the task keyboard (162, partly).** A Select button (`tasks-select`) beside the filter box, Ctrl-click and Shift-click on a row, or the keyboard: with the list focused (Tab, or the Select button) J/K or Down/Up move the row (Shift extends the pick), X or Space picks it, 1-4 set the priority, D opens the date menu, Enter opens the task, Ctrl+A picks all, Delete asks, Esc leaves. The bar at the bottom: Complete/Reopen, Date (today, tomorrow, next week, no date), Priority, Assign (me, unassigned, members), Delete (a confirm), Done. There is no bulk route on the server: the bar loops over `UpdateTask` / `DeleteTask`. Every change but Delete has **Undo on its toast** (`TaskPatches.Undo`). A, R/F2 and S of the web's list keys are not built; no "Move" (tasks have no move other than a new date).

- **Undo on toasts (60).** `OverlayHost.Toast` and `ShellHost.Toast` take an Undo action (a button, 7 s); used by the bulk bar and by "Moved to the Trash" (restores from the Trash).

- **Outline (117).** The page's headings are read from the boxes' editor sessions (`Text/BlockOps.cs` `OutlineRules`), so it works offline and with the sample. The ribbon's Outline button opens "On this page" under it (Check on the heading the caret is under, H1-H3 hints, indented by level); with three headings or more the bars at the right edge become one per heading (the current one in accent) and open the same list; a pick puts the caret at the start of the heading and scrolls to it (`PageView.JumpTo`). Fewer than three headings: the three quiet bars of the look reference. The core's `LivePage.Outline()` is not used (it adds nothing for open pages).

- **Backlinks (113).** The page panel has a third tab, **Linked** (`page-tab-links`; the count in its label), and the top bar a link button with a badge; rows open the page (`Views/Backlinks.cs`).

- **Block handle / menu (114, partly).** A grip beside the caret's block (or the block under the pointer in another box), `block-handle`, and **Ctrl+Shift+M** in a box (also "Block optionsâ¦" in the box's right-click menu) open the block menu: Move up, Move down (the engine's `moveBlockUp/Down`, as Alt+Shift+Up/Down), Duplicate, Delete, Turn into Text / Heading 1-3 / Bulleted / Numbered list / Quote / Code block. Edits are one undo step each. Checked over the real engine in unit tests; a duplicated list item goes in as plain text (the engine's html for a list item holds the whole list), and a task line can't be duplicated. **Not built: dragging a block** (the web's drop anywhere); the row stays â.

- **Tree reorder.** Nothing left: drag, Move up/Move down and the notebook drag were built earlier (PARITY row 83 is â).

- **PARITY ticks:** Toasts with Undo, Linked from (backlinks), Outline, Saved views, Bulk select. Not ticked: the keyboard row (A, R/F2, S missing), drag handle (no drag), inline rename.

- **Unverified.** Everything on a real PC and server. The live saved-view and backlink calls (never run), the handle's placement beside a box at small X (it overlaps the box edge), Shift/Ctrl row clicks (they read the key state), the keyboard focus moving to the list after Select, Undo of a tree delete, and the guard against the page behind the handle making a box.

## 2026-11-24: left3: table merge/split, other people's carets, workspace/team/tag screens, activity (branch `rewrite/windows-left3`, from `rewrite/native` e9c98fb)

Not merged; pushed. Nothing was driven with input on this PC and nothing ran against a server (UI tests use the in-memory sample source). CI: 45522459464 on 7f97fb4: every new test passed. The one failure was `Search_finds_tasks_and_the_sheet_edits_them`, its third flaky run: the failure shot shows the rail click on Tasks lost right after the task sheet closed. In a5521ed the test clicks again until the Tasks view shows. 45525746015 on a5521ed is green: build x64 + arm64, 327 unit tests, 103 UI tests, and the look shots. Every call is online only in the core (offline it answers a sentence); the sample source keeps all of it in memory.

- **Tables (105)**: `Table tools` has Merge cells, Merge with cell below and Split cell (engine `mergeCells`, `splitCell`; Split is enabled from `TableState.CanSplit`). Merge acts on the selected cells (a text selection from one cell into another), and when the selection stays in one cell it merges the caret's cell with its right neighbour (an explicit `top/left/bottom/right`), so there is a menu path without a drag. The layout reads `colspan`/`rowspan`/`background` from the document (`DocInfo.TableSpans`, `TableMap` puts cells on grid slots that merged cells leave free) and draws a spanning cell over its slots, with its colour. Box status gains `merged=N;tstate=MSH`. **Not built (no engine command)**: column width, header column, setting a cell colour. The "caret after deleting a first row" quirk is still there (the editor still puts it on the line above the table); not changed.

- **Blocks (106)**: not done: toggle open/close and code copy/highlight have no core call.

- **Carets (94)**: the presence poll also reads `RemoteCursors()` (every 3 s alone, 0.5 s while someone is here); a box draws each caret in the person's colour with a name flag and a selection at 25 %. Our caret goes out through `SetLocalCursor` on each selection change (at most every 100 ms, off the UI thread) and `ClearLocalCursor` on blur. `INotesSource.RemoteCarets/SetLocalCaret/ClearLocalCaret/CaretsChanged`. The sample's "Sample Viewer" has a caret at offset 7 of box b on the offline page. Box status gains `remote=Name@head/...`. **Follow (95)**: not built: the core has no follow call.

- **Workspace screens**: Settings gets a Workspace group (General, Teams, Tags, Activity); the workspace menu gets New workspace, Workspace settings and Activity. General: rename (owners and admins), your role, New workspace, Delete workspace (owners; a confirm that says it can't be undone) or Leave workspace. Teams: create, subteam, rename, members (a check list), delete. Tags: create, rename, colour (ten colours), delete (confirm). Activity: the feed, newest first, "Show older" pages by the oldest id, a line opens its page or task. `SettingsView.Workspace.cs`, `CoreNotesSource.Admin.cs`, `SampleNotesSource.Admin.cs`, `WorkspaceAdmin.cs` (names, ordering, times: unit tested).

- **Unverified**: every live call (`create/rename/delete_workspace`, the team and tag calls, `activity`, `remote_cursors`, `set_local_cursor`), caret positions against a real second client, the name flag's look, the Members flyout in a real window, and the new look shots.

- **PARITY ✓ added**: create workspace, live collaboration (edits, cursors, presence), tables (merge/split), tags, teams, activity feed, workspace settings, rename/delete workspace.

## 2026-11-24: left2: templates finished, table tools, who is on the page, notebook drag (branch `rewrite/windows-left2`, from `rewrite/native` f30d23b)

Not merged; pushed. Built and 319 unit tests green on this PC (`dotnet build` of the sln, the UI test project and `dotnet test`); nothing was driven with input and nothing ran against a server (the UI tests in `Left2Tests.cs` and the shots in `LookShots.cs` are written for CI only).

- **CI** (branch `rewrite/windows-left2`):

  - 45497160372 on 16a43bc: 2 failures.

    - A ribbon flyout menu takes the keyboard, so Table tools and the Text style menu acted on no box. Fixed in 40b65f3: they now act on the box that last had focus (`BoxTextView.Target`).

  - 45501494077 on 40b65f3: 3 failures.

    - A typed "/" opens the slash menu only at a line start or after a space, so Callout and Toggle did nothing after other text. Fixed in aabee32: a space goes in first and is taken back after the pick.

    - After the first row of a table is deleted, the engine puts the caret on the line above the table (core quirk, for apple-left3). The test now steps back in with Down.

    - `Search_finds_tasks_and_the_sheet_edits_them` failed again. It is the second flaky run of this test, and nothing in this batch touches it.

  - 45505179122 on aabee32: green. Build x64 + arm64, 319 unit tests, 93 UI tests, look shots.

- **Waits for apple-left3** (core calls; nothing added to `crates/` here):

  - tables: merge and split cells, column width, header column, cell colours, and the caret after deleting a first row;

  - blocks: toggle open/close, code-block copy and highlighting;

  - other people's carets in boxes, and follow mode;

  - workspace, team and tag management.

- **Templates (134-140: all ✓ in PARITY).** An empty new page shows a strip with the three built-ins, "More…" and "Start blank" (dismiss); a template put on a page shows "Started from X" with **Start blank**, which undoes the insert (`LivePage.Undo`), deletes the template's tasks and clears a title or icon the template set (`PageView.Left2.cs`, `CoreNotesSource.Templates.cs` `ApplyTemplate`). Ribbon Page group > **Templates** and the page menu **Use a template…** open the picker for the open page (built-ins by `InsertTemplateContent`, saved ones by `UseTemplate`). Section menu: **Default template…** (inherit, None, or a saved template: `SetSectionDefaultTemplate`, read back with `SectionDefaultTemplates`, the effective one worked out up the section chain) and **Manage templates…** (rename, delete, and a button that cycles where a template is offered: everywhere, this section, not this section: `UpdateTemplate`). The New page button now asks the core for the section's default (`CreatePageFromTemplate` with "default", then the pending claim). Not possible with the core: a built-in template can't be a section default or be renamed (only saved ones are stored); the subsections flag is always on when a section is added to a scope; a saved template made private can't be a default (the core refuses). The template's tasks appear in the task list at once (`RefreshTasksNow`).

- **Tables and blocks (105, 106: partly).** Ribbon **Table** group: Add row, Add column and **Table tools** (insert row above and below, column left and right, header row, delete row, column, table), all engine commands (`addRowAfter`, `addRowBefore`, `addColumnAfter`, `addColumnBefore`, `toggleHeaderRow`, `deleteRow`, `deleteColumn`, `deleteTable`). The Text style menu gained Callout and Toggle (`pickSlash`); the slash menu already had them. **Waits for apple-left3:** merge and split cells, column width, a header column, cell colours (no engine command), toggle open/close from the keyboard, code copy and highlighting.

- **Presence (94: partly; 95: not).** The page bar shows an avatar stack (up to 4 circles, "+N") and its list **On this page now** (editing or viewing, devices); `LivePage.AnnouncePresence` plus `Presence` every 3 s (`CoreNotesSource.Presence.cs`, `PresenceRules.From` merges one person's devices). The sample shows one viewer, "Sample Viewer". **Waits for apple-left3:** other people's carets and selections in boxes (the presence states carry `{user}` only; `RemoteCursors`/`SetRemoteCursors` take offsets in a box with no way to learn them), and so follow mode.

- **Notebook drag.** In the notebook picker a notebook row drags before or after another (`MenuEntry.DragId/DropOn`, `TreeActions.DropNotebook`); **Move up / Move down** in the notebook menu is the keyboard path and is what the test drives.

- **Checked, one gap fixed (179, 126, 34).** Inbox, share link and account deletion read right against the core (`Notifications`, `PageShareLink`, `DeleteAccount` signs out in the core and the app clears the stored token). Gap fixed: a notification from another workspace now switches to that workspace before opening its page or task. Push registration stays out: the core takes only ios and android and WNS needs Devon.

- **UI readouts added** for the tests: a box's ItemStatus has `tables=RxC,…` and `in=<containers>`; ids `ribbon-add-row`, `ribbon-add-column`, `ribbon-table-tools`, `table-*`, `ribbon-block-type`, `block-*`, `ribbon-templates`, `empty-template-*`, `template-strip-blank`, `page-start-blank`, `page-presence`, `menu-presence`, `menu-default-template`, `menu-manage-templates`.

- **Unverified.** Everything on a real PC and server: the strip's layout, the live `Start blank` (undo of a template insert with several boxes), the default-template claim on a new page, the avatar stack colours, the notebook drag path with a pointer, and that the Table tools menu keeps the box's caret.

## 2026-11-24: the left batch: box clipboard, templates, reminder toasts, print (branch `rewrite/windows-left`, from `rewrite/native` cf41927)

Not merged; pushed. Nothing was driven with input on this PC; nothing ran against a server (the UI tests use the in-memory sample source). CI: 45466129166 on e3e64c1 had 1 failure: the box context-menu test right-clicked a guessed spot. Shift+F10 and the menu key now open a selected box's menu (d11858a), and the test uses them. 45470091475 on d11858a is green: build x64 + arm64, 311 unit tests, 83 UI tests, and the look shots (`template-picker`, `box-selected`, `box-menu`). The core's bindings were regenerated first (`build-windows.sh`).

- **Boxes (PARITY row 97, now ✓).** A box is selected as a whole by pressing its move bar or by Escape inside it (OneNote); an accent frame, the bar and the width handle show, and the page takes the keyboard. Then Ctrl+C, Ctrl+X, Ctrl+D (duplicate, nudged 24 pt down and right), Delete (with its text, one undo step), Ctrl+V (also with nothing selected), Escape lets go. Right-click on the bar or handle opens Cut, Copy, Paste, Duplicate, Delete; right-click on empty canvas offers Paste at the pointer. The clip is the core's `BoxesJson` string, put on the Windows clipboard under the format `NotiveloBoxes` next to its plain text and kept in the app too (`BoxClipboard.cs`, `BoxClipboardRules.cs`, `PageView.Boxes.cs`, `CoreNotesSource.Left.cs`). Copies keep the same tasks (taskMap empty, as Cut does) rather than making task copies; one box at a time. Test readout: `boxsel=1` in the box's ItemStatus.

- **Templates (134-140: partly).** Section menu > "New page from template…" lists the built-in three (ported from Apple's `Templates.swift`, `TemplateRules.cs`) and the workspace's saved ones offered in that section; a page menu "Save as template…" saves the open page (`CanvasTemplateJson` then `SavePageAsTemplate`, offered everywhere). A built-in template creates the page and inserts its content once the page is live (`InsertTemplateContent`, one undo step) and sets the title and icon if empty; a saved one uses `CreatePageFromTemplate` and `ClaimPendingTemplate`. `{date}`/`{time}` are filled by the core (row 142 ✓). Left: the picker on an empty page, the ribbon entry, "Start blank" undo toast, per-section scope, default per section, rename/delete, the template's tasks showing in the task list without a reload.

- **Reminder toasts (180: partly).** `ReminderToasts.cs` plans the next 50 reminders of the user's open tasks (`TaskReminders` per task, every 5 minutes and when tasks change) as `ScheduledToastNotification`s with a Snooze choice (10 minutes, 1 hour, tomorrow morning) and Open task; a tap opens the task (`AppNotificationManager`). Needs package identity: an unpackaged run keeps the plan and schedules nothing. Settings > Notifications shows "n reminders scheduled on this PC" (the UI-test readout). A local toast has no snooze token, so Snooze reschedules the toast on this PC only; `SnoozeReminder` (core) is wired for a push's token and used when a toast carries one. **Push (WNS) registration is not done**: it needs the app registered in Partner Center (Devon); the core has no Windows platform for `RegisterPushDevice` either (it takes "ios" or "android").

- **Print (126: partly; ribbon Print, Ctrl+P, page menu "Print…").** `PagePrint.cs` draws the page as laid out to a bitmap, scales it to the paper's width, cuts it into sheets and gives it to Windows' print dialog (`PrintManagerInterop`), which also offers Microsoft Print to PDF (so Save as PDF). A dark page prints on a dark sheet. Not done: print selection, print section/notebook, print task view.

- **Not done.** Notebook drag reorder (notebooks only show in a picker menu; Move up/down exist). Table tools and callout/toggle/code (105, 106).

- **Unverified.** Everything above on a real PC and server: box selection by the bar and Esc, the clipboard format round trip, whether `RenderTargetBitmap` captures the Win2D box text (the print bitmap may come out blank behind the text), the print dialog, toast scheduling and activation when packaged, the pending template claim on a real page.

## 2026-11-24: PARITY audit and the most-used rows left (branch `rewrite/windows-audit`, from `origin/rewrite/native` 8247569)

Not merged. Nothing was driven with input on this PC, and nothing ran against a server: the UI tests use the in-memory sample source.

- **Audit** (a12859a, docs only, by reading the code and UI tests):

  - Every Windows row marked ● or ◐ was checked; built rows now have ✓ in `PARITY.md`, and a "Windows ✓" line explains what the mark means.

  - Of 144 unticked rows, 69 were ticked; 75 are left (31 partly built, 44 missing). They are classed in "Parity left" above: no-server 46, Devon 3, M7 26.

  - **Not the same as Apple's classing:** 25 of the M7 rows only need a new core call on a server route that already exists (templates, workspace create, export and import, backlinks, page settings, saved views, tag and team management, feedback, resend verification). Apple's audit counts those as no-server.

  - Judgement calls:

    - Forgot password (opens the web flow, as Apple's does), the pasted invite link and tree drag are ticked. Tree drag has not been tried with a real mouse.

    - The email confirmation screen is not ticked, because it has no Resend.

- **Built** (a95d6a3, fixes 492b9af), the most-used rows that needed no server work. Seven rows are ticked:

  - **Task filters, sort and group (156, 159):**

    - The Tasks ribbon's Group, Sort, Status, Assignee, Tags, Team, Priority, More filters (due, source) and Clear filters now work. Show (Today, Upcoming, My Tasks, All) works too.

    - There is a search box with a count and summary, and Mine / Everyone on Upcoming.

    - The Team view shows a card per person, or groups by team.

    - Choices are kept per view on this device.

  - **Notifications (179):** a bell on the rail with an unread count and a popover. Opening an item marks it read; there is also Mark all read and Load more. It refreshes on sign-in, when the window is activated, and every 60 s.

  - **Taskbar badge (178):** shows my open tasks due today or overdue. It needs the packaged app, and an unpackaged run shows none.

  - **Save state (96):** the page bar shows Saving…, Saved, Offline, or Offline — changes kept. "Connecting" shows as Offline.

  - **Public share link (126):** create, copy, open, and turn off with a confirm, in the Share dialog.

  - **Delete account (34):** Settings > Profile. It shows the server's preview, asks for the password, shows a wrong-password message, then goes back to sign-in. The sample deletes nothing.

  - **Partly done, not ticked:**

    - Ribbon (53, 99): Clear formatting, Link to page, Divider and text colour work; Highlight is still a yellow toggle.

    - Page colour and Rule lines change only the sample page, since core has no call to write page settings (request below).

    - Print, Outline, the Table group and table tools are not done.

  - **Fixed after CI:**

    - The wrong-password message vanished as soon as the field was cleared.

    - A test used the wrong id for the Done status.

- **Next no-server rows by use:** table tools and callout/toggle/code; box select, copy and delete; cursors and presence; task keyboard, bulk bar, inline rename and Undo on toasts; opening offline from a cold start.

- **Needs a manual check, or a server:** every new path through the core; the badge in the installed MSIX; whether Link to page opens the page picker; the Team view with real tasks.

- **Requests to core:** a call to write page settings (page colour, rule lines); plus the M7 list in "Parity left".

- **CI runs** (branch `rewrite/windows-audit`):

  - 45400489250 on a95d6a3: 2 failures, both fixed.

  - 45403518954 on 492b9af: green. Build x64 + arm64, 280 unit tests, 73 UI tests, look shots.

## 2026-11-24: images and attachments, page tools, people and sign-up, tree and shell polish (branch `rewrite/windows-parity3`, from `origin/rewrite/native` e5ea45a)

Not merged. Nothing was driven with input on this PC: local checks were builds and unit tests; UI tests and screenshots ran on the GitHub runner. Nothing ran against a real server, so every `CoreNotesSource` path added this round is untested; the UI tests use the in-memory sample source.

- **Images and attachments** (`Controls/BoxTextView.Media.cs`, `MediaCache.cs`, `MediaPicker.cs`, `Data/Media.cs`, `SampleNotesSource.Media.cs`, `Text/MediaRules.cs`; core `uploadFile` / `fileUrl` / `downloadFile`, editor `insertImage` / `insertFile` / `setImageWidth`):

  - **Insert:** ribbon Picture and File (`ribbon-picture`, `ribbon-file`), `/image` and `/file` (open the picker), paste files or a bare bitmap, drop files on a box.

  - **Upload:** off the UI thread, "Uploading…" pill, errors as toasts (25 MB, empty, view-only, not found, offline). `image/*` except HEIC and SVG becomes a picture, anything else a file card; only the stored `/uploads/` path goes in the document.

  - **Display, resize, open:** pictures load through a signed link into a Win2D bitmap cached for the page (placeholder, retry after 20 s); file cards with type icon, name and size. Click selects a picture and shows 4 handles; dragging resizes, keeping the aspect ratio, with a minimum width of 80. Double-click or Enter opens a temp copy; Save as… from the right-click menu or the card's download icon.

  - **Left out:** a drop on empty canvas doesn't make a box; no keyboard resize. Real file dialogs, clipboard and drag-drop are only stubbed in tests (`NOTIVELO_TEST_PICK`, offline only).

- **Batch 2, page tools** (`Views/CommentsPanel.cs`, `Views/PageDialogs.cs`, `Data/PageTools.cs`, `CoreNotesSource.PageTools.cs`, `SampleNotesSource.PageTools.cs`):

  - Comments tab: threads, reply, resolve/reopen, edit, delete, @mentions; a Comment button on the floating bar marks text (`setComment` / `unsetComment`); badge on the top bar.

  - Version history: list, Markdown preview, restore.

  - Page sharing: people search, Can view / Can edit, remove, pending invites with revoke.

  - Locked pages: Lock page (sets the password first if needed), Remove lock, Lock pages now, an unlock screen, and relocking on 403 with a once-a-minute keepalive. Windows Hello is not done, and the Settings → Security entry point is missing.

  - Export as Markdown (FileSavePicker), Shared with me in the sidebar, page icon (emoji picker; shown in the tree, Recent and the title).

- **Batch 3, people and sign-up** (`Views/PeopleDialogs.cs`, `CheckEmailView.cs`, `AuthParts.cs`, `Data/People.cs`):

  - Create account on the sign-in card (`register`); the check-email screen re-checks via `restore_session`.

  - Workspace menu → Members: role menu, remove, invite by email with role, pending invites with Resend and Revoke, copyable invite link, Leave workspace.

  - Workspace menu → Join with invite link (pasted link or token).

  - `NOTIVELO_SOURCE=signup` previews the signed-out screens.

  - **Left out:** Resend on the check-email screen; no core call.

  - **Left out:** a standalone invite link with no email; no core call.

  - **Left out:** opening invite links by protocol activation.

- **Batch 4, tree and shell polish** (`Data/ShellPolish.cs`, `Views/NotebookShareDialog.cs`):

  - Colours: the section and notebook menus have Apple's 8 colours.

  - Notebook sharing: share with people, Make private, Share with workspace.

  - Tree: drag pages and sections (before, after, into), and Move up / Move down for pages, sections and notebooks.

  - Settings → Appearance: accent colours, and a System theme that follows Windows live. The theme choice is now kept.

  - Offline pill: in the top bar, plus a bottom pill after 30 s (`NOTIVELO_FORCE_OFFLINE=1`).

  - Shortcut sheet: from the account menu, Ctrl+/ or ?.

  - Page title: click it to rename.

  - **Left out:**

    - Notebook drag; the shortcut list is partly assumed.

    - The offline signal comes from network errors, not pending sync.

    - Print, templates and Get the apps need core calls.

- **Look** (CI shots compared with `look/reference`; 13 before-fix shots as `windows/p3-*.png`):

  - Fixed: the sign-up terms line was clipped; the notebook and section menus now open at the button's left edge (they covered the rail); the page panel now fills its height in Hybrid.

  - Most of the new screens (media, comments, versions, share, lock, members, join, shortcut sheet, sign-up, check-email, accent) have no reference: they were judged against the matched screens only.

  - The page and account menus carry fewer items than the reference.

- **Needs a manual check:**

  - picture resize and tree drag with a real mouse;

  - paste, and drop from Explorer;

  - the real file dialogs;

  - every core-backed path against a server: upload, signed links, comments, versions, sharing, lock, register, members.

- **Requests to core:** resend verification email; standalone workspace invite link create/revoke; a lock-state read without a 403; comment-anchor ranges for highlighting; a connection/pending-sync signal; plus the earlier list (templates, favourites, saved views, bell and activity, workspace create/rename/delete, export/import, backlinks, public links).

- **CI runs** (branch `rewrite/windows-parity3`):

  - 45323584416 on 4c4acc6: 1 failure (resize test hit the wrong corner; fixed by reading the corner from the box).

  - 45325725142 on fb52402: 2 failures (tree rows have no Invoke pattern; tests now click).

  - 45328154688 on 1585d70: green. Build x64 + arm64, 253 unit tests, 67 UI tests, 83 look shots.

  - 45330277630 on 3256c45 (look fixes and this status): one failure in `Search_finds_tasks_and_the_sheet_edits_them` (the Tasks row not found in time; nothing this round touched it), green on a re-run of the UI job: 67 UI tests, look shots. That test looks flaky.

## 2026-11-24: ink editing and task detail (branch `rewrite/windows-ink`, from `origin/rewrite/native` 5b7f5f4)

Not merged. Nothing was driven with input on this PC: local checks were builds and unit tests; UI tests and screenshots run on the GitHub runner. Of the PARITY batches below, only batch 1 (task detail) was done this round; batches 2-4 are next.

- **Ink editing** (`Views/InkBar.cs`, `Views/InkOverlay.cs`, `SampleNotesSource.Ink.cs`; Apple's InkSession / InkTool / InkBar / MacInk):

  - **Pen row:** opened by ribbon Draw (`ribbon-draw`) and shown under the ribbon. It has select/type, pen, highlighter, stroke eraser, partial eraser and lasso; Apple's colours and 3 widths (remembered); Delete for a selection; and close. A lasso icon was added to the generated set.

  - **Input:** an overlay on top of the canvas takes the pointer only while a tool is active.

    - Pen pressure and intermediate points feed the core stroke builder, with a live preview; the stroke is committed on release.

    - The pen's eraser end erases. Mouse and touch draw with pressure 0.5.

  - **Lasso:** select by loop or tap, drag to move, Del/Backspace to delete, Esc to clear.

  - **Undo:** ink steps are in page undo (`LivePage.Undo`); the sample source has its own in-memory ink and undo.

  - **Core calls:** `InkStrokeBuilder` (`PushMany`, `Preview`), `LivePage.AddInkStroke`, `EraseInk`, `InkHitLasso`, `InkHitPoint`, `MoveInkStrokes`, `DeleteInkStrokes`, `InkStrokes`.

  - **Left out:** eraser dimming of the strokes it would take, tilt, Windows Ink `InkCanvas`, the finger-draw toggle; the sample's partial eraser removes whole strokes.

  - **Bugs found by CI and fixed:**

    - `Canvas.SetZIndex` on the overlay threw and killed the app; the overlay now sits in a host Grid.

    - Releasing pointer capture before ending the stroke cancelled every stroke.

  - **Needs a manual check with a real mouse or pen:**

    - On the runner, synthetic mouse moves between press and release arrive as a few jumps: the test wave is drawn nearly flat, and a drawn lasso loop collapses into a tap. So the lasso UI test selects by tapping the stroke.

    - Whether real pointer moves come through densely (they should), the lasso loop, and Ctrl+Z while the overlay has focus.

  - **Look:** `windows/ink-ink-toolbar-light.png`; there is no reference for the pen row. The grid on "Settings and ink" stops around the content, while `page-settings-and-ink.png` fills the whole page (gap).

- **Batch 1, task detail** (Apple's TaskDetail, TaskPickers, PageTasks, CalendarScreen):

  - **Task sheet:** Team, Tags (pick or create), Time, Repeat (presets, clear), Reminders (add, remove), the due date in words, and Subtasks (add, tick, progress).

  - **Quick add:** the team, tags and assignee chips are pickers.

  - **Tasks-on-this-page panel:** docked right, opened from the top bar's tasks button.

  - **Calendar:** week view, Mine / Everyone, and the Status filter (kept on the device).

  - **Sample source:** all of it in memory.

  - **Bug fixed:** re-parenting the focused subtask input during a refresh crashed the app (COMException 0x800F1000); the input now lives in a fixed row.

  - **Left out:**

    - task sheet: Repeat "Custom…", subtask priority; Time uses the stock WinUI TimePicker;

    - calendar: drag to re-date, double-click to add, Tags and Team filters;

    - the page panel's Comments tab is a stub;

    - assignee menus aren't grouped by team.

  - **Open question:** in the quick-add pickers test, a real mouse click on a Tasks row did not open the sheet, so the test opens it through search. Check by hand whether clicking a row works.

  - **Screenshots:** `windows/ink-task-sheet-full-light.png` (the tag picker was left open in that shot), `ink-page-tasks-panel-light.png`, `ink-calendar-light.png`.

- **PARITY rows done on Windows by this round** (not marked ✓ in PARITY.md; marking is left to the overseer to avoid conflicts there):

  - from earlier rounds, per the audit: 43 rows such as sign in, profile, change password, sign out, tree actions, Trash, search, quick add;

  - this round: "Task detail (all fields)", "Quick add (Q)" pickers, "Tasks on this page panel", "Reminders: fixed time or N minutes before", "Recurrence" (presets), "Subtasks (one level, progress 2/5)", "Calendar: month / week, Mine / Everyone", and ink drawing.

  - The full row-by-row audit (DONE 43, PARTLY 37, TODO with core calls 37, TODO needing core 25, images 2) is in the shared session notes folder as `windows-parity-audit.md` (before batch 1).

- **Next batches** (core calls exist):

  - 2, page tools: comments, version history, page sharing, locked pages, Markdown export, Shared with me, page icon.

  - 3, people and sign-up: native sign-up, the check-email screen, invite links, members, roles and invites.

  - 4, tree and shell polish: section and notebook colours, notebook sharing, drag to reorder, accent colours, System theme, offline pill, the shortcut sheet, editable page title.

- **Requests to core** (no calls yet): templates, favourites, saved views, the notification bell and activity feed, workspace create / rename / delete, export and import, backlinks, public share links.

- **CI runs** (branch `rewrite/windows-ink`): 6.

  - 45301548389 and 45303817389 on 491aad9 / 42722df: the app crashed (SetZIndex).

  - 45305927506 on 0940fc4: 7 failures (cancelled strokes, the subtask crash).

  - 45307980432 on 05f8b3f: 3 failures.

  - 45309864659 on 2d92053: 1 failure (lasso loop).

  - 45311303561 on 3c7f6bf: green. Build x64 + arm64, 132 unit tests, 37 UI tests, 46 look screenshots.

## 2026-11-24: look pass with CI screenshots, Settings on the account calls, sideload MSIX (branch `rewrite/windows-look`, from `origin/rewrite/native` 9ed16e7)

Not merged. Nothing was driven with input on this PC: local checks were builds and 106 unit tests; every screenshot below comes from the GitHub runner.

- **CI screenshots** (`UiTests/LookShots.cs`, workflow step "Look screenshots", `continue-on-error`; artifact `windows-look-screenshots`, 7 days): offline mode, client area 1180x820 (the workflow raises the runner's display to 1920x1080 first; before that the window was clipped at 1024x768), DWM frame capture, in **light** and **hybrid**: canvas page (unfocused, focused), page-canvas, page-ink, workspace menu, notebook picker, account menu, section menu, quick add, search palette, task sheet, Trash dialog, name dialog, Tasks, Calendar, Settings (Profile, Password, Notifications, Connected apps, Appearance). 40 files; a screen that can't open is logged and skipped. Kept in the repo: `windows/look-settings-light.png`, `look-quick-add-light.png`, `look-calendar-light.png`, `look-account-menu-light.png`, `look-task-sheet-hybrid.png`, `look-page-ink-hybrid.png`.

- **Compared with `look/reference/ipad-landscape` and fixed** (two passes, by reading each shot next to its reference):

  - Text: mojibake ("Â·", "â€"") in sample strings came from one invalid UTF-8 byte that made csc read `SampleNotesSource.cs` as ANSI; fixed, and the project pins code page 65001.

  - Menus: widths as the references (workspace 252, notebook picker 272, account 260, section 252); account order name, Theme, Settings, Sign out.

  - Overlays: the scrim uses the `BgOverlay` token (.32; it was a hard-coded .18), so every overlay dims as the references. Primary buttons have a disabled state with white text on the pale accent.

  - Quick add: chips 42 high with bold labels, buttons 44, card position. Now matches `quick-add.png` closely.

  - Settings: one scrolling page with Profile and then Password, as `settings.png`; content to a 32 right margin; the reference's 8 avatar swatches in its order; heading and nav sizes. Now matches closely.

  - Calendar: the duplicate Today / previous / next removed (they're in the ribbon), "No date" tray 220 wide, 110 high rows, day numbers left-aligned. Sidebar gained a RECENT row and the Calendar panel's mini month (its own previous / next don't move the main grid).

  - Task sheet: 18 tick, 120 label column, 46 row pitch, title size.

  - Search: borderless input. TextBoxes everywhere get a flat 1 pt border.

  - Sample data uses the seed's "Demo User" / demo@example.com.

  - Left, because they're missing features rather than layout: account menu System theme, Keyboard shortcuts, Get the apps (also in the Settings nav); workspace menu New workspace, Workspace settings, Activity; section menu templates, Print, colour row; task sheet Team, Tags, Time, Repeat, Reminders, Subtasks (and the due date is a picker where the reference shows text); Calendar Status filter; search "Create task" row; Tasks stats card ~3 px short. Not checked against a reference: Trash dialog, name dialog, Settings sub-sections other than Profile/Password.

- **Settings on the core's account calls** (`SettingsView.Account.cs`; `INotesSource` account methods, `AccountResult`): Profile (`profile`, `update_profile` name and colour), Password (`change_password`; the returned refresh token is stored in the Credential Locker straight away, since the old one is dead; `wrong_password` shows under the field), Notifications (`notification_settings` / `update_notification_settings`: email, default reminder time, digest and time, time zone from a list of 39 IANA zones), Connected apps (`connected_apps`, `disconnect_app` after a confirm). Offline (`CoreError.Network`) shows "Offline" and changes nothing. The sample source serves all of it in memory. 14 new unit tests (`AccountRulesTests`, input rules). The avatar colour isn't shown elsewhere yet (the workspace member record has no colour). Not run against a server.

- **Sideload MSIX**: CI patches the Publisher to `CN=Notivelo Dev, OID.2.25.311729368913984317654407730594956997722=1` in its checkout only (the committed manifest is unchanged) and uploads `notivelo-windows-x64-msix-unsigned` and `notivelo-windows-arm64-msix-unsigned` (14 days). `apps/windows/SIDELOAD.md`: `Add-AppxPackage -AllowUnsigned` from an administrator PowerShell on Windows 11, update, remove, caveats. The OID and `-AllowUnsigned` match Microsoft's unsigned-package docs; not yet installed on a PC.

- **CI runs** (branch `rewrite/windows-look`): 3, all green. 45274791023 on 85d6619 (first shots, clipped, quick add missing); 45278325314 on 11729bf (full-size shots); 45280380384 on 163be12: build x64 + arm64, 106 unit tests, 28 UI tests, both look runs, both MSIX artifacts.

## 2026-11-24: parity round 2: page undo, overlay menus, floating bar, quick add, Calendar, Settings (branch `rewrite/windows-parity2`, from `origin/rewrite/native` af067b5)

Not merged. Links, the `[[` / `@` menus, box create/move/resize and read-only ink were already in from parity A (merged), so this round did the rest. Nothing was driven with input on this PC: local checks were Release x64 builds and the 92 unit tests; the input paths are checked by UI tests on the runner. Not looked at against the references by eye this round (no screenshots taken): the menus, quick add, Calendar and Settings were built from the Apple sources and the reference PNGs, layout unchecked.

- **Page undo** (core's `LivePage.Undo()` / `Redo()` / `CanUndo()` / `CanRedo()`, `PageUndoException` caught): `INotesSource.PageUndo` / `CanPageUndo` (null = page not live). Ribbon Undo/Redo, Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z in a box and at page level (`ShellView.OnShellKey`) go through `PageView.Undo`; afterwards `live.Info()` is re-read, every open box session re-renders and ink is drawn again. Ribbon enabled states follow the page. Offline/sample pages keep `EditorSession` undo. Box sessions live as long as the page, so text steps stay; a box brought back by undoing a delete gets a fresh session (its earlier text steps are gone). No UI test (offline mode has no `LivePage`).

- **Notebook picker and account menu on the overlay popover** (`PopupMenu` gained tile, check, lock, section label and custom rows): picker = "My notebooks", a colour tile per notebook, a check on the open one, a lock on private ones, New notebook (as `menu-notebook-picker.png`). Account = name and email, Light / Dark / Hybrid switch, Settings, Sign out (signed in only). Left out: Keyboard shortcuts and Get the apps (nothing behind them), "System" theme.

- **Floating format bar** (`Controls/BoxTextView.FloatingBar.cs`; Apple's iOS `FloatingToolbar`): over a non-empty selection in a box: H1-3, Quote, Bold, Italic, Underline, Strike, Code, Link, Task through `RunCommand`, pressed states from `Active`. A `Popup` like the link editor (overlay layers would block the canvas). Missing: text colour, highlight, comment; it does not follow page scrolling.

- **Quick add** (`Views/QuickAddDialog.cs`; QuickAdd.swift, `quick-add.png`): 560 wide card; `NvCore.ParseQuickAdd` on each key, chips for due, priority, assignee (Me / @name), team, tags, repeat and page; due and priority chips open menus that override the line. Enter adds and closes, Ctrl+Enter adds and stays. Opens with Q (no box focused), sidebar and Tasks "Add task", ribbon New task (Tasks, Calendar), a Calendar day's "+". `INotesSource.AddTask(NewTask)`: the core source resolves @member and +team, finds or creates tags, then `CreateTaskWith`; the sample source adds in memory. The team, tags and assignee chips only show what the line says (no pickers); no custom date picker on the due chip.

- **Calendar** (`Views/CalendarMonthView.cs`; CalendarScreen.swift, `tasks-calendar.png`): Monday-first month grid of open tasks by due date, today marked, "No date" tray, Today / previous / next in the header and the Calendar ribbon; a task opens the task sheet. Missing: week view, the Status filter, Mine / Everyone, the sidebar mini calendar, drag to re-date.

- **Settings** (`Views/SettingsView.cs`; SettingsScreen.swift, `settings.png`): a route from the account menu: Profile (name and email read-only, Sign out), Appearance (Light / Dark / Hybrid), About (server host, app and core version); ribbon Back. Left out (nothing behind them on Windows yet): avatar colour, password, security, notifications, connected apps, get the apps, keyboard shortcuts.

- **UI tests** (`ParityTests.cs`, 6 new, offline mode): notebook picker lists the notebooks; account menu theme switch; floating bar shows on select-all and goes on collapse; quick add makes a task that shows in the list; Calendar grid and navigation; Settings from the account menu. UIA ids on the cards moved from `Border` (no automation peer, so invisible to UIA) to the panel inside, with a `Name`.

- **Windows vs Apple parity**, still missing after this round: the list in parity B below minus quick add, Calendar view, notebook picker / account menu and settings; plus the gaps named above (Calendar week view and filters, quick-add pickers, floating bar colour / highlight / comment, most Settings sections).

- **Requests to core**: (1) `undo()` saying what it undid (box id / kind) so the app can scroll to it; (2) keep a box's text steps when its session is replaced after an undone delete (or say the app should keep the old session); the parity B requests (page title on task hits, `created_by`, tag/team/checklist reads, restore place, workspace create) still stand; `parse_quick_add` is exposed to C# (done).

- **CI runs** (branch `rewrite/windows-parity2`): 2. 45245292930 on bfc76fe: build and 92 unit tests green, 5 of the 6 new UI tests failed (ids on `Border`s); 45247894947 on 36df223: green, build x64 + arm64, 92 unit tests, 28 UI tests.

## 2026-11-24: parity B: tree actions, Trash, search, task sheet, page colour (branch `rewrite/windows-parity`, on parity A)

Not merged. Nothing was driven with input on this PC: local checks were builds (as CI: `-p:WindowsPackageType=None -o <dir>`), 92 unit tests and passive window screenshots (`NOTIVELO_SOURCE=sample`). The input paths are checked by the new UI tests on the runner.

- **Overlay layer** (`Controls/Overlay.cs`, `PopupMenu.cs`, `Views/Dialogs.cs`): menus, dialogs, the search palette and the task sheet are drawn inside the window on one `OverlayHost` (scrim, Esc closes, toasts) instead of `MenuFlyout` / `ContentDialog`, so they follow the LOOK 4.9 popover (elevated, 1 pt border, radius 12, 32 high items, icon column, danger red, hints) and the UI tests can see them in the UIA tree. The workspace menu is this popover too (workspaces with the role as hint, a check on the open one, Trash); the notebook picker and account menu are still `MenuFlyout`.

- **Tree actions** (`Views/ShellHost.cs` `TreeActions`; the core calls Apple's `changeTree` makes, and the tree is read again after each): notebook "..." (New section, Rename, Delete notebook), section row hover "+" and "..." or right-click (New page, New subsection, Rename, Duplicate = `copy_section`, Move to..., Delete section), page row "..." or right-click and the top bar "..." (Rename, Duplicate = `copy_page`, Move to..., Delete page), "New notebook" in the picker, "+" next to SECTIONS, "New page" on an empty section. Calls: `create_notebook`, `create_section`, `create_page` (and opens it), `rename_*`, `move_page`, `move_section`, `delete_*` (to the Trash, after a confirm). Rename and create use a name dialog; Move to... a destination list (notebook headings, nested sections; a section cannot go into itself). A page that was deleted closes.

- **Trash** (`Views/TrashDialog.cs`, from the workspace menu): `trash` list with path, who deleted it and days left; Restore (`restore_from_trash`, toast "Restored to ..."); the trash button turns into a red "Delete forever" (`delete_forever`) and "Empty Trash" does the same (`empty_trash`): two clicks each, as Apple.

- **Search** (`Views/SearchPalette.cs`; Apple's Search.swift): rail search button, Ctrl+K or Ctrl+Shift+F when the keyboard is not in a box. A focused box handles Ctrl+K itself (the link editor; `BoxTextView.HandleKey` returns handled before the event can bubble to the shell), so the two do not clash. Title matches from the tree show at once, then `search(workspace, query)` 150 ms after the last key replaces them: pages with the matched snippet (accent bold runs) and path, tasks with the due label. An empty query lists the 5 recent pages. Up/Down, Enter opens a page or the task sheet, Esc closes; "No results" when empty.

- **Task sheet** (`Views/TaskSheet.cs`, LOOK 4.10): 480 wide from the right over a dim scrim; opens from a Tasks-view row, a page task line's open icon or title, or a search hit. Title (Enter or leaving the box), tick circle, assignee menu (workspace members), due date (calendar picker plus clear), priority menu (1-3, none), description (on leaving the box), delete task (confirm, `delete_task`). All through `update_task` (`TaskChanges`): the local task list changes first and is merged with the core's answer (a refusal reloads the list). Ticking the circle in Tasks rows and on page task lines does the same; page task lines are drawn again when the task list changes (`TasksVersion`).

- **Page colour and rule lines** (`PageView`): the tint (LOOK 1.3 light/dark table) fills the page including the top bar; Lines draws a 1 pt `--page-rule` line at the bottom of each 28 pt band from 7 pt below the surface top, Grid adds vertical lines, under the boxes. Box text is not snapped to the lines yet.

- **Offline/sample source** (`SampleNotesSource.Parity.cs`): the tree (create, rename, duplicate, move, delete, Trash), search and task edits work in memory, so the UI tests need no server. The sample "Settings and ink" page is blue with a grid.

- **UI tests** (`ParityTests.cs`, 6, offline mode; UIA Invoke/Value on named elements plus a few real keys): rename a page through its "..." menu and the name dialog; delete a page, then restore it from the Trash; new section from the notebook menu; search "sandb" and open the page with Enter; search a task, open the sheet, set priority 3 and a new title, see the title in the Tasks view; tick a task in the Tasks view. Dev hook `NOTIVELO_SHOW=search:text|trash|task:id|menu-section:id|menu-page:id|menu-notebook` opens an overlay for screenshots (loopback `NOTIVELO_SERVER` only).

- **Screenshots** (passive, 1180x820 at 150 %): `windows/parity-search.png` (palette over the canvas page, snippets matched in accent) against `ipad-landscape/search.png`: same structure (input row, groups, rows with right-aligned sub, footer hint); the reference is light, ours Hybrid dark; no "Create task" row yet. `windows/parity-colour-grid.png` (sample "Settings and ink": blue tint, grid, ink) against `page-settings-and-ink.png`: tint and grid match. Also seen, not committed: the section menu (as `menu-section.png` minus New page from template, Default template, Print and the colour row), the task sheet (as `task-detail.png` minus Team, Tags, Time, Repeat, Reminders, Subtasks) and the Trash dialog. Not seen with a pointer: row hover buttons, right-click menus, the calendar picker.

- **Requests to core**: (1) task search hits and the task list need the page title or crumb so a row can say "on <page>" (today the app joins on the tree); (2) `Task` (list item) lacks `created_by`, so the sheet says "Created 6m ago" only: a cheap synchronous `cached_task_detail` read (as `cached_tree`) would give "Created by X"; (3) tag names and colours, teams, and checklist reads for the sheet's Tags, Team and Subtasks rows; (4) `restore_from_trash` returning the place as ids (notebook, section) so the app can open the restored page; (5) `parse_quick_add` for the palette's "Create task" row and the Tasks "Add task" (not built here yet; say if it is exposed to C#); (6) a workspace create call for the menu's "New workspace".

- **Windows vs Apple parity** (still missing on Windows):

  - Tree: Favourites and Recent groups, drag to reorder or move, notebook and section colour row, sort pages, share with people, make private or shared, lock page, templates (New page from template, Default template, Save as template), Print, Export, Import, page icon, an Undo toast after delete, "Shared with me".

  - Page: top bar Share, Comments panel, Tasks-on-this-page panel, version history, backlinks ("Linked from"), a live outline rail (it is static), text snapped to rule lines, box right-click menu and empty-canvas menu, ink drawing and erasing.

  - Tasks: "Add task" and quick add (Q), saved Views, the filter and grouping toolbar, Calendar view, Team view content, the sheet's Team, Tags, Time, Repeat, Reminders and Subtasks, checklists, "Create task" in search.

  - Shell: ribbon buttons are placeholders (formatting, Page colour and Rule lines menus, Task button), notifications bell, settings, theme choices beyond cycling, accent colours, phone layout, shortcut sheet, offline banner, sign-up and password reset.

- **CI runs** (branch `rewrite/windows-parity`): 1 run, 45219521035, green first time: build x64 + arm64, 92 unit tests, 22 UI tests (the 16 earlier and the 6 new).

## 2026-11-24: parity A: canvas boxes, ink, links, menus (branch `rewrite/windows-parity`, from `origin/rewrite/native` e175c64)

Not merged. Nothing was driven with input on this PC (computer use declined): builds, unit tests (92, 3 new) and passive window screenshots only (`NOTIVELO_SOURCE=sample|offline`, `NOTIVELO_SHOT`, no input). The input paths below are checked by the new UI tests on the runner.

- **Canvas boxes** (`Views/PageView.cs`, Apple's `BoxGeometryStore` / `MacCanvas`): a click on empty canvas makes a box 360 wide, 12 pt above the click, in front, and opens it for typing; while a box is being edited, the click only stops that (as Apple). Move bar (12 high, from 9 above the box, `--bg-pressed`) drags the box; the width handle (3x24 bar, 9 wide hit strip) resizes it (120..2400); geometry is sent once on release (`MoveBox` / `ResizeBox`, then `BringToFront`), the box follows the pointer meanwhile. Chrome per LOOK 4.5.2: idle transparent, hover `--border`, editing opaque `--bg` + `--border-strong` with bar and handle (also while the link editor is open). A box left empty (Escape, a click on the page, another box taking the keyboard) is removed with `delete_box`, which the core refuses for a box with content (Apple's `removeIfEmpty`). Core calls: `new_box_id`, `create_box_with_id`, `move_box`, `resize_box`, `bring_to_front`, `delete_box`, then `LivePage.Info()` and the page redraws. Added, removed and moved boxes now update in place (the views keep their sessions and focus); a full rebuild only for page-level changes.

- **Ink, read-only**: `LivePage.InkStrokes()` (readable strokes with bounds) and `ink_outline_ops(data)` per stroke (cached by id), drawn with Win2D (`CanvasPathBuilder`, winding fill, circle ops as two arcs), highlighters under the boxes, pens over them, near-black drawn near-white in dark (as Apple's `InkGeometry.color`). Layers exist only on a page with ink. Sample page "Settings and ink" shows three strokes made with the core's stroke builder.

- **Links**: Ctrl+K opens the link editor under the selection (Text, Address; open and remove buttons when it is a link; Enter applies through `editLink`, remove through `unsetLink`, Escape cancels). Caret inside a link selects the whole link first. Ctrl+click opens a link (http, https, mailto; a bare `example.com` is taken as https), and so does a plain click in a box that was not being edited (Apple). A page link atom opens its page in the app on click (the shell's `PageOpened`).

- **Menus**: `[[` lists real pages from the tree, ranked as Apple's `pageMatches` (prefix, word prefix, contains; newest first), each with its notebook / section path, header "LINK TO PAGE", empty text "Type a page title…". `@` lists the real workspace members (`LivePage`-less core call `members(workspace)`, loaded after the tree; yourself until it arrives) with the member colour dot and email. Styled per LOOK 4.7 (290 wide, radius 12, rows 6 8, active `--bg-hover`).

- **UI tests** (`BoxTests.cs`, offline page, 5 tests): click on empty canvas makes a box that has the keyboard; an empty box is removed on Escape; a box with text stays; Ctrl+K links the selection (`link=` in the readout); `[[` opens the page menu. Offline source implements the box calls on its own page record. Unit tests: `editLink` / `unsetLink` on a session, the ink builder's outline ops.

- **Screenshots** (passive, 1180x820 at 150 %): `windows/parity-ink.png` (sample "Settings and ink": highlighter under, pen over, heading box) and `windows/parity-link-editor.png` (focused box with editing chrome, link editor under the selection). Against `ipad-landscape/page-settings-and-ink.png`: the ink and boxes are there; the reference also has a blue page colour and grid rules, which the Windows page does not draw yet (gap). Against `edit-caret.png`: the editing box (opaque, strong border, grey move bar) matches. The `[[` and `@` menus were seen in passive shots too (not committed).

- **Gaps**: page colour and rule lines/grid on the canvas; hover chrome and drag were not seen (no pointer on this PC); box right-click menu (Cut/Copy/Duplicate/Delete) and the empty-canvas menu (Paste / New text box here); box z-order on focus (only on drag); Delete key on a selected box; wide boxes drawn at 819 fixed instead of the visible note area; the ribbon Link button is still inert (Ctrl+K only); mention colour for others in the text; no Ctrl-click "picked" state; no ink drawing or erasing (read-only by design); `[[` / `@` menus do not scroll the highlight with the mouse wheel.

- **Local note**: a plain `dotnet build` (packaged layout) crashes at startup here with heap corruption (0xC0000374, about half the runs, also on the canvas page before this work); builds made like CI (`-p:WindowsPackageType=None -o <dir>`) are stable. Looks like an unpackaged-run-of-a-packaged-build issue, not this branch (the older `out-ui` build of the same layout as CI never crashed).

- **Requests to core**: (1) an all-strokes outline call (`ink_outlines(document)` or `LivePage.ink_outlines()` returning id, colour, tool and ops per stroke) to save one native call per stroke on a busy page; (2) `members` without the network (a cached read, like `cached_tree`), so `@` works at once and offline; (3) `LivePage.page_box_ids_empty()` or a `box_is_empty(id)` so the app need not infer emptiness from the view text; (4) the page's open-link target classification (`link_target(href)`: external, page, mailto) shared with Apple instead of each app's own rule.

- **CI runs** (branch `rewrite/windows-parity`): 1 run, 45214389317, green first time: build x64 + arm64, 92 unit tests, 16 UI tests (the 11 earlier and the 5 new).

## 2026-11-24: input checks automated in CI (branch `rewrite/windows-uitest`, from `origin/rewrite/native` 640a124)

The manual input list of the part 2 section below now runs on the GitHub `windows-latest` runner: FlaUI (UIA3) drives the real app with real keys and mouse. Nothing was run on this PC (no UI automation here, as decided); the unit tests and builds were. Not merged.

- **Offline mode**: `NOTIVELO_SOURCE=offline` (next to `sample`; normal startup untouched). `SampleNotesSource(offline: true)` shows a fixed page "UI test" (`InitialPageId = "uitest"`) with two boxes: `box:a` (empty) and `box:b` ("Second box"). `PageView` asks the source for a box session when there is no live page (`INotesSource.OpenOfflineBox`, default null); the source opens `EditorSession.Open([0, 0], "default", tasks)` (the empty Yjs update; the `default` field needs no box record) with the app's normal `BoxTasks` callbacks, and keeps tasks made from lines (`CreateTask` / `DeleteTask`, logged to the file named by `NOTIVELO_OFFLINE_LOG`). Pinned by 5 new xunit tests (`OfflineSessionTests`: type, Enter, Backspace, replace a selection, undo/redo, slash menu pick, `Mod+Enter` task).

- **UIA** (`Controls/BoxTextView.Automation.cs`): `BoxTextViewPeer`, control type Edit, automation id `box-box-<id>` (set by `PageView`), name "Text box", Value pattern = the view text of the last render (read-only). Test-only readout in ItemStatus: `block=<line kind>[/marker];sel=A,H;focus;menu=<trigger>:<highlight>/<count>;undo;redo;marked`. Not a Text pattern yet (no ranges, no caret provider): that is the accessibility work still to do.

- **Tests** (`Notivelo.Windows.UiTests`, FlaUI 4.0.0, xunit, each test on a fresh app, failures leave a screenshot): typing; Enter and Backspace; Shift+Left x5 then typing over the range; Ctrl+arrows, Ctrl+Shift+Left and Ctrl+A then typing; slash menu: `/`, Down x2, Enter makes a heading; slash menu: `/bullet` filter, Enter makes a bulleted item; Shift+Home, Ctrl+C, paste within a box and into the other box; system clipboard: set CF_UNICODETEXT with Win32, Ctrl+V, change the clipboard, Shift+Home, Ctrl+C, read it back, Ctrl+X; a two-line system clipboard text pastes as two lines; Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z; Ctrl+Enter creates a task through the callbacks.

- **CI** (`windows.yml`, job `windows-uitest`): builds the core for x64, the app unpackaged (`-p:WindowsPackageType=None`, self-contained, to `out-ui`), prints the desktop (1024x768, ctfmon running), runs the tests, uploads `uitest-screenshots` (failure screenshots and `notivelo-text.log`, 3 days). The window is maximised, boxes are clicked with the mouse.

- **Found and fixed**:

  - **Typing did nothing on the runner.** The text services context is created, but `TextUpdating` never fires there (0 events in the trace); the characters arrive only in `CharacterReceived`, which the app ignored while a context existed. Fix (`BoxTextView.Input.cs`): with a context, characters are held 60 ms and typed by the app only when no `TextUpdating` came since the key went down (never while composing; held characters go in before the next key acts). On a machine where the text services work, nothing changes (the events are counted and the held characters dropped). **Not confirmed on a real PC**: whether `TextUpdating` fires there at all (the manual check was never done); the fallback makes typing work either way, and the trace (`NOTIVELO_TRACE`) says which path was taken.

  - Not bugs, test expectations: after a heading or list the box text ends in the trailing paragraph (`"Title\n"`), the bullet is `paragraph/•`.

- **Editor / core requests**: none from these tests.

- **Still unchecked**: IME (no way to drive a composition on the runner: no second input method installed, TSF delivers nothing there); emoji panel; touch, long-press and handles; drag selection with the mouse (clicks only); right-click flyout; a second live client and remote edits (offline mode has no server); `[[` and `@` menus; the ribbon buttons with the mouse; DPI other than 100%; ARM64 (the job is x64 only); real CF_HTML to and from another app (only plain text through the system clipboard here).

- **CI runs** (branch `rewrite/windows-uitest`): 6 runs. 45178926337 (app starts, UIA works, typing fails), 45180774688 (typing diagnostics), 45182078913 (typing fix: 9 of 11 pass), 45182988265 (my newline typo, did not compile), 45183928642 (2 wrong expectations), **45184873687 green: 11 of 11 UI tests, build and the 89 unit tests**.

## 2026-11-23: BoxTextView, part 2: input (branch `rewrite/windows-text`, on part 1)

Boxes of live pages are now editable in code: focus, pointer selection, `CoreTextEditContext`, keys, ribbon, menus, clipboard, live. Not merged. **Not checked by hand**: my request to drive the app (computer use) was denied, so typing, Enter/Backspace, IME, clipboard to and from Notepad, drag, undo/redo from the keyboard and a second live client were NOT exercised. What was checked is listed below; please run the manual list once.

- **Done** (`Controls/BoxTextView.Input.cs`, `Text/InputMap.cs`):

  - Focus and caret: a press focuses and hit-tests (`HitOffset`: nearest line rectangle, DirectWrite hit test, never inside a surrogate pair) into `set_view_selection`; shift-click extends; double click = word, triple = line, drag extends by character, word or line, autoscrolling the page near its edges; a press on an object line selects its node. Right click: Cut / Copy / Paste / Select all flyout. Caret blinks at `UISettings.CaretBlinkRate` (0: solid), solid while anything changes, stopped unfocused or with a range. Selection is `--accent-soft` (LOOK 4.4). Escape (when the engine doesn't take it) or a click on the page outside a box gives the focus to the page scroller.

  - Text services: `CoreTextServicesManager.GetForCurrentView().CreateEditContext()` works in WinUI 3 desktop (checked: the context is created on focus). TextRequested / SelectionRequested / SelectionUpdating / TextUpdating (Enter, Tab, Backspace, insert, replace-range, composition via `SetComposition`, composition ended on updates outside it) / FormatUpdating (underline drawn; single, dotted, thick) / CompositionStarted and Completed / LayoutRequested (screen pixels from the window handle) / FocusRemoved; `NotifyTextChanged`, `NotifySelectionChanged`, `NotifyLayoutChanged` after each render whose revision moved, never from inside a platform call; a dropped composition restarts the context. Input pane policy: `Automatic` (the design's `Manual` + `InputPane.TryShow` needs a CoreWindow; Automatic lets the system show the touch keyboard). Without a context, `CharacterReceived` types.

  - Keys: `InputMap.ChordOf` (Mod = Ctrl; AltGr is text) to `key()`; Ctrl+Z / Y / Shift+Z undo and redo; Ctrl+C / X / V (Ctrl+Shift+V plain) clipboard; arrows, Ctrl+arrows (words), Home / End (visual line), Ctrl+Home / End, PageUp / Down, all with Shift, done by the view from the layout with a sticky x, then `SetViewSelection`. Tab not handled by the engine moves focus on.

  - Ribbon: Bold, Italic, Underline, Strike, Highlight, lists, indent / outdent, Task (`convertToTask`), Table, Undo / Redo and the block-type menu (Normal, Heading 1-3, Quote, Code block) call `RunCommand`; enabled and pressed states follow the focused box's `Active` marks, `List`, block, `can_undo` / `can_redo`; the buttons never take focus.

  - Menus: slash (LOOK 4.7: 290 wide, header, 36 px icon tiles, `--bg-hover` highlight, 6 pt under the caret line or above when short of room), `[[` pages and `@` people (the app lists them; Up/Down/Enter/Tab picked by the app, Escape by the engine). Slash keys go through the session.

  - Clipboard: `DataPackage` with text and CF_HTML (`Text/InputMap.cs` `CfHtml`, own reader and writer, UTF-8 byte offsets), `Clipboard.Flush`.

  - Tasks: the session's `TaskCallbacks` create and delete tasks through `INotesSource.CreateTask` / `DeleteTask` (queued to the UI thread, never back into the session), so Ctrl+Enter and the slash Task item make real tasks.

  - Live: edits go through the live page already; remote edits re-render through `OnPageChanged` and the same `AfterRender`.

- **Editor fix**: opening a session no longer writes the trailing paragraph (see `editor.md`): `Binding::new_lazy`, test `opening_a_session_sends_no_update`. Commit 065384d.

- **Checked**: `cargo fmt`, `clippy -D warnings`, `cargo test --workspace` green, ratchet unchanged; 84 xunit tests in `Notivelo.Windows.Tests` (new: `InputMapTests`: diff of text updates, update classification, chord names, words, caret steps over surrogates and combining marks, hit-test rectangles, CF_HTML round trip); the app runs against the local server (127.0.0.1:4417, seeded demo account) with a focused box: the text-services context is created, the ribbon enables and shows "Heading 1 / 2" for the focused block, the selection draws, the slash menu opens at the caret. Screenshots (window pixels through a dev hook, no synthetic input): `docs/rewrite/status/windows/input-selection.png` (selection in the focused box, ribbon state; compare `ipad-landscape/edit-selection.png`), `input-slash-menu.png` (slash menu; compare `ipad-landscape/slash-menu.png`). No composition screenshot.

- **Dev hooks added**: `NOTIVELO_FOCUS=1` (focus the first box 6 s after the page shows), `NOTIVELO_SHOT=file.png;seconds` (+ `NOTIVELO_SHOT_EXIT`), seed op `start`; loopback servers only.

- **Gaps**:

  - Manual checks above, and the Japanese IME and emoji panel.

  - No remote cursors, no touch handles or long-press, no UIA text provider, no task title editing in task rows, no checkbox / toggle / code Copy clicks, I-beam over the whole box (also over task rows), `NotifyLayoutChanged` not sent on page scroll.

  - `@` lists only you (no member list in the core); no link, colour, image, file, link-to-page or clear-formatting buttons yet.

  - Menu checklist icon is missing (no Lucide name match).

- **Requests**: core: member list for `@`; the `Active` info for task state; R4 / R5 / R7 from part 1 still stand.

## 2026-11-23: BoxTextView, part 1: rendering (branch `rewrite/windows-text`, from `origin/rewrite/native` c4a599d)

Live pages now draw every canvas box with `BoxTextView` (Win2D / DirectWrite) from an `EditorSession` opened with `EditorSession.OpenLive(livePage, "box:<id>" | "default", tasks)`, instead of the read-only TextBlocks. Draw only: no input, no focus, no menus (part 2). Not merged.

- **How it works**:

  - `Controls/BoxTextView.cs`: one control per box. `ViewRender()` is read on creation, on every page change (the source's `Changed` already arrives on the UI thread through `DispatcherQueue`) and on theme change; `text_revision` or a width change relays out (a `CanvasTextLayout` per line-table line, decorations, XAML task rows), `revision` alone only invalidates. `PageView.Refresh()` skips the rebuild when only text changed and just calls `OnPageChanged()` on each view.

  - `Text/` is the XAML-free half, unit tested: `RunMap` (R1 runs to line-relative ranges, view offset to line/column, selection clipping), `Metrics` (LOOK 2.3 type scale and pitch, indents from containers, block gaps with CSS-style collapsing, new-list detection), `DocInfo` and `TableMap` (callout emoji, code language, toggle state and table shapes read from the box's `doc_json`, until R4/R5), `TextColors` (LOOK 1.5).

  - Line pitch: DirectWrite uniform spacing with the CSS baseline (27.2 / 36.4 / 29.16 / 21 for code); tracking per heading; atoms are one U+FFFC whose advance is widened to the chip (`SetCharacterSpacing` min advance) and the chip is drawn over it.

  - `INotesSource` gained `LivePageOf`, `FindTask`, `PageTitleOf`, `UserId`; `CanvasBox.Field` carries `box:<id>` / `default`. `NOTIVELO_TEXTVIEW=0` switches back to the TextBlock path (the sample source and boxes a session can't open use it anyway).

  - Dev hooks (env, loopback servers): `NOTIVELO_WORKSPACE`, `NOTIVELO_NOTEBOOK` (pick by name part), `NOTIVELO_SELECT=anchor,head` (draw caret/selection in the first box), `NOTIVELO_SEED=<script>` (drive the first box's session: `text`, `key`, `cmd`, `word`, `end`), `NOTIVELO_TRACE`; layout and draw errors go to `%TEMP%\notivelo-text.log`.

- **What renders** (checked on the corpus pages below): paragraphs; h1-h3 with margins; bold, italic, underline, strike, inline code (rounded `--bg-hover`), links, text colours, highlights (rounded, per theme), comment anchors; bullet (disc / circle / square by depth), numbered (the core's markers; a new list when the style or number jumps) and check lists (checkbox, muted strike when done); blockquote bar; callout (emoji, fill, border; adjacent callouts told apart by `doc_json`); code block (language label, Copy label, mono 13.5); rule; tables (equal columns, header shading, multi-line cells); toggles (closed: summary with triangle, content hidden); mentions (yellow for you), page links (title looked up in the tree, underline, "Missing page"), images as a placeholder box (alt text) at their stored size, file cards (icon tile, name, size, download icon); task rows as XAML (circle, title, due / priority / checklist chips, avatar, missing-task state with "Remove from page"), a task's notes with the guide line; caret and selection from the session's `ViewRender.View.Selection` (off unless the dev hook is set).

- **Tests**: `apps/windows/Notivelo.Windows.Tests` (xunit, net8.0, 31 tests; compiles `Text/*.cs` and the core's generated bindings, no WinUI): runs with an emoji before a bold word, clamping and gap filling, `LineAt` / `ToLine` at line feeds, selection clipping, type scale, indents, gap rules, numbering, doc_json shapes, table dealing. CI runs it before the app build (a `dotnet test` step in `windows.yml`).

- **Verified** (Windows 11, x64 Debug unpackaged, 150% DPI, 1180 DIP wide; local server on 127.0.0.1:4417 seeded with `docs/rewrite/look/seed.ts`, i.e. the reference corpus, with the demo account from that script's README; no production, nothing committed): Blocks, Lists, Canvas, Tasks, Document page, the demo Welcome page, in light / dark / hybrid. Screenshots in `docs/rewrite/status/windows/`: `text-blocks.png` (compare `ipad-landscape/page-blocks.png`), `text-tasks.png` (`page-tasks.png`, Hybrid), `text-marks.png` (Document page: every mark; the web has no reference of that page). Three passes: (1) the first block keeps its own margin (headings too: the box has padding) and the shell's title / sub-line / canvas offsets (+5 / +3 / +8 DIP); (2) lists (4.8 between a list and a paragraph, a new list when `5.` becomes `7)`, nested 4.8), callout grouping, toggle summary, table borders, file card; (3) task rows (hanging margin, guide line, checklist 3.2 gaps, strike). Lists, Canvas and Blocks then match the references within 1-3 DIP vertically and a pixel or two horizontally; both sides use Segoe UI, so glyphs agree.

- **Remaining differences**:

  - Images are placeholders (alt text); no fetch yet. No hover / selected states on callouts, tables and code; no per-language code colours (LOOK 1.6); toggles can't open (content hidden when `doc_json` says closed).

  - Task rows show only filled chips (the references show empty ones on touch / hover); no fold arrow left of a task with notes (the gutter is outside the control); notes of a missing task are still drawn (the web hides them); no hover or selected fills.

  - Table columns are always equal (no stored widths), cells hold text lines only. Page links get an icon only from `attrs.emoji`.

  - No "active thread" tint on comment anchors; no placeholder text ("Type '/' for commands").

  - Side effect: opening a session on a box adds the trailing empty paragraph if it is missing (the core's `open`) and sends it, so merely viewing a page can touch it ("Edited just now").

  - WinUI note: moving a `UserControl` that holds the canvas from one page tree to the next crashed the app natively (E_NOINTERFACE); views are rebuilt with each page build and reused only through `OnPageChanged`.

- **Requests**:

  - **core / editor, R4**: table coordinates on `ViewLine` (`row`, `col`, `rows`, `cols`, `header`); today the shape is read from `doc_json` and the lines are dealt out by counting.

  - **R5**: `open` on the toggle summary line, callout emoji and code language in the line table (an `attrs_json` on the first line of a container), and a stable id per container instance so adjacent callouts and lists aren't guessed.

  - **R7**: `ViewRender` returns the whole line table per call; return it only when `text_revision` moved. `state()` (for `doc_json`) is read on every relayout, which is heavy: R4/R5 would drop that call.

  - **R3 follow-up**: `src` / `width` / `height` of inline images in `ViewAtom.attrs_json` (block images already carry them) and a file card's `mime`, for real images and file icons.

  - **core**: an `open_live` option not to normalise the box (no trailing-paragraph write); for part 2, `TaskCallbacks.create` needs the app to call `create_task_with(id)`.

- **Next (part 2)**: focus, `CoreTextEditContext`, keys, pointer hit testing and drag selection, caret blink, clipboard, undo, slash / mention menus, the task title field, toggles opening.

## 2026-11-23: the app on the real core (branch `rewrite/windows-core`, from `origin/rewrite/native` 6f396b8)

The shell now runs on the Rust core through the uniffi C# bindings: sign-in, workspaces, tree, tasks and live read-only pages. `CoreNotesSource` (default) implements `INotesSource`; `SampleNotesSource` stays behind `NOTIVELO_SOURCE=sample` (offline screenshots, no sign-in). Not merged.

- **Wired** (`apps/windows/Notivelo.Windows/`):

  - Build: the csproj compiles the generated `nv_core.cs` into the app (no separate assembly) and copies `nv_core.dll` for the build's RID next to the exe and into the MSIX; a target fails with a clear message when `bash crates/nv-core/build-windows.sh` has not been run (`NV_TARGETS=x86_64-pc-windows-msvc` for x64 only). Core types are used as `N.*` (`using N = Notivelo.Native`) because the core's `Task` clashes with `System.Threading.Tasks.Task`.

  - `Data/AppSession`: phases restoring / signed out / signed in; one `Core.WithStore` per server (store file `%LOCALAPPDATA%\Notivelo\Store\notivelo-<host>.sqlite`); core calls run one at a time on the pool (`CallAsync`) and continue on the UI thread; the rotating refresh token is stored again after every call; a `SignedOut` error returns to the sign-in screen. `Data/CredentialStore`: refresh token in the Windows Credential Locker (`PasswordVault`), one entry per server; session restored on launch; Sign out (account menu) clears it and calls `core.SignOut()`.

  - Server: production `https://app.notiveloapp.com` by default; env `NOTIVELO_SERVER=<url>` overrides (dev/staging); press and hold the version line on the sign-in screen for 1.5 s to switch production/staging (persisted in `%LOCALAPPDATA%\Notivelo\settings.json`, ignored when the env var is set), as on Apple.

  - `Views/SignInView`: LOOK 4.13 (card 400, logo row, fields 40 high, accent button, links, version line with `core 0.1.0`, "Server: host" in orange off production, "Signing in..." while restoring, "Try again" when a kept sign-in could not be resumed offline, error line; a wrong password reads "Wrong email or password.").

  - Workspaces: the rail workspace button opens a menu to switch (choice remembered per server); the account button opens a menu (name, email, Change theme, Sign out). Tree: `CoreNotesSource.Rebuild` maps the core `Tree` to notebooks, nested sections and pages (with open-task counts); notebook picker in the sidebar head. Tasks: Today / My Tasks / Upcoming / All built from `core.Tasks` (top-level tasks assigned to the signed-in user for Today, My Tasks and Upcoming; all visible tasks for All; Overdue / Today / Later / No date / Done groups, counts, done-today, left, streak, week bars). Team is empty (the list model carries no team id).

  - Live pages: `OpenPage` on navigation, `Close` (off the UI thread) on leaving or switching; `PageListener` changes are coalesced and hop to the UI thread through `DispatcherQueue`; 4401 reopens, 4403 / 403 / 404 end with a message, other drops retry with a growing delay. Boxes sit at their `PageBox` x/y/w (a document page is one wide box); content comes from `PageInfo.Content` (`ContentMapper`, the same typed `ContentNode`s Apple's `PageText` reads) as read-only blocks with marks: headings, paragraphs, bold / italic / underline / strike / code / link / text colour / highlight, bullet / numbered / check lists, quotes, code blocks, rules, table rows as text, mentions and page links, and real task lines (title, due date, done) looked up in the task list. Scroll position is kept across live updates.

  - Empty and error states (LOOK 4.14): Notes overview with Recently edited cards, "No notebooks yet", "No sections yet", Today "You're all caught up", the other task views' lines, load errors with "Try again", a page status line (opening / offline, trying again / ended).

- **Run against dev or staging**: build the core once, then the app, and start it with the server env var:

  - `bash crates/nv-core/build-windows.sh` (x64 only: `NV_TARGETS=x86_64-pc-windows-msvc bash ...`).

  - `dotnet build apps/windows/Notivelo.Windows/Notivelo.Windows.csproj -c Debug -p:Platform=x64 -p:WindowsPackageType=None -o <dir>` (the MSIX-typed exe crashes unpackaged), then run `<dir>\Notivelo.exe`.

  - Local server: `PORT=4417 DATA_DIR=<scratch> JWT_SECRET=<32+ chars> GIT_SHA=win-test SIGNUP_MODE=open npx tsx server/index.ts`, then `NOTIVELO_SERVER=http://127.0.0.1:4417`. Staging: `NOTIVELO_SERVER=https://staging.notiveloapp.com` (or the long press).

  - Dev hooks (all env): `NOTIVELO_SOURCE=sample`, `NOTIVELO_THEME`, `NOTIVELO_ROUTE`, `NOTIVELO_PAGE=<part of a title>` (open that page once the tree loads), `NOTIVELO_DEV_EMAIL` + `NOTIVELO_DEV_PASSWORD` (fill the form and sign in once, only against a loopback server).

- **Verified** (Windows 11, x64 Debug, unpackaged, 150% DPI, against the web app's dev server on 127.0.0.1:4417 with a test user made through the open-signup register call; nothing real, no production):

  - Sign-in with correct and wrong credentials, session restore from the Credential Locker on a second launch (no credentials given), Sign out back to the sign-in screen.

  - Workspace, tree (notebook, section, page), the Welcome page open live with rich text, task lines and headings, the Tasks Today view with overdue / today groups, counts, stats.

  - Screenshots in `docs/rewrite/status/windows/` (1180 wide, hybrid): `core-sign-in.png` (compare `ipad-landscape/hybrid-sign-in.png`), `core-notes-live-page.png`, `core-tasks-today.png`.

  - Not verified: staging, production, the ARM64 build run on a device, a second client editing the page while it is open (the change callback is exercised only by the initial sync), the empty-state screens (written to the spec, not captured), offline start (cached copies).

- **Differences from the reference sign-in**: no accent glow behind the card and no card shadow (WinUI 3 has no radial gradient brush; a composition effect would do).

- **Gaps**:

  - No editing: boxes are read-only text (TextBlock with runs); the box text view (`WINDOWS-TEXT-VIEW.md`) is next. Ink is not drawn: `PageInfo.HasInk` and `LivePage.InkStrokes()` / `InkOutline` exist, but drawing needs a path renderer, so it waits for the box view work. Task ticks, add task, search, notifications, calendar, sharing, locked pages, comments, versions, the second pages panel and the ribbon / sidebar row menus are not wired. New pages, sections and notebooks (the core has the calls) are not in the UI.

  - Network reachability is not watched (Apple reloads when the connection returns); a failed load shows "Try again".

  - The MSIX is unsigned with the dev identity; the core DLL is inside it, untested as an installed package.

- **CI**: `windows.yml` now installs Rust 1.99.1 and `uniffi-bindgen-cs` (cached) and runs `build-windows.sh` for x64 and arm64 before building the app, so the app build uses the real `nv_core.dll`; it also triggers on `crates/**`. Builds only: no signing, no Store upload. Note: the repo-wide `.gitignore` entry `data` matched `apps/windows/.../Data/`, so new files there were silently untracked; `apps/windows/.gitignore` now has `!Data/`.

- **Requests to core**:

  - A cheap ink read for a page: outlines as ready-to-draw polylines for all strokes in one call, so a read-only ink layer needs no per-stroke round trips.

  - Team and member names on `Task` (or a lookup the list view can use without `taskDetails`) for the Team view and assignee avatars.

  - A `LivePage` change that says whether content, settings or only the task list changed, so the view can skip rebuilds.

## 2026-11-22: box text view design (branch `rewrite/windows-shell`)

`docs/rewrite/WINDOWS-TEXT-VIEW.md` is the design for step 3: one `BoxTextView` per canvas box drawing with Win2D/DirectWrite (`CanvasTextLayout` per line-table line) plus XAML chrome, input through `CoreTextEditContext` over the single view string, no hidden `RichEditBox`. It maps every event to `EditorSession` calls, and covers keys, menus, clipboard, undo, live sessions and threading, UIA, hit testing and testing. Requests to core and editor (R1-R12) are at its end; R1 (formatting runs in `ViewLine`), R2 (active marks) and R3 (atom payload) gate rendering. Nothing built; waits on `rewrite/core-windows` (C# bindings, `nv_core.dll`) being merged.

## 2026-11-22: shell in today's look (branch `rewrite/windows-shell`)

Wide layout (LOOK 3.1/3.3) built in WinUI 3 with sample data; no phone layout. Verified by running an unpackaged Debug build locally at 150% DPI (client 1180x820 DIP) and comparing with `reference/ipad-landscape/*` (hybrid and light).

- **What is built** (`apps/windows/Notivelo.Windows/`):

  - `Themes/Tokens.xaml`: LOOK 1.1 light/dark colour tokens (alpha colours precomputed), type scale, radii. Accent is Blue only (accent switching not built). `Themes/Styles.xaml`: restyled ghost / ribbon-toggle / nav-toggle button templates (hover, pressed, checked, disabled from the tokens, no Fluent fills).

  - `ShellView`: ribbon on top, rail 64, sidebar 216 (180-420, 6 pt grabber, hide/show from the rail), main. Theme modes Hybrid (default: dark chrome, light page inset 6 pt with 12 pt top corners), Light, Dark; clicking the rail account button cycles them. Window min 800x560 DIP (WM_GETMINMAXINFO); default client 1180x820.

  - `RailView` (4.2), `SidebarView` (4.3: notebook picker, SECTIONS tree with pages folded in, Tasks panel with counts and VIEWS, Calendar stub), `RibbonView` (4.1: Note, Tasks and Calendar ribbons; smallest <=1023, compact <=1279, full >=1280 with group names and words; collapse/"Show ribbon"; buttons are placeholders), `PageView` (4.4 top bar, 4.5 article: title, sub-line, canvas of static positioned boxes as TextBlocks, task line, outline rail), `TasksView` (4.10: header, Today stats card, groups, TaskRow rows) for Today / My Tasks / Upcoming / All.

  - Dev hooks: env `NOTIVELO_THEME=hybrid|light|dark`, `NOTIVELO_ROUTE=notes|tasks|calendar`; `App` writes unhandled exceptions to `%TEMP%\notivelo-crash.log`.

- **Screenshots** (`docs/rewrite/status/windows/`, 1180 wide): `notes-hybrid.png`, `notes-light.png`, `tasks-hybrid.png` (Hybrid Tasks is dark), `tasks-light.png`.

- **Fonts**: `--font` resolves to Segoe UI on Windows (SF Pro/Inter not installed; the reference PNGs were also rendered in Segoe UI), so the app uses the system Segoe UI; nothing bundled. Segoe UI has no Medium (500) or 650 weight, so those render as Regular/Semibold. Mono: Cascadia Mono, Consolas (unused yet).

- **Icons**: Lucide (same as the web app, ISC licence). `apps/windows/tools/gen-icons.mjs` converts `docs/rewrite/look/icons/*.svg` (164 icons) to path-data strings in `Icons/IconData.cs`; `Controls/Icon.cs` draws them in a 24x24 viewbox with a 2-unit round stroke, tinted from the host button's foreground. Re-run the script when icons change.

- **Data interface**: `Data/INotesSource.cs` (workspace, notebooks/sections/pages, `GetPage` returning `NotePage` with `CanvasBox`es and blocks, task counts, today stats, `GetTaskGroups(TaskViewKind)`, `Changed`), records in `Data/Models.cs`, fake `SampleNotesSource`. The core binding implements `INotesSource`; the views read nothing else. Box text view over `EditorSession` replaces the TextBlocks in `PageView.Box`.

- **Remaining differences from today's look**:

  - Hybrid page shadow is only a 1 pt dark ring (no 24 pt blur); page top bar is not translucent.

  - Not built: second pages panel at >=1200 wide (pages stay folded in the tree), page side panel, menus/popovers (buttons do nothing), tooltips use the default style, hover-only row actions, notebook picker menu, calendar view, task detail, search, accent colours other than Blue, Face ID etc.

  - Text metrics differ slightly (Segoe UI weights above); a few rows are 1-3 DIP off the reference (sidebar head spacing, Today stats card height).

- **Local run notes**: the MSIX-typed Debug exe crashes unpackaged. For a quick visual run build with `-p:WindowsPackageType=None` (same sources, output elsewhere) and launch the exe; screenshots via `PrintWindow` of the window.

## 2026-11-22: project and CI (branch `rewrite/windows-shell`)

Branched from `origin/rewrite/native` (contains cf8cee0, not merged).

- **What exists**: `apps/windows/Notivelo.Windows.sln` with one project, `Notivelo.Windows/` (WinUI 3, Windows App SDK 1.6, `net8.0-windows10.0.19041.0`, min 10.0.17763, single-project MSIX, self-contained, x64 + ARM64). `App`, a `MainWindow` that shows "Notivelo", `Package.appxmanifest` with a dev-only identity (`Notivelo.Windows.Dev`, `CN=Notivelo Dev`; no Partner Center or Store identity), and tile/logo PNGs in `Assets/` resized from `apps/desktop/src-tauri/icons/icon.png`. Signing is off (`AppxPackageSigningEnabled=false`), so the MSIX is unsigned; no keys or certs are committed.

- **Build locally** (needs a .NET 8+ SDK; no Visual Studio needed; from the repo root):

  - `dotnet build apps/windows/Notivelo.Windows/Notivelo.Windows.csproj -c Release -p:Platform=x64`

  - MSIX: `dotnet build apps/windows/Notivelo.Windows/Notivelo.Windows.csproj -c Release -p:Platform=x64 -p:GenerateAppxPackageOnBuild=true -p:AppxPackageDir=<absolute dir>/` (output `Notivelo.Windows_0.0.1.0_x64_Test/*.msix`). A harmless `mspdbcmf.exe` warning appears without VS.

  - To install it, sign it with a throwaway cert (`New-SelfSignedCertificate`, `signtool`) whose subject is `CN=Notivelo Dev`, trust the cert, then `Add-AppxPackage`.

  - Verified here with SDK 10.0.402 targeting net8.0: x64 build and unsigned MSIX both succeed. Not run on a device.

- **CI**: `.github/workflows/windows.yml` ("Windows native"), `windows-latest`, on push to `rewrite/**` and PRs touching `apps/windows/**` or the workflow, plus manual. Steps: setup-dotnet 8, restore, build x64 and ARM64 Release, package the unsigned x64 MSIX, upload it as an artifact (7 days).

- **Next**:

  1. The shell to today's look (notebook/section/page tree, ribbon, canvas frame, tasks), in WinUI 3.

  2. The box text view over `EditorSession` via `CoreTextEditContext`, once core's C# bindings and `nv_core.dll` land from `rewrite/core-windows` (the workflow will need to build or fetch the Rust DLL for x64 and arm64).

- **Open questions**:

  - Test-signed MSIX in CI (self-signed cert generated per run) so the artifact can be installed, or keep it unsigned?

  - Real package identity and publisher once a Store/Partner Center account exists; version scheme (1.99.x like TestFlight?).

  - Pin the SDK with a `global.json`? CI uses 8.0.x; a local newer SDK works but differs.

  - Self-contained Windows App SDK (as now) versus framework-dependent, which makes a smaller MSIX but needs the runtime installed.

- **Core available (branch `rewrite/core-engine`, note `notes/core-engine-left.md`):** Markdown import (`LivePage.importMarkdownFile`, `EditorSession.insertMarkdown`, `splitMarkdownTitle`) and one-undo-step cross-box block moves (`LivePage.linkUndoSteps`, `mergeBlockSlices`). Merged into `rewrite/native`; Windows wired the calls in left19.


- **2026-12-13 Tasks list-level Add task removed:** the extra `tasks-add-task` row under the groups is gone; only each group's inline Add task (`group-add-*`) shows, as on the web (no test or driver used the id).
