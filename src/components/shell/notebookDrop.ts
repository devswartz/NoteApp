// Dragging a notebook from one workspace group of the switcher onto another (NotebookGroups.tsx). The rules, kept
// pure so they are unit-tested (tests/notebookDrop.test.ts). Spec: docs/design/drag-notebook-to-workspace.md.
import type { GrantRole, Role } from '../../../shared/types.ts';
import type { DropFilter } from './treeDnd.ts';

/** A notebook can be moved when the user can Manage it (the server asks the same). */
export const canMoveNotebook = (myRole: GrantRole | undefined) => myRole === 'manage';

/** A workspace takes a moved notebook when the user is a member or above there (not a viewer). */
export const canMoveInto = (role: Role | undefined) => role === 'owner' || role === 'admin' || role === 'member';

/**
 * What a notebook drag does over the group of workspace `target`: false = nothing (the same workspace, or not a
 * notebook), 'deny' = not allowed (not-allowed cursor), true = a valid drop (highlight, confirm on release).
 */
export function workspaceDropVerdict(
  drag: { kind: string; wsId?: string; id: string } | null,
  target: { id: string; role: Role },
  myRole: (notebookId: string) => GrantRole | undefined,
): boolean | 'deny' {
  if (!drag || drag.kind !== 'notebook' || !drag.wsId || drag.wsId === target.id) return false;
  return canMoveInto(target.role) && canMoveNotebook(myRole(drag.id)) ? true : 'deny';
}

export const workspaceDropFilter =
  (target: { id: string; role: Role }, myRole: (notebookId: string) => GrantRole | undefined): DropFilter =>
  (drag) =>
    workspaceDropVerdict(drag, target, myRole);
