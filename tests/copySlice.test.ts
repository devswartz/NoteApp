// Right-click Copy of part of a line (src/editor/copySlice.ts): the selection goes on the clipboard as an open slice,
// like Ctrl+C, so pasting it in the middle of another line adds the words there and does not split the line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Schema, type Node as PMNode } from '@tiptap/pm/model';
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { inlineCopySlice } from '../src/editor/copySlice.ts';

// The editor's node names, with just what these tests need.
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    text: { group: 'inline' },
    image: { group: 'inline', inline: true, attrs: { src: { default: '' } } },
    bulletList: { group: 'block', content: 'listItem+' },
    listItem: { content: 'paragraph block*' },
  },
  marks: { bold: {} },
});
const n = schema.nodes;
const bold = schema.marks.bold!.create();
const p = (...c: (string | PMNode)[]) => n.paragraph!.create(null, c.map((x) => (typeof x === 'string' ? schema.text(x) : x)));
const ul = (...items: string[]) => n.bulletList!.create(null, items.map((t) => n.listItem!.create(null, [p(t)])));
const doc = (...blocks: PMNode[]) => n.doc!.create(null, blocks);

/** Position of `text` in the first textblock that has it, plus `offset`. */
function at(d: PMNode, text: string, offset = 0): number {
  let found = -1;
  d.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isTextblock && node.textContent.includes(text)) found = pos + 1 + node.textContent.indexOf(text) + offset;
    return true;
  });
  assert.ok(found >= 0, `no "${text}"`);
  return found;
}
const pick = (d: PMNode, text: string) => TextSelection.create(d, at(d, text), at(d, text, text.length));
/** `target` after pasting `slice` with the caret just before `before`. */
function pasteBefore(target: PMNode, before: string, slice: NonNullable<ReturnType<typeof inlineCopySlice>>): PMNode {
  const state = EditorState.create({ doc: target, selection: TextSelection.create(target, at(target, before)) });
  return state.tr.replaceSelection(slice).doc;
}

test('part of a paragraph is copied as an open slice and pastes inside a line', () => {
  const src = doc(p('one two three four'));
  const slice = inlineCopySlice(pick(src, 'two three'));
  assert.ok(slice, 'an inline copy');
  assert.equal(slice.openStart, 1);
  assert.equal(slice.openEnd, 1);
  assert.equal(slice.content.textBetween(0, slice.content.size), 'two three');
  const out = pasteBefore(doc(p('Target line here')), 'line', slice);
  assert.equal(out.childCount, 1, 'the line is not split');
  assert.equal(out.firstChild!.textContent, 'Target two threeline here');
});

test('part of a bullet is copied without its bullet: no new list in a plain line, no new item in a bullet', () => {
  const src = doc(ul('alpha beta gamma delta', 'other'));
  const slice = inlineCopySlice(pick(src, 'beta gamma'));
  assert.ok(slice, 'an inline copy');
  assert.equal(slice.openStart, 3); // list > item > paragraph, all open
  assert.equal(slice.openEnd, 3);
  const plain = pasteBefore(doc(p('Target line here')), 'line', slice);
  assert.equal(plain.childCount, 1);
  assert.equal(plain.firstChild!.type.name, 'paragraph');
  assert.equal(plain.firstChild!.textContent, 'Target beta gammaline here');
  const bullet = pasteBefore(doc(ul('bullet target here')), 'target', slice);
  assert.equal(bullet.childCount, 1);
  assert.equal(bullet.firstChild!.childCount, 1, 'still one item');
  assert.equal(bullet.firstChild!.textContent, 'bullet beta gammatarget here');
});

test('formatting inside the copied part is kept', () => {
  const src = doc(p('plain ', schema.text('strong words', [bold]), ' tail'));
  const slice = inlineCopySlice(pick(src, 'strong words'));
  assert.ok(slice);
  const out = pasteBefore(doc(p('Target line')), 'line', slice);
  assert.equal(out.childCount, 1);
  assert.equal(out.firstChild!.child(1).text, 'strong words');
  assert.equal(out.firstChild!.child(1).marks[0]?.type.name, 'bold');
});

test('whole lines, several lines and selected nodes are not inline copies (they stay blocks)', () => {
  const d = doc(p('one two'), ul('alpha beta', 'gamma delta'), p(n.image!.create({ src: 'a.png' }), ' caption'));
  assert.equal(inlineCopySlice(TextSelection.create(d, 3, 3)), null, 'nothing selected');
  assert.equal(inlineCopySlice(pick(d, 'one two')), null, 'a whole paragraph');
  assert.equal(inlineCopySlice(pick(d, 'alpha beta')), null, 'a whole bullet');
  assert.equal(inlineCopySlice(TextSelection.create(d, at(d, 'two'), at(d, 'alpha', 5))), null, 'across blocks');
  assert.equal(inlineCopySlice(TextSelection.create(d, at(d, 'beta'), at(d, 'gamma', 5))), null, 'across list items');
  assert.equal(inlineCopySlice(NodeSelection.create(d, at(d, ' caption') - 1)), null, 'a selected picture');
  assert.ok(inlineCopySlice(pick(d, 'one')), 'the start of a line');
  assert.ok(inlineCopySlice(pick(d, 'delta')), 'the end of a bullet');
});
