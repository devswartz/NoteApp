# Ink on Windows (branch `rewrite/ink-windows`, 2026-12-05)

Ink was not "not started": the app already drew and edited ink (`Views/InkBar.cs`, `InkOverlay.cs`, `InkLayer.cs`,
`InkGeometry.cs`, `Data/InkTool.cs`, `SampleNotesSource.Ink.cs`; see windows.md 2026-11-24). This round added
selection transforms through the ink model and fixed the UI tests that covered them. Built and tested by CI only
(`windows.yml`); nothing was compiled or run on the development PC.

## What the app does

- **Input**: standard pointer events (`PointerPressed/Moved/Released`) on one overlay, so pen, touch and mouse all work.
  `GetIntermediatePoints` feeds every sample to `InkStrokeBuilder` with pressure (0.5 for mouse/touch), tilt from
  `XTilt/YTilt` (pen only) and the pointer clock. The pen's eraser end erases. No device-specific code.
- **Drawing**: finished strokes are Win2D geometry from the core's outline ops (`InkGeometry`), under/over layers around the
  boxes; the live stroke is the builder's `Preview`.
- **Tools**: pen, highlighter (colours and Fine/Medium/Thick widths, remembered), eraser (whole stroke), partial eraser, lasso
  select (tap picks the top stroke); selection frame with 8 resize handles, rotate handle and body drag, committed once
  (`transform` / `translate`); recolour, duplicate, bring to front, send to back, Delete.
- **Writes**: through the core's ink calls on the open live page (undo is `LivePage.Undo`, one stack with text); the offline
  sample page keeps strokes in memory with snapshot undo.

## CI

- Unit: `InkToolTests`, `InkRulesTests`. FlaUI (`UiTests/InkTests.cs`, offline sample page, status readout on the overlay's
  `ItemStatus`): draw, lasso select + move + delete, eraser, undo/redo, resize handle, rotate handle, recolour / duplicate /
  front / back. The first run of the transform tests failed only because the test turned page px into screen pixels without
  the display scale; the overlay now reports `scale`, `br` and `rot` and the tests use them.

## Device-only checks (not verified by CI)

- A real pen: pressure curve, tilt, eraser end, hover, palm rejection (touch draws only when the pen row is open; "draw with
  finger off, finger scrolls" is not built), latency of the live stroke.
- Touch on a touch screen, and Windows Ink / Sticky-notes-style shortcuts.
- Feel of the handle reach with a finger (reach is 10 px).

## Left out

Eraser dimming of the strokes it would take, finger-draw toggle, Win2D virtual control for very large pages.

## PARITY (not edited here; the file is outside this branch's scope)

Row 132 "Handwriting / ink", Windows column: `◐ ✓` is justified for pen, highlighter, eraser, lasso, move and transform, colour,
width, duplicate, order and undo (all driven by FlaUI with the mouse). Not full `●`: real pen input is unverified.

## Finding from CI (second round)

On the runner the synthetic mouse moves between press and release are mostly coalesced away (the test wave comes out 3 px
tall), so a handle drag saw no usable move and committed the identity. The overlay now computes the drag's matrix again from
the release point (`DragTo`), which also keeps a real pen's last sample from being lost.
