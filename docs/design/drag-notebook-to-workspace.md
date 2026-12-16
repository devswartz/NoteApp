# Drag a notebook between workspaces (notebook switcher)

Status: web built 2026-12-16 (PR "Drag notebooks between workspaces in the switcher"). Native apps: not yet, see the last section.

## What it is
The notebook dropdown lists workspaces as groups (`.nb-ws-group[data-ws-id]`), each with its notebooks. Dragging a notebook row onto another workspace's group moves the notebook to that workspace. It is the pointer shortcut to the notebook menu's **Move to workspace…**; it reuses the same server call and the same confirm step.

## Behaviour
- **Drag source:** a notebook row the user can Manage (`myRole === 'manage'`). The open workspace's rows were already draggable to reorder; that still works (drop between rows of the same workspace).
- **Drop target:** the whole group (header and list, also when collapsed) of a workspace where the user is member, admin or owner.
- **Highlight:** the valid target group gets the section-row drop style (soft accent background, dashed accent outline: class `is-drop`). While a notebook is dragged, groups that can't take it dim (`is-no-drop`) and show the not-allowed cursor (`dropEffect = 'none'`).
- **Not valid:** a workspace where the user is a viewer; a notebook the user can't Manage (every workspace). Releasing there does nothing.
- **Same workspace:** no highlight, no cursor change from the group; releasing does nothing. Row-to-row drops in the open workspace still reorder.
- **Esc:** cancels the drag (the browser fires `dragend`; the highlight clears). Nothing opens.
- **Release on a valid group:** the dropdown closes and the move dialog opens straight at the confirm step (`startMoveNotebook`, `MoveNotebookDialog.tsx`): `POST /notebooks/:id/move-workspace { workspaceId, dryRun: true }` runs first, the dialog lists the side effects (people losing access, teams, assignees unassigned, tags dropped), and only **Move notebook** sends the real call. Esc or Back leave it unmoved. If the dry run fails the dialog never shows, an error toast does.
- **After the move:** the unified tree reloads, so the list updates; if the notebook was open the view follows it into the new workspace (93d17943, `followMovedNotebook`).
- **Keyboard and touch:** unchanged and still the accessible path: notebook menu → **Move to workspace…** (picker, then the same confirm step). Drag and drop is mouse/pen only, like page and section drags (`treeDnd.ts`).

## Code
- `treeDnd.ts`: `dragProps(kind, id, enabled, wsId)` records the notebook's source workspace in the drag; `dropProps(…, filter)` takes a `DropFilter` (`true` accept, `false` not mine so the event bubbles, `'deny'` not-allowed); drop kind `workspace`.
- `notebookDrop.ts`: pure rules (`canMoveNotebook`, `canMoveInto`, `workspaceDropVerdict`); unit tests `tests/notebookDrop.test.ts`.
- `NotebookGroups.tsx`: group is the drop target; notebook rows are drag sources (Manage) and, in the open workspace, same-workspace reorder targets only.
- Tests: `features/move-notebook.feature` (3 web scenarios: drag and confirm, same workspace, Esc).

## For the native apps (not built)
Same behaviour where the platform has pointer drag (Mac, iPad with pointer, Windows): the switcher groups accept a dragged notebook row; the rules above (Manage on the notebook, member+ in the target, same workspace = nothing, not-allowed feedback, Esc cancels), then the existing "Move to workspace…" confirm step with the dry run's side effects. Touch and keyboard keep the menu item. New BDD steps (`nb.drag_over_ws`, `ws.drop_target`, `ws.not_drop_target`, `move.none`) are web-only for now; the first scenario stays tagged for Mac and iPad (its steps are the old ones). No API change: the server call is the existing `move-workspace`.
