# Linux Uno spike: Win2D -> SkiaSharp drawing

Branch `rewrite/linux-uno-spike-draw`. Code: `apps/linux/spikes/draw` (own solution `Spike.sln`, nothing in `apps/windows` touched).
Workflow: `.github/workflows/linux-uno-spike-draw.yml`. Everything here was built and run **in CI only** (ubuntu-latest, Xvfb, software raster).

## Result in one paragraph

Drawing the editor and the canvas on SkiaSharp through Uno's `SKCanvasElement` works. **Topten.RichTextKit 0.7.178** (HarfBuzz shaping + SkiaSharp painting) gives per-range formats, wrapping, hit-testing and caret rects, with two small workarounds (uniform line pitch, selection rects). No blocker found in drawing/layout. Not covered: IME (spike S1), the Skia paragraph API (not evaluated), bidi, colour emoji rendering, SVG cursors.

## Win2D inventory (apps/windows/Notivelo.Windows, 17 files, ~6.7k lines in those files; real Win2D use is a fraction)

| File | Lines | Win2D use |
|---|---|---|
| Controls/BoxTextView.cs | 1228 | Heaviest. ~10 `CanvasTextLayout`/`CanvasTextFormat`, `DrawTextLayout`, rect/rounded-rect fill+stroke, `SetCharacterSpacing` x6 (atoms reserve width), `GetCharacterRegions` x3, `GetCaretPosition` x2, `CanvasGeometry`/`CanvasPathBuilder`, `CreateLayer` clip + `DrawImage`, `CanvasStrokeStyle`, colour-font emoji, 2 `CanvasControl`, `LineSpacingMode.Uniform` + baseline |
| BoxTextView.Input.cs | 1290 | `HitTest`, `GetCaretPosition`, `GetCharacterRegions`, `LayoutBounds` (TSF/CoreTextEditContext is non-Win2D) |
| BoxTextView.Carets.cs / .Find.cs / .Picks.cs | 79 / 36 / 217 | caret + find-highlight + picker rects from layout regions |
| BoxTextView.Spell.cs | 134 | squiggle geometry from `GetCharacterRegions` |
| BoxTextView.TitleEdit.cs | 176 | `HitTest`, `CanvasTextLayoutRegion` |
| BoxTextView.Media.cs | 458 | import only |
| Controls/GrabCursors.cs | 133 | `CanvasSvgDocument`, `CanvasRenderTarget` (cursor images) |
| Controls/MediaCache.cs | 79 | `CanvasBitmap` |
| Controls/PrintRender.cs | 682 | `DrawTextLayout` x12, line metrics, `CanvasRenderTarget`, bitmap encode, transforms, layers |
| Views/InkGeometry.cs / InkLayer.cs / InkOverlay.cs | 55 / 71 / 423 | `CanvasPathBuilder`, arcs, `FillGeometry`, dashed strokes, `DrawLine/Rectangle` |
| Views/PagePrint.cs, PrintoutLayer.cs | 213 / 163 | `CanvasDevice`, `CanvasRenderTarget`, `DrawText`, `DrawImage` |
| Views/PageView.cs | 1220 | mentions only (`CanvasBox` is a Notivelo type) |

Feature classes used: rich text layout (per-range weight/style/colour/underline/strike/family/spacing, uniform line spacing), hit-test/caret/region queries, 2D primitives (rect, rounded rect, line, dash, path, arc, bezier), clip layers, bitmaps with cubic sampling, offscreen render targets (print/PNG), SVG documents (cursors), colour fonts.

## Verdicts

| Area | Verdict | Detail |
|---|---|---|
| Rich text layout (mixed format, wrapping) | **WORKS** | Bold/italic/underline/strike/colour/size/mono family/background/letter-spacing per range, wraps at width. Layout 0.02-0.5 ms per small paragraph, 3-8 ms for first (JIT/cold) |
| Uniform line pitch + baseline | **WORKAROUND** | RichTextKit has only a line-height multiplier; a 22px run makes line heights 19.2/26.4/19.2. Fix: paint each line separately, translated onto `i*pitch + baseline` and clipped to its natural line rect (`RtkLayout.Draw`). Costs one `Paint` per line; faint descender fragments of a neighbour line may still show if runs overflow the natural rect |
| Hit-testing (point -> index) | **WORKS** | `TextBlock.HitTest`; we pick the line by pitch then hit at that line's mid-y. Caret->hit round trip 195/195 exact. 2 us per hit |
| Caret rect | **WORKS** | `GetCaretInfo` (x, line index); we supply the y span from the pitch |
| Selection rects | **WORKAROUND** | No selection-rect API (only painting through `TextPaintOptions.Selection`). `SelectionRects` builds per-line rects from caret x coordinates: correct for LTR, bidi would need per-run splitting |
| Index units | **WORKAROUND** | RichTextKit indexes by Unicode code point; the editor model is UTF-16. Convert at the boundary (O(n) helpers, add an offset table if hot) |
| Atoms (reserved width) | not exercised | Windows uses `SetCharacterSpacing(at,1,0,0,cw)`; RichTextKit has `LetterSpacing` per style, should map but untested. An inline-object style would be cleaner |
| Lists / bullets / task checkboxes | **WORKS** | Plain Skia shapes (disc, ring, rounded box + check path) around layouts; strike-through on checked item |
| Images | **WORKS** | Generated bitmap, rounded `ClipPath`, `DrawImage` with `SKSamplingOptions(cubic)`; equivalent of `CreateLayer`+`DrawImage` |
| Ink paths | **WORKS** | Variable-width outline fill, cubic/quad pen strokes, dashed marquee, selection handles. `SKPath`/`SKPathEffect.CreateDash` replace `CanvasPathBuilder`/`CanvasStrokeStyle` one to one |
| Offscreen render (print/PNG) | **WORKS** | Same `Scene` drawn into `SKSurface` -> PNG (`offscreen-scene.png`); this replaces `CanvasRenderTarget` |
| Live Uno window, input | **WORKS** | `SKCanvasElement.RenderOverride` draws the scene under Xvfb/X11. Pointer events arrive only when the element sits in a hit-testable host (transparent `Grid`, handlers on the grid); a real xdotool click moved the caret to the hit-tested index (`uno-window-2-after-click.png`). Keyboard events were sent by xdotool but are **not confirmed** in the log |
| Fonts | **WORKAROUND** | Segoe UI is not redistributable. Selawik (MIT, metric-compatible) installed with a fontconfig alias (Segoe UI -> Selawik, Segoe UI Emoji -> Noto Color Emoji) gave a Segoe-like result; without it fallback is Noto Sans. Ship Selawik (and an emoji font) with the app and register it in `CachingFontMapper` via `SKTypeface.FromStream` instead of relying on fontconfig |
| Typeface lookup cost | **WORKAROUND** | Uncached `SKTypeface.FromFamilyName`: ~2 ms per miss (100x = 190 ms). Use `CachingFontMapper` (scene build 106 ms -> 12 ms) |
| Performance impression | **WORKS** | Software raster on CI: Uno draw callback avg 2.0 ms/frame (first 9 ms, max 9 ms, 77 frames); painting 200 paragraphs 6.2 ms per pass (0.03 ms each); typical page is well inside a 16 ms frame. GPU backends will be faster; cache `TextBlock`s per box as Windows caches layouts |

## Text layout library choice

**Topten.RichTextKit** (+ SkiaSharp + HarfBuzzSharp, already transitive). Builds next to Uno 7 without version conflicts (SkiaSharp 4.153.1).
- Raw SkiaSharp + HarfBuzzSharp: gives everything but means writing line breaking, run splitting, bidi, fallback and hit-testing ourselves; that is what RichTextKit already is. Rejected as more work for no gain.
- Skia paragraph API (SkParagraph): not evaluated here (binding availability in SkiaSharp not checked). Would be the other candidate if RichTextKit shows a bidi/complex-script gap; worth a half-day check before the port.
- RichTextKit gaps to carry: no uniform line spacing, no selection rects, code-point indices, `FontMapper.Default` is a static, maintenance is light (single maintainer). Vendoring it (MIT-style, small) is a reasonable fallback.

## Proposed shared drawing abstraction

Keep the existing plan: an `ILineLayout` (spike's `IRichLayout`: Text, Width, Height, Lines, Draw, HitTest, CaretRect, SelectionRects, all UTF-16) in front of the ~12 `CanvasTextLayout`/`CanvasTextFormat` call sites, plus a thin `IDrawSurface` for the primitives the editor/canvas use (FillRect, FillRoundRect, StrokeRoundRect, DrawLine, FillPath, StrokePath with dash, PushClipPath, DrawImage, Translate/Scale).

- **Shared (netstandard/net10 library):** run/format model, line table, caret/selection/find/spell/pick geometry built from `ILineLayout` answers, ink geometry (arcs, outline), box chrome (handles, marquee), checkbox/bullet drawing, hit-test dispatch. Today much of this is interleaved with Win2D calls in `BoxTextView*`, `Ink*`, `PrintRender` (roughly 60% of those lines is geometry and logic that could move).
- **Per-platform:** `ILineLayout` implementation (Win2D `CanvasTextLayout` on Windows, RichTextKit on Linux), `IDrawSurface` backend, bitmap decode/cache, cursors, IME/input.
- **Windows backend:** recommend **keep Win2D behind the abstraction** (matches the estimate). Pro: zero risk to the shipping look/IME alignment, DirectWrite shaping is the reference; cost: two backends to keep pixel-compatible, any layout difference (line breaking, kerning) shows between platforms. Moving Windows to SkiaSharp would give one code path and identical layouts but risks regressions (DirectWrite hinting, colour emoji, TSF caret alignment) and adds a Skia dependency to WinUI; revisit only after Linux is stable. The spike's `RtkLayout` is the Skia-side reference implementation.

## CI evidence

Workflow `linux-uno-spike-draw` on push to `rewrite/linux-uno-spike-draw`.
- Final run **49802257622** (success): offscreen render + Uno app under Xvfb, click via xdotool.
- Earlier runs: 49797914844 (compile error), 49798339815 (Uno namespace), 49799080696 (broken string), 49799402616 (App.xaml), 49799847338 (first full success), 49800309906 (no pointer events yet).
- Artifacts: `draw-spike-screenshots` (`offscreen-scene.png`, `offscreen-scene-click.png`, `uno-window-*.png`, `uno-app-offscreen.png`) and `draw-spike-logs` (`offscreen-metrics.txt`, `uno-metrics.txt`, `fonts-and-env.txt`, logs).
- Not run locally by design.

## Estimate of the real port (drawing/layout only; IME separate)

Matches the earlier 12-20 day figure for editor drawing/layout on Skia; the spike lowers the risk on it.
- `ILineLayout` + `IDrawSurface` extraction on Windows, behind-the-scenes refactor of BoxTextView/Ink/Print: 6-9 days
- RichTextKit backend hardened (uniform pitch, selection rects incl. bidi, atoms, UTF-16 map, font bundling, per-box caching): 5-8 days
- Canvas/ink/image/print/offscreen on Skia: 4-6 days
- Pixel-parity passes against reference screenshots (Windows vs Linux): 3-5 days
- Total **18-28 days**, expected ~22, of which ~8 are the Windows-side refactor that benefits both platforms. Biggest residual risks: bidi/complex scripts, colour emoji, input/IME alignment, keyboard events in the Uno host (unconfirmed).
