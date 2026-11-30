# Core note: picked lines and block moves (branch `rewrite/core-blockmove`)

For apple (apple-left9) and windows (windows-left10); copy to the shared notes folder as
`apple-left9-core.md` / `windows-left10-core.md` if wanted. Swift names below; Kotlin and C# are the
same in their own case. Engine: `crates/nv-editor/src/picks.rs` (picks) and `blocks.rs` (blocks);
uniffi: `EditorSession` in `crates/nv-core/src/editor_session.rs`. Tests: unit tests in both engine
files and `crates/nv-core/tests/editor_session.rs`. **Additive only**: new calls, one new record
(`BlockSlice`), one new enum (`PickHit`); no existing record or signature changed.

All positions are **view offsets** (`textForView()`), like `moveBlock` and `setViewSelection`.

## Line picks (Word-style multi-selection)

Port of `src/editor/linePicksCore.ts` + `linePicks.ts`: **exact character ranges** of one box (not
whole lines), kept beside the selection. The first selection is the box's own; the next gesture
made with Ctrl/Cmd held keeps the earlier selection as a pick. Per box, as on the web: the app
combines the boxes of a page (draw picks of every box; Copy/Delete/... run per box in reading order).

Gesture flow (same as the web):
1. Ctrl/Cmd mouse-down (not on a link, not Alt/Shift): `pickClick(offset)` commits the live
   selection as a pick and puts the caret at `offset`.
2. The app then makes the new selection as usual (`setViewSelection`: drag, double-click word,
   triple-click line). That is the live selection; it is committed by the next `pickClick`,
   `pickCommitSelection()` (call before a right-click menu once anything is picked) or any operation.
   Alternatively add a range directly: `pickAdd(from, to)` (word/drag), `pickLine(offset)`,
   or Word-style `pickToggleLine(offset)` (picks the line, or unpicks picked text on it).
3. A plain click (no Ctrl/Cmd/Alt/Shift) anywhere: `pickClear(collapse: false)`. Escape:
   `key("Escape")` already drops picks and collapses the selection (only when nothing is
   picked and no menu is open does it fall through, returning false as before); or `pickClear(true)`.

Calls:
- `pickRanges() -> [ViewRange]`: picks + live selection, merged, in order: what to draw as picked and
  what the operations act on. `picks() -> [ViewRange]`: stored picks only. `pickCount() -> UInt32`.
  Redraw when `revision()` moves (every mutating call moves it; getters do not).
- `pickHit(offset) -> PickHit` (`.outside`, `.pick`, `.selection`): for right-click menus.
- `pickText() -> String` (one range per line, trimmed, document order), `pickCopy() -> ClipboardData`
  (html = each range cut at both ends, formatting kept, numbered lists keep their numbers, empty
  shells pruned: the web's `pickBlocks`; box not changed), `pickCut() -> ClipboardData`
  (copy then delete; task lines keep their tasks).
- `pickDelete() -> Bool`, `pickIndent() -> Bool`, `pickOutdent() -> Bool` (Tab / Shift+Tab on each
  picked line: list items, tasks under the task above), `pickMove(up: Bool) -> Bool` (each picked
  block moves past the unpicked neighbour; a run moves together; blocks must be in one list or all
  top level), `pickMoveTo(to:, after:) -> Bool` (drag the whole pick set within the box: each picked
  line's block, i.e. the list item *with its nested lines* or the top-level block, goes before/after
  the block at `to`; refused if `to` is inside a picked block or nothing changes). Each is **one
  undo step**. Delete/cut/moveTo clear the picks; indent/outdent/move keep them on their text.
- Also as `command(name, argsJson)`: `pickClear {collapse}`, `pickDelete`, `pickIndent`,
  `pickOutdent`, `pickMoveUp`, `pickMoveDown`, `pickMoveTo {to (engine pos), after}`.

Picks follow the text through edits including others' (typing before shifts, inside grows, at the
edges stays outside, deleted text drops the pick); merges touching ranges; a whitespace-only range
picks nothing. Structure-only changes (indent, outdent and their undo) keep picks on their lines.
**Undoing a reorder (move up/down, drag) drops the picks** (lines changed places): pick again.
Picks are not part of undo and not synced.

## Blocks, including across boxes

A *block* is what the web's block handle drags: the innermost list item around the offset (its
nested lists are part of the item and travel with it), else the top-level block (a task with its notes).

- `blockExtent(offset) -> ViewRange?`: text range of that block (first line start to last line end),
  for drawing the drag highlight. `copyBlock(offset) -> BlockSlice?` copies without changing the box.
- `takeBlock(offset) -> BlockSlice?` removes the block (an emptied list goes with its last item) and
  returns it; one undo step in this box; task lines taken keep their tasks. `takePicks() -> BlockSlice?`
  does the same for the blocks of the picked lines (live selection too; consecutive items of one list
  in one wrapper); picks clear.
- `insertBlockAt(offset, slice: BlockSlice, after: Bool) throws -> Bool` puts a slice before/after the
  block at `offset` in this box (any box; also the one it came from). One undo step; caret in the first
  block put in. `listDrop.ts` rules: an item dropped among list items joins that list (numbering
  carries on); next to a list of its own type it joins that list; anywhere else it gets a new list of
  its own type and attributes, an ordered list starting at 1. A plain block dropped on a list item goes
  next to the whole list. False: empty slice or offset in no block. Throws `InvalidArgs` if
  `slice.json` is not a slice. Insert at the end of the box by passing the last line's offset with
  `after: true`.
- `BlockSlice { json, html, text }`: hand `json` back unchanged to `insertBlockAt`; `html`/`text` are
  clipboard forms (drag preview, plain-text fallback). It is a new record: construct it only to
  round-trip a taken slice.
- `moveBlock(from:to:after:)` (existing, within a box) now also starts a new ordered list at 1 when
  an ordered item is dropped where it needs a list of its own (as the web).

Drop between boxes = `slice = a.takeBlock(off)` then `b.insertBlockAt(off2, slice, after)`, each an
engine edit in its own box: **two undo steps** (page undo takes the insert first, then the take;
after the first Ctrl-Z the block is momentarily in neither box). If the drop is refused after
`takeBlock`, call `a.undo()` to put it back. A task line moved between boxes keeps its task through
the move; undoing only the insert deletes the task (as undoing a paste of a new task line does) until
the take is undone too.

## Not done / limits

- Picks are not shared across the boxes' sessions by the core: the app keeps the page-level list.
- Cross-box drag is two edits, not one page-level undo step.
- Dragging picks that are in different lists keeps document order and joins lists by the drop rules;
  there is no "keep their relative nesting".
- Not run from Swift, Kotlin or C# (bindings are generated from the same exports).
