# Suite Sheets: `sheets_import_xlsx` and sparse writes (spec for Suite, 2026-12-17)

Request from Notivelo to the Suite Spreadsheets project. The Notivelo gateway side is in NoteApp PR #411
(docs/design/mcp-gateway.md §File inputs). Nothing here is built in NoteApp.

## Why
On 2026-12-17 ChatGPT read a user's xlsx (1 sheet, 256×20, 951 filled cells) and stopped ("limitation
transferring…") without calling any tool. No Sheets tool takes a file. Moving the data meant typing all 5,120 grid
positions as JSON into `write_range`, against a 2,000-cell cap that counts nulls, over 3 or more calls, each
needing the user's confirmation. Nothing in the descriptions says how to batch.

## Facts in today's code (suite-sheets 102b414)
- **The 2,000 cap counts nulls.** `MAX_WRITE_CELLS = 2000`, and `matrixCells` counts every element of the 2D
  array, nulls included. Rows may be ragged, so trailing nulls can be left off.
- **A null clears a cell.** In `writeValues`, `null` or `""` clears the value and keeps the format (the cell is
  deleted when it has no format).
- `write_range` has `restore: snapshot`, so every call saves an "AI edit" version. The app annotates it
  `destructiveHint:false`; Notivelo's gateway overrides it to `destructiveHint:true` (OpenAI review), so ChatGPT
  asks the user to confirm each call.

## 1. New tool `sheets_import_xlsx`
- **Name:** `import_xlsx` (the gateway lists it as `sheets_import_xlsx`, title "Sheets: Import an Excel file").
- **`_meta`:** `{"openai/fileParams": ["file"]}`
- **Annotations:** `readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:false`. It
  creates a new workbook and never overwrites one.
- **Access:** write (the same scope as `create_workbook`).
- **inputSchema:**
```json
{
  "type": "object",
  "properties": {
    "workspace": { "type": "string", "format": "uuid", "description": "Workspace to create the workbook in (sheets_list_workspaces)." },
    "title": { "type": "string", "maxLength": 200, "description": "Workbook title. Defaults to the file name without .xlsx." },
    "file": {
      "type": "object",
      "description": "The .xlsx file the user attached in the chat.",
      "properties": {
        "download_url": { "type": "string" },
        "file_id": { "type": "string" },
        "mime_type": { "type": "string" },
        "file_name": { "type": "string" },
        "content_base64": { "type": "string", "description": "Filled in by the Notivelo gateway; clients leave it out." }
      },
      "required": ["download_url", "file_id"],
      "additionalProperties": false
    },
    "file_base64": { "type": "string", "description": "Only for clients that can't attach files: the .xlsx bytes, base64, at most 5 MB decoded." },
    "file_name": { "type": "string", "maxLength": 255, "description": "File name for file_base64." },
    "idempotency_key": { "type": "string", "maxLength": 100 }
  },
  "required": ["workspace"],
  "additionalProperties": false
}
```
  Give exactly one of `file` or `file_base64`; otherwise answer an `isError` saying which to send.
  (OpenAI requires `file` to declare `download_url, file_id, mime_type, file_name`, with only `download_url` and
  `file_id` required. Extra optional properties are allowed.)
- **Behaviour:**
  1. Bytes come from `file.content_base64` (the gateway fills it in after fetching `download_url` with SSRF guards)
     or from `file_base64`. **Never fetch `download_url` when the call comes through the gateway.** The app can't
     reach OpenAI's host, and the gateway does the guarding. If Sheets is ever offered directly to ChatGPT, a direct
     fetch needs the same guards: https only, an allowlisted host, every resolved IP public, re-checked redirects,
     and size and time caps.
  2. Check the size (≤ 5 MB decoded) and the zip magic `PK\x03\x04` before parsing.
  3. Parse with the web app's own pipeline. Reuse it, don't fork it (another fix is landing there):
     `importXlsxWithReport` (web/src/io/xlsx.ts), with the web/src/io/limits.ts caps and zipGuard.ts, giving
     `IWorkbookData` + `ImportReport`. Then create the workbook as `api.create` does, and write the snapshot with
     `applyWorkbookToYDoc` (web/src/io/apply.ts), as importFlow.ts does. Pictures go the same way as
     `uploadPictures`. Run the parse in a worker_thread with a time limit (e.g. 60 s) and a memory limit, so a
     hostile file can't stall the BFF.
  4. Dedupe: the same `file.file_id` (or `idempotency_key`) from the same user within 10 minutes returns the first
     result instead of a second workbook (ChatGPT sometimes repeats a call).
  5. Return `{ workbook: {id, title, url}, sheets: [{id, name, rows, cols, filled_cells}], report: {dropped: [...],
     warnings: [...]} }`, where `report` is the ImportReport in plain words (unsupported features that were left
     out). Errors are `isError` text with the next step, e.g. "This isn't an .xlsx file (it looks like CSV); send
     the data with sheets_create_workbook cells instead", "The file is larger than 5 MB", or "The workbook has more
     than N cells; …".
- **Limits:** 5 MB file (the gateway's cap is 5 MB by default too); 120 s per call (the gateway waits 120 s for file
  tools); the app's MCP request body limit ≥ 10 MB (5 MB base64 ≈ 6.7 MB plus JSON); the limits.ts caps for cells,
  rows, cols and sheets.
- **Description:**
  > Import an Excel (.xlsx) file the user attached in the chat as a new workbook in a workspace, keeping sheets,
  > values, formulas, formatting, merged cells, charts and pictures where supported. Use this whenever the user
  > gives you a spreadsheet file to bring into Sheets; don't re-type its cells with sheets_write_range. Pass the
  > attached file as `file`. Clients that can't attach files may send the bytes as `file_base64` (≤ 5 MB). Returns
  > the new workbook's link and a report of anything that couldn't be imported. Supports .xlsx only (not .xls or
  > .csv; for CSV, create a workbook and write the rows).

## 2. Sparse writes (`cells`) for `write_range` and `create_workbook`
- Add an optional `cells` to `write_range`, and to each sheet in `create_workbook`, as an alternative to `values`.
  Accept either form:
  - `cells: [{ "ref": "B7", "value": 12.5 }, …]` (an array; `value` is string | number | boolean | null; a string
    starting with `=` is a formula, as in `values` today), or
  - `cells: { "B7": 12.5, "C7": "=B7*2" }` (a map).
  `ref` is an A1 cell on the target sheet. For `write_range`, `range` becomes optional when `cells` is given; if
  `range` is given, every ref must fall inside it.
- Give exactly one of `values` or `cells`.
- **The cap counts filled cells only:** for `cells` count entries whose value isn't null or "", and for `values`
  likewise stop counting null/"" (they're cheap clears). Raise `MAX_WRITE_CELLS` for filled cells to **10,000** per
  call (Devon's sheet has 951 filled cells; typical sheets fit in one call). Keep a separate bound on the request
  (e.g. ≤ 20,000 entries, nulls included, and the existing MAX_CELL_TEXT) so clears can't be unbounded.
- Same semantics as today: null or "" clears the value and keeps the format. One version snapshot per call.

## 3. Description wording (batching)
- **`create_workbook`**, add:
  > To fill it, either pass each sheet's data here (`values` as rows, or `cells` with only the filled cells, up to
  > 10,000 filled cells in total) or create it empty and call sheets_write_range. For bigger data, write in blocks
  > (e.g. 500 rows × 20 columns) with one sheets_write_range call per block. To bring in a user's .xlsx file, use
  > sheets_import_xlsx instead.
- **`write_range`**, add:
  > Up to 10,000 filled cells per call. `range` is the top-left cell (e.g. "A1") or a block like "A1:T100";
  > `values` is a list of rows, which may be shorter than the block (missing trailing cells are left as they are).
  > For sparse data send `cells` with only the filled cells ([{ref:"B7", value:12.5}] or {"B7":12.5}). null or ""
  > clears a cell's value and keeps its formatting. For more data, call again with the next block. Every call saves
  > a version the user can restore. To import a user's .xlsx file, use sheets_import_xlsx.

## 4. To consider (Suite + Notivelo)
- Each `write_range` call prompts the user (the gateway's destructive override). With sparse writes most imports
  need only one call. Whether a write into an empty range still counts as destructive is for Suite and Notivelo to
  decide together (the override is in Notivelo's server/mcpGateway/annotations.ts).
- Adding `import_xlsx` makes Notivelo's listed tools 128, exactly OpenAI's cap. Any later Suite tool needs another one
  hidden on the gateway.
