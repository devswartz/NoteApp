// Dragging a line (src/editor/lineDropCore.ts): the places a line can go at a gap keep the outline intact, a task never becomes a
// list item, and a list line keeps its list's type. Rules: docs/design/drag-drop-rules.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Schema, type Node as PMNode } from '@tiptap/pm/model';
import { EditorState, NodeSelection } from '@tiptap/pm/state';
import { dropLineTransaction, dropSpots, lineRows, lineSource, spotContext, withoutSource } from '../src/editor/lineDropCore.ts';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    text: {},
    bulletList: { group: 'block', content: 'listItem+' },
    orderedList: { group: 'block', content: 'listItem+', attrs: { start: { default: 1 }, continued: { default: false } } },
    listItem: { content: 'paragraph block*' },
    taskRef: { group: 'block', content: 'block*', attrs: { taskId: { default: null } } },
  },
});
const n = schema.nodes;
const p = (t: string) => n.paragraph.create(null, t ? schema.text(t) : null);
const li = (t: string, ...kids: PMNode[]) => n.listItem.create(null, [p(t), ...kids]);
const ul = (...items: PMNode[]) => n.bulletList.create(null, items);
const ol = (...items: PMNode[]) => n.orderedList.create({ start: 1 }, items);
const task = (id: string, ...kids: PMNode[]) => n.taskRef.create({ taskId: id }, kids);

/** The document as lines: "- text" for list lines, "[id]" for tasks, two spaces per level. */
function shape(doc: PMNode): string[] {
  const out: string[] = [];
  const walk = (node: PMNode, depth: number) =>
    node.forEach((c) => {
      if (c.type.name === 'paragraph') out.push(`${'  '.repeat(depth)}${c.textContent}`);
      else if (c.type.name === 'taskRef') {
        out.push(`${'  '.repeat(depth)}[${c.attrs.taskId}]`);
        walk(c, depth + 1);
      } else if (c.type.name === 'bulletList' || c.type.name === 'orderedList')
        c.forEach((item) => {
          out.push(`${'  '.repeat(depth)}${c.type.name === 'orderedList' ? '1.' : '-'} ${item.firstChild!.textContent}`);
          item.forEach((k, _o, i) => i > 0 && walk(n.doc.create(null, k), depth + 1));
        });
    });
  walk(doc, 0);
  return out;
}

const label = (r: { node: PMNode }) => (r.node.type.name === 'taskRef' ? `[${r.node.attrs.taskId}]` : r.node.firstChild?.textContent ?? r.node.textContent);

/** Select the row labelled `what` and list the shapes for every spot in the gap below the row labelled `under`. */
function spots(doc: PMNode, what: string, under: string) {
  const rows = lineRows(doc);
  const src = rows.find((r) => label(r) === what)!;
  let state = EditorState.create({ doc, schema });
  state = state.apply(state.tr.setSelection(NodeSelection.create(doc, src.pos)));
  const source = lineSource(state)!;
  const rest = rows.filter((r) => r.pos < source.removeFrom || r.pos >= source.removeTo);
  const i = rest.findIndex((r) => label(r) === under);
  const removed = withoutSource(state, source);
  return dropSpots(removed, source, rest[i], rest[i + 1] ?? null).map((spot) => ({
    shape: shape(dropLineTransaction(state, source, spot)?.doc ?? doc),
    ctx: spotContext(removed, spot),
  }));
}

test('rows: list lines, tasks and their notes are rows of their own', () => {
  const doc = n.doc.create(null, [p('Intro'), ul(li('One', ul(li('Sub'))), li('Two')), task('t1', p('note'))]);
  assert.deepEqual(lineRows(doc).map(label), ['Intro', 'One', 'Sub', 'Two', '[t1]', 'note']);
});

test('a task dropped between two bullets goes under the bullet above: the list stays one list', () => {
  const doc = n.doc.create(null, [task('t1'), ul(li('A'), li('B'), li('C'))]);
  const got = spots(doc, '[t1]', 'B');
  assert.equal(got.length, 1, 'only one place: a task is never a list item');
  assert.deepEqual(got[0].shape, ['- A', '- B', '  [t1]', '- C']);
  assert.deepEqual(got[0].ctx, { taskId: null, item: 'B' });
});

test('a bullet between two bullets: its own level or a sub-point of the one above', () => {
  const doc = n.doc.create(null, [ul(li('A'), li('B'), li('C'), li('D'))]);
  const got = spots(doc, 'D', 'B').map((s) => s.shape);
  assert.deepEqual(got, [
    ['- A', '- B', '  - D', '- C'],
    ['- A', '- B', '- D', '- C'],
  ]);
});

test('at the end of a branch: deeper, the same level, or shallower up to the parents, never shallower than the row below', () => {
  const doc = n.doc.create(null, [ul(li('One', ul(li('Sub', ul(li('Deep'))))), li('Two')), p('Moved')]);
  const got = spots(doc, 'Moved', 'Deep').map((s) => s.shape);
  // A paragraph goes in as a note line under a list line (it keeps its type): under Deep, Sub or One; not between One and Two.
  assert.deepEqual(got, [
    ['- One', '  - Sub', '    - Deep', '      Moved', '- Two'],
    ['- One', '  - Sub', '    - Deep', '    Moved', '- Two'],
    ['- One', '  - Sub', '    - Deep', '  Moved', '- Two'],
  ]);
});

test('a task dropped under a task becomes its subtask; under the task’s notes too', () => {
  const doc = n.doc.create(null, [task('parent', p('note')), task('child')]);
  const got = spots(doc, '[child]', 'note');
  assert.deepEqual(
    got.map((s) => s.shape),
    [
      ['[parent]', '  note', '  [child]'],
      ['[parent]', '  note', '[child]'],
    ],
  );
  assert.equal(got[0].ctx.taskId, 'parent');
  assert.equal(got[1].ctx.taskId, null);
});

test('a numbered line dropped between paragraphs gets a numbered list of its own', () => {
  const doc = n.doc.create(null, [ol(li('One'), li('Two')), p('First'), p('Second')]);
  const got = spots(doc, 'Two', 'First').map((s) => s.shape);
  assert.deepEqual(got, [['1. One', 'First', '1. Two', 'Second']]);
});

test('the only line of a list takes its list with it; the box’s only block can’t be dragged', () => {
  const doc = n.doc.create(null, [ul(li('Solo')), p('After')]);
  const got = spots(doc, 'Solo', 'After').map((s) => s.shape);
  assert.deepEqual(got, [['After', '- Solo']]);
  const single = n.doc.create(null, [p('Only')]);
  let state = EditorState.create({ doc: single, schema });
  state = state.apply(state.tr.setSelection(NodeSelection.create(single, 0)));
  assert.equal(lineSource(state), null);
});
