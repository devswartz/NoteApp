# Drag a notebook onto a workspace group (notebook switcher)

## Apple (macOS, iPad): built, NOT compiled
- `Menus.swift` (`MenuLayer.notebookPicker`): notebook rows are draggable (`.onDrag`, payload `notivelo-notebook:<id>`) only where you Manage the notebook and have more than one workspace. Each workspace header is a `.dropDestination(for: String.self)`; it lights up (accent fill + outline) only when the dragged notebook could go there.
- Rules (`canDropNotebook` in `MoveNotebookWorkspace.swift`): you Manage the notebook, target is another workspace (same workspace: nothing), you are member or above there (`moveNotebookTargets`).
- A drop opens the existing sheet as `.moveNotebookDrop(notebookId, workspaceId)`: `MoveNotebookWorkspaceCard` runs the dry run at once and shows the confirm step with its side-effect list. Nothing moves until "Move notebook". Esc / Cancel closes it (the card's normal close). A failed dry run falls back to the normal picker with the error.
- "Move to workspace…" in the notebook menu is unchanged (keyboard path).
- Not verified: the Work PC that built this has no Swift/Xcode, so it was not compiled or run, and no Mac screenshot was taken. Needs a Mac build, and a check that the drag works inside the `MenuLayer` overlay (iPad: long-press drag; macOS: whether the overlay dismisses on drag start).

## Windows: switcher exists, move flow does not
`Views/SidebarView.cs` has the same dropdown (workspace headers, `PopupMenu`, which already supports drag to reorder rows via `MakeReorderable`). Missing for drag-to-move:
1. No "Move to workspace…" dialog or menu item (only the `moveNotebook_*` strings in `L10n.g.cs`).
2. No call to the core's `MoveNotebookToWorkspace` (dry run + real) from `CoreNotesSource`.
3. `PopupMenu` header rows (`MenuEntry.Block`) are not drop targets; need an `AllowDrop` target with highlight, accepting the `notivelo:notebook:<id>` text, and a rule check (Manage + member-or-above in target, not the same workspace).
4. The confirm dialog with the side-effect list (port of `MoveNotebookWorkspace.swift`).
