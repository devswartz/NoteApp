import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveToGap, sortWorkspaces } from '../src/lib/listOrder.ts';

const ws = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (l: { id: string }[]) => l.map((w) => w.id);

test('sortWorkspaces: saved order first, unknown ones after in their given order', () => {
  assert.deepEqual(ids(sortWorkspaces(ws('a', 'b', 'c', 'd'), [])), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(sortWorkspaces(ws('a', 'b', 'c', 'd'), ['c', 'a'])), ['c', 'a', 'b', 'd']);
  // Ids of workspaces the user left are ignored.
  assert.deepEqual(ids(sortWorkspaces(ws('a', 'b'), ['x', 'b', 'a'])), ['b', 'a']);
});

test('moveToGap: gaps are 0..n, dropping in place changes nothing', () => {
  const l = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveToGap(l, 'a', 4), ['b', 'c', 'd', 'a']);
  assert.deepEqual(moveToGap(l, 'd', 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveToGap(l, 'b', 3), ['a', 'c', 'b', 'd']);
  assert.deepEqual(moveToGap(l, 'c', 1), ['a', 'c', 'b', 'd']);
  assert.equal(moveToGap(l, 'b', 1), null);
  assert.equal(moveToGap(l, 'b', 2), null);
  assert.equal(moveToGap(l, 'x', 0), null);
});
