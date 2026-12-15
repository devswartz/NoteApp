// Folded task groups: remembered per view and per grouping, open by default (src/lib/collapsedGroups.ts).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { COLLAPSED_STORAGE_KEY, collapseName, readCollapsed, toggleKey, writeCollapsed } from '../src/lib/collapsedGroups.ts';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
});

test('every group is open until it is folded', () => {
  assert.deepEqual(readCollapsed('my:note'), []);
});

test('toggleKey folds an open group and opens a folded one', () => {
  assert.deepEqual(toggleKey([], 'a'), ['a']);
  assert.deepEqual(toggleKey(['a', 'b'], 'a'), ['b']);
});

test('the name is the saved view if there is one, else the built-in view, plus the grouping', () => {
  assert.equal(collapseName({ savedId: null, base: 'my' }, 'note'), 'my:note');
  assert.equal(collapseName({ savedId: 'v1', base: 'my' }, 'note'), 'v1:note');
  assert.notEqual(collapseName({ savedId: null, base: 'my' }, 'due'), collapseName({ savedId: null, base: 'my' }, 'note'));
});

test('folded groups are kept per view and grouping', () => {
  writeCollapsed('my:note', ['p1']);
  writeCollapsed('today:due', ['overdue']);
  assert.deepEqual(readCollapsed('my:note'), ['p1']);
  assert.deepEqual(readCollapsed('today:due'), ['overdue']);
  assert.deepEqual(readCollapsed('my:due'), []);
});

test('opening the last folded group drops the entry', () => {
  writeCollapsed('my:note', ['p1']);
  writeCollapsed('my:note', []);
  assert.equal(store.get(COLLAPSED_STORAGE_KEY), '{}');
});

test('unreadable or odd storage reads as nothing folded', () => {
  store.set(COLLAPSED_STORAGE_KEY, 'not json');
  assert.deepEqual(readCollapsed('my:note'), []);
  store.set(COLLAPSED_STORAGE_KEY, JSON.stringify({ 'my:note': [1, 'p2', null] }));
  assert.deepEqual(readCollapsed('my:note'), ['p2']);
});
