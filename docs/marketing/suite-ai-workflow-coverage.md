# Suite AI workflows: tool coverage on staging (2026-12-16)

> Snapshot of 2026-12-16 (added to `main` later, unchanged). Tool lists and gaps may have moved since; check
> `server/mcp/*` and the Suite repos before relying on a row.

Source: Notivelo `main` (d47f9192) `server/mcp/*`, `server/mcpGateway/*`, `docs/design/mcp-gateway-e2e.md`, and the
Suite repos (`suite`, `suite-docs`, `suite-sheets`, `suite-files`, `suite-slides`, default branch, read with `gh`).
Counts match the staging e2e run (docs 17, sheets 8 read-only / 26 with write, slides 30, files 19). Not re-listed live
(tools/list needs an OAuth session); app code on staging may be slightly newer than the default branches. Slides is
staging-only; the whole gateway is off in prod.

## Tool inventory
- **Notivelo (23 notes/tasks + 17 Flow + `connect_suite_apps`)**: list_workspaces (returns `core_org_id`, the `workspace`
  arg of all suite tools), list_workspace_members, list_sections, list_pages, search_pages, read_page, list_tasks,
  list_task_views, get_task, create_page, append_box, replace_box_content, create_task, create_tasks, update_task,
  update_tasks, delete_task, restore_task, turn_into_note, move_task, detach_task, duplicate_task;
  flow_list_graphs, flow_get_graph, flow_search, flow_node_relationships, flow_traverse, flow_history, flow_snapshot,
  flow_create_graph, flow_create_node, flow_create_relationship, flow_update_node, flow_update_relationship,
  flow_delete_node, flow_delete_relationship, flow_batch, flow_arrange, flow_restore.
- **docs_** read: list_workspaces, list_documents, get_document, get_outline, search, list_comments, list_versions,
  get_version, list_templates. write: create_document, edit_document, rename_document, add_comment, reply_comment,
  resolve_comment, name_version, move_to_trash.
- **sheets_** read: list_workspaces, list_workbooks, get_workbook, read_range, find, list_comments, list_versions,
  list_trash. write: create_workbook, write_range, clear_range, format_range, rename_workbook, trash_workbook,
  duplicate_workbook, add_sheet, rename_sheet, delete_sheet, insert_rows, insert_columns, delete_rows, delete_columns,
  sort_range, create_chart, create_pivot, add_comment.
- **files_** read: list_workspaces, search, list_folder, get_item, read_text, list_recent, list_starred, list_trash,
  list_versions, get_activity, quota. write: create_folder, write_text, rename, move, trash, restore, star,
  restore_version.
- **slides_** read: list_workspaces, list_decks, get_deck, get_slide, search, list_themes, list_layouts, list_templates,
  list_snapshots, get_snapshot, list_comments. write: create (whole deck from an outline), create_deck, rename_deck,
  add_slide, update_slide, move_slide, duplicate_slide, add_objects, update_objects, set_text, apply_theme,
  set_animations, set_section, set_attribution, find_replace, pin_snapshot, delete_slide, delete_objects,
  restore_snapshot. (No tool trashes a deck.)

## Coverage of the 19 workflows
Common: `list_workspaces` (notes `workspace_id` + `core_org_id` for suite tools), `docs_list_workspaces` etc. are optional.

| # | Workflow | Status | Tools |
|---|---|---|---|
| 1 | Sheet to summary Doc | Covered | sheets_list_workbooks, sheets_get_workbook, sheets_read_range (≤10,000 cells per call), docs_create_document |
| 2 | Sheet to task list | Covered | sheets_get_workbook, sheets_read_range, list_workspace_members, create_tasks |
| 3 | Note to presentation | Covered | search_pages, read_page, slides_create (or slides_create_deck + slides_add_slide/set_text) |
| 4 | Meeting note to minutes and tasks | Covered | read_page, docs_create_document, create_tasks (page_id puts them on the note, assignee_id/due_date) |
| 5 | Weekly status report | Partial | list_tasks (status=done, paged, `completed_at` is in each task), search_pages/read_page, docs_create_document. Missing: no completed-since filter or sort in list_tasks, so the AI pages through all done tasks and filters `completed_at` itself (Notivelo) |
| 6 | Project kickoff pack | Covered | read_page, docs_create_document, sheets_create_workbook, create_tasks |
| 7 | Onboarding Doc to checklist | Covered | docs_list_documents/docs_search, docs_get_document (Markdown, paged), create_tasks (or create_page + append_box for a checklist page) |
| 8 | Call notes to proposal and quote | Covered | read_page, docs_create_document, sheets_create_workbook (+ sheets_write_range / sheets_format_range for formulas and totals) |
| 9 | Hours Sheet to invoice draft | Covered | sheets_read_range, docs_create_document (docs_list_templates for an invoice template; no image/logo in generated docs) |
| 10 | Contract PDF to dates and tasks | Not covered | files_search, files_get_item, files_read_text only returns text files; a PDF answers `reason: "not_text"`. Gap: no PDF/DOCX text extraction (Files). Works if the contract is .txt/.md or pasted into chat; then create_tasks |
| 11 | Lecture notes to study guide and flashcards | Covered | read_page, docs_create_document, sheets_create_workbook (Q/A rows) |
| 12 | Syllabus to semester plan | Partial | files_read_text (text/Markdown only, not PDF; same Files gap as #10), then create_tasks (due_date). A pasted or text syllabus works |
| 13 | Scattered notes to essay outline | Covered | search_pages, read_page, docs_create_document (or create_page for the outline in Notivelo) |
| 14 | Volunteer roster to Sunday tasks | Covered | sheets_read_range, list_workspace_members (id, name, role; no emails), create_tasks with assignee_id. The AI matches roster names to member names; unmatched names stay unassigned |
| 15 | Event notes to budget, checklist, announcement | Covered | read_page, sheets_create_workbook, create_tasks, docs_create_document |
| 16 | Attendance and giving Sheet to board deck | Covered (staging only) | sheets_read_range, sheets_create_chart (optional, in the Sheet), slides_create. Charts are not placed in slides: slides_add_objects takes shapes/text, no chart/image from a Sheet (Slides) |
| 17 | Meeting notes to newsletter | Covered | search_pages, read_page, docs_create_document |
| 18 | Plan my week | Covered | list_tasks (open, view_id from list_task_views), search_pages, read_page, create_page + append_box (or update_tasks for due dates) |
| 19 | Architecture map to onboarding Doc and deck | Covered (staging only) | flow_list_graphs, flow_get_graph, flow_traverse, flow_node_relationships, docs_create_document, slides_create. No diagram image in Docs/Slides (Docs says images are not accepted); use text/tables |

## (a) Links to new Docs, Sheets, Decks
No create tool returns a Notivelo `/w/...` URL, and the gateway adds none.
- `docs_create_document` → `{id, title, version}`. No link.
- `sheets_create_workbook` → `{workbook:{id, workspace, title}, sheets:[...]}`. No link.
- `slides_create` → `{deck:{id,title}, slides, version, link:{path:"/x/slides/#/doc/<id>", workspace:"<core org id>"}}`. A **relative path** under the Slides web app (`PUBLIC_BASE_PATH`, `/x/slides`), plus the org id. No host, so the AI cannot hand the user a clickable URL without knowing the host. `slides_create_deck` has no link.
- `create_page` (Notivelo) → `{page_id, title, box_id, workspace_id}`, also no URL.
So today the AI can only give the user the title/id, except for decks (a path). Fixes below.

## (b) Sheet read paging and truncation
- `sheets_read_range`: **no cursor/pagination**. One A1 range per call, hard cap 10,000 cells (`MAX_READ_CELLS`), response cap 1.5 MB. A bigger range is **refused** with `validation_failed`, code `max_units`, `max_units: 10000` (not silently cut), so truncation is flagged as an error; the AI must split ranges itself. `computed` (formula results) only for ≤ a smaller cap; otherwise `computed_status: too_large`/`unavailable`.
- Sizes come from `sheets_get_workbook` (sheet size, named ranges, charts, pivots). `sheets_find` searches cells. `sheets_list_workbooks` is cursor-paged.
- Cell text comes back inside the app's untrusted-data fence.
- For comparison: `docs_get_document` pages by character offset (~200 KB, `next_offset`, `total_chars`); `files_read_text` pages by byte offset (`next_offset`, `truncated`, 256 KiB max); Notivelo `read_page` cuts at `max_chars` (default 50k, max 200k) with a notice; Notivelo list tools use `limit`/`offset` and `next_offset`.

## Gaps (owner)
1. **Files**: no text extraction from PDF/DOCX/images in `files_read_text` → workflows 10, 12 (and any PDF input). Owner: suite-files (add a `files_read_document` with extracted text, or pre-extract on upload).
2. **Docs, Sheets**: create returns no link → add `link:{path, workspace}` like Slides, and make the host explicit (or a full URL). Owner: suite-docs, suite-sheets (and suite-slides for a full URL). Also Notivelo `create_page` could return the page URL.
3. **Slides**: `link.path` is relative with no host; no tool to trash a deck; no chart/image from a Sheet or Flow (#16, #19). Owner: suite-slides.
4. **Notivelo `list_tasks`**: no `completed_since`/`completed_before` filter or sort-by-completed (#5). Owner: Notivelo.
5. **Sheets**: no cursor for big ranges (flagged by error, not truncation); consider a `sheets_read_table` with paging, or a returned used-range so the AI can chunk. Owner: suite-sheets.
6. **Docs**: generated Docs cannot hold images/diagrams (#19, #9 logos). Owner: suite-docs.
7. Known gateway issues from the e2e report are marked fixed in 2fa577e8 (tool-list cache per access, read-only message); the Core/apps do not cut access at once on revoke (≤900 s). Owner: Suite/Core.
