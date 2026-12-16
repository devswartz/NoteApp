# Ink quality of life: smoothing, draw and hold, eraser modes, lasso (rewrite/ink-qol, 2026-12-07)

Branch `rewrite/ink-qol`, cut from `rewrite/ink-mode-clean` (6ace77b0). Goal: ink that feels like Notability. Core work
is in `crates/nv-ink` (shared by every platform) with uniffi wrappers in `crates/nv-core`; the Apple apps use it. Verified
by unit tests and CI builds only; nothing ran on a device.

## Core (nv-ink, nv-core)

| What | Where | uniffi |
|---|---|---|
| Smoothing levels Off / Light / Medium / Strong. Light = the web's capture smoothing (unchanged, still what `InkStrokeBuilder.new`, `add_from_samples` and the WASM use). Medium (native default) and Strong: a stronger one-euro filter, the live tip drawn at the raw pen (no visible lag), the stroke ends where the pen lifted, and the finished stroke is fitted (`smooth::fit`: [1 2 1] passes with pinned ends, then a Douglas-Peucker that keeps pressure changes over 0.04). Never adds points; pressure kept. Rendering stays the centripetal Catmull-Rom fit of `geom`. | `smooth.rs` | `InkStrokeBuilder.withSmoothing(tool, color, width, pressure, tilt, smoothing: u8)` |
| Draw and hold: recognise line, arrow, rectangle/square, ellipse/circle, triangle, polygon (made regular when nearly so; near-axis shapes straightened). After a match later samples turn and scale the shape about its anchor (start of a line/arrow, centre of a closed shape) so the point under the pen follows the pen. No match: the stroke goes on as drawn. | `shape.rs`, `StrokeBuilder::snap_shape` | `InkStrokeBuilder.snapShape() -> u8?` (0 line … 7 polygon), `heldShape()` |
| Partial eraser stroke splitting (already in core: `erase::erase_split`, `InkSet::erase(partial)`), now with more tests (several cuts, style and pressure kept). Ink ops, undo (one transaction per gesture, yrs undo) and sync are the existing ones. | `erase.rs` | `LivePage.eraseInk(track, radius, partial)`; `InkPageModel.erase(...)` (unwritten, used for the live preview) |
| Ink clipboard: `NVINK` + version + blobs; copy in drawing order; paste centred on a point with new ids, on top of each layer. | `clip.rs`, `InkSet::paste` | `InkPageModel.copy(ids) -> bytes`, `InkPageModel.paste(clip, x, y) -> InkEdit` (write with `commitInkEdit`), `inkClipBounds`, `inkClipDrawItems` (for a PNG), `inkBlobDrawItem` (draw an unwritten blob) |

Tests: `cargo test -p nv-ink` (smoothing levels: no point growth, pressure ramp kept, each level smoother; raw tip and end;
fit; hold to shape; every shape kind on noisy synthetic strokes, rotated squares, an ellipse, one- and two-wing arrows;
scribbles, an S curve, a half circle, handwriting loops and tiny strokes stay as drawn; splitting; clipboard round trip and
cross-page paste), `nv-core` `ink_model::tests::clipboard_and_held_shapes`.

**WASM:** `src/ink/generated` is not rebuilt here (outside this branch's scope; the `ink wasm` job is skipped on
`rewrite/*` feature branches). The builder's code changed, so after the merge into `rewrite/native` that job will ask for
the files from its `ink-wasm` artifact. Web behaviour is unchanged (Light).

## Apple

- **Smoothing** (`InkTool.smoothing`, remembered, default Medium) and **draw and hold** (`InkTool.shapeSnap`, on by
  default): tap the already-chosen pen or highlighter for its options popover. `InkSession` restarts a 0.5 s timer whenever
  the pen moves more than 3 screen points; when it fires it calls `snapShape()`, ticks the haptics and redraws the live
  stroke; moving before lifting adjusts the shape live.
- **Eraser modes**: one eraser button; tapping it when chosen opens Whole stroke / Partial and, for partial, a size slider
  (2–40 pt radius), all remembered. The eraser's circle follows the pen. The partial eraser is previewed live: core's
  `InkPageModel.erase` on a background queue (not written; strokes being cut are hidden and their pieces drawn), then one
  `eraseInk` on lift (one undo step).
- **Lasso**: the loop as drawn stays as the selection outline (dashed, tinted) and is the handle (drag inside or on it to
  move); the resize/rotate handles stay; the outline moves, scales and turns with the strokes. Nothing pops up after a
  lasso, and the ribbon's selection controls are gone. Tapping the selection opens a menu: Style (colours and widths of the
  selection's palette), Duplicate, Cut, Copy, Paste, Arrange (front/back), Delete. With the lasso, a tap on blank canvas
  offers Paste (our ink, at the tap) or Paste Image (a picture on the system clipboard: a box is made at the tap and the
  picture uploaded into it, as a pasted picture is). A tap on a stroke selects it. iPad: `UIEditMenuInteraction`; Mac:
  `NSMenu`.
- **Clipboard** (`InkClipboard`): private type `com.notivelo.ink` with core's bytes plus a PNG (2x) for other apps, so
  ink pastes onto another page (and between Mac and iPad through Universal Clipboard).

## Device checks (Devon)

1. Medium smoothing feels steady with no lag at the tip; Off/Light/Strong differ as expected; the stroke barely moves on lift.
2. Draw a line, box, circle, triangle, arrow and hold: it snaps with a tick; keep moving to turn/scale; scribbles don't snap.
3. Partial eraser: strokes are cut live under the circle; the size slider changes the circle; undo brings the stroke back whole.
4. Lasso: outline stays as drawn; drag inside moves; handles resize/rotate; tap opens the menu; Style, Duplicate, Cut,
   Copy, Paste, Delete work; copy on one page, tap blank canvas on another, Paste; copy a picture in Photos, Paste Image.

## What Windows and Android need to use this

- Smoothing: construct strokes with `InkStrokeBuilder.withSmoothing(..., smoothing)` from a remembered setting (default 2)
  instead of `InkStrokeBuilder.new`; draw `preview()` each frame (it now includes the raw tip). Android today writes
  with `addInkStrokeFromSamples` per gesture: switch to a builder so smoothing and shapes apply.
- Draw and hold: a 500 ms timer restarted when the pointer moves more than ~3 screen px during a stroke; on fire call
  `snapShape()`; if it returns a code, give feedback (haptics on Android) and redraw `preview()`; keep pushing samples
  (they adjust the shape); commit as usual on lift.
- Partial eraser: a mode toggle and size slider in the eraser's options; call `eraseInk(track, radius, true)` on lift.
  For a live preview, call `InkPageModel.erase(track, radius, true)` off the UI thread and draw `added` via
  `inkBlobDrawItem` while hiding `removed`.
- Lasso menu and clipboard: `InkPageModel.copy(ids)` to a private clipboard format (Windows: a registered clipboard format
  `com.notivelo.ink`, plus a PNG rendered from `inkClipDrawItems`; Android: `ClipData` with a custom MIME type
  `application/x-notivelo-ink` holding base64, plus an image URI), `InkPageModel.paste(clip, x, y)` +
  `commitInkEdit` to paste at a point. Keep the lasso polygon as the outline and hit-test it for moves.
