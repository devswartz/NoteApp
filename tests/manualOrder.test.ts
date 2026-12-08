// The task views' manual order (src/pages/tasks/manualOrderCore.ts): rows follow the order inside a group, new tasks
// come after, and a move keeps the place of rows that aren't on screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ORDER, applyOrder, nextOrder, orderKey, orderOf } from '../src/pages/tasks/manualOrderCore.ts';

const t = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((x) => x.id);

test('applyOrder: ranked first in order, the rest after as they were', () => {
  assert.deepEqual(ids(applyOrder(t('a', 'b', 'c', 'd'), ['c', 'a'])), ['c', 'a', 'b', 'd']);
  assert.deepEqual(ids(applyOrder(t('a', 'b'), [])), ['a', 'b']);
  assert.deepEqual(ids(applyOrder(t('a', 'b'), ['x', 'b'])), ['b', 'a']);
});

test('nextOrder: the moved group takes its new order; other groups stay', () => {
  // Two groups on screen: [a b c] and [d e]; c moves to the top of its group.
  assert.deepEqual(nextOrder([], ['a', 'b', 'c', 'd', 'e'], ['a', 'b', 'c'], ['c', 'a', 'b']), ['c', 'a', 'b', 'd', 'e']);
});

test('nextOrder: ids not on screen keep their place after the row before them', () => {
  // h1 sat after a, h0 before everything; b moves above a.
  assert.deepEqual(nextOrder(['h0', 'a', 'h1', 'b', 'c'], ['a', 'b', 'c'], ['a', 'b', 'c'], ['b', 'a', 'c']), ['h0', 'b', 'a', 'h1', 'c']);
});

test('nextOrder: capped and without duplicates', () => {
  const many = Array.from({ length: MAX_ORDER + 10 }, (_, i) => `t${i}`);
  const out = nextOrder(many, ['t0', 't1'], ['t0', 't1'], ['t1', 't0']);
  assert.equal(out.length, MAX_ORDER);
  assert.equal(out[0], 't1');
  assert.equal(new Set(out).size, out.length);
});

test('orderKey and orderOf', () => {
  assert.equal(orderKey('w1', 'today', null), 'base:w1:today');
  assert.equal(orderKey('w1', 'all', 'v9'), 'view:v9');
  assert.deepEqual(orderOf({ order: ['a', 3, 'b'] }), ['a', 'b']);
  assert.equal(orderOf({ sort: 'due' }), undefined);
  assert.equal(orderOf(null), undefined);
});
