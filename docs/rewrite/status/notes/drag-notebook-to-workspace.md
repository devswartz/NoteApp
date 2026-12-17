# Drag a notebook onto a workspace group (notebook switcher)

## Apple (macOS, iPad): built, compiled in CI
- `Menus.swift` (`MenuLayer.notebookPicker`): notebook rows are draggable (`.onDrag`, payload `notivelo-notebook:<id>`) only where you Manage the notebook and have more than one workspace. Each workspace header is a `.dropDestination(for: String.self)`; it lights up (accent fill + outline) only when the dragged notebook could go there.
- Rules (`canDropNotebook` in `MoveNotebookWorkspace.swift`): you Manage the notebook, target is another workspace (same workspace: nothing), you are member or above there (`moveNotebookTargets`).
- A drop opens the existing sheet as `.moveNotebookDrop(notebookId, workspaceId)`: `MoveNotebookWorkspaceCard` runs the dry run at once and shows the confirm step with its side-effect list. Nothing moves until "Move notebook". Esc / Cancel closes it (the card's normal close). A failed dry run falls back to the normal picker with the error.
- "Move to workspace…" in the notebook menu is unchanged (keyboard path).
- CI: Apple native run 49861194961 (iPad/iPhone simulator + Mac build) green. Not run by hand: no UI test or screenshot of the drag exists. Needs a Mac build, and a check that the drag works inside the `MenuLayer` overlay (iPad: long-press drag; macOS: whether the overlay dismisses on drag start).

## Windows: built
- `Data/NotebookMoveRules.cs` (Targets, CanDrop, CanMove; unit tests in `NotebookMoveRulesTests.cs`), `INotesSource.MoveNotebookToWorkspace` (dry run + real, `CoreNotesSource.Unified.cs`), `Views/MoveNotebookDialog.cs` (picker, dry run, confirm with the same side-effect list; Esc closes).
- Notebook menu: "Move to workspace…" (Manage + another workspace you can add notebooks to).
- Dropdown: `PopupMenu` rows of notebooks you Manage are draggable (`DragWorkspace`); workspace headers are drop targets with an accent outline, only when allowed; a drop opens the confirm step. Reorder drops now ignore a notebook from another workspace.
- CI: Windows native run 49864833329 green (x64/arm64 build, 871 unit tests, FlaUI UI tests, installers). Not run by hand; no UI test drives the drag.
