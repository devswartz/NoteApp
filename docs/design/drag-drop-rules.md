# Dragging lines inside a page: the rules

Status: **built on the web** (v1.5.28: `src/editor/lineDropCore.ts`, `src/editor/lineDrop.ts`, tests in
`tests/lineDrop.test.ts` and `tests/e2e/66-line-drop.spec.ts`). The Mac and Windows apps must follow the same rules so
a drag behaves the same everywhere.

## What went wrong before

The web editor used ProseMirror's own drop: the line landed at the **document position under the pointer**
(`posAtCoords(x, y)`). Over the left gutter, a bullet, the indent in front of a nested line, or anywhere without text
there is no such position, or it belongs to something else (the whole list, the box). So a drop midway through a bullet
list only worked with the pointer far to the right over the text; elsewhere it didn't happen or went to the end of the
list. The native apps show the same symptom.

## The rules

1. **Rows.** A box is a column of rows, top to bottom: each list line (bullet, number, checklist), each task's own line,
   the rows nested under them (sub-points, a task's notes and subtasks), and every other block (paragraph, heading,
   image, table, code block, quote, callout, toggle) as one row. The dragged line and everything under it are left out.
   So are lines the page hides (completed tasks, with "Show completed tasks" off): nothing can be dropped into them.

2. **The pointer's height picks the gap.** The row at the pointer's height (or the nearest one) decides: in its top half
   the drop goes in the gap above it, in its bottom half in the gap below it. The pointer's x plays **no part** in this.
   The drag zone is the whole width of the box plus its left gutter (64 px, where the grips and fold arrows are) and the
   space right of short lines, and a little above and below the box.

3. **Valid levels at a gap.** Between row A (above) and row B (below), the line can go:
   - **one deeper than A**: its child (a sub-point of a list line, a note under a task, a subtask);
   - **at A's level**, or **shallower**, up to each parent that ends at that gap;
   - **never shallower than B**: that would take B (and the rows after it) away from their parent.
   At the top of the box only B's levels are possible; at the bottom, from A's child out to the box itself.
   Every level must keep the outline intact; levels where the line can't go are left out (see 5).

4. **x snaps the indent.** Each valid level is measured on screen (where its text starts). The drop starts at the level
   of the row the pointer is over. Further right goes deeper: a level is chosen once the pointer is at least **24 px past
   where its text starts**. Further left goes shallower: once the pointer is more than **48 px left** of that level's
   text (the grips sit closer than that), one level out, and one more for each further **24 px**. Never outside the valid
   levels: far left gives the shallowest valid level, far right the deepest. No precision is needed.

5. **What a line becomes.** A line keeps its kind.
   - A **list line** keeps its list's type and attributes. Where a list line fits, it goes in as one (joining the list
     there, numbering carrying on). Where only a whole list fits, it gets a new list of its own type (a numbered one
     starts at 1). If it was the only line of its list, that list goes with it. Its sub-points travel with it.
   - A **task** is never turned into a list item. In the middle of a list it can only go **under** a list line (as a
     block in that line, indented to its text), so the list stays one list. Its notes and subtasks travel with it.
   - A **paragraph** or any other block is the same: it goes under a list line, not between two list items.
   - If two levels end at the same indent, the one that needs no new list wins (it joins the list).

6. **The indicator.** While dragging, one line (accent colour, 2 px, a small ring at its start) shows the exact gap and
   indent: it starts where the dropped line's text will start and runs to the right edge of the box. A hint at its right
   end says what the line becomes when that isn't obvious:
   - `Subtask of “Parent title”`: a task dropped anywhere under a task (also inside a list in that task's notes);
   - `Note of “Task title”` or `Under “List line” in “Task title”`: any other line dropped into a task's notes;
   - `Under “List line”`: a line dropped under a list line (a sub-point, or a task or paragraph in the list).
   No hint for a plain move at the top level or among siblings. The platform's own drop caret is hidden meanwhile.

7. **Dropping.** One edit, one undo step. The dropped line is selected afterwards. Dropping where it already is (same
   gap, same level) does nothing. Dropping outside the box (or on another box) is not a line move and is left to the
   default behaviour.

8. **Subtasks follow the page.** A task's parent is where it sits on the page: the nearest task around it. The server
   works this out on every save (`taskPlaces` in `server/taskNotes.ts`, applied by `server/collab.ts`), exactly as for
   Tab / Shift+Tab, so a drop under a task makes it a subtask and a drop out of one makes it top-level again, with no
   separate request. This matches `docs/design/task-model.md` ("Drag = the same as cut and paste, a move"; "the page
   document is the truth for position"; native Tab-nesting must send `parent_id`): a native app that edits the page
   locally must send the new parent the same way it does for Tab.

9. **Touch.** A task's grip is always visible on touch screens (no hover) and can be dragged with a finger: press the
   grip and move (6 px slop); the page doesn't scroll while dragging; the same rules, indicator and drop apply; lifting
   the finger drops, a cancelled touch drops nothing. (On the web the block handle for other lines needs hover and is not
   shown on touch screens; Tab / the ribbon's indent buttons move those lines.)

## For the native apps

Use the same row model, the same gap choice from y only, the same valid levels, the same thresholds (24 px deeper, 48 px
then 24 px shallower, 64 px gutter, measured in points), the same kind rules and the same hint texts. The pure parts
(`lineRows`, `dropSpots`, `dropLineTransaction`, `spotContext` in `src/editor/lineDropCore.ts`) are small and have no DOM:
port them to the shared editor core and keep `tests/lineDrop.test.ts`'s cases as the reference.
