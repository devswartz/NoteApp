# Task tags on page task lines

A task line on a page (and a subtask line in a task's notes: the same line) shows the task's tags after its other badges.

## Look
- Order in the line's meta area: notes count, subtasks `n/m`, checklist `n/m`, priority, due date, assignee, **tags**, then the add/open/more buttons.
- Each tag is a small pill, the same as a tag in the Tasks view: the tag name, tinted with the tag's colour (text 70 % colour over the normal text colour, background 16 % colour). Height 18 px, 6 px side padding, fully rounded, medium weight, 11–12 px text. A long name is cut with an ellipsis at about 90 px.
- At most **3** pills, in the order of the task's tags. With more, a fourth neutral pill `+N` (N = how many are not shown) in the muted text colour on a faint grey background.
- Tooltip (title) of the `+N` pill, and of the whole tags group: every tag name, comma separated (`Urgent, Home, Q4, Errands, Misc`). A single pill's tooltip is `Tag: <name>`.
- No tags: nothing shown (no placeholder, no gap). Deleted/unknown tag ids are skipped and not counted.
- On a phone the line keeps only due date and the counts; tags are hidden there with priority and assignee (they are in the task panel).

## Behaviour
- Click (or tap) on the pills opens the tag picker for that task (find, tick, untick, create a tag), exactly as clicking the tags on a row in the Tasks view. Where the line is read-only (viewer, locked page, task of another workspace) the pills are plain, with no click action.
- Live: they come from the shared tag list and the task's tag ids, so a change in the Tasks view, task details, another device or another person (colour, rename, add, remove, tag deleted) shows in the line at once.
- Not text: the pills are not part of the line's editable text and cannot be selected into it. Copy, cut, drag and paste of the line (and of the page text) carry the task, never the tag labels as characters.
- Subtask lines behave the same, with the same limit of 3.
- Typing, caret and Enter/Tab/Backspace on the line are unchanged.
