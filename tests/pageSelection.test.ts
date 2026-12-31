// Which pages a move takes (src/components/shell/pageSelection.ts): the page itself, or the whole selection it is
// part of, top to bottom. The same rule for a drag and for "Move to…" in a page's menu.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pagesToMove, selectedOnScreen } from '../src/components/shell/pageSelection.ts';

const order = ['a', 'b', 'c', 'd', 'e'];

test('a page that is part of the selection takes every selected page, in the order of the list', () => {
  assert.deepEqual(pagesToMove('c', ['d', 'a', 'c'], order), ['a', 'c', 'd']);
  assert.deepEqual(pagesToMove('a', ['e', 'a'], order), ['a', 'e']);
});

test('a page outside the selection moves alone, and so does the only selected page', () => {
  assert.deepEqual(pagesToMove('b', ['a', 'c'], order), ['b']);
  assert.deepEqual(pagesToMove('b', [], order), ['b']);
  assert.deepEqual(pagesToMove('b', ['b'], order), ['b']);
});

test('selected pages that are not in the list on screen (another section, or gone) are left out', () => {
  assert.deepEqual(pagesToMove('b', ['x', 'd', 'y', 'b'], order), ['b', 'd']);
  assert.deepEqual(pagesToMove('b', ['x', 'b'], order), ['b']);
  assert.deepEqual(pagesToMove('b', ['c', 'b'], []), ['b']);
});

test('selectedOnScreen keeps the picked order and drops what the list no longer shows', () => {
  assert.deepEqual(selectedOnScreen(['d', 'x', 'a'], order), ['d', 'a']);
  assert.deepEqual(selectedOnScreen(['x'], order), []);
});

test('a page selected twice moves once', () => {
  assert.deepEqual(pagesToMove('a', ['b', 'a', 'b'], order), ['a', 'b']);
});
