# Ink on Apple (rewrite/ink-apple, 2026-12-05)

Branch `rewrite/ink-apple`, cut from `rewrite/native`. Design: [../../INK.md](../../INK.md); core calls:
[ink-uniffi.md](ink-uniffi.md). Verified only by CI (`apple-native.yml`, `[checks]`: both apps build); nothing ran on a
device. Last green run: the selection-handles commit `3e8878dd` (run 47331488760).

## In the app

- Rendering: one filled `CAShapeLayer` per stroke (iPad, `InkController`) from `inkOutlineOps`, nonzero rule; the Mac
  draws the same outlines in `MacInkView`. Highlighters under the boxes, other tools over. Dark theme maps near-black ink
  to near-white (`InkGeometry.color`).
- Input: Apple Pencil by default, with coalesced and predicted touches into core's `InkStrokeBuilder`; a finger draws when
  "Draw with a finger" is on (a second finger cancels the stroke and scrolls/zooms). Mac: mouse or trackpad, pressure 0.5.
- Tools (`InkBar`): pen, highlighter, whole-stroke and partial eraser, Select (lasso, tap), colours, widths.
- Drawing mode (2026-12-07, `rewrite/ink-mode-clean`): the pen tools replace the text tools in the ribbon's one row (no
  second row); "Done" (`DrawDoneButton`, where the Draw button was) leaves. The page is clean meanwhile: no template
  picker, no "Type '/' for commands…"; both come back if the page is still empty. Leaving snaps back by itself: animated
  to 100%, page left-aligned, the middle of the view kept; the 1…1 zoom lock is set when the animation ends (iPad
  `PageScrollView.snapBack`, Mac `MacCanvasView.inkToolChanged`). iPhone has no drawing mode (read-only ink).
- Select: move, resize and rotate handles (`inkHandleAt` / `inkDragMatrix`, previewed as a view transform, one
  `transform` + `commitInkEdit` on lift), recolour and width (`restyle`), duplicate, delete, bring to front, send to back,
  all through `LivePage.inkModel()` and `commitInkEdit`.
- Undo and redo: the page's one history, `LivePage.undo()/redo()` (text, ink and boxes, own changes). `InkHistory` is not
  used because a live page has the yrs stack (INK.md section 3).

## Not done

- Drawing still reads strokes through the page's stroke list and `inkOutlineOps` per new stroke, not `inkModel().drawList`
  (it is cached per id in the app already; switching saves nothing visible). Thousands-of-strokes Metal path: not started.
- Apple has no unit-test target (only `UITests/ScrollTests.swift`), so no tests were added. Core's ink logic is tested in
  `crates/nv-ink` and `crates/nv-core/tests/ink_model.rs`.
- PARITY row 132 is not edited here (outside this branch's scope); CI proves compile only, so no row should be ticked
  for Apple until the device checks below pass.

## Device-only checks (Devon)

1. iPad + Pencil: write fast; no lag, stroke looks the same after lift (same outline as the web).
2. Palm resting while writing; finger scrolls with finger drawing off; finger draws with it on; two-finger scroll/zoom.
3. Pencil eraser end / eraser tool takes whole strokes and cuts partial ones; undo brings them back.
4. Select: lasso, tap, move, resize, rotate, recolour, duplicate, front/back; undo/redo after each.
5. Dark theme: black ink shows light; highlighter stays under text.
6. Mac: mouse and trackpad draw, erase, lasso move; Cmd-Z.
7. A page drawn on the web (or Android) opens with identical strokes, and edits sync back.
