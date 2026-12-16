# Parity sweep: Apple (iPhone, iPad, Mac)

Web changes since v1.5.25 (`CHANGELOG.md` and `docs/design/*` on `origin/main`, 2026-12-09) checked against the Apple app on
`rewrite/native` (a773fe71) plus `rewrite/select-mode-polish-apple`. Branch: **`rewrite/parity-apple`**. Everything here is
compiled in CI only; nothing was run on a device or against the real server.

Legend: **had** = already in the Apple app (verified in the code) · **built** = added on `rewrite/parity-apple` · **n/a** =
server or web-only · **other** = another worker's branch · **open** = not done.

| Web | Item | Apple | Where / notes |
|---|---|---|---|
| v1.5.26 | Deleted tasks go to the Trash; a page's tasks go with it; Restore | had | `TaskUndo.swift` `deleteWithUndo`, core `trash_tasks`; Trash lists tasks |
| v1.5.27 | A section lists its subsections' pages under headers (fold remembered) | had | phone `PhoneSubsectionPages`; iPad/Mac sidebar folds subsections in; empty-section text (`PageScreen.swift`) |
| v1.5.28 | Dragging lines drops where you point | had | core `line_drop.rs` (block move, round 37) |
| v1.5.29 | One link editor (web links and page links, Make link) | had | `LinkEditor.swift` (iOS), Mac popups |
| v1.5.30 | Leaving a saved view clears its filters; Upcoming only days with tasks; no Show group; saved views reorder | built | folded into the Tasks page work below (reorder: already had via the panel's menu) |
| v1.5.31 A | Filter bar on every view (workspace chips, search everywhere, locked Me chip, chips, + Filter, "n of m · Reset") | built | `TaskViews.swift` `TaskFilterStrip`, `TaskSearchField`, `TaskFilterChip` |
| v1.5.31 A | Ribbon: New · Clipboard · Task · Place · View · Filter · Views (Show group gone) | built | `Ribbon.swift` `TasksRibbon`; acts on the selection or the focused row. **Workspace ▾ (move to workspace) not built: no core call** |
| v1.5.31 A | Completed toggle (Completed section at the bottom; Status: Completed only finished, by day) | built | `CompletedSection`, `TaskViewModel.done` / `byCompletionDay` |
| v1.5.31 A | Team = All tasks grouped by person, numbers in each header | built | `TaskViewModel.withNumbers`; the person cards are gone |
| v1.5.31 A | Today's progress as one line, 7-day chart on click | built | `ProductivityLine` (popover with `StatsCard`) |
| v1.5.31 A | Compact rows (per device) | built | `tv.compact` (`noteapp.tasks.density`), iPad/Mac only |
| v1.5.31 A | Select box on group headers; Shift+↑/↓, Shift+G, Delete; bulk bar Tags | built | `TaskBlocksView.groupHeading`, `TaskRowView.rowKey`, `BulkBar`. Row hover box not built (Cmd/Shift-click, long-press, S select) |
| v1.5.31 A | Empty states (one style) | built | `TaskEmptyState` |
| v1.5.31 B | Saved views from any view (base, search, sort, group, Completed, "Remember workspaces"), "· modified" with Save / Save as new / Reset | built | `SavedViews.swift` `ViewQuery` (web JSON: `base`, `layout`, `showCompleted`, `filters.workspaces`), `TaskViewHeader` |
| v1.5.31 | Phone: view name opens views + saved views + "Save this view"; search and ⋯ (Group, Sort, Completed, Expand subtasks, Reset, Print, Paste) | built | `TaskActionMenu` `.taskViewsPicker` / `.taskViewOptions`; search and ⋯ sit in the screen's title row, not the shared top bar |
| v1.5.32 | Completing a task completes its open subtasks | n/a | server |
| v1.5.34 C/D | Task model: cut/copy/link, line menu, note bulk bar, list Move/Break free/Cut/Copy, subtask folding | had | `TaskModel.swift` (task-model-native) |
| v1.5.34 | Tasks page Clipboard and Place in the ribbon; Make subtask of / Promote | built | ribbon groups; `TaskParentPicker`. Tab / Shift+Tab on list rows not built |
| v1.5.35 | Text outside boxes moved into a box | n/a | server |
| v1.5.36 | Workspaces in your own order | other / open | item 2 below (Move up / Move down) |
| v1.5.37 | Notes ribbon Task menu | had | `TaskMenu.swift` |
| v1.5.38 | Reminder flood fix | n/a | web bug |
| v1.5.39 | Insert a PDF as a printout | open → in progress | Apple only shows printouts; insert, blank-page rule, Import → PDF…, Print/Export sheets and Settings → Printing → Page titles are being built (separate chunk) |
| v1.5.40 | Workspace icons and the notebook binder glyph | in progress | on `rewrite/core-workspace-extras` (core, worker a1a99b22) + Apple UI chunk |
| v1.5.40 | Request access | in progress | same |
| v1.5.40 | Workspace order kept with the account | in progress | same |
| v1.5.41 | Account-wide change feed (`GET /api/changes`) | n/a | groundwork; Apple syncs with `sync_all` |
| v1.5.42 | Import → PDF…; Settings → Printing → Page titles; blank-page insert; Print/Export with printouts | in progress | PDF chunk |
| v1.5.44 | Tab with a /, [[ or @ menu open picks; Shift+Tab does nothing; Tab/Shift+Tab/Backspace at a task's start | had | core `nv-editor` keymap (menu swallows Shift+Tab), iOS `menuKeyPressed`, Mac `doCommand` |
| v1.5.45 | Today / Upcoming / My Tasks each their own set; Upcoming strip; My Tasks by workspace › notebook/page; Me locked; counts match | built | `TaskBuckets`, `TaskViewModel.todayGroups` / `upcomingGroups`, `TaskViewState.placeGroups`, `WeekStrip` |
| v1.5.46–55 | Postgres groundwork | n/a | server |
| v1.5.47 | Third-party notices; i18n catalogs | other | Phase 0 (`rewrite/phase0-cheap`, Apple notices on its branch) |
| v1.5.49 | Mention push; missed-mention notice | had | done before this sweep |
| — | Select mode on the Tasks page, task clipboard in the list | had | select mode (long-press, Cmd/Shift-click, S, bar), `TaskListClipboard` |
| — | Select-mode polish, task reorder handle, Manage workspaces link | other | worker d303420d (`rewrite/select-mode-polish-apple`, this branch is built on it) |

## Not done / follow-ups

- Move tasks to another workspace (ribbon Workspace ▾, bulk bar): needs a core call for the cross-workspace move.
- Calendar as a layout of any view (tasks-page.md phase E): not built (the web hasn't shipped it either).
- Tab / Shift+Tab (make subtask of the row above / promote), T (tags) and M (move) keys on list rows.
- A select box on each row on hover; drag-to-reorder of the phone's filter chips: not built.
- Look states for the new Tasks header and filter bar were not re-shot.
