// Keyboard alternative to dragging blocks: Alt+Shift+↑ / Alt+Shift+↓ moves the block
// at the cursor (or the selected block, e.g. an image or a task) up or down past its
// neighbour. Inside a list, the list item moves within its list; elsewhere the
// top-level block moves. Tasks the page hides (completed ones, ./hideDoneTasks.ts) don't count: one
// step is always one step on screen.
import { Extension } from '@tiptap/core';
import { NodeSelection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { hiddenIn } from './hiddenLines.ts';
import { NONE_HIDDEN, shownSibling, type IsHidden } from './taskChildren.ts';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    blockMove: {
      moveBlockUp: () => ReturnType;
      moveBlockDown: () => ReturnType;
    };
  }
}

const ITEMS = new Set(['listItem', 'taskItem']);

/**
 * The block to move: the innermost list item around the selection, or a line of the notes under a task (it moves
 * among them), else the top-level block. A task moves with the notes under it.
 */
export function movableBlock(state: EditorState): { depth: number } | null {
  const { $from } = state.selection;
  if (state.selection instanceof NodeSelection && $from.depth === 0) return { depth: 1 };
  for (let d = $from.depth; d > 0; d--) if (ITEMS.has($from.node(d).type.name) || $from.node(d - 1).type.name === 'taskRef') return { depth: d };
  return $from.depth >= 1 ? { depth: 1 } : state.selection instanceof NodeSelection ? { depth: 1 } : null;
}

export function moveBlock(state: EditorState, dir: -1 | 1, dispatch?: (tr: Transaction) => void, hidden: IsHidden = NONE_HIDDEN): boolean {
  const sel = state.selection;
  const target = movableBlock(state);
  if (!target) return false;
  // For a node selection (a task, an image), the node itself is the block, wherever it is.
  const isNode = sel instanceof NodeSelection;
  const $pos = sel.$from;
  const depth = isNode ? $pos.depth + 1 : target.depth;
  const node = isNode ? sel.node : $pos.node(depth);
  const start = isNode ? sel.from : $pos.before(depth);
  const other = shownSibling(state.doc.resolve(start), dir, hidden);
  if (!other) return false;
  if (!dispatch) return true;

  const offsetInBlock = sel.from - start;
  const tr = state.tr;
  if (dir === -1) {
    const otherStart = other.pos;
    tr.delete(start, start + node.nodeSize).insert(otherStart, node);
    restore(tr, sel, otherStart, offsetInBlock);
  } else {
    const otherEnd = other.pos + other.node.nodeSize;
    tr.insert(otherEnd, node).delete(start, start + node.nodeSize);
    restore(tr, sel, otherEnd - node.nodeSize, offsetInBlock);
  }
  dispatch(tr.scrollIntoView());
  return true;
}

function restore(tr: Transaction, sel: EditorState['selection'], newStart: number, offset: number) {
  if (sel instanceof NodeSelection) {
    tr.setSelection(NodeSelection.create(tr.doc, newStart + offset));
  } else {
    const pos = Math.min(newStart + offset, tr.doc.content.size);
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos)));
  }
}

export const BlockMove = Extension.create({
  name: 'blockMove',
  addCommands() {
    return {
      moveBlockUp:
        () =>
        ({ state, dispatch, view }) =>
          moveBlock(state, -1, dispatch, hiddenIn(view)),
      moveBlockDown:
        () =>
        ({ state, dispatch, view }) =>
          moveBlock(state, 1, dispatch, hiddenIn(view)),
    };
  },
  addKeyboardShortcuts() {
    return {
      'Alt-Shift-ArrowUp': () => this.editor.commands.moveBlockUp(),
      'Alt-Shift-ArrowDown': () => this.editor.commands.moveBlockDown(),
    };
  },
});
