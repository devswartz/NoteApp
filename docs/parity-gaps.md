# Parity gaps: web vs native

Audit of 2026-12-24. Web is `main` (v1.5.121); native is `rewrite/native`. The rule: web and native behave the same.

Covered: page, section and notebook operations, tasks, sidebar drag and drop, favourites, copy and paste, search, keyboard shortcuts, locked pages, workspaces and sign-out. Not covered: ink, and Back/Forward on web and Android.

How to read it:

- **P1** loses data or leaves it exposed. **P2** is confusing or behaves differently. **P3** is a missing feature. **P4** is cosmetic.
- The audit read code; it did not run the apps. Lines marked *(not re-read)* come from a per-platform pass and were not checked a second time.
- Paths starting `web:` are on `main`. Others are on `rewrite/native`, shortened: `W/` = `apps/windows/Notivelo.Windows/`, `A/` = `apps/apple/Sources/`, `K/` = `apps/android-native/app/src/main/kotlin/com/notivelo/app/`, `core/` = `crates/nv-core/src/`.
- "Core" in the platform column means the gap is in the shared Rust core, so every native app has it.
- Size: S is under a day, M a few days, L more.

## P1: data loss or exposure

| # | Gap | Platforms | Evidence | Fix | State |
|---|-----|-----------|----------|-----|-------|
| 1 | An open locked page never locks again when idle. The keep-alive ran every minute whether or not anyone used the app. Web locks after 5 minutes without activity. | Windows, Mac, iPhone, iPad, Android | `W/Data/CoreNotesSource.PageTools.cs:256-272`, `A/Shared/Shell/PageScreen.swift:144-152`, `K/ui/workspace/LockedPageGate.kt:106-113`; web `web:src/lib/lockedNotes.ts:158-166,180-185` | S | Windows: #511. Apple, Android: #515 |
| 2 | Locked pages stay open when the PC locks, sleeps, or the window is closed to the tray. Web locks when the app goes to the background. | Windows | Only manual lock: `W/Views/ShellHost.cs:270`, `W/Views/SettingsView.Locked.cs:40`; web `web:src/lib/lockedNotes.ts:169-193` | S | #511 |
| 3 | Ctrl+Z after deleting a task line on a page leaves the task in the Trash. The line returns pointing at a deleted task. | Windows | `W/Views/PageView.cs:713-718` (Restore never calls the core); web `web:src/editor/undoTasks.ts`, `web:src/store/tasks.ts:325-338` | S | #517 |
| 4 | Deleting a page sends its tasks to the Trash, but the app says they stay in the task list. There is no "Keep the N open tasks" choice as on web. | Windows, Mac, iPhone, iPad, Android | Core has no keep option: `core/tree_edit.rs:518-523` (its comments at `:79`, `:516` are wrong too). False text: `A/Shared/Shell/TreeActions.swift:552-553`, `K/ui/pages/TreeEdits.kt:242-244`. No choice: `W/Data/CoreNotesSource.cs:1138-1150`. Web: `web:src/lib/trash.ts:16-33`, `web:server/routes/pages.ts:375-377` | M | #548 (the false text: #522) |
| 5 | The Trash does not list tasks. After the Undo toast goes, a deleted task cannot be restored on the device. | Android | `K/ui/workspace/TrashSection.kt:37-41`; no call to `trashedTasks` or `restoreTask` in the app. Core has them: `core/tree_edit.rs:558-589` | M | Open |
| 6 | Sign-out can lose unsent edits on an unlocked locked page without warning. The count of unsynced changes covers stored queues only; locked-page edits live in memory. | Core | `core/feed.rs:539-544`, `core/client.rs:719-734`, `core/locked.rs:19`; web warns: `web:src/store/session.ts:168-186`, `web:src/lib/unsynced.ts:75-78` | M | Open |

## P2: confusing or different behaviour

### Tasks

| # | Gap | Platforms | Evidence | Fix |
|---|-----|-----------|----------|-----|
| 7 | Page tasks do not use the core page-task store. Enter on a task copies no assignee, tags, team, priority or due date, and Tab nesting sends no parent to the server. | Windows | Windows implements `TaskCallbacks` itself (`W/Views/PageView.cs:700-721`); the core needs the store: `core/editor_session.rs:79-110`. Apple and Android open it: `A/Shared/PageSource.swift:173,186`, `K/data/Backend.kt:1075-1082`. Web: `web:src/editor/taskEnter.ts:10-25`. Fixed in #549: a live page opens the core store (`W/Views/PageView.cs:701-711`, `W/Data/CoreNotesSource.cs:709-714`); sample data and trashed pages keep the app's own callbacks | M |
| 8 | A clicked task title is a plain text field. Tab, Shift+Tab and Backspace at the start do nothing, Enter only ends the edit, and an emptied title is thrown away. | Windows | `W/Controls/BoxTextView.TitleEdit.cs:124-128,170`; web `web:src/editor/TaskRef.tsx:521-582`. Fixed in #550: the keys run on the core's title focus (`W/Text/TitleKeyRules.cs`, `W/Controls/BoxTextView.TitleEdit.cs`), and an emptied title is saved. Still different: the arrow keys do not leave the title for the text above or below (web `web:src/editor/TaskRef.tsx:620-635`) | M |
| 9 | X and Space on a task row pick it instead of completing it. | Windows | `W/Views/TasksView.Left4.cs:212,225-228`; web `web:src/pages/tasks/commands.tsx:91,95`. Fixed in #517 | S |
| 10 | The task-details delete says "This can't be undone" and offers no Undo. The task is in fact only trashed. | Android | `K/ui/tasks/TaskDetail.kt:332-343`; web `web:src/store/tasks.ts:388-409`. Fixed in #551: it deletes at once and the toast ("Task moved to Trash") has Undo; only without the task model (an older server) does it still ask | S |
| 11 | The editor is never told which completed tasks are hidden, so Tab and Backspace can nest under or act on a hidden task. | Android | **Fixed in #552**: the box being edited hides completed tasks too (`K/edit/HiddenLines.kt`) and calls `setHiddenTasks`. Before: No `setHiddenTasks` call; view-only hiding in `K/ui/page/HiddenTasks.kt:10-24`. Windows and Apple call it *(not re-read)*: `W/Controls/BoxTextView.cs:326-334`, `A/iOS/BoxTextView.swift:1180`. Web: `web:src/editor/taskChildren.ts:34` | S |
| 12 | New task lines on a page are unassigned. Web assigns them to the person typing. | Core | `core/tasks.rs:1058-1071`, `W/Data/CoreNotesSource.cs:668`; web `web:src/editor/TaskRef.tsx:103`. Fixed in #556: the core's page-task store makes a task line assigned to the person typing (`core/tasks.rs`, `PageTasks`), on every native app. Enter on an unassigned task (or one whose assignee left) still gives an unassigned task, as `web:src/editor/taskEnter.ts:17` | S |
| 13 | Enter on a task that shows notes makes a first subtask. Web makes a first note line. Needs a decision on which is right. | Core | `crates/nv-editor/src/tasks.rs:394-411`; web `web:src/editor/TaskRef.tsx:533-548` | S |
| 14 | Bulk Promote only promotes the subtasks of the first picked task's parent and drops the rest without a message. | Mac, iPhone, iPad, Android | `K/data/TaskModelOps.kt:256-269`, `A/Shared/Shell/TaskModel.swift:326-338` *(Apple not re-read)*; web `web:src/store/taskPlacement.ts:208-232` | S |
| 15 | Completing a task does not show its subtasks as done until a refresh, and the row does not linger for 1.4 s. Windows shows no "Task completed" toast when ticking on a page. | All native *(not re-read)* | `W/Data/CoreNotesSource.cs:1248-1291`, `A/Shared/SessionModel.swift:1211-1224`, `K/data/TaskModel.kt:127-128`, `W/Controls/BoxTextView.cs:693`; web `web:src/store/tasks.ts:269-288`. Partly fixed in #558: Android and Windows read the task list again after a tick on a task with subtasks (Apple already did), and Windows shows the "Task completed" toast with Undo when ticking on a page. Still open: the ticked row does not linger for 1.4 s | M |
| 16 | Some changes have no Undo: swipe "Tomorrow", Tab to subtask and priority keys on Android; single-task Tags on Windows; priority keys on Apple. | Android, Windows, Mac, iPad *(not re-read)* | `K/ui/tasks/TaskRow.kt:109-112`, `K/ui/tasks/TaskKeys.kt:107-120`, `W/Views/TasksView.Order.cs:133-138`, `A/Shared/Shell/TasksScreen.swift:574`; web `web:src/store/tasks.ts:360-367`. Fixed in #576 (Android: Tab is one move with an Undo toast) and #598 (Android: the swipe "Tomorrow" shows "Moved to tomorrow" with Undo, `ShellActions.moveToTomorrow`, as `web:src/components/TaskRow.tsx:333-337`). Re-read against the web: the priority keys (`web:src/pages/tasks/commands.tsx:82`) and a single task's Tags (`web:src/components/Labels.tsx:171`) are a plain `updateTask` with no toast and no Undo there, so Android, Apple and Windows already match | S each |
| 17 | Cutting a selection of mixed text and task lines leaves the text behind, so it is doubled after paste. | Core | `W/Controls/BoxTextView.TaskModel.cs:160-170`, `A/macOS/Editor/MacBoxView.swift:2341-2346`, `A/iOS/BoxTextView.swift:1922-1927`, `K/edit/BoxTextView.kt:417-422`; web `web:src/editor/taskClipboard.ts:139-152` | M |
| 18 | In the task list, Tab nests under whatever row is above (web: the top-level row above, or a "No task above" toast), and only in select mode. | Windows *(not re-read)* | `W/Views/TasksView.Left4.cs:204-215`; web `web:src/pages/tasks/taskActions.ts:127-140`. Fixed in #596: Tab puts the picked rows (or the keyboard's row) under the top-level task above the first of them, else says "No task above to put it under" (`W/Text/TaskTabRules.cs`). Still different: Tab needs the list's keyboard row (Down, Space or a pick starts it), Windows has no focused row before that | S |

### Pages, sections, sidebar

| # | Gap | Platforms | Evidence | Fix |
|---|-----|-----------|----------|-----|
| 19 | Deleting a page or section asks for confirmation. Web deletes at once and shows an Undo toast; only notebooks ask. | Windows, Android | `W/Views/ShellHost.cs:486-491`, `K/ui/pages/TreeDialogs.kt:298,323`; web `web:src/components/shell/notesRows.tsx:286-294,445-453`. Fixed in #532 (Windows) and #595 (Android: `PagesController.askDelete`, `TreeRules.deleteAsks`; a page or section goes to the Trash at once and the toast has Undo, a notebook and a page with open tasks still ask) | S |
| 20 | No Undo after deleting a page, section or notebook. | Android | `K/ui/pages/PagesController.kt:152-166` (restore exists: `K/data/Backend.kt:952`); web `web:src/lib/trash.ts:35-40`. Fixed in #594: online with nothing waiting, the delete is sent at once (`Backend.deleteNow`) and the toast has Undo, which restores from the Trash (`PagesController.undoDelete`); a queued (offline) delete has no Undo, as on Apple | S |
| 21 | Dragging a Favourites row onto the tree moves the real page. On web a Favourites row only reorders Favourites. | Windows, Mac | `W/Views/SidebarView.cs:738,204,255-266`; `A/Shared/Shell/Sidebar.swift:491,547`, `A/Shared/Shell/TreeDrop.swift:60-62`; web `web:src/components/shell/treeDnd.ts:101-109` | S |
| 22 | Recent lists the last edited pages, not the last visited, and includes locked pages. | Windows, Android | `W/Data/CoreNotesSource.cs:208-228`, `K/ui/pages/Favourites.kt:29-34`; web `web:src/lib/sidebarState.ts:19,193-197` (8 pages; Apple keeps 5: `A/Shared/Shell/Shell.swift:249`) | M |
| 23 | Favourites are kept per workspace. Web keeps one list per device. | All native | `W/Views/ShellHost.cs:41-46`, `A/Shared/Shell/PageLinks.swift:10-13`, `K/ui/pages/PagesController.kt:55-61`; web `web:src/lib/sidebarState.ts:1-7,29-32` | S |
| 24 | A section dropped on a page row becomes a subsection. | Android | Fixed in #585: a page row no longer takes a section (`TreeDrop.section` gives no move for a page target), as the web's `accepts` (`web:src/components/shell/treeDnd.ts`). Was: `K/ui/pages/TreeDrop.kt:66-78` | S |
| 25 | A refused drop looks accepted until it is let go. | Android, Mac | `K/ui/pages/TreeDragUi.kt:82-86,125-133`, `A/Shared/Shell/TreeDrop.swift:197-202`; web `web:src/components/shell/treeDnd.ts:124-130` | S |
| 26 | Touch drag ignores where in the row the drop lands (before, inside, after). | iPhone, iPad | `A/Shared/Shell/TreeDrop.swift:318,324-336`. Fixed in #579: the touch drag uses the Mac's zones (`A/Shared/Shell/DropZones.swift`): a page goes before or after the page row it is dropped on (top or bottom half), a section before, inside or after a section row (quarters), and the row shows a line or a ring for it | M |
| 27 | Deleting the open page closes it. Web keeps it on screen, read-only, with Restore. | Android (Windows unchecked: `W/Data/CoreNotesSource.cs:1140`) | `K/data/AppViewModel.kt:485`; `web:CHANGELOG.md:887` | S |

### Search, keys, sign-out

| # | Gap | Platforms | Evidence | Fix |
|---|-----|-----------|----------|-----|
| 28 | Ctrl/Cmd+K with only a caret in a box opens the link editor (iPad: nothing). Web opens the palette unless text is selected or the caret is in a link. | Windows, Mac, iPad, Android | `W/Controls/BoxTextView.Input.cs:744`, `A/macOS/MacCommands.swift:159-165`, `A/iOS/BoxTextView.swift:1789-1803`, `K/edit/BoxTextView.kt:1830,2153-2163`; web `web:src/editor/NoteEditor.tsx:253-259` | S each |
| 29 | Search has no instant or offline title matches; it waits for the server. | Android | `K/data/SearchModel.kt:52-68`; web `web:src/components/CommandPalette.tsx:168-197`. Fixed in #554: page titles (8) and task titles are matched on the device at once and without a connection, in the picked workspaces; the server's hits are merged in (each page and task once, open tasks first, 8 tasks), and an offline search no longer says "Could not search." | M |
| 30 | Local title matches disappear when the server answers. | Windows | `W/Views/SearchPalette.cs:156-172`. Fixed in #555: the server's hits are merged into the title matches as on web (`W/Text/SearchMergeRules.cs`: title matches first, each page and task once, open tasks first, 8 tasks), and the highlighted row stays. With workspace chips picked, tasks come from the server alone (the task list carries no workspace ids) | S |
| 31 | Cached pictures stay on disk after sign-out. | Mac, iPhone, iPad, Android | `A/Shared/Media/MediaCache.swift:167-186` (cleared only on account deletion, `A/Shared/SessionModel.swift:487`, not in `endSession` `:597-638`); `K/media/MediaCache.kt:93-107,163`; web clears: `web:src/lib/offlineCache.ts:64-77`. Fixed: Apple in #522 (`endSession` clears the cache); Android in #553 (`MediaHooks.forgetAll`, called at sign-out, when the server ends the session and after account deletion; it also deletes the downloads written for other apps to open) | S |
| 32 | No reason is shown when the server ends the session. Windows says "You were signed out. Sign in again." | Android | `K/data/AppViewModel.kt:597-601,154-156`; `W/Data/AppSession.cs:238,550-551`; web `web:src/store/session.ts:157-163` | S |

## P3: missing features

| # | Gap | Platforms | Evidence | Fix |
|---|-----|-----------|----------|-----|
| 33 | Task-list keys missing: Delete/Backspace to Trash, Shift+arrows, Shift+G, M, Ctrl+Z (Android); Backspace and Shift+G (Windows). | Android, Windows | `K/ui/tasks/TaskKeys.kt:50-64,76-80`, `W/Views/TasksView.Left4.cs:214-215,234`; web `web:src/pages/tasks/commands.tsx:96-100`. Fixed in #562: Android has Delete/Backspace, Shift+arrows, Shift+G and M (its Ctrl+Z was already in `K/ui/palette/ShellKeys.kt`); Windows has Backspace and Shift+G | S–M |
| 34 | Bulk bar lacks Make subtask of…, Promote and move to workspace (Apple: move to workspace only). | Windows, Android, Apple *(not re-read)* | `W/Views/TaskBulkBar.cs:137-193`, `K/ui/tasks/TaskSelectBar.kt:99-148`, `A/Shared/Shell/Bulk.swift:219-361`; web `web:src/pages/tasks/BulkActions.tsx:57-161` | M |
| 35 | Tags are thinner: no pills on page task lines on tablets, no way into the picker from a row without tags, no create in tag settings. | Android *(not re-read)* | `K/ui/page/Blocks.kt:812-877`, `K/ui/tasks/TaskRow.kt:258`, `K/ui/workspace/TeamsSection.kt:214-257`. Re-read: the three were already done on Android: pills on tablet page task lines (#525, `K/ui/page/TaskLineTags.kt`), "Tags…" in the line's ⋯ menu and right-click on a Tasks row for a task without tags (#531, `K/ui/page/TaskModelUi.kt:138`, `K/ui/tasks/TaskRow.kt:198-200`), and "New tag" in tag settings (#531); Windows and Apple have all three. Fixed in #587: Android's tag settings now follow `web:docs/design/tag-editor.md` as Windows and Apple do: task count per tag, New tag takes a name and one of the nine colours, rename says when the name is taken or too long, the delete confirm states the fresh task count (`K/ui/workspace/TeamsSection.kt`, `K/ui/tasks/TagRules.kt`). Still different: web's small "+" on a page task line without tags is on no native app (the spec `web:docs/design/task-tags-on-pages.md` says nothing is shown: needs a decision), and Android's Tasks rows have no hover tag icon | M |
| 36 | Pasting tasks copied from another account is refused. Web recreates them. | Core | `core/task_model.rs:1220-1231`; web `web:src/store/taskClipboard.ts:202-217` | M |
| 37 | "Copy link" is missing from the page menu. | Windows, Android | `W/Views/ShellHost.cs:219-268`, `K/ui/pages/TreeDialogs.kt:301-325`; web `web:src/components/shell/notesRows.tsx:408-416`. Fixed in #559: a page row's menu has "Copy link" (`W/Views/ShellHost.cs`, `K/ui/pages/TreeDialogs.kt`); it copies `<server>/w/<workspace>/p/<page>` and says "Link copied" | S each |
| 38 | Notebooks cannot be reordered by drag. | Mac, iPhone, iPad, Android | `A/Shared/Shell/Menus.swift:522,853-866`, `K/ui/pages/TreeDrop.kt:36`. Fixed in #586: as on the web (`NotebookGroups.tsx`, `moveNotebook` in `treeDnd.ts`) a notebook row of the notebook dropdown is dragged onto another one of the open workspace and lands before it (top half) or after it (bottom half), on phones too; the core's `queue_move_notebook` (Windows already used it, `W/Views/ShellHost.cs` `DropNotebook`). Android: `K/ui/NotebookReorder.kt` (press and hold, then drag); Apple: `A/Shared/Shell/NotebookReorder.swift` and the drop on a row in `Menus.swift`. | M |
| 39 | No multi-select or multi-drag of pages. | Windows, Android | `W/Views/SidebarView.cs:174,733`, `K/ui/pages/SidebarGroups.kt:58`. Mostly done before the audit: Windows has Ctrl-click, Shift-click, Escape, the drag of all picked pages with its "N pages" caption and "Move N pages to…" since #530 (`W/Text/PageSelectRules.cs`); Android has select mode ("Select pages", a tap picks, the bar's "Move to…") since #535 (`K/ui/pages/PageSelection.kt`). Fixed in #582: on Android a drag of one of several picked pages moves them all, kept together in list order (`K/ui/pages/PagesDrop.kt`, `K/ui/pages/TreeDragUi.kt`). Still different: Android shows no "N pages" badge under the finger (the carried rows dim), and has no Ctrl-click or Shift-click with a mouse | M |
| 40 | A section cannot be dragged to another notebook. | Windows, Mac | `W/Controls/PopupMenu.cs:69-90`, `A/Shared/Shell/Sidebar.swift:84`. Not a gap (checked in #580, no code change): web has no such drag either. Its sidebar shows the sections of one notebook (`web:src/components/shell/NotesPanel.tsx:56,102`), the notebook name is not a drop target (`:177`), and a notebook row in the dropdown acts on a dragged notebook only (`:156-158`, `web:src/components/shell/NotebookGroups.tsx:116`); the "into a notebook" line at the top of `web:src/components/shell/treeDnd.ts` is from the sidebar before #131. On web a section changes notebook through "Move to…" (`web:src/components/shell/MoveDialog.tsx:40`), which every native app has (row 41). A drag across notebooks would be a new feature on all platforms and needs a decision | M |
| 41 | The Move dialog has no filter; Windows has no depth check or "Top level". | Windows, Android | `W/Views/Dialogs.cs:136-222`, `K/ui/pages/MoveDialog.kt:66-97`. Fixed in #561: both have the filter over the whole path; Windows offers a section only the places within three levels and a notebook's "Top level" | S |
| 42 | No Favourites on the phone's Notes screen. | iPhone, Android | `A/iOS/Phone/PhoneShell.swift:353-377`, `K/ui/phone/PhoneNotes.kt:70-93`; web `web:src/pages/NotesHome.tsx:92-98` | S |
| 43 | The phone notebook screen shows no page counts and ignores the sort order; Favourites cannot be reordered; no drag in the tablet pages panel. Fixed in #588: a section row on the phone's notebook and section screens shows its page count, and the section screen lists pages in the chosen sort order; a favourite is dragged before or after another one (long press; sidebar and phone drawer); in the tablet's pages panel a page is dragged to reorder (manual order, editors only), below the last row to the end, or onto a section or the Favourites heading of the sidebar. Still different: a page dropped on a favourite row (not the heading) is not pinned at that place, and one page is dragged at a time. | Android | `K/ui/phone/PhoneNotes.kt:176,206-223,230,246`, `K/ui/pages/SidebarGroups.kt:77`, `K/ui/tablet/PagesPanel.kt:152-153` | M |
| 44 | No find-in-page. | iPhone, iPad | Mac only: `A/Shared/Shell/PageScreen.swift:709-722` | M |
| 45 | Ctrl/Cmd+Enter in the palette does not complete the highlighted task. | Windows, Android | `W/Views/SearchPalette.cs:89,124`, `K/ui/Search.kt:173-181`; web `web:src/components/CommandPalette.tsx:223-228`. Fixed in #560: Ctrl+Enter (Cmd+Enter too on Android) on a task line completes or reopens it and leaves the palette open; Windows also shows the web's foot line and the "Task completed" Undo | S |
| 46 | No Activity screen, so "G then V" does nothing. | Mac, iPad | `A/Shared/Shell/ShellKeys.swift:101` | M |
| 47 | No print (Ctrl+P). | Android | `K/ui/palette/ShellKeys.kt:26-37`. Fixed in #568: Page options > Print was already there; Ctrl+P now prints the open page (also from an edited box) and is in the shortcuts list | M |
| 48 | No plain-paste key (Cmd+Shift+V). | iPad (Mac unchecked) | `A/iOS/BoxTextView.swift:1779-1796`. Fixed in #567: Shift+Cmd+V in a text box pastes the clipboard text without formatting on the iPad (hardware keyboard) and the Mac | S |
| 49 | Paste drops a picture when text is also on the clipboard. | iPhone, iPad | `A/iOS/BoxTextView.swift:1960-1976`; web `web:src/editor/NoteEditor.tsx:262-267` | S |
| 50 | Server task hits that are not in the local list are dropped from search. | Mac, iPhone, iPad | `A/Shared/Shell/Search.swift:109-111`. Fixed in #565: a task only the server found is shown (each task once, the device's copy wins, open first, 8; `A/Shared/Shell/SearchTaskMerge.swift`), and opening or completing it adds it to the task list first (`A/Shared/SessionModel.swift` `searchedTask`) | S |
| 51 | With a box selected, only Cmd+Z, Cmd+D and Delete work (web: Tab, Enter, arrows, Esc). | iPad (partly unchecked) | `A/iOS/PageCanvasView.swift:1766-1774`; web `web:src/editor/CanvasEditor.tsx:972-1003` | S |
| 52 | Request access to a notebook is missing. | Core | `web:server/routes/accessRequests.ts:137-276`; `docs/rewrite/PARITY.md:315` | L |
| 53 | Invites cannot add Teams or notebooks. | Core | `core/sharing.rs:302-316`; web `web:src/components/MembersPanel.tsx:118` | M |
| 54 | Workspace order, icon and colour are missing. | Core | `docs/rewrite/PARITY.md:316-317`; web `web:server/routes/workspaces.ts:82-92` | M |
| 55 | No touch way to indent or outdent a task title on phones (web phones have none either). | iPhone, Android | `A/iOS/FloatingToolbar.swift:112-144`, `K/edit/RibbonEdit.kt:334-335` | S |

## P4: cosmetic

- "New subsection" is offered at the third level, where it cannot work: `W/Views/ShellHost.cs:206`, `A/Shared/Shell/Menus.swift:603`.
- Drop bands differ: web 0.3/0.7, Windows 0.28/0.72, Mac and Android 0.25/0.75.
- No "Section duplicated" toast: `W/Data/CoreNotesSource.cs:1127`, `K/ui/pages/PagesController.kt:171`.
- Android saves an empty page title (`K/ui/pages/TreeEdits.kt:204`; **fixed: #603**, the Rename dialog needs a title); Windows renames in a dialog, not in place (`W/Views/ShellHost.cs:477-478`).
- Mac: List/Calendar is Cmd+Shift+C, not Cmd+6 (`A/macOS/MacCommands.swift:222`). The same keys copy a task link on a task row; which one wins is unchecked. **Fixed: #604** (Cmd+6 toggles List/Calendar; Cmd+Shift+C is left to the task row).
- Shortcut lists do not match what the keys do: `K/ui/settings/ShortcutsSection.kt:24-48`, `W/Data/ShellPolish.cs:135-196`.
- Wording: "N tasks copied" for "Pasted N copies" (all native). Android's "N tasks deleted" is "N tasks moved to Trash" since #551.
- Search: Windows shows 5 recents, not 6 (`W/Views/SearchPalette.cs:191`); workspace chips are not remembered on Windows or Apple; locked pages are missing from recents and title hits on Apple and Windows.
- Apple leaves recent pages, favourites and tree state in its settings at sign-out (`A/Shared/SessionModel.swift:613`); Android keeps favourites (`K/data/SessionStore.kt:92-94`).
- `web:docs/USER_GUIDE.md:166-217` lists "Completed G D", which has no command on web.

## Checked and the same

- Sign-out: 8 s sync, the "N unsynced changes" question, the store cleared, the next account starting clean.
- Locked pages: lock, unlock, password change, content never stored on the device, lock icons, search never showing locked bodies.
- Workspaces: create, rename, delete, grants.
- Tree: the three-level limit, colours, page icons, the iPhone drill-down, Undo after delete on Windows and Apple.
- Editor keys: one shared keymap in `crates/nv-editor/src/keymap.rs` for marks, headings, lists, tasks and undo.
- Tasks: Tab, Shift+Tab and Backspace on titles (Windows since #550, Mac, iPad and Android with a keyboard), hidden completed tasks per page, Enter copying settings on Windows (since #549), Apple and Android, bulk edit with one Undo on Apple and Android, tag picker and filter, cut, copy and paste, Trash listing tasks on Windows and Apple.
- Global keys: `?`, Q, N, the G sequences (except Activity on Apple), Ctrl/Cmd+K.

## Not checked

- Apple widget and reminders after sign-out (`A/iOS/Extras.swift:110-112`).
- A possible race in Windows sign-out (`W/Data/AppSession.cs:463,500`).
- Whether a view-only member sees the right restrictions on each platform.
- Version history, backlinks, duplicate, template and share on a locked page.
- Whether deleting a section or notebook trashes its tasks on the server.
- Multi-line paste into a task title; Mod+1 on an empty line.
- Windows: per-task Undo after a bulk edit; offline search. Titles typed in the core title focus reach the server through the core page-task store since #549; this was not run against a server.

## Stale rows in `docs/rewrite/PARITY.md`

Rows 62, 70, 92, 93, 95, 96 and 322 describe gaps that the code no longer has (for example, Android handles `?`, and Windows and Apple list tasks in the Trash).
