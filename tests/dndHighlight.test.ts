// Drag highlights are always cleared (treeDnd.ts safety net), and moving the open page keeps the panes on its source
// section (navRules.ts pin). The DOM end-to-end side is in features/page-selection.feature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearDnd, installDndSafetyNet, useDnd } from '../src/components/shell/dndState.ts';
import { resolveSelection } from '../src/components/shell/navRules.ts';
import type { Tree } from '../shared/types.ts';

const tick = () => new Promise((r) => setTimeout(r, 5));
const dragging = () => useDnd.setState({ drag: { kind: 'page', id: 'p1' }, drop: { kind: 'section', id: 's2', where: 'inside' } });
const ev = (type: string, init: Record<string, unknown> = {}) => Object.assign(new Event(type, { cancelable: true }), init);

test('dragend, Esc and a drop clear drag and highlight', async () => {
  const t = new EventTarget();
  const off = installDndSafetyNet(t);
  dragging();
  t.dispatchEvent(ev('dragend'));
  assert.deepEqual([useDnd.getState().drag, useDnd.getState().drop], [null, null]);
  dragging();
  t.dispatchEvent(ev('keydown', { key: 'Escape' }));
  assert.equal(useDnd.getState().drop, null);
  dragging();
  t.dispatchEvent(ev('drop'));
  await tick();
  assert.deepEqual([useDnd.getState().drag, useDnd.getState().drop], [null, null]);
  off();
});

test('a dragover nobody accepted, or leaving the window, clears the highlight; an accepted one keeps it', () => {
  const t = new EventTarget();
  const off = installDndSafetyNet(t);
  dragging();
  const accepted = ev('dragover');
  accepted.preventDefault();
  t.dispatchEvent(accepted);
  assert.ok(useDnd.getState().drop, 'accepted dragover keeps the highlight');
  t.dispatchEvent(ev('dragover'));
  assert.equal(useDnd.getState().drop, null);
  assert.ok(useDnd.getState().drag, 'the drag itself goes on');
  dragging();
  t.dispatchEvent(ev('dragleave', { relatedTarget: {} }));
  assert.ok(useDnd.getState().drop, 'moving between elements keeps it');
  t.dispatchEvent(ev('dragleave', { relatedTarget: null }));
  assert.equal(useDnd.getState().drop, null);
  off();
  clearDnd();
});

const sec = (id: string, notebookId: string) => ({ id, notebookId, name: id, color: '#000', position: 1, parentId: null });
const tree: Tree = {
  notebooks: [{ id: 'nb', workspaceId: 'w', name: 'nb', color: '#000', visibility: 'shared', createdBy: 'me', position: 1 }],
  sections: [sec('app', 'nb'), sec('archive', 'nb')],
  // p1 was in "app" and has been moved into "archive"
  pages: [{ id: 'p1', sectionId: 'archive', title: 'p1', icon: null, kind: 'document', position: 1, updatedAt: '', updatedBy: null }],
};

test('moved open page: the pane stays on the source section while the page stays open', () => {
  const path = '/w/a/p/p1';
  assert.equal(resolveSelection(tree, 'me', path, new URLSearchParams(), undefined, {}).sectionId, 'archive', 'no pin: follows the page');
  const pinned = resolveSelection(tree, 'me', path, new URLSearchParams(), undefined, {}, { pageId: 'p1', sectionId: 'app' });
  assert.deepEqual(pinned, { notebookId: 'nb', sectionId: 'app', pageId: 'p1' });
  // a pin for another page, or for a section that is gone, is ignored
  assert.equal(resolveSelection(tree, 'me', path, new URLSearchParams(), undefined, {}, { pageId: 'zz', sectionId: 'app' }).sectionId, 'archive');
  assert.equal(resolveSelection(tree, 'me', path, new URLSearchParams(), undefined, {}, { pageId: 'p1', sectionId: 'gone' }).sectionId, 'archive');
});
