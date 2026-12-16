# Enter on a task line copies its settings

Status: web implemented (`src/editor/taskEnter.ts`, wired in `src/editor/TaskRef.tsx`). Native apps: same behaviour.

## Behaviour
In a page, with the caret in a task line's title, **Enter** (not composing, editable page) that makes a new task line
creates it with these settings of the task Enter was pressed on ("previous task"):

| Copied | Not copied |
|---|---|
| assignee, tags, team, priority, due date, due time | title (new task is empty), done state (always open), notes / sub-bullets, checklists, subtasks, reminders, comments, recurrence, description |

- Everything is sent **in the one create call** (`POST /workspaces/:id/tasks` body: `assigneeId`, `tagIds`, `teamId`,
  `priority`, `dueDate`, `dueTime`, plus `id`, `title: ''`, `pageId`). No follow-up PATCH, so it works offline: the create
  sits in the outbox with those fields and the optimistic task shows them at once.
- Applies to every task line, including subtask lines nested in a task's notes: the new line is the next sibling at the
  same level (same parent), copying the line Enter was pressed on.

## Unchanged
- Enter on an **empty** task title: leaves task mode (line becomes plain text), nothing is created, nothing copied.
- Enter on a task **with notes**: still starts a new first note line, not a new task.
- Enter on a read-only page: nothing.
- The new empty title still gets natural-language parsing of its first typing as before.

## Edge cases
- **Previous task unknown** (deleted, or not loaded): create blank as before (assignee = me).
- **Assignee no longer a workspace member**: leave the new task **unassigned** (`assigneeId: null`).
- **Unassigned previous task**: new task is unassigned (not "me"). Only when there is no previous task does the default (me) apply.
- **Tag or team deleted**: dropped from the copy (no tag / no team); other tags still copied.
- **Past due date**: still copied as is (no "overdue" adjustment). Due time is copied with the date; a time without a date stays as it was.
- Previous task edited in the same moment: the values in the local store at the keypress are used; the title field is committed first.
