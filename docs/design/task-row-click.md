# Task row click (Tasks views)

A click on a task row in a Tasks view opens the task detail panel, except where the click has a meaning of its own.

**Opens the panel:** any non-interactive part of the row: padding, gaps, empty space to the right of the title, the meta line's background, static chips (checklist/subtask counts, workspace label), the space beside the avatar. Same as the open-panel button at the far right (which stays).

**Does not open (keeps its own action):**
- title text: renames in place. The title control is only as wide as its text, so the space to its right opens the panel.
- done circle (toggle), select box, drag/reorder grip, due date, priority/flag, tags, subtask fold, parent link, page link, assignee avatar, open-panel button.
- Shift/Ctrl/Cmd-click (range/toggle select) and any click while rows are being selected (those toggle selection).
- A click that ends a drag, or a mouseup after selecting text (non-empty text selection), and the click ending a touch long press.
- Read-only viewers: the panel still opens (the title does not rename).

**Keyboard:** Enter on the focused title control opens the panel (unchanged); Space toggles done; R renames.

**Touch:** a tap on empty row area opens it (a swipe is not a tap; long press selects).

**Look:** pointer cursor over the row, a light hover background; the title keeps the text cursor.

Implementation: `onClick` of the row in `src/components/TaskRow.tsx`; controls are recognised by `ROW_CONTROLS`. Only rows with `selectable` (the task views) open this way.

## Notes view
Task lines in a page (the editor's task nodes) are a different component: clicking the line's text edits it, and the task's panel opens from its own button/menu. Not changed here; making it consistent would be a separate editor change.
