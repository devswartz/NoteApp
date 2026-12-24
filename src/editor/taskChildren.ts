// Notes under a task, like the lines indented under a OneNote To Do tag.
//
// A `taskRef` block holds optional block content: its children (bullets, numbered lists, paragraphs and nested task
// blocks, which are the task's subtasks). This module has the pure ProseMirror parts, unit-tested in node
// (tests/taskChildren.test.ts):
//   - Tab on the block right after a task moves it into the task's children; Shift+Tab lifts a child back out
//   - Enter on an empty last child leaves the task (like an empty list item leaves its list)
//   - converting lines to tasks keeps each line's sub-points under its new task (convertTransaction)
//   - unwrapping a task keeps its children on the page (a task deleted from the Tasks views)
// Which task a nested task is a subtask of is worked out by the server from where it sits in the page
// (server/taskNotes.ts), so every way a task can move (Tab, drag, paste, undo, a collaborator) is covered.
import { Fragment, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { NodeSelection, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

export const TASK = 'taskRef';
const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);
const ITEMS = new Set(['listItem', 'taskItem']);

/** A block that Tab / Shift+Tab act on: where it starts, the node, and its start resolved (its parent is the container). */
export interface ChildBlock {
  pos: number;
  node: PMNode;
  $pos: ResolvedPos;
}

/**
 * Is this block a line the page hides now ("Show completed tasks" off, ./hideDoneTasks.ts)? Keys that act on "the line
 * above" or "the next line" mean the one on screen, so they pass over hidden ones. Default: nothing is hidden.
 */
export type IsHidden = (node: PMNode, pos: number) => boolean;
export const NONE_HIDDEN: IsHidden = () => false;

/** The nearest shown block before (-1) or after (1) the block starting at `$pos`, in the same container; null when there is none. */
export function shownSibling($pos: ResolvedPos, dir: -1 | 1, hidden: IsHidden = NONE_HIDDEN): { node: PMNode; pos: number } | null {
  const { parent } = $pos;
  let pos = dir === 1 ? $pos.pos + ($pos.nodeAfter?.nodeSize ?? 0) : $pos.pos;
  for (let i = $pos.index() + dir; i >= 0 && i < parent.childCount; i += dir) {
    const node = parent.child(i);
    if (dir === -1) pos -= node.nodeSize;
    if (!hidden(node, pos)) return { node, pos };
    if (dir === 1) pos += node.nodeSize;
  }
  return null;
}

/** Where the caret goes from `at`, down (1) or up (-1): the nearest line or picture that isn't in a hidden task. */
export function shownSelection(doc: PMNode, at: number, dir: -1 | 1, hidden: IsHidden = NONE_HIDDEN): Selection {
  let found: Selection | null = null;
  doc.descendants((n, pos) => {
    if ((dir === 1 && found) || n.isInline || hidden(n, pos)) return false;
    const end = pos + n.nodeSize;
    if (dir === 1 ? end <= at : pos >= at) return false;
    if (dir === 1 ? pos >= at : end <= at) {
      if (n.isTextblock) found = TextSelection.create(doc, dir === 1 ? pos + 1 : end - 1);
      else if (n.isAtom && NodeSelection.isSelectable(n)) found = NodeSelection.create(doc, pos);
    }
    return !n.isTextblock;
  });
  return found ?? Selection.near(doc.resolve(Math.min(at, doc.content.size)), dir);
}

const blockAt = (state: EditorState, pos: number): ChildBlock => {
  const $pos = state.doc.resolve(pos);
  return { pos, node: $pos.nodeAfter!, $pos };
};

/**
 * What Tab would move into a task: the selected block (a task's grip, an image), the line at the cursor, or the
 * whole list when the cursor is on its very first line (where Tab can't nest the item: a list just below a task).
 * Null inside a list otherwise (Tab nests list items) and in code blocks.
 */
export function tabBlock(state: EditorState): ChildBlock | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection) return blockAt(state, sel.from);
  const { $from } = sel;
  if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return null;
  const d = $from.depth;
  if (d < 1) return null;
  if (d >= 3 && ITEMS.has($from.node(d - 1).type.name)) {
    const listDepth = d - 2;
    if ($from.index(d - 1) !== 0 || $from.index(listDepth) !== 0) return null;
    if (listDepth < 1 || ITEMS.has($from.node(listDepth - 1).type.name)) return null; // a nested list
    return blockAt(state, $from.before(listDepth));
  }
  for (let k = d - 1; k > 0; k--) if (ITEMS.has($from.node(k).type.name)) return null; // deeper inside a list item
  return blockAt(state, $from.before(d));
}

/** What Shift+Tab would lift out of a task: the selected block or the line at the cursor, when its parent is a task. */
export function shiftTabBlock(state: EditorState): ChildBlock | null {
  const sel = state.selection;
  const b = sel instanceof NodeSelection ? blockAt(state, sel.from) : sel.$from.depth >= 1 && sel.$from.parent.isTextblock ? blockAt(state, sel.$from.before()) : null;
  return b && b.$pos.parent.type.name === TASK ? b : null;
}

/** Where the selection goes when the block it is in moved from `oldStart` to `newStart` (`shift`: extra offset inside it). */
function moveSelection(tr: Transaction, sel: Selection, oldStart: number, newStart: number, shift = 0) {
  if (sel instanceof NodeSelection && sel.from === oldStart) {
    tr.setSelection(NodeSelection.create(tr.doc, newStart));
    return;
  }
  const map = (p: number) => Math.max(0, Math.min(tr.doc.content.size, newStart + (p - oldStart) + (p > oldStart ? shift : 0)));
  const $a = tr.doc.resolve(map(sel.anchor));
  const $h = tr.doc.resolve(map(sel.head));
  tr.setSelection($a.parent.inlineContent && $h.parent.inlineContent ? TextSelection.between($a, $h) : Selection.near($h));
}

/**
 * Tab: move `block` into the task just above it on screen, as its last child (hidden tasks in between stay where they
 * are, below it). A list joins a list of the same kind that ends the task's children. False when the block above isn't
 * a task.
 */
export function indentIntoTask(state: EditorState, block: ChildBlock | null, dispatch?: (tr: Transaction) => void, hidden: IsHidden = NONE_HIDDEN): boolean {
  if (!block) return false;
  const { $pos, node, pos } = block;
  const above = shownSibling($pos, -1, hidden);
  if (!above) return false;
  const task = above.node;
  if (task.type.name !== TASK || !task.type.validContent(task.content.append(Fragment.from(node)))) return false;
  if (!dispatch) return true;
  const insertAt = above.pos + task.nodeSize - 1; // the end of the task's content
  const tr = state.tr.delete(pos, pos + node.nodeSize).insert(insertAt, node);
  const last = task.lastChild;
  const join = !(state.selection instanceof NodeSelection) && !!last && LISTS.has(node.type.name) && last.type === node.type;
  if (join) tr.join(insertAt);
  moveSelection(tr, state.selection, pos, insertAt, join ? -2 : 0);
  dispatch(tr.scrollIntoView());
  return true;
}

/** Shift+Tab (and Enter on an empty last child): move `block` out of its task, to just after the task. */
export function liftOutOfTask(state: EditorState, block: ChildBlock | null, dispatch?: (tr: Transaction) => void): boolean {
  if (!block) return false;
  const { $pos, node, pos } = block;
  if ($pos.parent.type.name !== TASK) return false;
  const taskDepth = $pos.depth;
  const container = $pos.node(taskDepth - 1);
  const at = $pos.index(taskDepth - 1) + 1;
  if (!container.canReplaceWith(at, at, node.type)) return false;
  if (!dispatch) return true;
  const taskEnd = $pos.after(taskDepth);
  const tr = state.tr.insert(taskEnd, node).delete(pos, pos + node.nodeSize);
  moveSelection(tr, state.selection, pos, taskEnd - node.nodeSize);
  dispatch(tr.scrollIntoView());
  return true;
}

/** Enter on an empty paragraph that is a task's last (shown) child: leave the task (the line moves out, below it). */
export function exitEmptyLastChild(state: EditorState, dispatch?: (tr: Transaction) => void, hidden: IsHidden = NONE_HIDDEN): boolean {
  const { selection } = state;
  if (!selection.empty || !(selection instanceof TextSelection)) return false;
  const { $from } = selection;
  if ($from.depth < 2 || $from.parent.type.name !== 'paragraph' || $from.parent.content.size) return false;
  const task = $from.node(-1);
  if (task.type.name !== TASK) return false;
  const line = blockAt(state, $from.before());
  if (shownSibling(line.$pos, 1, hidden)) return false;
  return liftOutOfTask(state, line, dispatch);
}

/** The depth of the task whose first line the cursor's line is (its first child, or the first line of its first list), or -1. */
export function firstLineOfTask($from: ResolvedPos): number {
  for (let d = $from.depth - 1; d > 0; d--) {
    if ($from.index(d) !== 0) return -1;
    if ($from.node(d).type.name === TASK) return d;
  }
  return -1;
}

/**
 * Nested task blocks whose task is gone (`goneTitle` gives its last title, or undefined for a task that still
 * exists) become plain lines: a paragraph with the title, then the notes that were under it.
 */
export function plainGoneTasks(content: Fragment, goneTitle: (id: string) => string | undefined): Fragment {
  const out: PMNode[] = [];
  content.forEach((n) => {
    if (n.isTextblock || n.isLeaf) {
      out.push(n);
      return;
    }
    const kids = plainGoneTasks(n.content, goneTitle);
    const title = n.type.name === TASK ? goneTitle(String(n.attrs.taskId)) : undefined;
    if (title === undefined) out.push(n.copy(kids));
    else {
      const para = n.type.schema.nodes.paragraph;
      if (title) out.push(para.create(null, n.type.schema.text(title)));
      kids.forEach((k) => out.push(k));
    }
  });
  return Fragment.fromArray(out);
}

/**
 * Replace the task at `pos` with its children (nothing when it has none): its notes stay on the page. Subtasks in
 * them that were deleted with it (`goneTitle`) stay as plain lines.
 */
export function unwrapTask(tr: Transaction, pos: number, lead: PMNode[] = [], goneTitle?: (id: string) => string | undefined): Transaction {
  const node = tr.doc.nodeAt(pos);
  if (!node || node.type.name !== TASK) return tr;
  const keep = Fragment.fromArray(lead).append(goneTitle ? plainGoneTasks(node.content, goneTitle) : node.content);
  return keep.size ? tr.replaceWith(pos, pos + node.nodeSize, keep) : tr.delete(pos, pos + node.nodeSize);
}

/**
 * The task a line belongs with, for "Add checklist": the innermost task whose notes it is in, else the task just
 * above it on screen. Its position, or -1.
 */
export function taskNear($pos: ResolvedPos, hidden: IsHidden = NONE_HIDDEN): number {
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === TASK) return $pos.before(d);
  if ($pos.depth < 1) return -1;
  const $line = $pos.doc.resolve($pos.before($pos.depth));
  const above = shownSibling($line, -1, hidden);
  return above?.node.type.name === TASK ? above.pos : -1;
}

/**
 * Put an empty plain checklist at the top of a task's notes (its items are never tasks: a packing list under "Pack
 * for the trip"), with the caret in its first item. False when the schema has no checklists.
 */
export function addChecklistToTask(tr: Transaction, taskPos: number): boolean {
  const { schema } = tr.doc.type;
  const task = tr.doc.nodeAt(taskPos);
  const { taskList, taskItem, paragraph } = schema.nodes;
  if (!task || task.type.name !== TASK || !taskList || !taskItem) return false;
  tr.insert(taskPos + 1, taskList.create(null, taskItem.create({ checked: false }, paragraph.create())));
  tr.setSelection(TextSelection.create(tr.doc, taskPos + 4));
  return true;
}

/** Creates a task for a converted line; returns its id, or null to leave the line as it is. */
export type MakeTask = (title: string, done: boolean) => string | null;

/**
 * Turn the line at the cursor, or every line in the selection, into tasks, keeping each line's sub-points (the rest of
 * its list item: nested bullets, paragraphs) as the new task's children, exactly as they were. A line inside a list
 * becomes a task where it is: a list splits around it, and one nested in another item stays nested there. Checked
 * checklist items become done tasks. Images, tables, code and other blocks in a selection are kept as they are.
 * Tasks are only created once the result is known to fit (`makeTask` is called for real only then).
 */
export function convertTransaction(state: EditorState, makeTask: MakeTask): { tr: Transaction; ids: string[] } | null {
  const { selection, doc, schema } = state;
  const taskType = schema.nodes[TASK];
  if (!taskType) return null;
  const { $from, $to } = selection;
  const single = selection.empty || $from.sameParent($to);
  let from: number;
  let to: number;
  if (single) {
    if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock' || $from.depth < 1) return null;
    const d = $from.depth;
    const inItem = d >= 3 && ITEMS.has($from.node(d - 1).type.name) && $from.index(d - 1) === 0;
    from = $from.before(inItem ? d - 2 : d);
    to = $from.after(inItem ? d - 2 : d);
  } else {
    let d = $from.sharedDepth(selection.to);
    while (d > 0 && (LISTS.has($from.node(d).type.name) || ITEMS.has($from.node(d).type.name) || $from.node(d).isTextblock)) d--;
    from = $from.before(d + 1);
    to = $to.after(d + 1);
  }
  const selFrom = selection.from;
  const selTo = selection.to;
  const overlaps = (pos: number, node: PMNode) => pos < selTo && pos + node.nodeSize > selFrom;
  // In a selection inside one line, that line (even when the selection is empty or the line too).
  const overlapsLine = (pos: number, node: PMNode) => (single ? pos < Math.max(selTo, selFrom + 1) && pos + node.nodeSize > selFrom : overlaps(pos, node));

  const build = (make: MakeTask) => {
    const ids: string[] = [];
    /** A task for a line (its id made before its notes', so ids come in document order), or null to keep the line. */
    const task = (text: string, done: boolean, notes: () => PMNode[]): PMNode | null => {
      const title = text.trim();
      if (!title && !single) return null;
      const id = make(title, done);
      if (!id) return null;
      ids.push(id);
      return taskType.create({ taskId: id }, Fragment.fromArray(notes()));
    };
    const rebuild = (node: PMNode, pos: number): PMNode[] => {
      if (!overlapsLine(pos, node)) return [node];
      const name = node.type.name;
      // A task in the selection stays as it is, notes and all: only lines selected on their own (the selection
      // inside a task's notes) become subtasks.
      if (name === TASK) return [node];
      if (LISTS.has(name)) return fromList(node, pos);
      if (node.isTextblock && name !== 'codeBlock') {
        const t = task(node.textContent, false, () => []);
        return [t ?? node];
      }
      return [node]; // quotes, callouts, toggles, tables, images: as they are
    };
    const children = (node: PMNode, pos: number, skipFirst = false): PMNode[] => {
      const out: PMNode[] = [];
      node.forEach((c, offset, i) => out.push(...(skipFirst && i === 0 ? [] : rebuild(c, pos + 1 + offset))));
      return out;
    };
    /** A list: its selected items become tasks (with their sub-points); runs of the others stay lists of its kind. */
    const fromList = (list: PMNode, pos: number): PMNode[] => {
      const out: PMNode[] = [];
      let keep: PMNode[] = [];
      let converted = false;
      const flush = () => {
        if (!keep.length) return;
        // Numbers carry on after a converted item (smartLists' `continued`), as when an item is lifted out.
        const attrs = converted && list.type.name === 'orderedList' && 'continued' in list.attrs ? { ...list.attrs, start: 1, continued: true } : list.attrs;
        out.push(list.type.create(attrs, keep));
        keep = [];
      };
      list.forEach((item, offset) => {
        const itemPos = pos + 1 + offset;
        if (!overlapsLine(itemPos, item)) {
          keep.push(item);
          return;
        }
        const first = item.firstChild;
        if (first?.isTextblock && overlapsLine(itemPos + 1, first)) {
          // Its sub-points come along exactly as they are, never as tasks of their own (a 25-item packing list under
          // "Pack for the trip" stays a checklist), even when the selection covers them too.
          const rest: PMNode[] = [];
          item.forEach((c, _o, i) => i > 0 && rest.push(c));
          const t = task(first.textContent, item.type.name === 'taskItem' && !!item.attrs.checked, () => rest);
          if (t) {
            flush();
            out.push(t);
            converted = true;
            return;
          }
          keep.push(item.copy(Fragment.fromArray([first, ...children(item, itemPos, true)]))); // an empty line: its sub-points may still convert
          return;
        }
        keep.push(item.copy(Fragment.fromArray(children(item, itemPos))));
      });
      flush();
      return out;
    };
    const $start = doc.resolve(from);
    const parent = $start.parent;
    const startIndex = $start.index();
    const out: PMNode[] = [];
    let i = startIndex;
    for (let pos = from; pos < to; i++) {
      const child = parent.child(i);
      out.push(...rebuild(child, pos));
      pos += child.nodeSize;
    }
    return { out, ids, parent, startIndex, endIndex: i };
  };

  // Dry run first: no task is created unless the converted blocks fit where they go.
  let n = 0;
  const dry = build(() => `dry-${n++}`);
  if (!dry.ids.length || !dry.parent.canReplace(dry.startIndex, dry.endIndex, Fragment.fromArray(dry.out))) return null;
  try {
    for (const node of dry.out) node.check();
  } catch {
    return null;
  }
  const real = build(makeTask);
  if (!real.ids.length) return null;
  const tr = state.tr.replaceWith(from, to, real.out);
  return { tr: tr.scrollIntoView(), ids: real.ids };
}

/** The selection follows the moved task when it was in it (or on it); otherwise it stays where it was. */
function placeSelection(tr: Transaction, sel: Selection, oldStart: number, size: number, newStart: number) {
  if (sel.from >= oldStart && sel.to <= oldStart + size) moveSelection(tr, sel, oldStart, newStart);
  else tr.setSelection(Selection.near(tr.doc.resolve(Math.min(tr.mapping.map(sel.head), tr.doc.content.size))));
}

/**
 * Tab in a task's title: one level in, under the line just above on screen (never a hidden task). Below a task it becomes that task's last child (a
 * subtask); below a list it goes under the list's last item. False when there's nothing above to go under (the first
 * line, or right under the text of the bullet it is already in).
 */
export function indentTask(state: EditorState, pos: number, dispatch?: (tr: Transaction) => void, hidden: IsHidden = NONE_HIDDEN): boolean {
  const block = blockAt(state, pos);
  if (block.node?.type.name !== TASK) return false;
  const { $pos, node } = block;
  const above = shownSibling($pos, -1, hidden);
  if (!above) return false;
  const prev = above.node;
  if (prev.type.name === TASK) return indentIntoTask(state, block, dispatch, hidden);
  if (!LISTS.has(prev.type.name) || !prev.lastChild) return false;
  const item = prev.lastChild;
  if (!item.type.validContent(item.content.append(Fragment.from(node)))) return false;
  if (!dispatch) return true;
  const insertAt = above.pos + prev.nodeSize - 2; // the end of the list's last item (before its closing token and the list's)
  const tr = state.tr.delete(pos, pos + node.nodeSize).insert(insertAt, node);
  placeSelection(tr, state.selection, pos, node.nodeSize, insertAt);
  dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Shift+Tab (and Backspace at the start of its title) in a nested task: one level out. Out of a task's notes it goes
 * just below that task; out of a bullet's item it goes just below the item, splitting the list there (the lines that
 * were under it in the item come along as its notes; hidden tasks among them stay in the item). False at the top level.
 */
export function outdentTask(state: EditorState, pos: number, dispatch?: (tr: Transaction) => void, hidden: IsHidden = NONE_HIDDEN): boolean {
  const block = blockAt(state, pos);
  if (block.node?.type.name !== TASK) return false;
  const { $pos, node } = block;
  const parent = $pos.parent;
  if (parent.type.name === TASK) return liftOutOfTask(state, block, dispatch);
  if (!ITEMS.has(parent.type.name) || $pos.depth < 2) return false;
  const itemDepth = $pos.depth;
  const listDepth = itemDepth - 1;
  const list = $pos.node(listDepth);
  const container = $pos.node(listDepth - 1);
  const i = $pos.index();
  const k = $pos.index(listDepth);
  const tail: PMNode[] = [];
  const stay: PMNode[] = [];
  parent.forEach((c, offset, j) => j > i && (hidden(c, $pos.start() + offset) ? stay : tail).push(c));
  const keepItem = parent.copy(parent.content.cut(0, $pos.parentOffset).append(Fragment.fromArray(stay)));
  const task = node.copy(node.content.append(Fragment.fromArray(tail)));
  const before: PMNode[] = [];
  const after: PMNode[] = [];
  list.forEach((it, _o, j) => (j < k ? before.push(it) : j > k ? after.push(it) : undefined));
  before.push(keepItem);
  const out: PMNode[] = [list.copy(Fragment.fromArray(before)), task];
  if (after.length) {
    const attrs = list.type.name === 'orderedList' && 'continued' in list.attrs ? { ...list.attrs, start: 1, continued: true } : list.attrs;
    out.push(list.type.create(attrs, after));
  }
  const li = $pos.index(listDepth - 1);
  const frag = Fragment.fromArray(out);
  if (!container.canReplace(li, li + 1, frag)) return false;
  try {
    for (const n of out) n.check();
  } catch {
    return false;
  }
  if (!dispatch) return true;
  const listPos = $pos.before(listDepth);
  const tr = state.tr.replaceWith(listPos, listPos + list.nodeSize, frag);
  const newTaskPos = listPos + out[0].nodeSize;
  placeSelection(tr, state.selection, pos, node.nodeSize, newTaskPos);
  dispatch(tr.scrollIntoView());
  return true;
}
