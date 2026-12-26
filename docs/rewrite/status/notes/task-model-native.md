# Task model on the native core (phases 4 and 5)

Branch `rewrite/task-model-native`, cut from `rewrite/native` 9f757e5a. Design: `docs/design/task-model.md` (on `main`),
server phase 2 (`/tasks/move|attach|detach|duplicate|batch`, notes JSON, task Trash) and the web's phase 3
(`origin/feat/task-model-p3`: clipboard, link chips, bulk bar, line menu). Everything below is additive over uniffi.

## Core API (for Apple, Windows, Android)

**Server check.** `Core.task_model_supported()` asks `/api/health` once for `"tasks2"` (cached; false offline until known).
Placement calls against an older server fail with `Server { status: 501, code: "tasks2_unsupported" }`: keep today's
behaviour there (cut deletes lines, paste re-creates). `unified_workspaces_supported()` is unchanged.

**Where tasks are** (all return `TaskChangeResult { tasks, changes, queued, undo }`; queued offline):
- `move_tasks(ids, TaskPlace)`: paste of a cut, drag, "Move to page…", Promote. `TaskPlace { page_id, box_id, index,
  after_task_id, parent_task_id }` (page or parent, not both). The server edits both pages; a live box gets the lines.
- `detach_tasks(ids)`: "Break free from page".
- `duplicate_tasks(ids, subtasks, to?)`: copy then paste. Offline the copies exist under local ids until sent, then
  `Store::remap_id` renames them in the store and in later queued changes.
- `bulk_tasks(ids, Complete|Reopen|Delete|Detach|Duplicate)`, `bulk_set_tasks(ids, TaskChanges)`: the bulk bar, one
  request, one Undo (Complete's Undo also reopens the subtasks the server ticked with their parent).
- `trash_tasks(ids)`: the one delete, to Trash; `undo_tasks(TaskUndo)` restores (`POST /trash/task/:id/restore`).
- `undo_tasks(undo)`: `Nothing | Restore{trash_ids} | Patches{tasks} | Places{tasks} | Delete{task_ids}` (the toast's Undo).
- `delete_task` now goes to Trash; `restore_task` restores from Trash (a still-queued delete is just cancelled; servers
  without task Trash: re-created from the stored fields as before). The editor's own undo restores with `placeLine: false`.
- `task_notes_json(id)`, `set_task_notes(id, json)`: notes of a task without a line.
- `Task` and `TaskDetail` gain trailing `box_id`, `has_notes` (defaulted).

**Clipboard.** `task_clipboard(op, ids, from_page_id, fragment_json) -> TaskClipData { json, html, text }`: write all three
(Apple UTI `com.notivelo.clip`, a registered Windows format, an Android ClipData mime; HTML carries the payload in
`data-nv-clip`, which every app reads; text for other apps). `Cut` sets the device's pending cut:
`pending_cut_task_ids()` (draw those lines and rows at 45 % with a dashed outline), `cancel_task_cut()` (Esc, another copy,
another app's copy). `read_task_clip(json, html) -> Option<TaskClip>` (free function) reads ours, the web's and the other
apps'. `paste_task_clip(clip, to?) -> TaskPasteResult { kind: Moved|Duplicated|Linked|Detached, task_ids, result }`:
a cut moves (no page: detaches; source gone: copies), a copy duplicates (no page: standalone copies), a link answers
`Linked` and the editor inserts chips. Another account's or server's clip: `paste_task_clip_in(clip, to?, workspace_id?)`
makes new tasks from the payload (`Recreated`; title, due date and time, priority), as the web's `recreate`.

**Editor session** (`EditorSession`): `task_place()` (the spot at the caret, with this box and, live, the page),
`selected_task_ids()`, `selection_json()` (the `fragment_json`), `cut_around_tasks()` (after a cut `clip`: deletes
the selected text around the task lines, which stay until pasted), `paste_fragment_json(json)` (a clip's
`fragment_without_tasks`, paste it before the tasks), `insert_task_links(ids)` (the `taskLink` chip: inline atom,
`ViewAtom` kind `taskLink`, label = task id; draw title + tick from the task), `task_to_checklist_item(id, checked)`
(Make checklist item: the row goes to Trash through the usual delete), `checklist_item_to_subtask()` (Make subtask),
`add_subtask(parent_id)`, `drop_task_lines(ids)` (non-live box after a move), and the note's bulk selection
`task_picks()`, `task_pick_toggle/extend/all/clear` (Apple keeps its own page-wide set instead).

**Offline queue** (`nv_store::TaskOp`, JSON, no schema bump): `Move`, `Detach`, `Duplicate{copies}`, `Batch{action, patch,
trash_ref}`, `Restore{trash_id, tasks}`, `Notes`. Both senders (the Core's and the feed push) go through
`task_model::send_task_op`; answers come back as `SentTask::Placed { tasks, gone, remap }`.

## Apple (built, compiled in CI; not tried on a device)
- Notes: ⋯ chip on task lines → menu (Cut, Copy, Copy link, Select, Break free, Promote, Make checklist item, Delete);
  list-tree chip → Add subtask; cut lines faded/dashed, picked lines accent-washed; note bulk bar (Complete, Move…,
  Break free, Cut, Copy, Delete); Cmd/Shift-click a circle picks (Mac), Select in the menu starts selection mode (phone);
  Cmd+X/C/V in a box use the task clipboard when the selection covers task lines; Esc cancels a cut.
- Task list: bulk bar gains Move…, Break free, Cut, Copy; Complete and Delete are one request with Undo (Trash);
  Cmd+X/C/V on rows and the Mac Edit menu; undated subtasks fold under their parent ("▸ N subtasks"), dated ones keep
  their own row with "↳ Parent".
- Not built: drag-select in the margin, long-press to enter selection mode, tapping a chip, "Select all tasks" key (⇧⌘A), Place on page… in the
  task sheet, notes editor for tasks without a line.

## Windows and Android: what they need
1. Pick up the new core (no breaking changes; `TaskUndo::Nothing`, records with trailing defaults).
2. Check `task_model_supported()` when a page opens; gate everything below on it.
3. Line menu on task rows + Add subtask; draw `pending_cut_task_ids()` faded; render `taskLink` atoms as chips.
4. Clipboard: register a format for the JSON payload; Ctrl+X/C/V over task lines → `task_clipboard` / `read_task_clip` +
   `paste_task_clip` with `EditorSession.task_place()` (+ `paste_fragment_json` first); Esc → `cancel_task_cut`.
5. Bulk: note selection + bar; task list bar → `bulk_tasks`, `move_tasks`, `detach_tasks`, `trash_tasks`; toasts call
   `undo_tasks(result.undo)`.
6. Task list: fold undated subtasks under parents, "↳ Parent" on dated ones.
