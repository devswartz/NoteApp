# Android b4: tree, page menus, sharing (branch `rewrite/android-b4-tree`)

Cut from `origin/rewrite/native` (e1164532). Nothing was run on a device or an emulator by me; no local JDK on this PC, so checks are CI only. Not merged into `rewrite/native`.

## Built

New code is in `ui/pages/` (tree editing) and `ui/share/` (Share, Version history), plus `ui/SidebarTree.kt`. One controller, `PagesController`, holds every write; it is reached through `ShellActions.pages` (additive, like `account`) and `AppState.pages` (the open menu or dialog, favourites, the Share / History lists).

1. **Create** notebook, section, subsection (up to 3 levels, `TreeRules.canAddSubsection`) and page; the new thing opens at once. Entry points: drawer and sidebar `+` / "Create one", the section row `+`, "New page" rows, the phone notebook and section screens' buttons, the Notes ribbon (New page, New section, New notebook), the empty-section button.
2. **Row menus** (LOOK.md 4.9: "Notebook options" / "Section options" / "Page options"): row `...` and long-press on a row (bottom sheet on a phone, centred card on a tablet; it is not anchored to the row). Notebook: New section, Rename, Make private / Share with workspace, colour row, Move to Trash. Section: New page, New subsection, Rename, Duplicate, Default template, Move to, colour row, Move to Trash. Page: Add to / Remove from favourites, Share, Rename, Lock page (or Unlock locked pages and Remove lock for a locked page), Duplicate, Version history, Save as template (open page only), Export as Markdown, Move to, Move to Trash.
3. **Rename**, **Duplicate** (page, section: core `copy_page` / `copy_section`, "(copy)"), **delete to Trash** with a confirm ("Move to Trash"; a notice follows; restore is in Workspace settings > Trash, built earlier).
4. **Move dialog**: "Move to" | "Copy to" tabs over notebooks and sections (page: any section; section: a notebook's top level or under a section, never into itself and never past 3 levels counting its own subtree). This is the phone way to move; there is no drag (see Not done).
5. **Favourites and Recent**: device-local per workspace (`SessionStore.favourites`, one `ws=id,id` line each); FAVOURITES group (only when there are any) above RECENT (folded by default, up to 5 when open) in the phone drawer and the tablet sidebar.
6. **Page Share dialog**: add members by name or email (owners and admins may invite outside the workspace; others see why not), Can edit / Can view, change or remove a person, revoke an invite, "Anyone with the link can view" switch with Copy link. Opened from the Page options menu (`TreeDialog.Share(pageId)`).
7. **Version history**: saved versions newest first (time, how it was saved, who), Restore with a confirm (the core saves the current state as "before restore" first). Opened from Page options.
8. **Locked pages from the tree**: Lock page, Remove lock (password), Unlock locked pages (password), with the web's "only pages only you can see" wording for the server's refusal. ("Lock now" and the password are Settings > Security > Locked notes, built earlier.)
9. **Export page as Markdown**: core `page_markdown` over `page_document`, tasks on the page shown, shared through the FileProvider share sheet.
10. **Templates**: Save as template (open page, `canvas_template_json` through `PageHandle.canvasTemplateJson`), and the per-section Default template picker (Inherit, None, or a workspace template).
11. **Colour row** (8 colours of the web's `PALETTE`) for notebooks and sections.

Backend: ~35 additive calls (`createNotebook` ... `unlockLockedNotes`); every one defaults to "not available" so other test backends are unaffected. `AppViewModel`: one property (`pages`), `applyTree` now has a second caller.

JVM tests: `TreeEditsTest` (rules, depth, move targets, every write against a fake tree, favourites, colour, visibility), `ShareTest`, `LockPageTest`, `ExportTemplateTest`. Paparazzi: `look/TreeShots.kt` (page, locked page, section and notebook menus; Favourites and Recent).

## Not done

- **Drag to reorder / move in the tree** (long-press drag on a tablet): not built; the Move dialog covers moving. `move_page` / `move_section` already take an `index` (the controller passes none = end), so drag only needs the gesture and a drop indicator.
- Notebook "Share with people..." (`notebook_shares`, `set_notebook_shares`), Copy link on a page row, Print, Sort pages: not built.
- Version history has no preview of a version (core: `page_version` + `read_page`), only Restore.
- Page templates: rename and delete of saved templates, and New page from template / "New page uses the section's default": core `create_page_from_template` with `template = "default"` then `claim_pending_template` is not wired (New page still creates a blank page; the empty-page picker is the editor's).
- PDF export and Print (need a Print/PDF renderer), Import Markdown.
- The page screen's own top bar `Share` and `...` buttons (in `ui/page/PageScreen.kt`, the editor worker's file) are still dead: wire them to `actions.pages.open(TreeDialog.Share(pageId))` and `actions.pages.open(TreeDialog.Menu(NodeKind.Page, pageId))`. A locked page still shows "Locked pages open in the web app for now." there; once the password is unlocked the page needs the live-page open for locked pages (core: unlock, then `open_live_page`), which is the editor stream's.
- Tasks of a page in Trash / read-only banner with Restore.
- No emulator test for the new dialogs (Dialog windows need the offline test base extended); shots only draw the menu cards and the sidebar group, not the dialogs (Paparazzi does not render `Dialog` windows).

## Risks

- Nothing was seen on a screen. The menu is a centred card on a tablet, not anchored at the row like the web's popover.
- Shared files touched, all additive: `AppState` (field `pages`, `ShellActions.pages`), `AppViewModel` (property + `applyTree` call), `Backend` (calls, `PageHandle.restoreVersion` / `canvasTemplateJson`), `SessionStore` (`favourites`), `Root` (one `TreeHost` line), and one-line replacements of `onNotYet(...)` in `PhoneDrawer`, `PhoneNotes`, `TabletNotes`, `Ribbons`, `TabletShell`. Merging with `rewrite/android-b4-shell` conflicts in `AppState.kt` only (two adjacent additive blocks: keep both); with `android-b4-editor` there was no conflict at my last check.
- The tablet sidebar's RECENT heading and the phone drawer's `RecentHeading()` were replaced by `FavouritesAndRecent`; `RecentHeading` in `PhoneDrawer.kt` is now unused.
- Server refusals show the server's text; only the lock refusals are mapped to the web's wording (`LockRules.friendly`).

## Pulled

Nothing.

## CI

See the last line of this file for the final full run; earlier runs on this branch: 46793133901 and 46794517466 failed to compile (name clash in `SidebarTree`, a test string), 46795953648 (regex escape), 46797241183 (test class name clash), then 46798148080 green (build, JVM tests), 46799243382 green, 46800086626 green with shots and emulator tests.

## PARITY rows to tick (Android column)

- Create notebook; Create section (subsections up to 3 levels); Create page
- Rename notebook / section / page
- Move dialog; copy page / section (the drag half of "Drag to reorder / move in the tree" is not built: leave unticked or mark half)
- Delete to Trash (60 days)
- Favourites and Recent
- Page share dialog: invite, roles, anyone-with-link (the page top bar Share button still needs the editor stream's one-line wire)
- Version history (list and Restore; no preview)
- Locked pages: lock, remove lock, unlock from the tree (page opening of a locked page is not built)
- Export page as Markdown
- Save as template; per-section default template (picker only)
- Notebook shared vs private (Make private / Share with workspace; "share with people" not built: half)

Final full run (build, JVM tests, shots, emulator tests) green at afdf0844: **46801708196**.
