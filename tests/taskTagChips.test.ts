import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineTags } from '../src/lib/taskTagChips.ts';
import type { Tag } from '../shared/types.ts';

const tag = (id: string, name: string): Tag => ({ id, workspaceId: 'w', name, color: '#888' }) as Tag;
const tags = ['a', 'b', 'c', 'd', 'e'].map((x) => tag(x, x.toUpperCase()));

test('up to three tags show, no +N', () => {
  const r = lineTags(['a', 'b', 'c'], tags);
  assert.deepEqual(r.shown.map((t) => t.id), ['a', 'b', 'c']);
  assert.equal(r.more, 0);
});

test('more than three: first three, then +N with every name in the tooltip', () => {
  const r = lineTags(['a', 'b', 'c', 'd', 'e'], tags);
  assert.deepEqual(r.shown.map((t) => t.id), ['a', 'b', 'c']);
  assert.equal(r.more, 2);
  assert.equal(r.title, 'A, B, C, D, E');
});

test('unknown (deleted) tag ids are skipped and not counted; none means nothing', () => {
  assert.equal(lineTags(['x', 'a'], tags).shown.length, 1);
  assert.equal(lineTags(['x'], tags).more, 0);
  assert.equal(lineTags(undefined, tags).shown.length, 0);
});
