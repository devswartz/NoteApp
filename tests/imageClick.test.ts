// A click beside a picture puts the caret after it; typing or Enter there keeps the picture (src/editor/imageClick.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Schema, type Node } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { GapCursor } from '@tiptap/pm/gapcursor';
import { createParagraphNear } from '@tiptap/pm/commands';
import { selectionAfterImage } from '../src/editor/imageClick.ts';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    image: { group: 'block', atom: true, selectable: true, attrs: { src: { default: null } } },
    text: {},
  },
});
const p = (t = '') => schema.node('paragraph', null, t ? [schema.text(t)] : []);
const img = () => schema.node('image', { src: '/uploads/sample.png' });
const lines = (doc: Node) => doc.content.content.map((n) => (n.type.name === 'image' ? '[image]' : n.textContent));

/** The state after a click beside the first image. */
function clickBeside(doc: Node) {
  let imagePos = -1;
  doc.forEach((n, off) => {
    if (imagePos < 0 && n.type.name === 'image') imagePos = off;
  });
  return EditorState.create({ doc, selection: selectionAfterImage(doc, imagePos) });
}
const type = (s: EditorState, text: string) => s.apply(s.tr.insertText(text));

test('image last in the box: a gap cursor after it, and typing adds a line after the picture', () => {
  const s = clickBeside(schema.node('doc', null, [p('Before the image'), img()]));
  assert.ok(s.selection instanceof GapCursor);
  assert.equal(s.selection.from, s.doc.content.size);
  let next = type(s, 'A');
  next = type(next, 'fter the image');
  assert.deepEqual(lines(next.doc), ['Before the image', '[image]', 'After the image']);
  assert.ok(next.selection instanceof TextSelection);
});

test('image last in the box: Enter starts one new line under it', () => {
  const s = clickBeside(schema.node('doc', null, [p('Before the image'), img()]));
  let next = s;
  assert.ok(createParagraphNear(s, (tr) => (next = s.apply(tr))));
  next = type(next, 'New line');
  assert.deepEqual(lines(next.doc), ['Before the image', '[image]', 'New line']);
});

test('an empty line after the image: the caret goes into it', () => {
  const s = clickBeside(schema.node('doc', null, [img(), p(), p('Below')]));
  assert.ok(s.selection instanceof TextSelection);
  assert.deepEqual(lines(type(s, 'Hi').doc), ['[image]', 'Hi', 'Below']);
});

test('text after the image: typing starts a new line between them, nothing is replaced', () => {
  const s = clickBeside(schema.node('doc', null, [img(), p('Below')]));
  assert.ok(s.selection instanceof GapCursor);
  assert.deepEqual(lines(type(s, 'Hi').doc), ['[image]', 'Hi', 'Below']);
});
