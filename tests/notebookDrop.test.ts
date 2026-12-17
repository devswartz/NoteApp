// Dragging a notebook onto another workspace's group in the switcher (src/components/shell/notebookDrop.ts, treeDnd.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canMoveInto, canMoveNotebook, workspaceDropFilter, workspaceDropVerdict } from '../src/components/shell/notebookDrop.ts';
import type { GrantRole } from '../shared/types.ts';

const roles: Record<string, GrantRole> = { mine: 'manage', theirs: 'edit' };
const myRole = (id: string) => roles[id];
// (The DOM side — highlight, not-allowed cursor, Esc — is in the BDD scenarios, features/move-notebook.feature.)
const drag = (id: string, wsId: string) => ({ kind: 'notebook', id, wsId });

test('who can move and who can receive', () => {
  assert.equal(canMoveNotebook('manage'), true);
  assert.equal(canMoveNotebook('edit'), false);
  assert.equal(canMoveNotebook(undefined), false);
  for (const r of ['owner', 'admin', 'member'] as const) assert.equal(canMoveInto(r), true);
  assert.equal(canMoveInto('viewer'), false);
  assert.equal(canMoveInto(undefined), false);
});

test('verdict: valid, same workspace, viewer workspace, no Manage, not a notebook', () => {
  assert.equal(workspaceDropVerdict(drag('mine', 'a'), { id: 'b', role: 'member' }, myRole), true);
  assert.equal(workspaceDropVerdict(drag('mine', 'a'), { id: 'a', role: 'owner' }, myRole), false);
  assert.equal(workspaceDropVerdict(drag('mine', 'a'), { id: 'b', role: 'viewer' }, myRole), 'deny');
  assert.equal(workspaceDropVerdict(drag('theirs', 'a'), { id: 'b', role: 'owner' }, myRole), 'deny');
  assert.equal(workspaceDropVerdict({ kind: 'page', id: 'p', wsId: 'a' }, { id: 'b', role: 'owner' }, myRole), false);
  assert.equal(workspaceDropVerdict(null, { id: 'b', role: 'owner' }, myRole), false);
});

test('the drop filter is the verdict for the target group', () => {
  const f = workspaceDropFilter({ id: 'b', role: 'member' }, myRole);
  assert.equal(f({ kind: 'notebook', id: 'mine', wsId: 'a' }), true);
  assert.equal(f({ kind: 'notebook', id: 'theirs', wsId: 'a' }), 'deny');
  assert.equal(f({ kind: 'notebook', id: 'mine', wsId: 'b' }), false);
});
