# Ink on Android (rewrite/ink-android, 2026-12-05)

CI (run 47531153955, workflow_dispatch on b7aac66f): build, JVM tests, Paparazzi and emulator UI tests green. The earlier push run
failed on one compile error (a positional `PageView` argument in `look/LookData.kt`), fixed in b7aac66f.

Branch `rewrite/ink-android`, cut from `rewrite/native`. Android only (`apps/android-native`); the core and uniffi calls
are the ones in [ink.md](ink.md) and [ink-uniffi.md](ink-uniffi.md), unchanged.

## What was there

Pen, highlighter, whole and partial eraser, colours, widths, "draw with finger", stylus pressure and historical points
(`ink/InkModel.kt`, `ink/InkUi.kt`), drawn from `LivePage.addInkStrokeFromSamples` / `eraseInk`, undo through the page's one
`LivePage.undo` stack.

## What this branch adds

- **Select tool** (bar button, native only): a lasso (or a tap, topmost stroke) picks strokes with `InkPageModel.hitLasso` /
  `hitPoint`; the frame, 8 resize handles and the rotate handle come from the core (`inkHandleAt`, `inkHandlePosition`,
  `inkDragMatrix`, `inkTransformedFrame`). A drag is previewed as a view transform of the picked strokes and written once on
  lift: `InkPageModel.transform` then `LivePage.commitInkEdit`, one undo step. Body drag moves.
- **Selection bar** (in the pen bar while Select has a pick): colour and width (`restyle`; a highlighter keeps its 0x59 alpha
  and takes the matching highlighter width), duplicate (offset 16 pt), delete, Front, Back (`bringToFront` / `sendToBack`).
  Strokes get new ids on every edit, so each edit hands the new ids back as the selection.
- **Drawing from the model:** the page's strokes now come from `InkPageModel.drawList` (cached outlines, both layers, light and
  dark colours). Dark mode draws the pen's "ink" black light (`display_color`), which the old path did not.
- Undo/redo stay `LivePage.undo` / `redo` (INK.md: `InkHistory` is for pages without a live page; Android always has one).
  A pick that an undo or a remote edit removes is dropped.
- Files: `ink/InkModel.kt` (tools, `InkPick`, gesture logic), `ink/InkSelectUi.kt` (gesture and chrome), `ink/InkUi.kt` (bar),
  `data/Backend.kt`, `AppViewModel`, `PageScreen`.
- Tests (JVM): `InkSelectTest`, `InkSelectGestureTest`, VM test in `AppViewModelTest`; Paparazzi `InkBarShots`.

## Not verified by CI (needs a device)

- Stylus pressure feel, palm rejection, `TOOL_TYPE_ERASER` end, and the Select gestures on a real stylus or finger.
- The emulator tests run on the offline source, whose pages carry no ink (`OfflineBackend.ink()` is empty), so no emulator test
  draws or selects. The drawing and selection path through the real core is compiled in CI, not exercised.
- Low-latency front buffer (`androidx.ink`) and `MotionEventPredictor` from INK.md are not used: the live stroke is a plain
  Compose path of the raw points, as before.
- Zoom: Android pages have no zoom, so handles use zoom 1.
