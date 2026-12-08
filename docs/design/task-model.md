# Task model: design

Status: **draft for Devon's approval. Nothing is built.** Written 2026-12-07 from `origin/main` (server, web, MCP),
`origin/rewrite/native` (Rust core, native apps) and `docs/design/unified-workspaces.md` (PR #214).

## The idea in one paragraph

A task becomes **a thing of its own** that may be **placed** on one page. The page holds a pointer to the task
plus the task's notes. The title, status and all other fields live only on the task row, as they do today. Moving
a task is a server operation, not a delete followed by a re-create. Cut works like Excel: the task fades and waits
until you paste. There is **one delete** wherever you delete from, and it always goes to Trash. Subtasks are real
tasks. Checklists are lightweight lines inside a task's notes.

---

## 0. Today, in short

| Area | Today | Problem |
|---|---|---|
| Row | `tasks` (001) + `parent_id` CASCADE (007), `team_id`, `private_owner_only`, `checklist_done/total` (022), `trash_id` (019, **never used**) | No soft delete |
| Page | `taskRef {taskId}` node; its children are the notes; nested `taskRef` = subtask | Title is not in the doc (good) |
| Sync | On each save `syncPageTasks` attaches referenced tasks, detaches unreferenced ones and sets `parent_id` from nesting (`taskPlaces`) | A missing line silently means "standalone" |
| Delete | Hard `DELETE` everywhere: line Backspace (web `undoTasks.ts`, native `sync_tasks`), details sheet, bulk, MCP | Undo only lives in memory: a 7 s toast, or until the app closes. Undo loses created-by and reminders |
| Delete from a list | Row goes; the line stays on the page as a "deleted task" placeholder | Dead lines on pages |
| Copy/paste | Web text paste keeps the ids, so you get two refs or an accidental move. A copied box gets new ids on web but **the same** ids on native. Native paste drops `task-ref` entirely, so the task ends up standalone | Copy and move can't be told apart |
| Subtasks | Detail-sheet and MCP subtasks have no line. Native Tab-nesting never sends `parent_id` | Page and model disagree |
| Page trash | Its tasks stay visible and editable. A purge makes them standalone | The 019 comment and the code disagree |
| Native | No task events; polls every 45 s; no bulk or restore API | |

---

## 1. The new model

**Task** = the row: every field, the workspace, the audience (from #214), `parent_id`, and `deleted_at`.
**Placement** = an optional position on one page: `page_id` + `box_id` + the `taskRef` node's position in that box.
The **page document is the truth for position.** The row caches `page_id` and `box_id`.

What a page holds: `taskRef {taskId}` with the task's **notes as children**, as today. Notes stay inline because
you edit them in place and they show up in page search, versions and export. When a task has no placement, its
notes move onto the row (`tasks.notes`, the same block JSON), so **notes always travel with the task**.

**Recommendation: one placement per task.** A task on two pages would mean two sets of notes, a question of which
page decides visibility, and a delete that no longer has one meaning. If you want a task to show somewhere else,
use **"Copy link"**: an inline `taskLink` chip that shows the title and a tick box and adds no placement (like a
page link).

Invariant enforced by the server: **each task id appears as `taskRef` at most once across all pages.** A second
occurrence (an old client's paste, a version restore) is rendered as a `taskLink` chip, and the server rewrites it
on save.

## 2. Subtasks vs checklists

| | Subtask | Checklist item |
|---|---|---|
| Data | A `tasks` row with `parent_id` (one level, as now) | A `taskItem` line in the task's notes; never a row |
| Fields | Everything a task has: assignee, due date and time, priority, reminder, tags, recurrence (none if the parent recurs) | Text and ticked; nothing else |
| On the page | A nested `taskRef` inside the parent's notes, **or** no line (it is "unplaced"; placement follows the parent's page) | Inside the notes |
| In Tasks views | Yes (see below) | No. The parent shows a count chip "☑ 2/5" |
| Roll-up | The parent shows "↳ 1/3". Completing a parent with open subtasks asks once (Q4). A recurring parent reopens its subtasks (as now) | The count; reset when a recurring parent rolls forward |
| Convert | "Make checklist item" turns a subtask into a checklist line; the row goes to Trash | "Make subtask" promotes a checklist line to a subtask row |
| Delete / move | It is a task, so the same delete (§6). Cutting a subtask out of its parent makes it a top-level task where pasted | It is text, so normal text edits apply |

Fixes: native Tab-nesting sends `parent_id`. A subtask created from the details sheet or MCP gets its line put into
the parent's notes by the server (`editPageDoc`) when the parent is placed. Existing unplaced subtasks stay
unplaced, and their pages don't change.

**Subtasks in the Tasks view** (Devon's decision, extended):
- **No due date:** shown only under the parent, collapsed by default ("▸ 3 subtasks").
- **With a due date:** its own row in its date group with a small **"↳ Parent task"** link, **and** still listed
  under the parent with a date chip. The parent's list is always complete. *Recommended.*
- **Filters** test each task's own fields. A subtask that matches when its parent doesn't (e.g. *Assigned to me*)
  gets its own row with the ↳ link. Undated subtasks of a matching parent stay under it.
- **Sort:** dated subtasks by their own date; undated ones follow the parent. **Counts** and badges count each
  task once.

## 3. Clipboard

| Action | Meaning |
|---|---|
| **Cut** (Ctrl/Cmd+X, menu, bulk bar) | Excel-style: nothing changes yet. The task lines (and any other selected lines) **fade** with a dashed outline. Esc, a new copy or cut, or another app taking the clipboard cancels it. |
| **Paste after cut** | A **move**: `POST /tasks/move`. The server takes the node and its current notes from the source page and puts them at the target, in one step. If the source is gone, the paste becomes a copy. |
| **Copy → paste** | A **duplicate** (Q2): a new id, the same fields, open, notes and checklists copied, subtasks duplicated. |
| **Copy link** | Pastes a `taskLink` chip; no new task. |
| **Drag** | The same as cut and paste (a move). |

**Paste targets:** a page (at the cursor, in a box, or as a new box); the Tasks view or pane (a cut from a page
**detaches** the task; a copy makes a standalone duplicate); a task's details (pasted *into* a task: the tasks
become its subtasks). Pasting the pane's tasks into a note: cut or drag **attaches**, copy duplicates.

**Across workspaces** (#214 grants): a move needs Edit on the source and the target notebook, or Edit on the task
if it is standalone. A copy needs View on the source. The task takes the target's workspace. An assignee who is not
a member there is cleared, the team or group is dropped, tags are matched by name or else dropped, and a summary
toast lists what changed. A standalone task's `audience` is set by the page once it is placed.

**Format** (one payload on every platform): `{v:1, op:'cut'|'copy', origin:{server, accountId, workspaceId},
tasks:[{id, title, status, due…, notes, subtasks}], fragment}`, where `fragment` is the editor JSON.
- **Web:** custom clipboard format `web application/x-notivelo+json` where the browser has it. Otherwise the same
  JSON sits in a `data-nv-clip` attribute in the HTML, which every app reads.
- **Native:** Apple UTI `com.notivelo.clip`, a registered Windows clipboard format, Android `ClipData` mime, plus
  the same HTML.
- **Other apps:** plain text `- [ ] Title (due 12 Dec)` with notes indented, and HTML that now includes the title
  (native omits it today).

Cut state is **per device** and never synced. A cut pasted on another device still moves the task, because the
payload says `cut`.

## 4. Detach and attach

- **Detach** ("Break free from page": line menu, details sheet, bulk). Removes the `taskRef`, puts the notes on the
  row, clears `page_id`/`box_id`, and the subtasks follow. Audience: `private` if the page was in a notebook only you
  can see (today's `keepPrivateWhenDetaching`), else `workspace`. One undo.
- **Attach** ("Place on page…" picker in the details sheet, or paste/drag into a note). Inserts the `taskRef` with
  the row's notes at the cursor, or at the end of the first box, and clears `tasks.notes`. Its subtasks come along
  nested.
- The old safety net stays: if a line disappears without a delete, move or detach (an old client), the server
  detaches the task and logs it in Activity. Nothing is lost.

## 5. Bulk selection

| Where | How to select | Bar |
|---|---|---|
| Note (desktop) | Click a task's tick-box gutter while holding Ctrl/Cmd (toggle) or Shift (range); drag in the left margin over task lines; "Select all tasks" (box or page menu, Ctrl/Cmd+Shift+A) | Floating bar above the selection |
| Note (phone) | Long-press a task line to enter selection mode: every task line gets a round check, and tapping toggles it | Bottom bar |
| Tasks view and pane | As today (Ctrl/Cmd, Shift, long-press), plus a "select group" tick on date-group headers and Ctrl/Cmd+A | Existing bar |

**Actions** (the same everywhere): Complete/Reopen · Due date · Assignee · Priority · Tags · **Move to page… /
Detach** · **Cut · Copy** · **Delete**. One request, `POST /tasks/batch`, gives **one undo** step and one Trash
batch.

## 6. One delete, always to Trash

**One operation:** `deleteTasks(ids, {anchor?})`. It is reached from Backspace over a line, the details sheet, the
Tasks view, bulk actions and MCP.

1. The row and its subtasks get `deleted_at`/`deleted_by`, and `trash_id` = the batch id (the column already exists).
   Reminders, tags and history rows stay.
2. The server records an **anchor**: page, box, the block before it, and the notes. It then removes the `taskRef`
   itself (`editPageDoc`) if the line is still there, so lists no longer leave dead lines. When the delete comes from
   the editor, the editor has already removed the line and sends the anchor and notes with the request.
3. The batch appears in **Trash** next to pages (kept 60 days), as "3 tasks from *Weekly plan*".

**Restore and undo are the same call:** `POST /trash/:id/restore`. The rows come back with their ids, creator,
reminders and history. The line goes back at its anchor. If that block is gone it goes at the end of the box; if
the page is in Trash or gone the task comes back standalone. Ctrl/Cmd+Z in the editor, the toast's Undo, and
Restore in Trash all use this call. That also works across restarts and devices.

**Subtasks:** they go with their parent and come back with it. A subtask deleted on its own is its own batch; if its
parent is deleted, it restores as a top-level task.

**Page deleted → tasks** (Q1): the tasks go into the **page's** Trash batch: hidden, restored with the page, and
purged with it. If the page has open tasks, the confirm offers **"Keep the 4 open tasks"**, which detaches them
first. The purge also removes recurring history rows, which fixes the `occurrence_of` SET NULL leak.

**Version restore:** references to tasks in Trash restore those tasks. Tasks added since that version are detached,
not deleted, and a toast offers "Put back".

---

## 7. Schema and migration (`031-task-model.sql`; 029 is #214's, 030 is flow-history)

| Change | Why |
|---|---|
| `tasks.deleted_at`, `tasks.deleted_by` + index `tasks_live (workspace_id, status) WHERE deleted_at IS NULL` | Soft delete |
| `tasks.trash_anchor TEXT` (JSON: pageId, boxId, afterBlock, notes) | Restore puts the line back |
| `tasks.box_id TEXT` | Placement cache; feeds the Tasks view's "where" and moves |
| `tasks.notes TEXT` (block JSON, NULL while placed) | Notes of unplaced tasks |
| `tasks.copied_from TEXT` | Provenance for duplicates; optional |
| Every task read gains `deleted_at IS NULL` (inside `TASK_VISIBLE`) | Hidden while in Trash |

**Data migration** (`dataMigrations.ts`, idempotent, page documents not touched):
1. Run `taskPlaces` over every page: set `box_id`, and set `parent_id` from nesting (fixes native-nested tasks).
   Re-running gives the same result.
2. Existing unplaced subtasks stay unplaced. No line is added, so pages look identical.
3. Duplicate refs keep the first; later ones *render* as links. The document only changes on that page's next save.
4. A test snapshots every user's task lists and rendered pages before and after: they must be identical.

## 8. Impact

| Part | Change |
|---|---|
| **Server** | `tasks.ts`: delete → trash, `moveTasks`, `detach`/`attach`, `duplicateTasks`, `batch`. `trash.ts`: task batches and the page-batch rule. `collab.ts`: once-only invariant, anchors. `versions.ts`: unchanged (the client restores). |
| **API** (additive) | `POST /tasks/move`, `/tasks/duplicate`, `/tasks/batch`, `/trash/:id/restore` for tasks. `DELETE /tasks/:id` now trashes (optional body `{anchor}`). Trash list gains tasks. `features: "tasks2"` in `/api/health`. |
| **Web editor** | `transformPasted` for task refs (dup/move/link), pending-cut decoration, `taskLink` node, the new delete and undo in place of `undoTasks.ts` recreate, note bulk selection |
| **nv-editor** | `parse_html` rule for `task-ref`, the payload format, a faded-ids set, `sync_tasks` → Delete-with-anchor / Restore. `TaskHost` gains `move/restore/duplicate`. Tab-nesting sends `parent_id`. |
| **nv-core / nv-store** | `TaskOp` gains `Restore`, `Move`, `Detach`, `Duplicate`, `Batch`. Rows gain `deleted`. Trash is cached. Store schema bump, shared with #214's v5 (one bump). A cross-page paste made offline is queued and shown faded at the target until it syncs. |
| **Realtime** | `task-deleted` reused for trashing (old clients drop the row: right), plus `task` on restore and a `trash` event. Native should subscribe to `/api/events` (it polls every 45 s today), or at least sync right after its own moves. |
| **MCP** | `delete_task` → Trash; its text and the server instructions say "can be restored". New `restore_task` and `move_task` (page and box, or `detach`). `turn_into_note` keeps working, and its row goes to Trash. `create_task` with `parent_task_id` places the line. `workspace_id` optional (#214). |
| **Old clients** (released web wrappers load the new web; TestFlight 1.99.x is native) | Their `DELETE` now trashes: safer. Their undo re-POSTs the same id → the server sees it in Trash and **restores** it instead of 409. Their paste drops refs → the detach safety net. They never see trashed tasks. |

## 9. Phases

| # | What | Size | Ships alone? |
|---|---|---|---|
| **1** | Task Trash on the server and web: soft delete, server removes the line, anchor restore, undo = restore, Trash UI, MCP text | M (3–4 d) | **Yes.** Biggest win, works for old clients |
| **2** | Migration 031, placement cache, move/detach/attach/duplicate/batch API, the once-only invariant, MCP `move_task`/`restore_task` | M (3 d) | Yes, additive |
| **3** | Web: clipboard (cut fade, dup, link, payload), bulk in notes, detach/attach UI, subtasks vs checklists UI, Tasks-view subtask grouping | L (5–6 d) | Yes, after 2 |
| **4** | Rust core: nv-editor paste/cut/nesting, new ops, store bump, events | M–L (4 d) | With 5 |
| **5** | Native UI per app (Apple, Windows, Android) | L (2–3 d per app) | Per app, TestFlight 1.99.x first |

**With #214:** phase 1 can run alongside #214 phase 1. They only meet in `TASK_VISIBLE`, so it's a small rebase:
whichever merges second adds the other's line. Phase 2 comes **after** #214 phase 1, because cross-workspace moves
and detach audience use grants and `tasks.audience`. Phase 4 is built together with #214 phase 4, with one store
schema bump and one UniFFI change.

## 10. Open questions for Devon

1. **Trashing a page: what happens to its tasks?** *Recommend:* they go to Trash with the page and come back with
   it. The confirm offers "Keep the open tasks", which detaches them first.
2. **Copy + paste of a task: duplicate or link?** *Recommend:* duplicate (a new open task with the same fields,
   notes and subtasks). Linking is a separate "Copy link" that pastes a chip.
3. **Can a task be on more than one page?** *Recommend:* no. One placement, plus link chips anywhere.
4. **Completing a parent with open subtasks?** *Recommend:* ask once ("Also complete 3 open subtasks?"), default
   yes, with "Always" stored in Settings; undo restores each subtask's state.
5. **A dated subtask in the Tasks view: also under its parent?** *Recommend:* yes, in both places: its own row in
   its date group with "↳ Parent", and in the parent's list with a date chip. Filters and sort use its own fields,
   and counts include it once.
