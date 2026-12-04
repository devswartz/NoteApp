# Ink through uniffi (rewrite/ink-uniffi, 2026-12-03)

nv-core now exposes the ink core (`nv_ink::api`, see [ink.md](ink.md) and [../../INK.md](../../INK.md)).
Additive only: no existing call, record or default changed. Code: `crates/nv-core/src/ink_model.rs`.
Not run on a device; Rust tests only (`tests/ink_model.rs`, unit tests in the module).

## How it fits

`LivePage.inkModel()` gives one `InkPageModel` per page (same object every call). It follows the
page by itself (an observer on the `ink` map): remote edits, `LivePage.undo()/redo()` and the older
`addInkStroke` / `eraseInk` / `moveInkStrokes` / `deleteInkStrokes` calls update it. Never write the
page yourself from a model edit: take the `InkEdit` a model call returns and pass it to
`LivePage.commitInkEdit(edit)` (one transaction, one undo step, sent like other edits). A stale edit
(a removed stroke changed or gone on the page) throws `InkError.Invalid`, nothing written.
Use `LivePage.undo()` for undo on live pages, not `InkPageModel.undo()`.

## Names (Swift / Kotlin camelCase; C# PascalCase)

Records: `InkBlob(id, data)`, `InkEdit(removed, added)`, `InkRect(minX, minY, maxX, maxY)`,
`InkDrawItem(id, layer: u8, color: u32 0xRRGGBBAA, bounds, ops: [f32])` (ops: 0 move x y,
1 line x y, 2 circle x y r, 3 close; fill nonzero), `InkStrokeSummary(id, readable, tool, color,
width, z, pointCount, bounds?)`. Error: existing `InkError` (`Invalid(message)`, `Closed`).

`LivePage`: `inkModel() -> InkPageModel`, `commitInkEdit(edit: InkEdit) throws -> [String]`
(ids removed).

`InkPageModel` methods (`throws` = `InkError`):
- `blobs() -> [InkBlob]`, `reset(blobs)`, `commit(edit)`, `applyRemote(edit)`,
  `setEntry(id, data?)` (normally not needed; the page observer does it).
- `drawList(layer: UInt8, view: InkRect?, dark: Bool) -> [InkDrawItem]` (layer 0 under the boxes,
  1 over), `triangles(id) -> [Float]`, `strokes() -> [InkStrokeSummary]`,
  `svg(pad: Float, maxWidth: Float?) -> String?`
- `hitPoint(x, y, radius) throws -> [String]` (topmost first), `hitPath(track, radius) throws`,
  `hitLasso(polygon, minFraction) throws`, `selectionBounds(ids) -> InkRect?`
- `addFromSamples(tool, color, width, pressure, tilt, samples: [Double], createdMs: UInt64) throws -> InkEdit`,
  `erase(track, radius, partial) throws`, `translate(ids, dx, dy) throws`,
  `transform(ids, matrix: [Float] /* a b c d e f */, scaleWidth) throws`
- `restyle(ids, color: UInt32?, width: Float?)`, `delete(ids)`, `duplicate(ids, dx, dy)`,
  `bringToFront(ids)`, `sendToBack(ids)` -> `InkEdit` (no throw)
- `undo()/redo() -> InkEdit?`, `canUndo()/canRedo()` (only for surfaces without a live page)

Free functions: `inkHandleAt(frame, x, y, reach, zoom) -> UInt8?`,
`inkHandlePosition(frame, handle, zoom) -> [Float]` (x, y), `inkDragMatrix(frame, handle, x0, y0,
x1, y1, keepAspect) -> [Float]`, `inkTransformedFrame(frame, matrix) -> InkRect?`,
`inkDisplayColor(color, dark) -> UInt32`. Handles: 0-7 resize clockwise from top left, 8 rotate, 9 body.
Kotlin/C# generated names follow each generator's usual casing (Kotlin camelCase, C# PascalCase).

## Per platform

- Apple, Android: draw from `drawList` (re-request only on change); select tool as in ink.md
  (lasso -> `hitLasso` -> `selectionBounds` -> handles -> preview `inkDragMatrix` as a view
  transform -> `transform` + `commitInkEdit` on lift). Android: stop re-reading the page after a write.
- Windows: same calls; ink itself is not started (needs Devon's pen-device call).
- Kotlin never constructs the new records except `InkRect` (draw `view`, `inkHandleAt` frame) and
  `InkBlob`/`InkEdit` when passing an edit back; keep `InkEdit` as the model returned it.

## Open

- Verified here: cargo test / fmt / clippy; CI builds the bindings (see the branch's runs).
- Observer fires inside the page transaction; it only updates the model (no page access).
