# Task tag picker

One picker, used everywhere a task's tags are set, so web and native behave the same. Tags belong to a workspace; a task can carry several. (Rename, recolour and delete stay in Settings → Workspaces → Tags.)

## The picker (popover)
- A search box (focused on open, placeholder "Find or create a tag…"), then the workspace's tags, each a colour dot + name, ticked when the task has it. Ticking toggles at once; the popover stays open so several can be set.
- Typing filters by name, case-insensitive substring; a leading `#` is ignored; max 40 characters.
- If the typed text is not the full name of an existing tag (case-insensitive), the last row is **Create tag "<name>"**. Selecting it, or pressing **Enter** in the box, creates the tag in the task's workspace (server picks the colour) and assigns it to the task. If the typed text is exactly an existing tag's name, **Enter** toggles that tag instead. Creating a name that already exists never makes a duplicate.
- No tags in the workspace and nothing typed: "No tags yet. Type a name to create one."
- Keyboard: Enter as above; ↓ moves from the box to the list, ↑/↓/Home/End move in it, Enter/Space toggle, Esc closes and returns focus to what opened it.
- Anyone who may edit the task may create a tag; viewers get no picker at all.

## Where it is
1. **Task details** (Tags property): the task's tags as chips, each with an ✕ that removes just that tag; then an **Add tag** button opening the picker. Read-only (viewer, or the task is in another workspace than the open one): plain chips, or "No tags"; no buttons.
2. **Page task line** (notes view): chips after the assignee (up to 3, then +N; see task-tags-on-pages.md). Clicking the chips opens the picker; a task with no tags shows a small **+** on hover/focus of the line that opens it. The line's ⋯ menu has **Tags…**, which opens the picker under the line's badges. Hidden for read-only lines.
3. **Tasks view row**: right-click (desktop) → **Tags…** opens the picker at the pointer; the row's tag chips (or its tag icon on hover) open it as before. No menu item for viewers, rows in select mode, or rows of another workspace than the open one. Long-press on touch still selects the row.

## Live
Chips everywhere read the shared tag list and the task's tag ids, so a change in any place (or on another device, or by someone else) shows in all of them at once; a newly created tag appears in every open picker.

## Strings
All text is in the catalog (`tags.*` keys): Find or create a tag…, Create tag "{name}", No tags yet…, Add tag, No tags, Remove tag {name}, Tags…, Change tags, Tag: {name}.

## Native (Apple, Windows)
Rules live in `crates/nv-core/src/tag_picker.rs` (query clean-up, filter, create name, Enter) with tests; the pickers (`TagsPick` in TaskPickers.swift, `TaskPickers.TagsMenu` in Views/TaskPickers.cs) follow them. Task details: removable chips + "Add tag". Page task line ⋯ menu and Tasks row (Mac right-click / Windows context menu): "Tags…". Differences: on the Mac the Tasks row right-click opens the picker directly (no one-item menu); touch long-press still selects.
