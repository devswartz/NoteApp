// Snap to grid and card sizes: positions on the grid still group and ungroup (docs/flow/DESIGN.md §Groups).
import test from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_NEAR, cardSize, clusters, groupSlots, inferGroups, near, sizesOf, snapTo } from '../src/flow/layout.ts';

const g = (nodeIds: string[]) => ({ id: 'g', name: '', description: '', nodeIds });

for (const grid of [8, 16, 24, 32]) {
  test(`group slots on a ${grid}px grid sit on the grid and still cluster`, () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const sizes = sizesOf(ids.map((id) => ({ id, name: id.repeat(3), description: 'desc' })));
    const pos = groupSlots([g(['a', 'b', 'c']), { ...g(['d', 'e']), id: 'h' }], 'left_to_right', new Map(), sizes, grid);
    for (const p of Object.values(pos)) assert.ok(p.x % grid === 0 && p.y % grid === 0, `${JSON.stringify(p)} off grid`);
    assert.deepEqual(clusters(ids, pos, sizes).map((c) => c.sort()).sort(), [['a', 'b', 'c'], ['d', 'e']]);
    const out = inferGroups(ids, pos, [g(['a', 'b', 'c']), { ...g(['d', 'e']), id: 'h' }], 'left_to_right', new Set(), sizes);
    assert.equal(out.length, 2);
  });
}

test('snapped cards far apart stay ungrouped; a gap above GROUP_NEAR ungroups', () => {
  const a = { x: 0, y: 0 };
  assert.equal(near(a, { x: 0, y: snapTo(76 + GROUP_NEAR + 20, 16) }), false);
  assert.equal(near(a, { x: 0, y: snapTo(76 + 36, 16) }), true);
});

test('card size grows with the text between 200 and 320 and wraps to two lines', () => {
  const small = cardSize({ name: 'API', description: '' });
  const long = cardSize({ name: 'Notes, tasks & workspaces service with a very long title indeed, longer than any card', description: 'x '.repeat(80) });
  assert.ok(small.w >= 200 && long.w <= 320 && long.w >= small.w);
  assert.ok(long.h > small.h);
  assert.deepEqual(cardSize({ name: 'x', description: '' }, { w: 400, h: 150 }), { w: 400, h: 150 });
});
