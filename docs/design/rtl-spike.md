# RTL spike: findings and recommendation

Status: spike done 2026-12-16, a 2-day timebox, as Devon approved in the i18n plan
(`docs/design/i18n.md` on `casa/dc2255c1-internationalisation-aud`, phase P5, estimated there at about 35 wd).
Prototype branch: `casa/ff6065df-rtl-2-day-spike-i18n-p-r`, cut from `main` at 7e665233.
Evidence: screenshots and caret logs are in `.casa-out/rtl-spike/shots/`, and the harness is in `.casa-out/rtl-spike/harness/`.

## TL;DR

1. **Web, RTL text in notes.** About 80 % of this is cheap. Once each paragraph and list item has the right
   direction, the browser does caret movement, selection, line ends and mixed Arabic/English runs correctly
   by itself. The prototype adds one small editor extension (`src/editor/bidiAuto.ts`) and 6 lines of CSS.
   This also fixes a bug that exists today: an Arabic or Hebrew note in today's app is drawn left to right,
   with full stops on the wrong end and broken word order in mixed lines.
2. **Web, RTL interface.** Mostly mechanical. A codemod moved 229 CSS declarations to logical properties,
   and after that the sidebar, rail, ribbon and task list mirror. What is left is a known list of manual
   fixes (below), about 6–8 wd.
3. **Canvas.** **Do not mirror page canvases.** A box keeps its x from the left edge for every reader, the
   way OneNote does it. Only the text inside a box is right to left. This was a one-rule fix in the
   prototype. Mirroring would change every shared page depending on who looks at it.
4. **Native.** The Rust core and `nv-editor` assume nothing about direction: they work in offsets and never
   in x. All of the LTR assumptions sit in the per-platform text views: hand-drawn list markers and
   checkboxes, hit-testing and arrow keys. Android is the cheapest because its platform text is bidi-aware.
   Windows and Linux are the most expensive because Win2D and RichTextKit are used at a low level.
   Total ≈ 40–55 wd plus QA.
5. **Recommendation: GO, but split it.**
   - **P5a "bidi-correct notes" now, about 3 wd web + 1 wd core.** Arabic and Hebrew text is right in
     today's English UI. It ships on its own and helps people who write those languages today.
   - **P5b "RTL interface" after P0–P2**, once there is an Arabic or Hebrew translation to ship it with.
     About 6–8 wd web.
   - **Native: one platform at a time**, with the native rewrite, and not before each platform's editor is
     stable. Android first (cheapest), Apple next, Windows and Linux last.

## How it was tested

`src/lib/direction.ts` adds two URL switches, both remembered in localStorage:
- `?dir=rtl|ltr` sets `<html dir>` and `lang="ar"`.
- `?bidi=0|1` turns per-block direction in the editor on or off. It is on by default under RTL.

The Playwright harness (`.casa-out/rtl-spike/harness/spike.rtl.ts`) does the following:
- signs up a user called «سارة كوهين»;
- creates the notebook «دفتر الاجتماعات», the page «ملاحظات الاجتماع» and 3 tasks (Arabic, Hebrew, English);
- types into the page an Arabic paragraph, a mixed Arabic/English/number paragraph, a Hebrew paragraph, an
  English paragraph containing an Arabic word, a bullet list (Arabic, English, Arabic with numbers), a
  numbered list, a checklist (Arabic, English), an inline task and a second box;
- takes screenshots of the page, the box, a selection and the task list, and records the caret
  (offset, x, computed direction) after Home, End and arrow keys.

It runs 4 variants, in Chromium and WebKit, 1440×900:

| variant | meaning |
|---|---|
| `ltr-today` | the app as shipped |
| `ltr-bidi` | English UI, per-block direction on (P5a) |
| `rtl-raw` | `<html dir=rtl>` and nothing else |
| `rtl-bidi` | RTL UI and per-block direction (P5a+P5b) |

Stages:
- **a**: the CSS as it is on main;
- **b**: after the logical-property codemod, the canvas rule and `bidiAuto`;
- **c**: WebKit only, after the text-align fix.

Shots are named `{stage}-{browser}-{variant}-{page|box|selection|tasks}.png`, with `-caret.json` next to them.

To run it, build first, serve `dist` with the server on port 4637, then:

    E2E_BASE_URL=http://127.0.0.1:4637 RTL_STAGE=b npx playwright test --config .casa-out/rtl-spike/harness/rtl.config.ts

## 1. Web findings

### 1a. Text in boxes, today (`a-chromium-ltr-today-*`)

Today every block is left to right, whatever its script:
- An Arabic paragraph is left-aligned, and its full stop is drawn at the left end, which is the start of the
  sentence for a reader.
- The mixed line `اجتماع مع Devon الساعة 10:30 حول Notivelo v2.1 غدا.` shows its runs in the wrong visual
  order.
- Bullets, numbers and checkboxes sit on the left of Arabic items.
- Caret (`a-chromium-ltr-today-caret.json`): with the caret at Home in an Arabic paragraph, ArrowLeft leaves
  the paragraph, because Home is at the left, which is the logical start.

This is a real bug for any Arabic, Hebrew, Persian or Urdu writer in the app today, whatever the UI language.

### 1b. Per-block direction (`bidiAuto`)

**What it does.** Each text block and each container (list item, checklist item, quote, callout, table
cell, details) gets `dir="rtl"` or `dir="ltr"` from its **first strong character**. This is the rule
OneNote, Word, Google Docs and Unicode's P2/P3 use. Blocks with no strong character (empty, or digits only)
get no `dir` and follow their container.

**How it is done.** It is a ProseMirror *decoration*, not a schema attribute. Nothing is written to the
Y.Doc, so older clients and the native apps see no change.

**Two traps, found and fixed during the spike:**
- **Plain `dir="auto"` doesn't work here.**
  - It skips descendants that have their own `dir`, so a list item whose paragraph carried `dir=auto`
    resolved to LTR.
  - TipTap's checklist item holds a visually hidden English label ("Task item checkbox for …") before the
    text, so the item always resolved to LTR.
  - Hence `bidiAuto` computes the direction in JS.
- **List indent on the item, not on the list.** An Arabic item and an English item can share one list. With
  `padding-inline-start` on the `<ul>`, the indent only follows the list's direction. The prototype moves it
  to each `li` (`margin-inline-start`, styles.css under `.bidi-blocks`).

**Results.**
- `b-chromium-ltr-bidi-box.png` (English UI): Arabic and Hebrew paragraphs are right-aligned with
  punctuation at the right end, the mixed line is in the right visual order, and Arabic bullets, numbers,
  checkboxes and the inline task circle sit on the right. The English items keep theirs on the left.
- `b-chromium-rtl-bidi-page.png`: the same inside the RTL UI.
- WebKit (`b-webkit-rtl-bidi-box.png`): an English item inside an Arabic list kept its marker on the left
  but its text on the right. Fixed by aligning each directed block on its own start side, `[dir=ltr]` left
  and `[dir=rtl]` right. A user's own alignment is an inline style, so it still wins. After the fix,
  `c-webkit-rtl-bidi-box.png` matches Chromium.

**Caret and selection** (`b-*-rtl-bidi-caret.json`, `*-selection.png`):
- Chromium:
  - In an Arabic paragraph, Home puts the caret at the right edge, and ArrowLeft moves *forward* one
    character at a time (offset +1, x decreasing), which is what an Arabic reader expects.
  - In the mixed line, the caret walks through the embedded `Devon` run logically.
- WebKit moves the caret *visually* (offsets 10 → 14, 13, 12, 11 → 15 across `Devon`), which is how Safari
  behaves everywhere on macOS.
  - One WebKit quirk: End reports a caret x of −17, just outside the paragraph box. It is not visible.
- Selection across a direction change is drawn as split highlights, correctly, in both engines.
- English paragraphs are unchanged.
- ProseMirror does not intercept the arrow keys, so nothing in the editor needs to change for this.

**Line ends.** End-of-paragraph punctuation lands on the correct (left) end of RTL lines and the trailing
full stop stays with its word. Long wrapped lines were not tested separately; the browser's line breaking
is direction-aware, so no problem is expected.

**Not covered and still to do for P5a:**
- **The surrounding box UI is still LTR:** the slash menu, the hover handles and the drop-level guides.
  - `lineDrop.ts` reads the list's `padding-left` to work out drop levels (lines 58–88). Under RTL items
    this has to read `margin-inline-start` and mirror the x.
  - `pictureDrag`, `imageBeside` and `handleReach` use physical x.
- **Tab and Shift-Tab indent** were not tested; they change nesting, not x, so they should be unaffected.
- **Performance.** The spike recomputes all decorations on every change, which is fine for box-sized
  documents. A real version maps the decoration set and redoes only the changed blocks.
- **A per-paragraph override** ("force RTL" or "force LTR", like Word's ¶ buttons) needs a real `dir`
  attribute in the schema. That is a cross-platform schema change, so leave it for later and only if
  users ask.
- **Where the box is placed.** A new box starts where you click, so an Arabic box placed near the right
  edge of the page grows to the right and can go off the canvas. The canvas can grow, so this is cosmetic,
  but in an RTL UI a click should place the box's *right* edge at the pointer. That is a small change in
  `CanvasEditor`'s placement.

### 1c. Interface mirroring (`?dir=rtl`)

**`rtl-raw`, with no CSS changes** (`a-chromium-rtl-raw-page.png`). Flexbox already mirrors most of the
shell: rail and sidebar on the right, ribbon groups reversed, breadcrumb reversed. What broke:
- **The canvas.** Boxes are placed at `left: x`, the surface overflowed to the left, and the main box at
  x=0 was scrolled out of view. This is the biggest visible break.
- English strings inside RTL containers get their punctuation flipped: "…Saving", ".What to do now".
  Translated strings fix this by themselves, and `<bdi>` or `dir=auto` belongs around user-supplied names.
- Physical margins, paddings, borders and `left`/`right` positions: list indents, badge counts, the
  sidebar's active bar, popover anchoring and so on.

**Codemod** (`.casa-out/rtl-spike/harness/logical-css.mjs`): rewrites physical properties to logical ones
and leaves alone anything it can't be sure of.

Across the 15 app CSS files it was run on, it converted **229** declarations and left these for a person:
- **8** `left`/`right` positions next to a `transform` (centring with `translateX(-50%)`, slide-ins);
- **42** asymmetric 4-value `margin`/`padding`/`inset` shorthands;
- **2** direction-dependent backgrounds.

Excluded on purpose: `flow`, `print`, `printout` and `ink.css`, which hold page geometry that must not
mirror. LTR rendering is unchanged (`b-chromium-ltr-today-page.png` against `a-chromium-ltr-today-page.png`).

**After the codemod** (`b-chromium-rtl-bidi-page.png`, `b-chromium-rtl-bidi-tasks.png`):
- the shell mirrors cleanly;
- the task list mirrors well: checkboxes and titles on the right, row details towards the left;
- the canvas shows its boxes again (see 1d).

**Still wrong, for the manual list:**
- **Directional icons are not mirrored.** These are lucide's indent/outdent, chevrons, the "collapse
  sidebar" panel icon, and undo/redo (Word mirrors these). This needs one `.icon-dir` class with
  `transform: scaleX(-1)` under `[dir=rtl]`, plus a decision for each icon.
- **Arrow-key handlers that mean "inline direction":**
  - Done in the spike: the sidebar resize handle (`Sidebar.tsx`) and notes-tree expand/collapse
    (`notesRows.tsx`), through `inlineArrow()` and `inlineDx()` in `src/lib/direction.ts`.
  - Still to do: ribbon roving focus (`Toolbar.tsx:144-145, 218`), menus (`ui.tsx:480-481, 741-742`), the
    task title arrows (`TaskRef.tsx:586-590`) and the mini calendar (`MiniCalendar.tsx:76-77`).
- **About 14 inline `style={{ left: … }}` positions in TSX**: popovers, the context menu clamp and drag
  ghosts.
- **Mixed English labels** in an RTL UI read oddly ("left 4 done 0"). Translations fix these.

### 1d. Canvas: mirror or not?

**Recommendation: don't mirror.** Keep `x` measured from the left for every reader, and make the *text*
inside each box right to left.

The prototype does this with two rules (`src/styles/canvas.css`):

    [dir='rtl'] .canvas-viewport { direction: ltr; }       /* coordinates stay left-based */
    [dir='rtl'] .canvas-viewport .canvas-box { direction: rtl; }   /* text inside is RTL */

Why:
- **A page is a shared document, like a sheet of paper.** A Hebrew and an English collaborator must see the
  same layout. If the canvas mirrored, "the box beside the picture" would be on opposite sides for the two
  of them. OneNote doesn't mirror pages in RTL either, and neither do Word or Google Docs for floating
  objects.
- **Ink and pictures.** Mirroring ink strokes or a screenshot would be wrong. Mirroring only their
  positions would break drawings that annotate a picture.
- **Native already agrees.** The Rust model stores x and y from the top-left (`nv-model page.rs:35-44`),
  and reading order is top, then left (`page.rs:141`). The only place that would mirror by accident is
  Android's `placeRelative` (`PageScreen.kt:646`), which must become `place` under RTL.
- **What RTL users do need** is new pages that *start* on the right: the first box placed at the
  top-right. That's a default for where boxes are placed, not a coordinate change. P5b can add it
  (≈0.5 wd).

## 2. Native (rewrite/native) findings

Read-only audit of `origin/rewrite/native`.

### Shared core

**What the core already gets right.**
- `nv-core` and `nv-editor` have **no concept of direction**, and nothing in them is LTR-specific. Text is
  in UTF-16 offsets plus a line table. There are no x coordinates and no "move left" or "move right"
  commands: `input.rs:1-58` and `keymap.rs:40-97` speak in *forward* and *backward*.
- Content lives in the same y-prosemirror XmlFragment as the web (`bind.rs:1-6, 572-581`). Unknown
  attributes round-trip, so a future `dir` attribute added on the web would survive a native edit.

**What it needs.** A `ViewLine.dir` (or `base_dir`), computed with the same first-strong rule as
`bidiAuto` (`unicode-bidi` crate, `BidiInfo::new(text, None)`), so every platform draws its markers on the
right side without each one reimplementing the rule. About 1 wd including tests. If a stored override is
ever wanted, it needs `schema.json`, the web schema and `ViewLine.dir` together, with the web going first.

### Per platform

| Platform | Text stack | What assumes LTR (evidence) | Estimate |
|---|---|---|---|
| **Android** | `StaticLayout` (`ALIGN_NORMAL`) | Caret, hit-test and selection are already bidi-aware through `Layout` (`BoxLayout.kt:91,109,128`). Arrows are logical (`BoxTextView.kt:1895-1904`), so they need a visual mapping per paragraph. Markers and checkboxes are drawn at `markerX` (`BoxTextView.kt:562-594`). `supportsRtl` is already true, with 153 start/end uses against 1 left/right. `placeRelative` (`PageScreen.kt:646`) would mirror the canvas. | **7–9 wd** |
| **macOS** | NSTextView / TextKit 2 | Arrows are already visual (AppKit). `LineHit.swift:51,60` treats `p.x >= endX` as end of line. Markers are painted on the left (`BoxPainter.swift:157-180`, `MacBoxView.swift:604`). Indent comes from `headIndent` (`BoxRender.swift:686`), which TextKit mirrors once the paragraph's base writing direction is set. The hand-framed AppKit canvas (`MacCanvas.swift:88`, 64 `minX`/`maxX`) is fine, because the canvas doesn't mirror. | **8–11 wd** |
| **iOS / iPadOS** | Custom `UITextInput` on TextKit 2 | Maps `.left`/`.right` to offset ±1 (`BoxTextView.swift:1504-1505, 1534, 1542`), which is wrong for RTL. Writing direction is `.natural` (`1547-1553`, with a comment at 1552: "schema has no direction"). Markers sit at `inset.left + m.x` (394, 675, 818). SwiftUI chrome mostly uses leading/trailing (398 against 74 `.left`/`.right`), so it mirrors nearly for free. Shares most marker work with macOS. | **8–11 wd** (≈5–7 if done right after macOS) |
| **Windows (Uno / WinUI)** | Win2D `CanvasTextLayout` | `ReadingDirection` is never set (`Win2DGraphics.Windows.cs:53`). Hit-test is hand-rolled (`Input.cs:473-479`), arrows are logical (`Input.cs:805-811`), and Home/End hit-test at ±1e6 (`813-814, 831-839`). Markers are at `x-6` (`BoxTextView.cs:417`). Chrome: `FlowDirection` used 0 times, 104 `HorizontalAlignment` Left/Right, 18 `Canvas.SetLeft`. | **11–17 wd** |
| **Linux (Uno / Skia)** | RichTextKit | On top of the Windows work: RichTextKit builds selection region rects from caret x assuming LTR (`RtkLineLayout.cs:14`). Its bidi support exists but needs checking per glyph run. | **+3–4 wd** over Windows |
| **Core + web schema** | Rust + TipTap | `ViewLine.dir` from first-strong (`unicode-bidi`), parity tests against `bidiAuto.firstStrong`. Optional stored override later. | **1 wd** (P5a) / **3–4 wd** with a stored override |

Native total: **≈ 40–55 wd**, plus about 1 wd of QA per platform with an Arabic and a Hebrew reader if we
can find one. This is in line with the plan's 35 wd for the *native* half, but the plan didn't count the
web.

## 3. Revised effort

| Piece | Estimate | Depends on |
|---|---|---|
| **P5a web: bidi-correct notes** (harden `bidiAuto` incrementally, list CSS, WebKit alignment, `lineDrop`/handles/picture drag on RTL items, Playwright test) | **3 wd** | nothing (ships in today's English UI) |
| P5a core: `ViewLine.dir` + parity tests | 1 wd | nothing |
| **P5b web: RTL interface** (finish codemod leftovers: 42 shorthands, 8 transforms, 2 backgrounds; ≈14 inline TSX positions; arrow-key handlers; mirrored icons; box placement default; RTL screenshot suite) | **6–8 wd** | P0–P2 (an RTL locale to ship) |
| Android | 7–9 wd | native editor stable |
| macOS | 8–11 wd | " |
| iOS (after macOS) | 5–7 wd (8–11 alone) | " |
| Windows | 11–17 wd | " |
| Linux (after Windows) | 3–4 wd | " |
| **Total** | **≈ 44–60 wd** | |

## 4. Risks

- **The web goes first, for anything stored.** If a `dir` attribute is ever added to the schema, a
  web-only change would be stripped or mangled by an older native client, and the other way round.
  Keeping P5a decoration-only avoids this completely.
- **Hand-drawn gutters on every native platform.** Markers, checkboxes, the inline task circle and the drag
  handle are each painted at a left x by each platform. All of them need the line's direction, which is
  why `ViewLine.dir` should come from the core.
- **Logical arrow keys.** Windows, Linux, Android and iOS map arrows to ±1 offset. For RTL lines that is
  backwards, and in mixed lines it differs from the platform's own convention (visual on macOS, logical in
  Chromium on Windows). Decide the convention per platform once (platform default) and test it.
- **Linux text layout.** RichTextKit's bidi is the least proven and may need patching.
- **Accidental canvas mirroring.** Android `placeRelative`, Uno `FlowDirection=RightToLeft` on a parent and
  CSS `direction` on the web all mirror coordinates if applied above the canvas. Each needs a test that a
  box at x=0 stays at the left edge.
- **Objects in mixed lines.** @mentions, inline pictures and task chips are U+FFFC or atom nodes, and they
  are neutral in bidi. In a mixed line they attach to the neighbouring run, which might surprise users.
  Not tested in the spike.
- **No RTL readers on the team.** Typographic details such as Arabic line height, Kashida justification and
  Hebrew niqqud with our fonts need a native reader's QA. Budget a paid review per platform.
- **Fonts.** The web relies on the system's fallback for Arabic and Hebrew. That looked fine in Chromium and
  WebKit on Windows, but the UI font likely has no Arabic glyphs (not checked), so the weights may not match. Check on macOS,
  iOS and Android.

## 5. Prototype changes on the branch

These are spike code and are not meant for main as they are.

| File | What it does |
|---|---|
| `src/lib/direction.ts` | `?dir` / `?bidi` switches, `directionOf(locale)`, `inlineArrow()`, `inlineDx()` |
| `src/main.tsx` | calls `initDirection()` |
| `src/editor/bidiAuto.ts` | per-block direction decoration, with `firstStrong()` |
| `src/editor/NoteEditor.tsx` | adds `BidiAuto` when `bidiBlocks()` |
| `src/styles.css` | codemod; per-item list indent and per-direction alignment under `.bidi-blocks` |
| `src/styles/canvas.css` | codemod; canvas stays LTR, boxes RTL |
| 13 other CSS files | codemod only (logical properties, LTR identical) |
| `src/components/Sidebar.tsx`, `src/components/shell/notesRows.tsx` | arrow keys and drag by reading direction |
| `.casa-out/rtl-spike/harness/` | Playwright harness, config and codemod |
| `.casa-out/rtl-spike/shots/` | stage a, b and c screenshots and caret logs |
