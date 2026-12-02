# android-b3-editor (editor and page)

Branch `rewrite/android-b3-editor`, cut from `origin/rewrite/native` 0473a4a (2026-12-02). Not merged. Worker scope: `app/src/main/kotlin/com/notivelo/app/edit`, `.../ui/page`, this file; shared files touched additively (listed below). Nothing was run on a device or an emulator; no local JDK / built core on this PC, so every check is CI.

## Built (one commit each, by user value)

1. **Link editor** (`edit/LinkEditor.kt`; f2cf01ca). The floating bar's Link button (was a no-op), Ctrl+K and the ribbon's Link open a Text + Address card (LinkEditor.tsx / Apple `LinkEditorView` / Windows `BoxTextView.Links`) in a focusable popup under the selection (above when there is no room). A caret in or next to a link takes the whole link (selected first); Enter applies `editLink {text, href}` (the engine normalises the address, empty unlinks); with a link: Open link (http/https/mailto only) and Remove link (`unsetLink`); Escape / outside tap closes; the box gets the keyboard back. Tests: `LinkEditTest` (prefill from runs, widening, apply JSON, openable). Shots: `EditorShots.link_editor_*`.
2. **Tablet ribbon formatting** (`edit/RibbonEdit.kt`, `edit/EditorFocus.kt`; f6846d5a). `EditorFocus` is Apple's `EditorFocus.shared`: the edited `BoxTextView` registers while attached and publishes active marks/block, table state and code language after each change; ribbon buttons run engine commands through it. Text: block type menu (Normal / H1-3 / Quote / Code with shortcut hints, styled rows, current one tinted), Bold, Italic, Underline, Strikethrough (pressed from the marks), Text colour and Highlight (colour bar under the icon, the web's 3x3 menus), Clear formatting. Lists: Bulleted, Numbered (pressed by the list), Decrease / Increase indent, Task split button (Task = `convertToTask`; menu: Task, Plain checkbox). Insert: Table (3x3 with header), Image, File, Link, Link to page (types `[[`), Divider (slash Divider, as Apple). Idle (no box edited): all dimmed. Tests: `RibbonEditTest`. Shots: `EditorRibbonShots` (idle, active, dark, wide).
3. **Table tools and code block language** (`edit/TableTools.kt`; ea316c9c). Contextual Table group while the caret is in a table (accent-soft tint, accent top line, "Table" on wide windows): small windows Row below + Column right, wide ones the four inserts, Header row (pressed), Merge, Split (enabled from `tableState`), then the Table menu with every command incl. Delete row / column / table (danger). Code language: ribbon button (CodeXml + language name on wide windows) with the language menu (`codeLanguages`, Auto-detect first, an unlisted one first); on any width (phones too) a tap on a code block's header moves the caret in and opens the same menu; the edited block's header shows its language from the engine. `TextEngine` gained `tableState` / `codeLanguage` / `codeLanguages` (defaults null/empty). Icons added: between-*, panel-top, table-cells-merge/split, columns-3. Tests: `TableToolsTest`. Shots: table group (wide/small), code language button, table and code menus.
4. **Box selection and clipboard** (`ui/page/BoxSelection.kt`, `edit/BoxClipboard.kt`; 2a72388c). Long press a box: selected (2 dp accent outline) + menu Cut / Copy / Duplicate | Delete (phones also Paste); while selected a tap adds/removes boxes, a tap on empty canvas clears; long press on empty tablet canvas: Paste (dimmed with nothing copied) / New text box here. Calls: `LivePage.boxesJson`, `pasteBoxes` (at the pressed point or nudged), `duplicateBoxes`, `deleteBoxWithContent`. The clip is kept in the app (`BoxClipboard`), not on the system clipboard. Pasted/duplicated boxes keep the same tasks (as Apple; the web copies them). The page's synthetic "default" box can't be selected. Tests: `BoxSelectionTest`, 4 `AppViewModelTest` cases. Shots: box menu, canvas menu.
5. **Page title and icon** (`ui/page/PageTitle.kt`; f6113133). On a live page the title is a field (Enter / leaving writes `Core.renamePage`; shown at once in the tree, put back with "Could not rename the page." when refused). The icon (or "Add icon": always on phones; on tablets while the title is focused, as there is no hover) opens the web's icon picker (search, Random, Remove, the curated grid; Return takes the first match or any typed emoji) and writes `Core.setPageIcon`. Tests: `PageTitleRulesTest`, 2 `AppViewModelTest` cases. Shots: icon picker (light, dark).
6. **Templates on an empty page** (`ui/page/Templates.kt`; 4a605850). "Start with a template, or just type" under a new, empty live page (phone and tablet): built-ins Meeting notes / Project / Daily journal (the web's `TEMPLATES` canvas versions, as Apple writes them) and the workspace's saved templates (`Core.templates`, offered by the web's section-scope rules: "Templates for this section" / "Other templates" / "Your templates"). A pick: saved ones `Core.useTemplate` first; then `LivePage.insertTemplateContent` (one undo step, `{date}`/`{time}` filled), title and icon from the template only when the page has none, toast "Started from …". Tests: `TemplatesTest`, 3 `AppViewModelTest` cases. Shots: picker (light, dark).
7. **Page colour and rule lines** (`ui/page/PageSettingsMenus.kt`; 56cc1daa). Ribbon › Page on a live page: Page colour (PaintBucket with a bar in the tint; 4-column swatch grid, No colour struck, accent ring on the current) and Rule lines (None / Lines / Grid) write `LivePage.setPageSettings` (not undoable, as the web). Look scenes (no live page) keep the old buttons. Tests: `PageSettingsRulesTest`, an `AppViewModelTest` case. Shots: both menus.
8. **Linked from N pages** (`ui/page/Backlinks.kt`; 831b5372). Apple's `BacklinksBar`: a bar at the bottom of a live page when other pages link here (`Core.backlinks`), opening into the list (icon or FileText, title, Notebook › Section); a row opens the page; looked up again when the tree changes. Tests: `BacklinksTest`, an `AppViewModelTest` case.
9. **Image resize by corner** (`edit/ImageResize.kt`; cea9ee3a). A tapped (node-selected) picture in the edited box gets the accent outline and a corner handle; dragging resizes live (48 dp to the room, aspect kept), release writes `setImageWidth {pos, width, height}`. Tests: `ImageResizeTest`.
10. **Keyboard on selected boxes** (`ui/page/BoxSelection.kt` `boxSelectionKeys`). When boxes are selected the canvas takes focus: Ctrl/Cmd+X, C (keeps the selection), V (nudged paste), D (duplicate), Delete/Backspace, Escape (clear) run the box menu's calls. Only the canvas itself answers (a box being edited keeps its own Ctrl+V). Tests: `BoxKeysTest`.

Image and file attachments (`Core.uploadFile`) were already wired before this branch (slash menu, b2); the ribbon's Image / File buttons use the same picker.

## Not done

- Phones: no table tools (phones have no ribbon; Apple has a phone Table button) and no block-type / list controls beyond the floating bar.
- Ribbon: no tooltips ("Click in a page to format"); hardware shortcuts for block types (Ctrl+Alt+0..3) are shown in the menu but not handled; "Print selection" not added.
- Link editor: no look state inside a page (card shot only); Ctrl+K on a phone soft keyboard n/a.
- Code block headers: only the block with the caret shows its language; others still say "Plain text" (see Requests).
- Box clipboard: not on the system clipboard (other apps can't paste the boxes' text); copies keep the same tasks; Delete of several boxes is one undo step per box.
- Templates: no "Start blank" undo action on the toast (Android toasts have no actions yet), no Save as template / rename / delete / section default, no claim of a pending template for pages made from a template elsewhere.
- Page title / icon: no emoji keyboard search beyond the curated list; title edits on read-only or locked pages are not offered.
- Image: no full-size viewer.
- No emulator test for any of the above (`BoxEditingTest` untouched).

## Risks

- All new UI is written without a local build or a device; CI compiles it and the JVM tests run, but popups (link editor focusable popup over the IME, non-focusable ribbon dropdowns, context menus) have not been seen on screen. Positions of ribbon popups and the code-language menu are untested on real windows.
- The link editor's focusable popup takes focus from the box: the box view's focus-loss path (ends composition, hides the bar) runs; refocus is posted after Apply/Remove/Cancel.
- `EditorFocus` is a process-wide holder; with two editors briefly attached (box switch), the later attach wins.
- Long press on a box now selects it (before, long press fell through to tap-to-edit); a box being edited is ended first.
- `BoxView` now wraps its column in a `Box` (for the context popup); the box's test tag stays on the column.

## Pulled

Nothing. (Second worker, 2026-12-01: rescued the first worker's uncommitted `TemplatesTest` fix (backslash char literal) to `rescue/android-b3-editor-wip`, which fixed run 46783703738; fixed `ImageResizeTest` (fallback height now whole dp).)

## Shared files touched (additive only)

- `data/Backend.kt`: `PageHandle.boxesJson / pasteBoxes / duplicateBoxes / deleteBoxWithContent / setPageSettings / insertTemplateContent`; `Backend.renamePage / setPageIcon / backlinks / templates / useTemplate` (+ `CorePageHandle` / `CoreBackend` overrides).
- `data/AppState.kt` (`ShellActions`): `copyBoxes, pasteBoxes, duplicateBoxes, deleteBoxes, renamePage, setPageIcon, loadBacklinks, setPageSettings, loadTemplates, useBuiltinTemplate, useTemplate` (all with empty defaults). No `AppState` fields added (state lives in `edit/BoxClipboard`, `ui/page/SavedTemplates`, `ui/page/PageBacklinks`).
- `data/AppViewModel.kt`: one block of overrides above `boxWrite`; imports.
- `ui/tablet/Ribbons.kt`: `NoteRibbon` calls `NoteEditGroups` (replacing the dimmed Text/Lists/Insert controls) and `PageSettingsButtons` on live pages.
- `look/Icons.kt` + `scripts/lucide-to-vector.py` + new drawables: table icons, scissors, copy-plus, clipboard-paste, grid-3x3 (existing drawables not regenerated in the commit).
- Tests: `Fakes.kt` (fake page-handle and backend methods), `AppViewModelTest.kt` (cases appended); new `look/EditorShots.kt` (two Paparazzi classes, not reference states).
- Possible merge overlap: if the settings or calendar worker also adds `renamePage` / `setPageIcon` / templates calls to `Backend` or `ShellActions`, keep one.

## PARITY rows (Android column) to tick

- Links: ⌘K, editor with Text + Address (§4)
- Marks: bold, italic, underline, strikethrough, code, text colour, highlight (§4) — with the floating bar (b2) and the ribbon, every mark can be applied without a keyboard
- Tables: insert/delete rows and columns, header row, merge/split (§4) — tablet ribbon only; phones still can't (◐ if phones count)
- Callout, toggle, quote, code block (highlighting), divider (§4) — code language now settable; callout emoji still not (◐)
- Select boxes; cut/copy/paste/duplicate/delete boxes; context menu (§4) — touch menus and hardware keys
- Page title (§4); Page icon (§3)
- Page colour (§4); Rule lines / grid with snapping (§4) — rule lines settable; snapping already in box create/move
- Start with a template on an empty page (built-in: meeting, project, journal) (§5); `{date}`, `{time}` placeholders (§5) — on insert
- Linked from (backlinks) panel (§4)
- Images (insert, resize by corner) (§4) — resize done; no full-size viewer (◐ if that counts)
- Floating formatting toolbar (phones) (§2) — the Link button now works (was the last gap of b2's bar)

## Requests (core)

- **Code language per block**: `ViewLine.attrsJson` is None on text lines, so a box's view can't label code blocks the caret is not in. A `language` on code lines (or `attrs_json` for the block's first line) would let every header show its language.
- Callout emoji on `ViewLine` (still open from the audit).

## CI

- f2cf01ca (row 1): run 46781512260 green (build + JVM tests).
- ea316c9c (rows 2-3): run 46782622065 green.
- 4a605850 (rows 4-6): run 46783703738 red (TemplatesTest char literal); fixed by the rescue commit.
- e95963c5 (rows 7-9 + rescue): run 46784631735 red (ImageResizeTest float equality); fixed next.
- ImageResize fix: run 46785338516 green. Box keys: run 46786676754 green.
- `[checks]` head: run 46787633649 green (build, JVM tests, Paparazzi shots, emulator UI tests).
