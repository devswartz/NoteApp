// Picture boxes and moving a picture (src/editor/pictureBox.ts; docs/design/images.md, "Phase B, as built").
// Mirrors crates/nv-core/src/images.rs (`picture_of`, `move_image`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { BOXES_KEY, boxField, boxGeoms, newBoxMap } from '../shared/pageDoc.ts';
import { canvasUndoManager } from '../src/editor/canvasUndo.ts';
import { gapIndex, indexBelow, isPictureBox, moveImage, pictureBoxIds, pictureOf, putBackBox } from '../src/editor/pictureBox.ts';

const img = { type: 'image' };
const blank = { type: 'paragraph' };
const blankJson = { type: 'paragraph', content: [] };
const text = { type: 'paragraph', content: [{ type: 'text', text: 'hi' }] };

test('pictureOf: one image among empty lines', () => {
  assert.equal(pictureOf([img]), 0);
  assert.equal(pictureOf([blank, img, blank]), 1);
  assert.equal(pictureOf([blankJson, img]), 1);
});

test('pictureOf: not a picture box', () => {
  assert.equal(pictureOf([]), null);
  assert.equal(pictureOf([blank]), null);
  assert.equal(pictureOf([img, img]), null);
  assert.equal(pictureOf([img, text]), null);
  assert.equal(pictureOf([{ type: 'heading' }, img]), null);
});

test('gapIndex: top half before the line, bottom half after it', () => {
  const rows = [
    { top: 0, bottom: 20 },
    { top: 20, bottom: 40 },
    { top: 40, bottom: 140 },
  ];
  assert.equal(gapIndex([], 10), 0);
  assert.equal(gapIndex(rows, -50), 0);
  assert.equal(gapIndex(rows, 5), 0);
  assert.equal(gapIndex(rows, 15), 1);
  assert.equal(gapIndex(rows, 25), 1);
  assert.equal(gapIndex(rows, 100), 3);
  assert.equal(gapIndex(rows, 500), 3);
});

test('putBackBox: the topmost box holding the point, else the wide box, else the nearest', () => {
  const boxes = [
    { id: 'pic', x: 100, y: 100, w: 200, h: 100, z: 9 },
    { id: 'a', x: 0, y: 0, w: 400, h: 400, z: 1 },
    { id: 'b', x: 50, y: 50, w: 200, h: 200, z: 2 },
    { id: 'far', x: 1000, y: 1000, w: 100, h: 100, z: 3 },
  ];
  assert.equal(putBackBox(boxes, 'pic', 100, 100), 'b');
  assert.equal(putBackBox(boxes, 'pic', 300, 300), 'a');
  assert.equal(putBackBox([...boxes, { id: 'w', x: 0, y: 2000, w: 800, h: 50, z: 0, wide: true }], 'pic', 600, 600), 'w');
  assert.equal(putBackBox(boxes, 'pic', 600, 600), 'a');
  assert.equal(putBackBox([boxes[0]!], 'pic', 100, 100), null);
});

test('indexBelow: before the first block whose top is below, else at the end', () => {
  assert.equal(indexBelow([0, 20, 40], 25), 2);
  assert.equal(indexBelow([0, 20, 40], -5), 0);
  assert.equal(indexBelow([0, 20, 40], 40), 3);
  assert.equal(indexBelow([], 10), 0);
});

// ───── moveImage on a real page doc ─────

const para = (s = '') => {
  const p = new Y.XmlElement('paragraph');
  if (s) p.insert(0, [new Y.XmlText(s)]);
  return p;
};
const image = (src: string) => {
  const i = new Y.XmlElement('image');
  i.setAttribute('src', src);
  return i;
};

function page(boxes: Record<string, { x: number; y: number; w?: number; z?: number; wide?: boolean; blocks: () => Y.XmlElement[] }>) {
  const doc = new Y.Doc();
  doc.transact(() => {
    const map = doc.getMap<unknown>(BOXES_KEY);
    for (const [id, b] of Object.entries(boxes)) {
      map.set(id, newBoxMap({ x: b.x, y: b.y, w: b.w ?? 300, z: b.z ?? 1, wide: b.wide }));
      doc.getXmlFragment(boxField(id)).insert(0, b.blocks());
    }
  });
  return doc;
}
const names = (doc: Y.Doc, id: string) => doc.getXmlFragment(boxField(id)).toArray().map((n) => (n instanceof Y.XmlElement ? n.nodeName : '#text'));
const srcs = (doc: Y.Doc, id: string) =>
  doc
    .getXmlFragment(boxField(id))
    .toArray()
    .filter((n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === 'image')
    .map((n) => n.getAttribute('src'));
const geom = (doc: Y.Doc, id: string) => boxGeoms(doc).find((g) => g.id === id);

test('isPictureBox and pictureBoxIds: not wide, one picture, empty lines', () => {
  const doc = page({
    pic: { x: 0, y: 0, blocks: () => [para(), image('a'), para()] },
    wide: { x: 0, y: 0, wide: true, blocks: () => [image('b')] },
    text: { x: 0, y: 0, blocks: () => [para('hi'), image('c')] },
  });
  assert.equal(isPictureBox({ wide: false }, doc.getXmlFragment(boxField('pic'))), true);
  assert.deepEqual(pictureBoxIds(doc), ['pic']);
});

test('moveImage within a box', () => {
  const doc = page({ a: { x: 0, y: 0, blocks: () => [image('p'), para('one'), para('two')] } });
  assert.equal(moveImage(doc, 'a', 0, { box: 'a', index: 2 }), 'a');
  assert.deepEqual(names(doc, 'a'), ['paragraph', 'image', 'paragraph']);
  assert.equal(moveImage(doc, 'a', 1, { box: 'a', index: 0 }), 'a');
  assert.deepEqual(names(doc, 'a'), ['image', 'paragraph', 'paragraph']);
});

test('moveImage to the same place: nothing changes', () => {
  const doc = page({ a: { x: 0, y: 0, blocks: () => [para('one'), image('p'), para('two')] } });
  let changed = false;
  doc.on('update', () => {
    changed = true;
  });
  assert.equal(moveImage(doc, 'a', 1, { box: 'a', index: 1 }), 'a');
  assert.equal(moveImage(doc, 'a', 1, { box: 'a', index: 2 }), 'a');
  assert.equal(changed, false);
});

test('moveImage: a picture box dropped on another box joins its text, and the picture box goes', () => {
  const doc = page({
    pic: { x: 500, y: 500, blocks: () => [image('p'), para()] },
    text: { x: 0, y: 0, blocks: () => [para('one'), para('two')] },
  });
  assert.equal(moveImage(doc, 'pic', 0, { box: 'text', index: 1 }), 'text');
  assert.deepEqual(names(doc, 'text'), ['paragraph', 'image', 'paragraph']);
  assert.deepEqual(srcs(doc, 'text'), ['p']);
  assert.equal(geom(doc, 'pic'), undefined);
  assert.equal(doc.getXmlFragment(boxField('pic')).length, 0);
});

test('moveImage: a picture box dropped on the canvas only moves', () => {
  const doc = page({ pic: { x: 500, y: 500, blocks: () => [image('p')] } });
  assert.equal(moveImage(doc, 'pic', 0, { canvas: { x: 40.4, y: 60.6, w: 200 } }), 'pic');
  assert.deepEqual({ x: geom(doc, 'pic')?.x, y: geom(doc, 'pic')?.y }, { x: 40, y: 61 });
  assert.deepEqual(names(doc, 'pic'), ['image']);
  let changed = false;
  doc.on('update', () => {
    changed = true;
  });
  assert.equal(moveImage(doc, 'pic', 0, { canvas: { x: 40, y: 61, w: 200 } }), 'pic');
  assert.equal(changed, false);
});

test('moveImage: a picture in text floated onto the canvas becomes a picture box', () => {
  const doc = page({ text: { x: 0, y: 0, z: 3, blocks: () => [para('one'), image('p'), para('two')] } });
  const id = moveImage(doc, 'text', 1, { canvas: { x: 100, y: 200, w: 240 } }, { newId: () => 'new' });
  assert.equal(id, 'new');
  assert.deepEqual(names(doc, 'text'), ['paragraph', 'paragraph']);
  assert.deepEqual(names(doc, 'new'), ['image', 'paragraph']);
  const g = geom(doc, 'new');
  assert.equal(g?.x, 100);
  assert.equal(g?.y, 200);
  assert.equal(g?.z, 4);
  assert.equal(g?.wide, undefined);
  assert.deepEqual(pictureBoxIds(doc), ['new']);
});

test('moveImage: a box left with only empty lines goes; a wide box keeps a line', () => {
  const doc = page({
    a: { x: 0, y: 0, blocks: () => [para(), image('p')] },
    w: { x: 0, y: 0, wide: true, blocks: () => [image('q')] },
  });
  // From an ordinary box holding text-less lines: the box goes (it was a picture box, now joining the wide box).
  assert.equal(moveImage(doc, 'a', 1, { box: 'w', index: 0 }), 'w');
  assert.equal(geom(doc, 'a'), undefined);
  // Out of the wide box onto the canvas: the wide box stays, with an empty line.
  const id = moveImage(doc, 'w', 1, { canvas: { x: 10, y: 10, w: 100 } }, { newId: () => 'n' });
  assert.equal(id, 'n');
  assert.ok(geom(doc, 'w'));
  assert.deepEqual(names(doc, 'w'), ['image', 'paragraph']);
  const id2 = moveImage(doc, 'w', 0, { canvas: { x: 10, y: 300, w: 100 } }, { newId: () => 'm' });
  assert.equal(id2, 'm');
  assert.deepEqual(names(doc, 'w'), ['paragraph']);
});

test('moveImage: not an image, or no such box: nothing', () => {
  const doc = page({ a: { x: 0, y: 0, blocks: () => [para('x'), image('p')] } });
  assert.equal(moveImage(doc, 'a', 0, { box: 'a', index: 2 }), null);
  assert.equal(moveImage(doc, 'zz', 0, { box: 'a', index: 0 }), null);
  assert.equal(moveImage(doc, 'a', 1, { box: 'zz', index: 0 }), null);
  assert.equal(moveImage(doc, 'a', 1, { canvas: { x: NaN, y: 0, w: 10 } }), null);
  assert.deepEqual(names(doc, 'a'), ['paragraph', 'image']);
});

test('moveImage is one undo step on the canvas undo', () => {
  const doc = page({
    pic: { x: 500, y: 500, blocks: () => [image('p')] },
    text: { x: 0, y: 0, blocks: () => [para('one')] },
  });
  const undo = canvasUndoManager(doc, 500);
  moveImage(doc, 'pic', 0, { box: 'text', index: 0 }, { undo });
  assert.equal(geom(doc, 'pic'), undefined);
  assert.equal(undo.undoStack.length, 1);
  undo.undo();
  assert.ok(geom(doc, 'pic'));
  assert.deepEqual(names(doc, 'pic'), ['image']);
  assert.deepEqual(names(doc, 'text'), ['paragraph']);
});
