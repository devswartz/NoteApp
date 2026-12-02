# android-b4-editor (editor and page, second pass)

Branch `rewrite/android-b4-editor`, cut from `rewrite/native` b5cb8bc9 (2026-12-02). `rewrite/native` had not moved when last
checked. Compiled and JVM-tested in CI only; nothing run on a device or against a server.

## Built (one commit each, by user value)

1. **Task lines in pages** (89b661f6): a tap on a task line's circle ticks the task (`toggleTask` / `setTaskDone`), in the
   edited box and in static boxes. A tap on the title, or a new task line (`/task`, ribbon or floating Task button, Enter in a
   title), puts a field over the line (engine `focus_task_id`): typing replaces the title in the engine (`replaceRange` in the
   title; `PageTasks` sends it), Enter and Backspace on an empty title go to the engine, Escape goes back to the text. Typed
   titles draw until the task list agrees; the list is read again 1.5 s after the last change (`ShellActions.reloadTasks`).
   Deleting a task line deletes the task and undo restores it through the session's `PageTasks` (already wired in b2).
2. **Comments** (4c8625a8, test fix 36b1… see log): Comment on the selection (phones: the floating bar's Comment button, as
   the web; tablets: the selection menu) anchors a new thread (`setComment`) and opens the composer in the page side panel;
   Cancel takes the anchor off. Panel (LOOK 4.11: tablets 320 wide beside the canvas, phones a bottom sheet): open threads,
   Show N resolved, resolve / reopen, delete thread (confirmed), reply, edit / delete own comment (admins delete any); the
   last comment deleted removes the thread and its anchor from every box (`unsetComment` in each box's session). `@` in a
   comment lists the workspace's people and writes `@[Name](id)` (the server notifies); bodies draw mentions as chips. The
   page bar's Comments button (badge: open threads) and a tap on commented text open it. The same panel has **Tasks on this
   page** (n/m done, bar, task rows from the task lists).
3. **Spellcheck** (96635512): the edited box's prose lines (not code) go to the system spell checker (`TextServicesManager`)
   after a 500 ms pause; flagged words get a red wavy underline (not the word being typed); a tap on one selects it and the
   selection menu offers up to 5 suggestions (`replaceRange`, one undo step).
4. **`[[` Create "title"** (see log): when the typed title matches no page the menu ends with Create “title” (the web's
   `pageItems.ts`); it removes the typed `[[title`, creates a blank page in the open page's section and links to it.
5. **Table tools on phones**: a Table pill over the edited box's top right while the caret is in a table; it opens the same
   table menu as the tablet ribbon.
6. **Version history** (f613e86c): Page options (the page bar's …) › Version history: list (when, who, before restore /
   saved), preview of the selected version's boxes, Restore this version (members and up; `Core.restoreVersion`).
7. **Export as Markdown** (4edabf3e): Page options › Export as Markdown: `pageMarkdown` over the live page's document,
   `Title.md` to the share sheet.
8. Look states: `look/PagePanelShots.kt` (comments panel, composer; light and dark). Not reference states.

## Not done

- **Block drag handle (118)**: not built. A touch grip needs to sit outside the box's bounds (the web's 26 pt gutter), so it
  has to be a popup or a page-level overlay, and a drop into another box needs page-level hit testing of the static boxes
  plus a second session (`openEditor`) for `insertBlockAt` and `linkUndoSteps`. Hardware Alt+Shift+Up/Down already move
  blocks through the engine's keys. Plan: register box bounds in `ui/page` (onGloballyPositioned), grip popup from
  `BoxTextView` (block under the caret, `blockExtent` highlight), drop → same box `moveBlock`, other box `takeBlock` +
  target `openEditor` + `insertBlockAt` + `LivePage.linkUndoSteps` (needs `PageHandle` access to both sessions).
- Comments: the anchors of resolved threads still draw yellow in boxes (the box view styles every `comment` mark; the web
  styles open threads only). No comment anchor highlight for the active thread. Static (not edited) boxes don't open a
  thread on tap. No notifications UI change (the server notifies).
- Task titles: static boxes show "missing task" for a task line made here until the task list is read again (1.5 s).
- Spellcheck: only in the edited box; no "Add to dictionary"; language is the device default.
- Export: Markdown only; Export as PDF and Print page are not built (`PrintManager`).
- Version history: no "others are editing" confirmation before restore (the web asks when others are on the page).
- Page options menu holds only Version history and Export as Markdown (the web's Share…, Lock page, Duplicate, Save as
  template…, Move… are other workers' rows).
- No emulator tests for any of the above.

## Risks

- Nothing seen on screen: the task title field over the line, the side panel / bottom sheet, the comments composer above the
  IME, the phone Table pill and the Page options popup (TopEnd + 36 dp) are unchecked for position and keyboard behaviour.
- Task title field: the box view loses focus to the field (its focus-loss path runs); when the engine leaves the title, the
  view asks for focus back with a post. Soft-keyboard Backspace on an empty title relies on the keyboard sending a DEL key
  event (Gboard does).
- `unmarkComment` opens a session on every box of the page to run `unsetComment` (cheap, but one live session per box for a
  moment).
- Spellcheck uses the deprecated `newSpellCheckerSession(Bundle, Locale, listener, boolean)` (works through API 35).
- `[[` Create: if the box is closed before the page is made, the link is not inserted (the page still exists).

## Pulled

Nothing. (Run 46794255066 failed on one wrong assertion in the new `CommentsTest`; fixed in the next commit.)

## Shared files touched (additive only)

- `data/Backend.kt`: `Backend.pageComments / addCommentThread / replyToCommentThread / setCommentThreadResolved /
  editComment / deleteComment / deleteCommentThread / createLinkedPage / pageVersions / pageVersionContent`;
  `PageHandle.restoreVersion / document` (+ Core overrides). `createLinkedPage` is `Core.createPage` under its own name so
  it cannot clash with the tree worker's `Backend.createPage`; once both are merged one can call the other.
- `data/AppState.kt` (`ShellActions`): `reloadTasks, comments(CommentOp), createLinkedPage, versions(VersionOp),
  exportMarkdown` (empty defaults), inserted after `setPageSettings`.
- `data/AppViewModel.kt`: one block of overrides after `refreshTasks`' neighbours (`reloadTasks` … `unmarkComment`).
- `ui/page/PageScreen.kt` (mine): Row around the canvas for the side panel, page bar buttons tappable, Page options button.
- Tests: `FloatingBarTest` and `SuggestionsTest` updated (new Comment button, Create row).

## PARITY rows (Android column) to tick

- Task in a note is the real task (one task everywhere) (§6)
- Insert task: /task, ⌘↵, Ctrl+1, ribbon Task button (§6) — the title is now typed in the page
- Deleting a task line deletes the task (undoable); cut keeps it (§6) — engine + `PageTasks`, unchanged here; tick with the two above
- Tasks on this page panel (§6)
- Comment on selected text (thread anchored in the doc) (§8)
- Comments panel: reply, edit, delete, resolve, reopen (§8)
- @mentions in comments (and pages) with notifications (§8)
- Spellcheck (§4) — edited box only
- Page links `[[`, create page from link (§4)
- Tables (§4): now ◐ → ● (phone table tools were the missing half)
- Version history: list, preview, restore (undoable) (§4)
- Export page (Markdown / PDF) (§4): half (Markdown only, ◐)

## Requests (core)

- Still open from b3: `language` on code lines (every code header), callout emoji on `ViewLine` (and a `setCalloutEmoji`
  command): the callout emoji row stays half.
- `ViewMark` for a comment could say whether its thread is resolved (or the app keeps passing the open ids): today the view
  can't tell, so resolved anchors stay yellow.

## CI

- 46793142540 green (task lines).
- 46794255066 failed (CommentsTest assertion), 46795206235 green (comments fix, spellcheck, `[[` create, phone table).
- 46796425283 green (version history).
- Final full run (build, JVM tests, shots, emulator tests): see below.
