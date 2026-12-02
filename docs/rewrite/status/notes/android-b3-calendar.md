# android-b3-calendar: Calendar and Tasks (branch `rewrite/android-b3-calendar`)

Worker notes for the manager: what was built, what is not, risks, CI, and the PARITY rows to tick. Nothing here has run on a device or an emulator (no local JDK or built core on this PC); CI is the only check.

## Built

1. **Calendar** (`ui/calendar/`, `data/CalendarModel.kt`): the web's `CalendarView` on the phone Calendar tab and the tablet rail. Month (six weeks from Monday, out-of-month days grey, today's pill, up to 4 chips a day then "+N more") and Week (tablet: tall columns with the date beside the weekday; phone: an agenda, one row per day). Chips as `.cal-task` (priority bar, overdue red, done struck, time first). "No date" tray beside the grid (tablet, 220 wide) or under it (phone). Touch rules as the web: in Month a tap on a day opens its week; in Week a tap on a day or its + opens quick add on that day, a tap on a chip opens the task. **Reschedule**: long-press a chip and drag it onto another day or onto "No date" (the target highlights; `updateTask` with the new date, keeping the time, or clearing date and time). Status (Open / Completed / All). Tablet: Calendar ribbon (New task | Today, Previous, Next | Week, Month | Mine, Everyone, Tags, Team) and the Calendar panel (mini month with dots, follows the big calendar). Phone: Today, arrows and Month / Week in the header; the drawer on the Calendar tab shows the mini month and Filters (Assigned to me / Everyone, Tags, Team). Mine = assigned to me or my unassigned to-dos (web `isMine`); a team includes its subteams. Look states `tasks-calendar` (reference in all three viewports) and `calendar-week` (no reference). Tests: `CalendarTest` (grid, steps, mine, status, sorting, tag and team filters, drops), `CalendarModelTest` (tab, state kept, drop reschedules).
2. **Filters, sort, group** (`ui/tasks/TaskView.kt`, `TaskFilterUi.kt`): the web's `taskViews` filters (Status, Assignee is / is not, Assigned by, Tags, Without tags, Team with subteams, Priority, Due, Source, Notebook, Section), sort and group by. Tablet: Tasks ribbon Organise / Filter menus, More filters, Clear filters, a filter line. Phone: Add filter chips, Sort / Group selects, My Tasks By date / page / priority. All tasks search and Completed. Tests: `TaskViewTest`.
3. **Saved views** (`SavedViews.kt`, `SavedViewsUi.kt`): `taskViews` / `createTaskView` / `updateTaskView` / `deleteTaskView` behind `Backend`; the web's query JSON read and written (normalised, old views migrated); Tasks panel VIEWS, ribbon Saved views / Save view, update, delete, shared. `SavedViewsTest`.
4. **Team view** (`TeamView.kt`, `TaskList.Team`): person cards (open, overdue, done this week, progress) that focus one person, or open tasks by team; filters apply. Look state `tasks-team`; `TeamStatsTest`.
5. **Bulk select** (`BulkBar.kt`): long-press a row to pick it, taps add / remove; bulk bar Complete / Reopen, Date, Assign, Priority, Delete (confirmed); one Undo toast (7 s). Selection clears when the view changes. Look state `tasks-bulk` (new).
6. **Swipe actions** (`SwipeRow.kt`): right = Complete / Reopen, left = Tomorrow, past a third of the width; off while picking. `SwipeRulesTest`.
7. **Quick add as the web** (`QuickAddSheet.kt`): description, Due date / Priority / Me / Team / Tags chips applied after the core's parsed create; tablet card, phone sheet. Look state `quick-add`; `QuickExtrasTest`.
8. **Task detail extras** (`Reminders.kt`, `TaskPickers.kt`): Reminders row (`taskReminders`, `addReminder` N minutes before, `deleteReminder`); new tags from the tag picker (`createTag`). `RemindersTest`.
9. **Print task view** (`TaskPrint.kt`): Tasks ribbon Print prints the view on screen (title, date, groups, rows) through a WebView print adapter (Save as PDF). `TaskPrintTest`.
10. **Today stats card** (`Productivity.kt`, rescued uncommitted work of the previous worker): done today, day streak (ending today or yesterday) and 7 days of completions by me, computed client-side as the web's `productivity`. `ProductivityTest`.
11. **"Task completed" toast with Undo** on a single tick (web `store/tasks.ts`; not for repeating tasks when the detail is loaded), reusing the bulk Undo toast; a refused tick withdraws it. `BulkTest.aTickOffersUndo`. Look state `tasks-undo` (new).

## Not done

- Keyboard shortcuts on the task list (J/K, X, D, A, 1-4, ...), inline rename in the list, assignee menus grouped by team, custom recurrence rules, tags / teams management screens, reminders at a fixed time and local notifications / badge, offline task cache, calendar feed (`calendarFeedEnabled`). Not in this piece's planned rows.
- The tick Undo toast only shows where the Tasks screen draws `BulkLayer` (not on the Calendar or in a page). For a repeating task whose detail is not loaded yet the toast still appears (the list `Task` has no recurrence); Undo then reopens it.
- No emulator tests for the new screens; look shots for the new states have no references except `tasks-calendar` and are not compared side by side.

## Risks

- Nothing has run on a device; CI (JVM tests, Paparazzi shots, emulator tests on the `[checks]` run) is the only check. Drag-to-reschedule and swipe gestures are untested by hand.
- Shared files touched additively: `AppState` (calendar, selection, undoLabel, quickAdd...), `AppViewModel` (task writes, bulk, undo, tick toast), `Backend` (saved views, reminders, createTag), `LookData` / `Shots` (new states), shells and ribbons. Expect small merge conflicts with the editor / settings branches in those files.
- The predecessor's commits never ran the shots / emulator job before the `[checks]` run below.

## Pulled

- Nothing pulled.

## CI

- `[checks]` run 46786595750 on 7968bca7, the head of `rewrite/android-b3-calendar`: android app (build, JVM tests, Paparazzi shots) success, emulator UI tests success. Earlier build-only runs: 46784940074 (print, green), 46785639018 (tick Undo + look states, green).

## PARITY rows to tick (Android column)

- Views: Today (progress strip, streak, 7 days), My Tasks, Upcoming, Team, All tasks (status) (§6)
- Calendar: month / week, drag to reschedule or onto No date, add on a day, Mine / Everyone (§6) (not the calendar feed)
- Filters (tag, team, assignee, section, status...), sort, group; filter bar with Clear (§6)
- Saved views (server, optionally shared) (§6)
- Bulk select and bulk bar (complete, reschedule, assign, priority, delete; one Undo) (§6)
- Swipe actions on rows (§2): task rows only (pages / sections not done)
- Toasts with Undo (§2): bulk writes and task complete (not restore from trash / page undo)
- Print task view (§6)
- Task detail: reminders and new tags now in (§6); still no notes list (`taskNotes`) or fixed-time reminders
- Inline rename, complete with Undo (§6): complete with Undo only
- Quick add chips (web QuickAdd)
