// A click well right of a picture starts a new box there; closer, the caret goes after it (src/editor/imageBeside.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BESIDE_IMAGE_GAP, inBesideBand } from '../src/editor/imageBeside.ts';

const picture = { left: 58, top: 100, right: 218, bottom: 190 };
const box = { left: 48, top: 60, right: 568, bottom: 200 };
const beside = (x: number, y: number) => inBesideBand(picture, box, x, y, BESIDE_IMAGE_GAP);

test('well right of the picture and level with it: beside', () => {
  assert.equal(beside(400, 150), true);
  assert.equal(beside(picture.right + BESIDE_IMAGE_GAP + 1, picture.top), true);
  assert.equal(beside(box.right, picture.bottom), true);
});

test('close to the picture: the caret goes after it, not a new box', () => {
  assert.equal(beside(picture.right + 8, 186), false);
  assert.equal(beside(picture.right + 24, 186), false);
  assert.equal(beside(picture.right + 40, 186), false);
  assert.equal(beside(picture.right + BESIDE_IMAGE_GAP, 150), false);
});

test('above or below the picture, on it, or outside the box: not beside', () => {
  assert.equal(beside(400, picture.top - 1), false);
  assert.equal(beside(400, picture.bottom + 1), false);
  assert.equal(beside(100, 150), false);
  assert.equal(beside(box.right + 1, 150), false);
});
