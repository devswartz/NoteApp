# Ink on native pages

How handwriting works in the native apps (PARITY row 132, "Handwriting / ink"). The product plan
and phases are in [docs/PLAN_INK.md](../PLAN_INK.md); this is the native design: one Rust ink
core (`crates/nv-ink`), wrapped by nv-core for uniffi, and a thin drawing and input layer per
platform. Status of the next steps: [status/notes/ink.md](status/notes/ink.md); smoothing, draw and hold, eraser modes and
the lasso menu: [status/notes/ink-qol.md](status/notes/ink-qol.md).

## 1. What is shared and what is not

| Layer | Where | One implementation? |
|---|---|---|
| Stored format (blob), z keys, smoothing, outline geometry, hit tests, erase split, transforms, selection frame, undo records, SVG | `crates/nv-ink` | Yes: web (WASM), Apple, Android, Windows, server |
| Writing the page's `ink` map (one transaction, `nv-core:ink` origin), yrs undo, sync | `nv-model::ink`, `nv-core/src/ink.rs` | Yes |
| Pen input, live stroke drawing, finished-stroke drawing, selection chrome | each app | No: per platform, sized for its latency |

Every platform draws the **same outline** (`geom::pieces`: a centripetal Catmull-Rom fit, pressure
radius per sample, union of capsules, nonzero fill), so a page looks the same on iPad, Android,
Windows, the web, in print and in PDF export.

## 2. Data format (unchanged; the web's)

- The page's Y.Doc has a root map `ink`: stroke id (12 base-36 chars) → `Uint8Array` blob.
- The blob (`nv-ink/src/blob.rs`, `FORMAT_VERSION` 1): version, tool (0 pen, 1 highlighter),
  RGBA colour, base width (1/16 px), z key (UTF-8, ≤255 bytes), flags (1 tilt, 2 pressure), ink
  bounding box (1/8 px, curve and width included), point count, created (ms epoch); then points
  delta-coded at 1/8 page px with 8-bit pressure, optional 8+8-bit tilt, and ms deltas.
- Coordinates are page px, the space of `boxes`; zoom is a view transform only.
- **Strokes are immutable.** Every edit deletes the old id and adds the result under a **new id**
  in the same transaction: erase pieces, moves, transforms, restyles, z changes. (PLAN_INK
  allowed same-id rewrites for moves; the web and nv-core use new ids, and so does nv-ink, so
  two people moving the same stroke at once can't silently lose one move.)
- **Layers:** highlighters draw under the text boxes, everything else over them. Within a layer:
  z key (JS string order), then id. New strokes get `z_after(top z of their layer)`.
- Blobs this build can't decode (a newer format) are kept, listed (`readable: false`), never
  drawn, hit or rewritten; only an explicit delete removes them.

The contract is the corpus: `tests/corpus/cases/settings-and-ink` (page blobs) and
`tests/corpus/ink-ops` (blobs the web's ink code wrote while adding, erasing, moving and
lassoing). `crates/nv-ink/tests/corpus.rs` checks that every web-written blob decodes and
re-encodes byte for byte, and replays every step with `InkSet` to the same blobs;
`crates/nv-core/tests/ink_ops.rs` replays them through a live yrs document.

## 3. The Rust core (`crates/nv-ink`)

| Module | What |
|---|---|
| `blob` | encode / decode / header, quantising |
| `smooth` | `StrokeBuilder`: one-euro filter on x and y, points closer than 0.5 px dropped; `preview` with predicted points; `Smoothing` levels Off/Light (the web's)/Medium/Strong with a raw live tip and a final fit (`fit`) for Medium and Strong |
| `shape` | draw and hold: recognising a held stroke as a line, arrow, rectangle/square, ellipse/circle, triangle or polygon, and turning/scaling it while held (`StrokeBuilder::snap_shape`) |
| `clip` | the ink clipboard bytes (copy on one page, paste on any page) |
| `geom` | curve fit, pressure radius, outline pieces → path ops (Canvas, CGPath, Skia, Win2D), SVG `d`, triangles (Metal, GPU meshes) |
| `hit` | point, path (stroke eraser) and lasso (fraction of points inside) |
| `erase` | partial eraser split |
| `zkey` | `z_after` / `top_z` (the web's), `z_before` / `bottom_z` (send to back) |
| `transform` | `Affine` (a b c d e f), transform / translate / restyle a stroke; widths scale with area, azimuth turns with rotation |
| `select` | selection frame handles (8 resize, rotate, body), handle hit test, drag → matrix (aspect kept by default, flips allowed, ≥2 px side) |
| `set` | `InkSet`: the `ink` map in memory, draw order, culling, hit tests; edits return an `InkChange` (removed with old blobs, added) that is its own undo record; `InkHistory`; `display_color` (dark mode); page SVG (the web's `inkSvg`) |
| `api` | `InkPageModel` and free functions using only uniffi-carriable types; nv-core wraps them one to one |
| `wasm` | the web's wasm-bindgen API (unchanged) |

### Edit flow

```
app gesture ──► InkPageModel.erase(...) ──► InkEdit {removed, added}
                                              │
                    LivePage.commitInkEdit(edit)  (one yrs transaction, origin nv-core:ink:
                                              │    sync, offline queue, yrs undo step)
                    InkPageModel.commit(edit) ◄┘  (model and outline cache up to date)
remote / undo ──► LivePage change ──► InkPageModel.applyRemote(edit) or reset(blobs)
```

On a live page undo stays nv-core's (`LivePage::undo`, one stack for text, boxes and ink; own
changes only). `InkPageModel.undo/redo` (`InkHistory`) is for surfaces with no live page
(previews, an offline page model, tests) and is never mixed with the yrs stack.

## 4. Input (all platforms)

- **Pen draws, finger scrolls**, unless "draw with finger" is on (default off, PLAN_INK
  decision). A mouse draws on desktop. The stylus eraser end (or eraser button) erases whole
  strokes while held.
- Feed **every** sample: coalesced/historical samples, with pressure (0..1, 0.5 without),
  altitude and azimuth (radians; π/2 and 0 without tilt), and a monotonic ms clock, into
  `InkStrokeBuilder.push`. Draw `preview(predicted)` each frame; commit **once**, on lift.
- Cancelled touches (palm rejection, a system gesture) drop the builder: nothing is written.
- Eraser: collect the track for the gesture; show `hit_path` ids dimmed while dragging; write
  one `erase` on lift (or per move for live feedback; each is then its own undo step).
- Lasso (Select tool): a freehand polygon → `hit_lasso(polygon, 0.5)` → selection frame from
  `selection_bounds`; drags use `ink_handle_at` + `ink_drag_matrix`, previewed as a view
  transform of the selected layers, committed once with `transform(ids, matrix, true)`
  (`translate` for a plain move). Tap with Select: `hit_point`, topmost first.

## 5. Rendering plan per platform

All platforms: finished strokes are filled outlines (`draw_list(layer, view, dark)` gives ops
and colours, cached per stroke in the model); the **under** layer sits below the text boxes and
the **over** layer above them; both move with the page's zoom/scroll transform; culling by the
visible rect. The live stroke is drawn by the app above everything from `preview`.

### Apple (iPad, iPhone read-only, Mac)

- Today (1.99.116+): one filled `CAShapeLayer` per stroke from `inkOutlineOps`, coalesced and
  predicted `UITouch`es from the Pencil into `InkStrokeBuilder`. Keep that path; it gives the
  shared look.
- **PencilKit is not used for stored strokes**: its stroke shape, smoothing and storage
  (`PKDrawing`) differ from nv-ink's, so pages would look different on other platforms and a
  round trip would lose data. It stays an option only for the **live** stroke (a transparent
  `PKCanvasView` drawing just the current stroke for Apple's latency, then replaced by the
  nv-ink outline on lift), decided on Devon's 2020 iPad Pro (the I2 gate in PLAN_INK).
- When pages carry thousands of strokes: move the finished layers to **Metal** (`MTKView`, one
  vertex buffer per tile from `triangles(id)`, redrawn only when a tile's strokes change);
  `CAShapeLayer` remains the fallback. `UIPencilInteraction` double-tap switches pen/eraser;
  hover (`UIHoverGestureRecognizer`) is an extra where the hardware has it.
- Mac: mouse/trackpad draws with pressure 0.5; same layers.

### Android (Compose)

- Finished strokes: a Compose `Canvas` per layer (`drawPath` of an `android.graphics.Path`
  built from the ops, nonzero fill), cached `Path` per id, drawn under/over the boxes in the
  page's `graphicsLayer` transform.
- Input: `pointerInteropFilter` / `MotionEvent` with **historical samples**
  (`getHistoricalX/Y/Pressure/AxisValue(AXIS_TILT, AXIS_ORIENTATION)`), `TOOL_TYPE_STYLUS` and
  `TOOL_TYPE_ERASER`; the live stroke through `androidx.ink`'s low-latency front buffer
  (`CanvasFrontBufferedRenderer` / `GLFrontBufferedRenderer`) where available, plain Compose
  otherwise; `MotionEventPredictor` (androidx.input) for `preview(predicted)`.
- Today Android writes with `addInkStrokeFromSamples` per gesture and re-reads the page; switch
  to `InkPageModel` so a write doesn't re-read every stroke.

### Windows (WinUI 3)

- Finished strokes: **Win2D** `CanvasControl` (or `CanvasVirtualControl` for large pages) per
  layer; `CanvasGeometry` built from the ops (`CanvasPathBuilder`, circles via
  `CanvasGeometry.CreateCircle` combined), cached per id, filled under/over the box layer.
- Input: `PointerPoint` with `GetIntermediatePoints` (coalesced), `Properties.Pressure`,
  `XTilt/YTilt` (converted to altitude/azimuth), `IsEraser`; the live stroke drawn in a Win2D
  `CanvasAnimatedControl` or a Composition `SpriteVisual`. `InkPresenter` is **not** used for
  stored strokes (its own format and shape), as with PencilKit.
- No Windows pen device is available (PLAN_INK decision): mouse, touch and automated tests
  only; pen feel is marked unverified.

## 6. Performance budgets (PLAN_INK quality bar)

- Commit cost per stroke is one blob encode plus one transaction; no per-point FFI work beyond
  `push` (a few floats).
- `draw_list` returns cached outlines; only strokes changed by an edit are recomputed.
- Hit tests skip strokes whose box can't be reached before fitting any curve.

## 7. Not in this core (later phases)

Handwriting recognition and `inkText` (I7), PDF markup (I6), audio
sync (I8), paper/page breaks (I4).
