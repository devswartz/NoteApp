# Notes: the Task menu (ribbon Task button dropdown)

Web app since v1.5.37 (`src/editor/TaskMenu.tsx`). The native apps should match this list, its order, groups,
labels, icons and enabled rules. Screenshot: `screens/notes-task-dropdown.png`.

Where it lives:
- **Desktop / tablet**: the arrow (accessible name "Task menu") beside the ribbon's **Task** button, in the Lists group.
- **Phone**: the top of the page's ⋯ menu ("Page options"), under a "Tasks" heading, same items in the same groups,
  without shortcut hints. For someone who can only read the page, the ⋯ menu shows just these items.

"The current task" is the task line whose title has focus (on a phone: had it last, before the menu took the focus),
else the task the caret (or a node selection) is in. "The selection" is the task lines picked with the note's bulk
selection. Items in group 4 and 5 act on the selection when there is one, else on the current task.

| # | Item | Icon (lucide) | Shortcut shown | Does | Disabled when |
|---|---|---|---|---|---|
| 1 | Make task | CircleCheck | Cmd/Ctrl+Enter | Turns the current line (or selected lines) into tasks | No editable text line has the caret |
| 1 | New task | Plus | | Inserts a new empty task at the caret | Not in an editable box, or tasks not allowed on the page |
| 1 | Plain checkbox | SquareCheck | | Toggles a plain checklist (not tasks); kept from the old menu | Not in an editable box |
| 2 | Select tasks / Done selecting | SquareCheckBig | (Esc while on) | Starts selection mode (below); while on, ends it | No task lines on the page |
| 2 | Select all tasks on page | CheckCheck | Cmd/Ctrl+Shift+A | Picks every visible task line on the page | No task lines on the page |
| 3 | Add subtask | ListTree | | New subtask at the end of the current task's notes, title focused | No current task; it is a subtask; read-only |
| 3 | Add checklist (top-level task) / Make checklist item (subtask) | ListPlus / ListChecks | | Adds a checklist under the task / turns the subtask into a checklist line | No current task; read-only |
| 4 | Cut | Scissors | Cmd/Ctrl+X | Task-clipboard cut (lines fade until pasted, Esc cancels) | Nothing to act on; read-only |
| 4 | Copy | Copy | Cmd/Ctrl+C | Task-clipboard copy (pasting makes copies) | Nothing to act on |
| 4 | Paste task | ClipboardPaste | Cmd/Ctrl+V | Pastes the cut/copied tasks after the current task, else at the caret | Nothing cut/copied; no current task or caret; read-only |
| 4 | Copy link (Copy links for several) | Link2 | | Copies taskLink chips | Nothing to act on |
| 5 | Break free from page | Link2Off | | Detaches the tasks from the page (they keep their notes) | Nothing to act on; read-only |
| 5 | Move to page… | FolderInput | | Opens the place dialog in "page" mode | Nothing to act on; read-only |
| 6 | Show completed tasks | Eye, with a tick when on | | Toggle; off hides the page's completed task lines and their notes, except a completed task with an open task under it (an open task is never hidden). Tab, Shift+Tab, moving a line up or down and dragging pass over hidden lines. Per page, per device (kv `noteapp.hideDoneTasks`) | No page |
| 7 | Open in Tasks | ListTodo | | All tasks view filtered to this page (`/w/<ws>/tasks/all?page=<pageId>`, a removable "Page" filter chip) | No page |

Disabled items stay visible (greyed); their tooltip says why.

## Selection mode ("Select tasks")
- Every task line shows its select box (desktop: square box in the left margin; phone: round check in place of the tick).
- A click or tap anywhere on a line toggles it: the title doesn't take focus, the tick doesn't complete, chips don't
  open. Shift-click extends a range, dragging down the boxes adds lines (desktop).
- The note's bulk bar shows at once, with "Click tasks to select them" (phone: "Tap tasks to select"), **Select all**
  and **Done** while nothing is picked; once lines are picked: Complete/Reopen, Due, Assign, Priority, Move…, Cut,
  Copy, ⋯ (Copy link, Break free; on a phone also Priority, Cut, Copy, Delete), Delete, and Done.
- After a bar action the lines are let go but the mode stays on. **Done** or **Esc** ends it.
- A long-press on a phone line still starts the older, non-sticky mode (it ends when the last line is unpicked).

## What changed from the old dropdown
The old arrow ("More list options") had one item, **Plain checkbox**; it is kept in group 1. Everything else is new.
On the line's own ⋯ menu nothing was removed (Cut, Copy, Copy link, Select, Break free, Promote, Make checklist item,
Delete stay there).
