# android-b5-pages (branch `rewrite/android-b5-pages`, from `rewrite/native`)

Kotlin only (no core change). Nothing was run on a device or emulator by me (no local JDK / built core on this PC): CI is the check.

## Built (one commit each; PARITY row numbers as in the manager's list)

- **97 Rename / delete template, 100 New page from template** (`ui/pages/TemplateManage.kt`, `PagesController`): the section menu has "New page from template…" (the workspace's saved templates with their task / file counts; a tap makes the page, opens it and fills it through the existing `useTemplate`) and "Manage templates…" (Rename, Delete with a confirm; only where `canManage`). Backend: `renameTemplate` (`updateTemplate(id, name, null, null)`), `deleteTemplate`. The Notes ribbon's "Page templates" button opens the same list (was a toast).
- **96 Template tasks become tasks**: the server copies a template's tasks to the page on `useTemplate`; the app now reads the tasks again right after the content goes in (`refreshTasks()` in `startFromTemplate`), so the task lines show as tasks at once (also on the empty-page picker).
- **120 Recurrence custom** (`ui/tasks/RepeatEditor.kt`): Repeat picker > "Custom…" opens the editor (every n day/week/month/year/weekday, weekdays, day of month / last day / "the 2nd Tuesday", ends never / on a date / after n, from due date / from completion) with the next four dates from the core `previewOccurrences`; the Repeat row now reads the core `describeRecurrence`. `RepeatEditorTest` (form to rule, round trip).
- **115 Assignee grouped by team** (`AssigneeGroups.kt`, `TaskPickers.kt`): the assignee picker has team headings, subteams nested, a person under each team they are in, "No team" last (port of `assigneeGroups.ts`). `AssigneeGroupsTest`. (The Tasks filter's assignee chips were not touched.)
- **117 Keyboard keys on task rows** (`ui/tasks/TaskKeys.kt`): J/K and arrows move a focused row (accent outline), X / Space complete, 1-4 priority, D / A open the task with the date / assignee menu showing, R / F2 / Enter open the task, S picks for the bulk bar, Ctrl+A picks all, Esc clears. Works on grouped lists (Today, My Tasks, Upcoming) while the list, not a text field, has focus. `TaskKeysTest`.
- **152 Import from OneNote** (link-out as Apple): Notes ribbon Import > "From OneNote…" opens `<server>/w/<workspace>/settings?s=workspace` in the browser.
- **153 Markdown import** (`ui/pages/MarkdownImport.kt`): page menu "Import Markdown…" (into the open page) and Notes ribbon Import > "Markdown files…" (new page in the section, opened first); file picker for .md / .markdown / .txt (several); core `importMarkdownFile` per file (one new box under the others; the first file's `# Title` names an untitled page, then `renamePage`); toast "Imported <file>". Backend `PageHandle.importMarkdown`. `MarkdownImportTest`.
- **55 Print section / notebook, 87 Print page / PDF** (`ui/pages/PagePrint.kt`): "Print…" in the page, section and notebook menus and on the Note ribbon's printer button. A page is its core Markdown (`pageMarkdown`) turned into HTML and sent to the Android print dialog through the same WebView print adapter as the task print (Save as PDF is one of its printers). Section / notebook: "All pages" (a sheet per page under its Section › Page path, locked pages left out) or "Contents only" (titles by section). `PagePrintTest`. Not built: print a text selection.

## Already in the app (nothing to build; tick on review)

- **20 Bottom tab bar**: LOOK.md 3.2 says the web phone bar is Notes / Tasks / Calendar / Search plus the Add task button; Android already has exactly that (`PhoneShell.TabBar`, Fab, Calendar and Search open their screens). The PARITY row's "Notes, Today, +, My Tasks, Search" describes an older bar. No change.
- **24 Section ribbons (tablet)**: `ui/tablet/Ribbons.kt` has the Notes, Note, Tasks and Calendar ribbons (collapsible); this batch wired the Notes ribbon's last toasts (Page templates, Import) and the Note ribbon's Print. Colour tabs are on the section rows and overview.

## Not done

- **54 Trash read-only banner**: a trashed page opening read-only with Restore needs (a) a core read without a live page (`pageDocument` / `readPage`, not in `Backend`), (b) a new route and screen, (c) an "Open" entry on the Trash list in `ui/workspace/TrashSection.kt` (not my scope). Apple has `TrashedPage.swift` as the model.
- **61 Save state "Saving"**: needs the core's `unsentUpdates` polled and `PageScreen` (`ui/page`, outside my scope) to show it. Left for whoever does the offline pill (same call; `rewrite/android-b5-system` lists `unsentUpdates`), to avoid two `Backend` functions with one name.

## Risks

- Never run: the key handler's focus behaviour (hardware keyboard on a tablet / Chromebook) and the print dialog are untested; `taskListKeys` requests focus once when the Tasks screen opens.
- New dialogs (Repeat editor, Manage templates, New from template, Import, Print menus) have no Paparazzi look states: Paparazzi does not draw `Dialog` windows.
- "New page from template" waits up to 10 s for the new page's live handle before filling it; offline it stays an empty page with the template picker.
- The page print uses plain HTML from Markdown (no box layout, no images); tables are plain grids.
- Shared files touched additively: `Backend.kt` (`renameTemplate`, `deleteTemplate`, `PageHandle.importMarkdown`), `AppViewModel.kt` (two trailing arguments to `PagesController`, `refreshTasks()` after a template).

## Pulled

Nothing.

## CI

Full run (build, JVM tests, Paparazzi shots, emulator tests, started by hand) **46813001044 green** on the branch head. Earlier: build-only 46810693054 green; a first full run 46811403247 failed in the shots (the import file picker needs an activity result registry the shots lack), fixed in the next commit.

## PARITY rows to tick (Android column)

20 (already), 24 (already), 55, 87, 96, 97, 100, 115, 117, 120, 152, 153. Not 54, 61.
