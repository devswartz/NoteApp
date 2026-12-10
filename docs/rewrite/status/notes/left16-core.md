# Core note: code language, column widths, assignedBy (branch `rewrite/core-windows-left16`)

For Apple (next batch) and Windows (done). All additive. Engine: `crates/nv-editor` (editor.rs, table.rs, clipboard.rs, command.rs); uniffi: `EditorSession` in `crates/nv-core/src/editor_session.rs`; `Task` in `client.rs`. Tests: unit tests in table.rs, `crates/nv-core/tests/editor_session.rs` (`code_language_*`).

## Code block language (web: `CODE_LANGUAGES`, `CodeBlockView` in src/editor/blocks.tsx)
- Attribute `language` on the `codeBlock` node (string, or null for "Auto-detect"). It is in the page doc already, so web and native agree; Markdown export already wrote it (nv-model).
- `session.command("setCodeLanguage", "{\"language\":\"rust\"}")`: sets every code block in the selection; `""` clears to null. False (no undo step) when nothing changes or no code block is selected.
- `session.codeLanguage() -> String?`: language of the code block at the caret, `""` = auto, nil outside code blocks.
- `session.codeLanguages() -> [CodeLanguage {id, label}]`: the web's list and order, first `{"", "Auto-detect"}`. Show a menu from it; add the block's own language when it is not listed (the web does).
- HTML: copy writes `<pre><code class="language-rust">`; paste reads that class.
- Swift: `session.codeLanguages()`, `try session.command(name: "setCodeLanguage", argsJson: "{\"language\":\"\(id)\"}")` after putting the caret in the block (`setViewSelection`). C#: `_session.Command("setCodeLanguage", json)`.

## Table column width (web: TipTap `Table` with `resizable`; cell attr `colwidth`)
- `command("setColumnWidth", {"col": 1, "width": 180})`: grid column of the caret's table, points (min 25, rounded); no width or 0 clears it. Written into every cell covering the column (one entry per spanned column, as prosemirror-tables). Merge and split keep widths (tested).
- `session.columnWidths() -> [Double]?`: one per grid column, 0 = none; nil outside tables.
- Layout is the app's: a column with a stored width keeps it, the others share the rest (Windows: `TableColumnRules.Edges`). Drag = call on release. No header column: the web has none (only Header row).

## Task.assignedBy
- `Task.assignedBy: String?` (user id of who last set the assignee; server sets it). Last field of the record with a default (`#[uniffi(default = None)]`), so Kotlin and Swift code that builds a `Task` by hand compiles unchanged.
- Filter: "me" means the signed-in user; Is not keeps tasks with no assignedBy (web `matches`).

## Not core
- Rule-line grid: there is no engine layout; each app lays out. The web's rule: 28 pt unit, block margins 0, headings take two units (text on the second), tables one unit per cell line, blocks padded up to a whole unit (`ruleGrid.ts` padToUnit), hr 13 above and 14 below, callout and code padding 0. Windows: `BoxTextView.Relayout` with `Ruled`.
- Follow a collaborator needs only `remoteCursors()` (userId, boxId, head) plus the app's own scroll: no core change.
- Windows uses apple-left14's `exportWorkspace`, `importWorkspace`, `reportClientError` (merged from `rewrite/apple-left14`).
