// Dragging a line (a task, a paragraph, a list line, any block) to another place in the same box: the pure ProseMirror part.
// The rules are written down in docs/design/drag-drop-rules.md (the native apps follow the same ones). In short:
//   - The page is a column of ROWS (a list line, a task's own line, any other block). The pointer's height alone picks the
//     gap between two rows: the gap above the row it is over (top half) or below it (bottom half). Its x plays no part in that.
//   - At a gap, the dragged line can only go to a few places (SPOTS) that keep the outline intact: one deeper than the row
//     above (its child: a sub-point, a note or subtask of a task), the same level, or shallower, up to the parents that end
//     there, but never shallower than the row below (that would take the rows below away from their parent).
//   - lineDrop.ts measures each spot's indent on screen and lets the pointer's x choose among them (it snaps).
// A list line keeps its list's type: put where only a whole list fits, it gets a list of its own type (joining an adjacent one
// when the spot is inside that list). A task is never made into a list item: in the middle of a list it goes under a list line.
// Which task a nested task is a subtask of is worked out by the server from where it sits (server/taskNotes.ts), exactly as
// for Tab, so the parent link follows the drop. Pure ProseMirror: tests/lineDrop.test.ts runs it in node.
import { Fragment, type Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);
const ITEMS = new Set(['listItem', 'taskItem']);
export const TASK = 'taskRef';

/** One row of the page: where its node starts, the node, and the end of its own line (where its children start, if any). */
export interface LineRow {
  pos: number;
  node: PMNode;
  lineEnd: number;
}

/** The rows of a document, top to bottom. List lines and tasks are rows and so are the rows nested in them; any other block is one row. */
export function lineRows(doc: PMNode): LineRow[] {
  const rows: LineRow[] = [];
  const walk = (parent: PMNode, start: number, skipFirst: boolean) => {
    parent.forEach((child, offset, i) => {
      if (skipFirst && i === 0) return;
      const pos = start + offset;
      if (LISTS.has(child.type.name)) {
        child.forEach((item, io) => {
          const at = pos + 1 + io;
          if (!ITEMS.has(item.type.name) || !item.firstChild) return;
          rows.push({ pos: at, node: item, lineEnd: at + 1 + item.firstChild.nodeSize });
          walk(item, at + 1, true);
        });
      } else if (child.type.name === TASK) {
        rows.push({ pos, node: child, lineEnd: pos + 1 });
        walk(child, pos + 1, false);
      } else rows.push({ pos, node: child, lineEnd: pos + child.nodeSize });
    });
  };
  walk(doc, 0, false);
  return rows;
}

/** What is being dragged: its node and range, the list around it (list lines), and the range that leaves with it. */
export interface LineSource {
  from: number;
  to: number;
  node: PMNode;
  list: PMNode | null;
  removeFrom: number;
  removeTo: number;
}

/** The dragged line, from the selection the drag made (a node selection; a list line's first paragraph counts as the line). */
export function lineSource(state: EditorState): LineSource | null {
  const sel = state.selection;
  if (!(sel instanceof NodeSelection) || !sel.node.isBlock) return null;
  let from = sel.from;
  let node = sel.node;
  let $from = sel.$from;
  if ($from.depth > 0 && ITEMS.has($from.parent.type.name) && $from.index() === 0) {
    from = $from.before();
    node = $from.parent;
    $from = state.doc.resolve(from);
  }
  const to = from + node.nodeSize;
  const list = ITEMS.has(node.type.name) ? $from.parent : null;
  // The only line of its list: the whole list goes, not just the line.
  const sole = !!list && list.childCount === 1 && $from.depth > 0;
  // The only block of the document can't leave (there would be nothing left to drop next to).
  if ($from.depth === 0 && state.doc.childCount === 1) return null;
  return { from, to, node, list, removeFrom: sole ? $from.before() : from, removeTo: sole ? $from.after() : to };
}

/** A place the line can go at a gap: a position in the document without the line, and the list to wrap it in (if needed). */
export interface DropSpot {
  pos: number;
  /** A list line going where only a list fits: a new list of this type and these attributes around it. */
  wrap: { type: PMNode['type']; attrs: PMNode['attrs'] } | null;
}

/** The document with the dragged line taken out (positions of spots refer to it). */
export function withoutSource(state: EditorState, src: LineSource): Transaction {
  return state.tr.delete(src.removeFrom, src.removeTo);
}

/**
 * The spots at the gap between the rows `above` and `below` (either may be missing: the top or the bottom of the box). `removed` is
 * withoutSource(); rows come from the original document. Ordered as in the document: deepest under `above` first.
 */
export function dropSpots(removed: Transaction, src: LineSource, above: LineRow | null, below: LineRow | null): DropSpot[] {
  const doc = removed.doc;
  const a = above ? removed.mapping.map(above.lineEnd) : 0;
  const b = below ? removed.mapping.map(below.pos) : doc.content.size;
  const out: DropSpot[] = [];
  for (let p = a; p <= b; p++) {
    const $p = doc.resolve(p);
    const parent = $p.parent;
    if (parent.inlineContent || parent.type.spec.code) continue;
    const index = $p.index();
    if (parent.canReplaceWith(index, index, src.node.type)) out.push({ pos: p, wrap: null });
    else if (src.list && parent.canReplaceWith(index, index, src.list.type)) {
      // A new list of the line's own type; a numbered one starts at 1 (its numbers don't continue from anywhere here).
      const attrs = src.list.type.name === 'orderedList' ? { ...src.list.attrs, start: 1, continued: false } : src.list.attrs;
      out.push({ pos: p, wrap: { type: src.list.type, attrs } });
    }
  }
  return out;
}

/** The transaction that moves the dragged line to `spot` (null when that leaves the document as it was). */
export function dropLineTransaction(state: EditorState, src: LineSource, spot: DropSpot): Transaction | null {
  const tr = withoutSource(state, src);
  const content = spot.wrap ? spot.wrap.type.create(spot.wrap.attrs, Fragment.from(src.node)) : src.node;
  try {
    tr.insert(spot.pos, content);
  } catch {
    return null;
  }
  if (tr.doc.eq(state.doc)) return null;
  const at = spot.pos + (spot.wrap ? 1 : 0);
  tr.setSelection(NodeSelection.create(tr.doc, at));
  return tr.scrollIntoView().setMeta('uiEvent', 'drop');
}

/** What the line becomes at a spot, for the hint beside the indicator: a subtask (or a task's note), a list line's child, or nothing special. */
export interface SpotContext {
  /** The task it goes under (nearest task around the spot). */
  taskId: string | null;
  /** The list line it goes under: its text (nearest list line around the spot, inside that task if any). */
  item: string | null;
}

export function spotContext(removed: Transaction, spot: DropSpot): SpotContext {
  const $p = removed.doc.resolve(spot.pos);
  let item: string | null = null;
  for (let d = $p.depth; d > 0; d--) {
    const n = $p.node(d);
    if (n.type.name === TASK) return { taskId: (n.attrs.taskId as string) ?? null, item };
    if (item === null && ITEMS.has(n.type.name)) item = n.firstChild?.textContent ?? '';
  }
  return { taskId: null, item };
}
