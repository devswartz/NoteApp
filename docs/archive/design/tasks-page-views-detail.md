# Tasks page: redesign

Status: **approved 2026-12-08 (every recommended answer in §9). Phases A and B built in v1.5.31**; screenshots of
the build: [`tasks-page-built.png`](screens/tasks-page-built.png), [`tasks-page-built-today.png`](screens/tasks-page-built-today.png),
[`tasks-page-built-mobile.png`](screens/tasks-page-built-mobile.png). Where the build differs from the mockup: the ribbon
stays today's one row of buttons (no stacked small buttons), rows keep today's layout (due date in the chip line, not
at the right), group headers keep today's style, and the panel's "New view" saves the view on screen. Originally Written 2026-12-08 from `origin/main` (`ac2974d0`):
`src/pages/TasksView.tsx`, `src/pages/tasks/*`, `src/components/shell/SectionRibbons.tsx` (Tasks and Calendar
ribbons), `src/components/shell/TasksPanel.tsx`, plus `docs/design/task-model.md` and
`docs/design/unified-workspaces.md`. Native look rules: `docs/rewrite/LOOK.md` on `rewrite/native`.

Mockup: [`screens/tasks-page-mockup.html`](screens/tasks-page-mockup.html), with PNGs
[`tasks-page-mockup.png`](screens/tasks-page-mockup.png) (desktop) and
[`tasks-page-mockup-mobile.png`](screens/tasks-page-mockup-mobile.png) (phone).

Quick fixes going in separately, which this design assumes are in: saved-view filters clear when you leave a
view; Upcoming shows only days with tasks; duplicate ribbon buttons removed; saved views reorder by drag.

## The idea in one paragraph

**The panel is for going places, the ribbon is for doing things, and the filter bar says what you're looking
at.** The ribbon stops switching views (the Tasks panel already does that, with counts) and instead gets the
task-model actions: clipboard, complete, date, assign, move, subtask, delete. One **filter bar** sits under every
view's title: workspace chips, a search box, condition chips, and on the right "*12 of 48 · Reset*". A view is a
starting set plus a layout. Filters narrow it. Saved views store both. "Mine", "Completed" and "Team" stop being
three different mechanisms each.

---

## 1. Audit of today's page

### 1.1 Every control, where it lives

| Where | Controls |
|---|---|
| **Ribbon** (desktop/tablet) | New: New task · Show: Today, Upcoming, My Tasks, All tasks · Organise: Group ▾, Sort ▾ · Filter: Status ▾ (eye icon), Assignee ▾, Tags ▾, Team ▾, Priority ▾, More filters ▾, Clear filters · Views: Saved views ▾, Save view · Print |
| **Calendar ribbon** | New task · Today, ◀, ▶ · Week, Month · Mine, Everyone, Tags ▾, Team ▾ |
| **Tasks panel** | Add task (Q) · Today, My Tasks, Upcoming (with counts), All tasks, Team · Views list · New view |
| **Rail** | Tasks, Calendar |
| **Page header** | Title + one-line subtitle · workspace chips (unified, >1 workspace) |
| **Filter line** (not All) | Desktop: a muted summary "Tags: Urgent" + Clear filters. Phone: the full chip bar |
| **Today** | Productivity strip (done today, left, streak, 7-day bars, progress) |
| **All tasks** | "Filter tasks…" search box · result count + summary + "Clear" (resets Status only) · phone: saved-view tabs, Save view, Sort and Group selects, chip bar |
| **My Tasks** | Phone: By date / By page / By priority |
| **Upcoming** | Phone: Mine / Everyone |
| **Team** | By person / By team · person cards (open, overdue, done this week, bar) that focus one person |
| **Status ≠ Open** | Completed list below or instead of the view, by completion day, "Load more" |
| **Rows** | Tick · title (double-click or R renames) · chips: subtasks n/m, checklist n/m, ↳ parent, notes icon, page link, due, priority flag, tags · avatar · workspace label · inline "Add task" per group |
| **Bulk bar** | "n selected" · Complete/Reopen · Date · Assign · Priority · 🗑 (no label) · ✕ |
| **Keys** | j/k, ↑/↓, x or Space, d, a, r/F2, s, 1–4, Enter, Ctrl/Cmd+A, Esc, G T/M/U/E/A/C |

### 1.2 Redundant

- **View switching in two places.** The ribbon's Show group repeats the panel, minus Team and the counts. On a
  1180 pt iPad the four Show buttons take a third of the ribbon.
- **Three ways to say "mine".** Today and My Tasks are mine by definition (the Assignee filter is disabled there
  with a tooltip), Upcoming swaps the Assignee button for a Me/Everyone scope, and Calendar has Mine/Everyone
  buttons with their own URL state.
- **Two filter systems.** Calendar's Tags/Team/Mine are URL parameters and don't share anything with the task
  filters. Set a tag filter in Upcoming, switch to Calendar: it's gone.
- **Tags vs "Without tags".** Two filter kinds, though every chip can already be flipped to "is not".
- **Team view vs Group by.** Team is All tasks grouped by person or team, plus stat cards. #214 already says
  "Team dashboard becomes a filter".
- **Completed**, once a view of its own, is now the Status filter (eye icon) and a redirect.

### 1.3 Confusing

- **Dead buttons.** Group and Sort are disabled in Today, Upcoming and Team, and Sort in My Tasks, each with a
  different tooltip. Save view is disabled everywhere except All tasks.
- **Search exists only in All tasks.** Other views ignore `q` (it's stripped in `useViewFilter`), so text you
  typed in All silently stops applying.
- **"Are filters on?" has no single answer.** Desktop shows badges on five ribbon buttons and a small muted
  summary line. All tasks has a "Clear" that only resets Status, next to the ribbon's "Clear filters" that resets
  everything but Status and search.
- **Filters follow you between views**, except Status, which resets. Workspace chips are remembered per device
  but aren't cleared by Clear filters and don't show in the summary.
- **Status = Completed replaces the list** with a differently-grouped list (by completion day). "All" stacks the
  two. The eye icon doesn't say "completed".
- **Selection is invisible.** Only Ctrl/Cmd-click, Shift-click or S select. Nothing on the row hints at it.
- **Delete is an unlabelled bin** that hard-deletes (task-model phase 1 makes it Trash).

### 1.4 Missing

- The task-model actions: cut/copy/paste, copy link, move to page, detach, move to workspace, make subtask,
  promote, tags in bulk.
- Saved views for anything but All tasks (no "Upcoming, Work only, tag Urgent").
- Select a whole group (a date group's tasks).
- Density: every row is two lines even when it has no chips.
- Subtask display rules from task-model §2 (dated subtasks in their date group, undated collapsed).
- Consistent empty states: Today has a nice one, the rest are "Nothing scheduled." or nothing at all.

---

## 2. The new ribbon

OneNote-style, the same frame as today (`RibbonFrame`): labelled groups, big buttons for the main action of a
group, small ones beside it. **Actions apply to the selection, or to the focused row when nothing is selected.**
With neither, they are disabled with the tooltip "Select tasks first (click the box left of a task)".

```
Group      Buttons (left to right; [big] = large button)
---------  ------------------------------------------------
New        [+ New task ▾]
Clipboard  [Paste]  Cut · Copy · Copy link
Task       Complete · Due ▾ · Assign ▾ · Priority ▾ · Tags ▾ · Delete
Place      Move to page… · Detach · Workspace ▾ · Make subtask of… · Promote
View       Group ▾ · Sort ▾ · Completed ◐ · Density ◐ · Calendar ◐
Filter     [Filter ▾ ③] · Me ◐ · Reset
Views      Saved views ▾ · Save ▾ · Print
                                   (◐ = toggle, ③ = active-filter count)
```

| Group | Button | Why it's there | Task-model action |
|---|---|---|---|
| **New** | **New task ▾** (Q). Menu: New task, New subtask (of the focused task), New task in… (workspace) | The one thing everyone does here. The menu replaces guessing where it lands | create; subtask = real task (§2) |
| **Clipboard** | **Paste** (big), Cut, Copy, Copy link | Excel-style cut is the move gesture in the new model; Paste is big because it's the end of every move | §3 cut (faded) / copy (duplicate) / link chip; paste into the list **detaches** a cut-from-page task |
| **Task** | Complete (Reopen when all are done), Due ▾, Assign ▾, Priority ▾, Tags ▾, Delete | The five fields people change in bulk, then the one delete | `POST /tasks/batch`, one undo; Delete → Trash (§6) |
| **Place** | Move to page…, Detach, Workspace ▾, Make subtask of…, Promote | Where a task lives is now its own concept; these are the four ways to change it | move / detach / attach (§4); cross-workspace move (#214); subtask = `parent_id` |
| **View** | Group ▾, Sort ▾, Completed (toggle), Density (toggle), Calendar (toggle layout) | How the current set is laid out. Never disabled: views that fix a grouping show it ticked and the others still work (see §4) | — |
| **Filter** | **Filter ▾** (big, badge = active count), Me (toggle), Reset | One entry point for every condition kind; Me is the most-used filter so it's one click; Reset clears exactly what the bar shows | — |
| **Views** | Saved views ▾, Save ▾ (Save, Save as new…, Rename, Share, Delete), Print | Saving is how you keep a filtered set; Print stays because it's a real use (paper lists) | — |

**Removed:** the Show group (the panel does it, with counts), the five separate filter-kind menus (one Filter
menu, and the chips in the bar edit each condition), Clear filters (now Reset, which also resets search and
workspace chips), the separate Calendar ribbon (Calendar becomes a layout, §4.6). With the panel hidden, the view title is a ▾ menu that switches
views, so nothing is lost.

**Compact ribbon** (≤ 1279 pt, iPad landscape): no group names, no words, same order. Below that the Place and
Views groups fold into a "⋯" menu at the end (`RibbonFrame` already folds).

**Viewers** see New, Clipboard (Copy, Copy link only), View, Filter, Views; the edit groups are hidden, not
disabled.

**Icons** (lucide, all already in `docs/rewrite/look/icons/`): plus, clipboard-paste, scissors, copy, link-2,
circle-check, calendar-days, user-round, flag, tag, trash, folder-input, link-2-off, building-complex,
list-indent-increase, list-indent-decrease, layers, arrow-up-down, eye, rows-3, calendar-range,
sliders-horizontal, user, funnel-x, bookmark, bookmark-plus, printer. Native apps use the same set.

---

## 3. Filtering model

### 3.1 Four words, four meanings

| Term | What it is | Lives in | Persists |
|---|---|---|---|
| **View** | A starting set + a layout + default group/sort. Built-in (Today, Upcoming, My Tasks, All tasks) or saved | Panel | Built-ins: forever. Saved: server, per user, shareable |
| **Workspace chips** | Which workspaces' tasks are in the list | Filter bar, first | Per device, across views (unchanged from #214) |
| **Filter** | A condition chip: Assignee, Due, Priority, Tags, Status, Page/Notebook/Section, Group (team), Source, Assigned by | Filter bar | While you stay in the view |
| **Search** | Text matched in title, notes and tag names | Filter bar, every view | While you stay in the view |

**How they combine:** `view's starting set ∩ workspace chips ∩ every filter chip (AND) ∩ search`. Inside one
chip, values are OR ("Tags: Urgent, Waiting"); a chip can be flipped to "is not". "Without tags" disappears
(it is "Tags is not …" or "Tags: none").

**Me** is a normal Assignee chip ("Assignee: me") with a one-click toggle in the ribbon and on phones. Today,
Upcoming and My Tasks have it on as part of their starting set: the chip shows with a lock and no ✕ (v1.5.43).
Calendar starts with it on but you can remove it.

**The three personal views are distinct (v1.5.43):** Today is overdue plus due today; Upcoming is tomorrow through
14 days ahead (a section per day with tasks, a week strip, no Overdue or Today groups); My Tasks is every open task
of mine, dated or not, grouped by workspace, then notebook › page, with a Standalone group last (collapsible, due
dates inline, no date headers). The panel counts are what each view lists as it opens.

**Status** is not a chip by default. The View group's **Completed** toggle (§4.7) adds finished tasks to any view.
A "Status: Completed" chip still exists in the Filter menu for "only finished tasks".

### 3.2 The filter bar

One row under the title, on every view including Calendar:

```
[All workspaces] [Personal] [Work ✓]   🔍 Search tasks   [Me 🔒] [Tags: Urgent ✕] [Due: this week ✕] [+ Filter]   12 of 48 · Reset
```

- **Filters active indicator:** the right end says "*12 of 48*" (shown / the view's unfiltered count) and
  **Reset**, only when something narrows the view beyond its starting set. Nothing filtered: the right end is
  empty. The ribbon's Filter button shows the same count as a badge, and the panel row of the view gets a small
  funnel dot.
- **Reset** returns the view to how it opens: its filters, its search, its group and sort, Completed off. It does
  not touch workspace chips (they are your scope, not a filter), unless the view is a saved one that stores them.
- With 6+ chips the row wraps to two lines; it never scrolls on desktop.

### 3.3 Saved views

A saved view stores **everything that makes the list look the way it does**:

```
{ base: 'today'|'upcoming'|'my'|'all', layout: 'list'|'calendar',
  filters, q, sort, group, showCompleted, density?,
  workspaces?: string[] }   // only when "Remember workspaces" was ticked at save time
```

- **Save** works from every view, not just All tasks. "Upcoming, Work, Urgent" is a valid saved view.
- **Open** applies it exactly. **Modified** state: as soon as you change anything, the title shows
  "*Weekly review · modified*" with **Save** and **Reset** beside it. Reset returns to the stored version.
- **Leaving** a view drops unsaved changes (the quick fix's behaviour), except workspace chips. Built-in views
  open clean every time.
- **Workspaces:** off by default, the view follows your current chips. Tick "Remember workspaces" in the save
  dialog to pin them; opening it then sets the chips and Reset restores them.
- Old saved views (no `base`) read as `base: 'all'`, `showCompleted` from `status === 'any'`. No migration: the
  server keeps `query` as given.
- Order: drag in the panel (quick fix). Shared views show a people icon; only owner/admin can save over them,
  others get "Save as new".

---

## 4. Each view

Common to all list views:

- **Row** (comfortable): selection box (hover, or always once anything is selected) · tick ringed in its
  priority colour · title · line 2: ↳ parent, page link, tags, subtasks "↳ 1/3", checklist "☑ 2/5" · right: due,
  assignee avatar, workspace label (only when several workspaces are in the list).
- **Compact density:** one 32 pt line: title, then chips inline right-aligned in fixed columns (page · tags ·
  due · avatar). Remembered per device. Phones are always comfortable.
- **Group headers:** label, count, a select-group box on hover, a collapse chevron, and "+ Add" that pre-fills the
  group's value (date, assignee, page, priority).
- **Subtasks** (task-model §2): undated ones sit under their parent, collapsed: "▸ 3 subtasks". Dated ones get
  their own row in their date group with "↳ Parent", and also show under the parent with a date chip. A subtask
  that matches a filter its parent doesn't (e.g. Me) gets its own row with ↳. Counts count each task once. View ▸
  "Expand subtasks" opens all.
- **Cut rows** fade to 45 % with a dashed outline until pasted or Esc (task-model §3).
- **Just-completed** rows stay, struck through, for 3 s before leaving (today's lingering).

### 4.1 Today: what to do now

| | |
|---|---|
| Subtitle | "What to do now: overdue and due today, assigned to you." |
| Starts with | Me 🔒, due today or earlier, open |
| Groups | **Overdue** (red), **Today**; with Completed on, **Done today** collapsed at the bottom. The only built-in view that leads with Overdue |
| Sort | Time of day, then priority, then manual |
| Group / Sort menus | Ticked on "Due date" / "Due date"; picking another works and marks the view modified |
| Header | One line to the right of the title: "*3 done · 5 left · 🔥 4 days*"; click opens the 7-day chart (today's strip, as a popover) |
| Panel count | Its rows: overdue + due today, mine |

### 4.2 Upcoming: what's coming (v1.5.45)

| | |
|---|---|
| Subtitle | "What's coming: your tasks due from tomorrow through the next two weeks." |
| Starts with | Me 🔒, due **tomorrow through today + 14**, open. No Overdue, no Today (Today covers them), nothing later, no undated |
| Groups | One per **day that has tasks** (empty days hidden): "Tomorrow", then "Wed, Dec 10". "+ Add" in a day sets that date |
| Week strip | Above the groups: the 14 days (weekday letter, date, count); a day with tasks scrolls to its group. Seven per row on phones |
| Sort inside a day | Time, priority |
| Panel count | Its rows (same window, same Me) |

### 4.3 My Tasks: everything that's mine, by where it lives (v1.5.45)

| | |
|---|---|
| Subtitle | "Everything that's yours, by workspace and page, dated or not." |
| Starts with | Me 🔒, open, every date and none |
| Groups | **Group: Workspace & page** (default, `place`): a workspace heading (in the user's workspace order), then one group per notebook › page by name, then **Standalone** (tasks on no page). No date headers |
| Inside a group | Due date (undated last), then priority; another Sort applies inside the groups |
| Rows | Due date inline in the chip line, red when overdue |
| Collapsing | Workspace headings and groups collapse (chevron); remembered per device (`localStorage` `notivelo.tasks.collapsed`) |
| Other groupings | Due, Page, Priority … still in the Group menu ("Workspace & page" is there for every view) |
| Panel count | Its rows: every open task of mine, each once (undated subtasks under a listed parent aren't counted twice) |

The panel's counts come from the same starting sets as the views (`inBase`/`baseCount` in `src/lib/taskViews.ts`), so
they always match what the view lists as it opens. All tasks and Team have no count.
Screenshots (v1.5.45, `tests/e2e/73-tasks-views-distinct.spec.ts` with E2E_SHOTS): [Today](screens/tasks-view-today.png),
[Upcoming](screens/tasks-view-upcoming.png), [My Tasks](screens/tasks-view-my.png).

### 4.4 All tasks

Everything you can see. Group: None, Due, Assignee, Group (team), Page, Priority, Workspace. Sort: Due,
Priority, Newest, Recently changed, Name.

**Team folds in here.** "Group: Assignee" headers carry the old card's numbers: "*Alice · 7 open · 2 overdue ·
3 done this week*". "Group: Group (team)" does the same per team. The panel's **Team** entry stays and opens All
tasks grouped by Assignee (a built-in, like Today), so nobody loses it.

### 4.5 Saved views

Exactly their stored base and layout, with the title "*Weekly review*" and the subtitle "*Saved view · My Tasks,
Work, Tags: Urgent*" so you know what it is.

### 4.6 Calendar (a layout, not a separate page)

The View group's **Calendar** toggle shows the current view's set as a month or week calendar, with the same
filter bar. The rail's Calendar opens **Upcoming as calendar** (Me removable), which is today's Calendar.
Navigate (◀ Today ▶, Week/Month) moves into the view header, not the ribbon. "No date" tray stays. Drag to
reschedule stays. A saved view can store `layout: 'calendar'`.

### 4.7 Completed handling

- **Completed toggle off** (default): open tasks only.
- **On:** each view gets a collapsed **"Completed · 23"** section at the bottom, scoped to the view (Today: done
  today; Upcoming: done, due in the window; My/All: by completion day, newest first, "Load more").
- **"Status: Completed" chip:** only finished tasks, grouped by completion day (today's Status = Completed).
- `/tasks/completed` links keep working: All tasks + that chip.

### 4.8 Empty states

| Situation | Text | Action |
|---|---|---|
| Today, nothing due | ☀️ **All clear for today** · "Nothing due today or overdue." | "Plan ahead in Upcoming" |
| Upcoming, nothing dated | 📅 **Nothing scheduled** · "Your tasks due from tomorrow through the next two weeks show here." | New task |
| My Tasks, none | 📥 **Nothing assigned to you** | New task |
| All tasks, no tasks at all | ✅ **No tasks yet** · "Add one here, or type [] on any page." | New task |
| Any view, filtered to zero | **No tasks match** · "Tags: Urgent and 1 more filter hide 14 tasks." | Reset |
| Workspace chips exclude everything | **Nothing in Work** · "14 tasks in other workspaces." | All workspaces |
| Completed section empty | "Nothing completed yet." (one line, no illustration) | — |
| Viewer | Same texts, no New task button | — |
| Offline, never loaded | "Tasks will show when you're back online." | — |

One style: emoji, bold line, one muted sentence, at most one button. Filtered-to-zero never shows the
celebratory version (today's Today already does this right).

### 4.9 Density summary

| | Comfortable (default) | Compact |
|---|---|---|
| Row | 2 lines when it has chips, else 1; 44 pt min | 1 line, 32 pt |
| Chips | Under the title | Right-aligned columns |
| Group gap | 20 pt | 12 pt |
| Where | All sizes | Desktop and tablet only |

---

## 5. Bulk selection

| Do | Mouse / touch | Keyboard |
|---|---|---|
| Select one | Click the box left of the tick; Ctrl/Cmd-click a row | **S** on the focused row |
| Range | Shift-click | **Shift+↑/↓** (or Shift+J/K) extends from the focused row |
| Group | Box on the group header | **Shift+G** on a row selects its group |
| All shown | — | **Ctrl/Cmd+A** (list focused) |
| Clear | ✕ on the bar, click empty space | **Esc** |

Note: **Space** keeps meaning Complete (with X) on the focused row, as today. S stays the select key.

Once one row is selected the page is in **selection mode**: every row shows its box, clicking a row toggles it
(instead of opening it), and the **bulk bar** floats at the bottom centre:

```
 3 selected   ✓ Complete   📅 Due   👤 Assign   # Tags   📄 Move…   ✂ Cut   ⋯   🗑 Delete   ✕
```

"⋯" holds Priority, Copy, Copy link, Detach, Workspace, Make subtask of…, Promote. The ribbon's Task, Place and
Clipboard groups do the same things; the bar is there because it's where your eyes are, the ribbon may be
collapsed, and phones have no ribbon.

**Keys on a selection (or the focused row):**

| Key | Action |
|---|---|
| X / Space | Complete / reopen |
| D | Due date menu |
| A | Assign menu |
| 1–4 | Priority |
| T | Tags menu |
| M | Move to page… |
| Ctrl/Cmd+X, C, V | Cut, copy, paste (paste lands after the focused row or in the focused group) |
| Ctrl/Cmd+Shift+C | Copy link |
| Tab / Shift+Tab | Make subtask of the row above / promote |
| Delete or Backspace | Delete to Trash (toast with Undo; Ctrl/Cmd+Z also undoes) |
| Enter | Open details (one) |
| R / F2 | Rename (one) |

All actions are one `POST /tasks/batch`: one undo step, one Trash batch ("3 tasks"). Selection survives
filter changes (rows that leave the list drop out, as `selection.prune` does today) and clears on view change.

---

## 6. Phone layout (≤ 760 pt)

No ribbon (as today). From top:

1. **Top bar:** ☰ · view name ▾ (opens a sheet: built-in views with counts, then saved views, then "Save this
   view") · 🔍 · ⋯ (Group, Sort, Completed, Expand subtasks, Calendar, Print, Paste when the clipboard holds tasks).
2. **Filter strip:** one horizontally scrolling row: workspace chips, then **Me**, then active chips, then
   "+ Filter". When filtered, a sticky "12 of 48 · Reset" pill sits at the right end.
3. **List:** comfortable rows, 44 pt hit areas. Swipe right = complete; swipe left = Due, Move, Delete.
4. **Selection mode:** long-press a row. Round checks appear, the tab bar is replaced by the bulk bar:
   Complete · Due · Assign · Move · ⋯ (the rest, including Cut/Copy/Delete). "Select all" in the top bar.
5. **New task:** the existing "+" in the tab bar / FAB; inside a group header "+" pre-fills as on desktop.

Search opens as a field in the top bar and stays in the filter strip as a "🔍 text ✕" chip after you close it.

---

## 7. Mockups

- HTML: [`docs/design/screens/tasks-page-mockup.html`](screens/tasks-page-mockup.html): static, no scripts.
  Desktop (My Tasks, filtered, 2 tasks selected, one cut), phone, and phone selection mode side by side.
- PNG: [`tasks-page-mockup.png`](screens/tasks-page-mockup.png) (1440 × 900) and
  [`tasks-page-mockup-mobile.png`](screens/tasks-page-mockup-mobile.png) and
  [`tasks-page-mockup-mobile-select.png`](screens/tasks-page-mockup-mobile-select.png) (390 × 844 @2x, list and
  selection mode), rendered with Playwright (Chromium). Icons are the lucide SVGs from `docs/rewrite/look/icons/`.
  Yellow notes in the desktop PNG are annotations, not UI.

ASCII of the main view, for reading without the images:

```
Tasks panel        │ My Tasks                                   3 done · 5 left · 🔥4
 + Add task      Q │ Everything assigned to you, from every page.
 ☀ Today        3  │ [All] [Personal] [Work✓]  🔍 Search  [Me🔒] [Tags: Urgent✕] [+Filter]   9 of 21 · Reset
 📥 My Tasks    21 ●│
 📅 Upcoming     6  │ OVERDUE · 2                                                     + Add
 ☰ All tasks       │ ☐ ◯ Send Q4 invoices            📄 Billing · #Urgent      Mon 1 Dec   (DD)
 👥 Team            │ ☑ ◯ Call supplier about steel   ↳ Order parts             Fri 5 Dec   (DD)
 VIEWS             │ TODAY · 3
 🔖 Weekly review   │ ☑ ◯ Draft the quarterly plan    📄 Plans · ☑ 2/5 · ▸3     Today       (DD)
 🔖 Waiting on      │ ┆ ◯ Book venue for offsite  ┆   (cut: faded, dashed)     Today       (AL)
 + New view        │ ...
                   │          ┌ 2 selected ✓Complete 📅Due 👤Assign #Tags 📄Move… ✂Cut ⋯ 🗑 ✕ ┐
```

---

## 8. Phases

| # | What | Needs | Size |
|---|---|---|---|
| **A** | Filter bar on every view (search everywhere, "n of m · Reset", Me chip with lock); ribbon restructure using today's actions (New, Task group, View, Filter, Views; Show group gone); Completed toggle; Team folded into All with header stats; empty states; density; selection boxes and group select; Tags in bulk; new keys (Shift+↑/↓, Shift+G, T, Delete) | Nothing. Delete wording becomes "Move to Trash" when task-model **phase 1** ships | M (3–4 d) |
| **B** | Saved views from any view (`base`, `q`, `showCompleted`, `layout`, "Remember workspaces"), modified state with Save/Reset | Nothing server-side (query is free JSON) | S (1–2 d) |
| **C** | Place group and bar actions: Move to page…, Detach, Workspace ▾, one-undo batch | Task-model **phase 2** (`/tasks/move`, `/detach`, `/batch`); Workspace also needs #214 phase 1 | M (2 d) |
| **D** | Clipboard group (cut fade, copy = duplicate, copy link, paste into the list detaches), Make subtask / Promote, subtask display rules (↳ Parent rows, collapsed undated), New subtask | Task-model **phase 3** | M (3 d) |
| **E** | Calendar as a layout of any view; Calendar ribbon retired | A, B | M (2 d) |
| **F** | Native apps: same ribbon groups and order, filter bar, phone layout | Task-model phases 4–5; LOOK.md reference shots retaken after A | Per app |

A and B can ship before anything in the task model. Buttons whose actions don't exist yet (Place, Clipboard)
are **not shown** until their phase, rather than shown disabled.

**Native:** the ribbon spec above is the spec for Mac/Windows/iPad (full and compact sizes per LOOK.md 0.1); the
phone layout is the iPhone/Android spec. Saved views, filters and the "modified" rule are shared data, so the
filter logic (`applyFilters`, grouping, the subtask rules) should live in nv-core rather than be rewritten per
app.

---

## 9. Open questions for Devon

1. **Do ad-hoc filters clear when you leave a view?** *Recommend:* yes, as the quick fix does for saved views,
   now for every view. Workspace chips stay (they're your scope). The "modified · Save" nudge makes it hard to
   lose a filter set you wanted.
2. **Remove the Team view as its own page?** *Recommend:* yes. All tasks grouped by Assignee, with the
   open/overdue/done-this-week numbers in each group header. The panel keeps a "Team" entry that opens it.
3. **Completed: an inline "Completed" section (toggle) instead of the Status filter replacing the list?**
   *Recommend:* yes, toggle off by default; keep "Status: Completed" in the Filter menu for completed-only.
4. **Drop the ribbon's Show group (view switching)?** *Recommend:* yes. The panel switches views with counts;
   the ribbon gets the task actions. When the panel is hidden, the view title is a ▾ menu that switches.
5. **Today's productivity strip?** *Recommend:* shrink it to one line beside the title ("3 done · 5 left ·
   🔥 4"), with the 7-day chart in a popover on click.
