# Core note: Markdown import, one-step cross-box moves (branch `rewrite/core-engine`)

For the Apple, Windows and Android sessions. All additive: new calls and two new records
(`MarkdownParts`, `MarkdownImported`); no existing record or signature changed. Engine:
`crates/nv-editor/src/markdown.rs`; uniffi: `crates/nv-core/src/markdown_import.rs`,
`box_clipboard.rs` (`importMarkdownFile`), `editor_session.rs`, `page_undo.rs`. Tests: unit tests in
`markdown.rs`; `crates/nv-core/tests/box_clipboard.rs`, `editor_session.rs`, `page_undo.rs`.
Free functions live on the generated static class in C# (`N.NvCore.SplitMarkdownTitle`, `N.NvCore.MarkdownToContentJson`, `N.NvCore.MergeBlockSlices`; the Windows app already calls `N.NvCore.NewBoxId`).

## 1. Import Markdown

What the web does (`exportPage.ts` `importMarkdownFiles`): for each picked file, split a leading
`# Title`; the first file's title names the page when the page has no title (and is left out of the
text); otherwise it stays as a `## Title` heading. The text becomes **one new box** under the others
(the page's wide first box when the page has none). From the Notes ribbon the app first creates the
page, then imports into it. The core does the same per file:

```
LivePage.importMarkdownFile(markdown: String, namePage: Bool, y: Double?) throws -> MarkdownImported
MarkdownImported { title: String?, boxId: String? }
```

- `namePage`: true for the first file when the page is untitled. Then, if the file has a `# Title`,
  `title` comes back (app: `Core.renamePage`) and the title is not in the box.
- `y`: top of the new box in page px; pass the bottom of the lowest box plus 24 (the core cannot
  measure heights). Absent: lowest box top + 72. With no boxes yet the box is the page's first wide
  box (0, 0, 686 wide) and `y` is ignored; otherwise 360 wide at x 0 (the web's `boxBelow`).
- No text, no box (`boxId` nil). One undo step (`LivePage.undo()` removes the box). `BoxError.Closed`
  once the page is closed.

Smaller pieces:

```
EditorSession.insertMarkdown(markdown: String) -> Bool   // at the caret / over the selection, one undo step
splitMarkdownTitle(markdown: String) -> MarkdownParts     // { title: String?, body: String }
markdownToContentJson(markdown: String) -> String         // JSON array of blocks, for paste_boxes / insertTemplateContent
```

`insertMarkdown` pastes like Paste does: the first block joins the line at the caret, the rest are
new blocks; in a code block the text goes in as it is. To import into an empty first box of a new
page open a session on it and call this; to add a box use `importMarkdownFile`.

What is read (matches the web's reader): `#`..`######` and setext headings (levels above 3 become 3,
the editor has three), paragraphs (a line break inside is a hard break, as the web shows it),
bullet, ordered (`1.`, `1)`, any start number) and task lists (`- [ ]`, `- [x]`) with nesting,
block quotes, fenced and indented code (first word of the info string is the language), tables
(header row, `:--` alignment), `---`/`***`, images, links (`[x](url "title")`, `<url>`, bare
http(s)), `**bold**`, `*italic*`, `***both***`, `~~strike~~`, `` `code` ``, backslash escapes. As the web:
unsafe links keep their text and lose the link, unsafe images and relative image paths vanish, an
image inside a line splits the line (image is a block). Round trip: `pageMarkdown` output imports
back to the same blocks (tested; ordered lists with letter or roman markers, toggles, callouts,
task refs and files have no Markdown form and are not re-read).

Swift:
```swift
let r = try live.importMarkdownFile(markdown: text, namePage: first && page.title.isEmpty, y: bottom + 24)
if let t = r.title { try core.renamePage(/* ... */ title: t) }
let parts = splitMarkdownTitle(markdown: text)      // parts.title, parts.body
_ = session.insertMarkdown(markdown: "- [ ] one\n- [x] two")
```
C#:
```csharp
var r = live.ImportMarkdownFile(text, first && string.IsNullOrEmpty(title), bottom + 24);
if (r.title is { } t) core.RenamePage(/* ... */ t);
var parts = N.NvCore.SplitMarkdownTitle(text);
session.InsertMarkdown("- [ ] one\n- [x] two");
```

Apps next: Apple (iPad, iPhone, Mac) and Windows: file picker for `.md/.markdown/.txt` (multiple), read
as UTF-8, call per file in order; the Notes ribbon Import: create the page, open it, then import;
page menu "Import Markdown...": `namePage` = the page has no title. Toast "Imported <name>".

## 2. Block and line moves across boxes: audit

**Already complete in the core** (`blockmove-core.md`): picks (`pickClick/Add/Line/ToggleLine/Clear`,
`pickRanges`, `pickText/Copy/Cut/Delete/Indent/Outdent/Move/MoveTo`), blocks (`blockExtent`,
`copyBlock`, `takeBlock`, `takePicks`, `insertBlockAt`, `moveBlock`). Apple (`Shared/Picks.swift`,
`PageCanvasView.swift` ~861, `MacCanvas.swift` ~1313) and Windows (`BoxTextView.Picks.cs`,
`PageView.Left10.cs`) already call them; the status docs' "needs engine work" lines for 114/115 are
stale. Core gaps found and filled here:

1. **Cross-box move was two undo steps.** New:
   ```
   LivePage.linkUndoSteps(sessions: [EditorSession]) -> Bool
   ```
   Pass the sessions in the order their edits were made, each session once per edit, straight after
   the last edit: `take_block` in A then `insert_block_at` in B is `[A, B]`; picks from A and C
   dropped into B is `[A, C, B]`; into A is `[A, C, A]`. Then `LivePage.undo()` / `redo()` (the
   page's one undo, which the apps already use) undo and redo the whole move together. False when
   fewer than two edits, a session is not open on this live page, or a session lacks the steps.
   Typing in a box or `EditorSession.undo()` called directly afterwards drops the link (steps then
   undo one by one). Up to 64 links are kept. Tests: `page_undo.rs` (move, redo, typing in
   between, three edits with one box twice).
   Swift: `if opened.insertBlock(slice, at: to, after: after) { _ = page.linkUndoSteps(sessions: [sourceSession, targetSession]) }`. C#: `live.LinkUndoSteps(new[] { from._session, to._session })`.
2. **Picks of several boxes dropped in one go.** Picks are per box session; the app takes from each
   box (`takePicks`, reading order) and now joins them:
   ```
   mergeBlockSlices(slices: [BlockSlice]) throws -> BlockSlice
   ```
   then one `insertBlockAt` in the target, then `linkUndoSteps([A, C, ..., target])`. (Windows
   left10 drags only the handle's box.)

**Not core, app wiring** (per platform):
- Apple iPad/iPhone/Mac: call `linkUndoSteps` after the cross-box drop (the "Block moved" path in
  `PageCanvasView.swift` and `MacCanvas.swift`; the failure path still uses `undoEdit()` on the source
  and must not link); drop picks of all boxes with `mergeBlockSlices` (today only the handle's box).
  iPad without a hardware keyboard has no way to pick lines (a "Select lines" mode could call
  `pickLine`/`pickToggleLine`; no engine work); iPad Cmd-drag and Cmd-triple-tap are UIKit limits;
  iPhone has no pick UI at all.
- Windows: same two calls in `PageView.Left10.cs` (drop) and `BoxTextView.Picks.cs` (the undo on
  failure stays); Ctrl-drag and the handle drag paths are untested (no input in CI).
- Picks only exist for boxes whose session is open (apple.md note); the app opens the target and
  the boxes to pick from before the call. Not a core limit.
- Android: nothing built yet; the same calls apply.

## 3. Other core-only blockers

None found that is both core-only and small. Stale lines in the status docs: "clear formatting
(engine)" (`clearFormatting` exists), "highlight colour menu" (`setHighlight {color}` exists), "page
colour and rule lines write" (`LivePage.setPageSettings` exists), "column width" (`setColumnWidth`
exists, left16), "follow a collaborator" (`remoteCursors()` is enough).
