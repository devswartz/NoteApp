// Snap to grid and card sizes (docs/flow/DESIGN.md §Layout).
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardSize, sizesOf, snapTo } from '../src/flow/layout.ts';
import { patternPositions } from '../server/flow/service.ts';

test('snapTo rounds to the grid and leaves positions alone without one', () => {
  assert.equal(snapTo(37, 16), 32);
  assert.equal(snapTo(41, 16), 48);
  assert.equal(snapTo(37, 0), 37);
});

for (const grid of [8, 16, 24, 32]) {
  test(`circle pattern on a ${grid}px grid puts every card on the grid`, () => {
    const out = patternPositions({ pattern: 'circle', nodeIds: ['a', 'b', 'c', 'd', 'e'], centreNodeId: 'core', origin: { x: 480, y: 480 } }, new Map(), grid);
    assert.equal(out.length, 6);
    for (const p of out) assert.ok(p.x % grid === 0 && p.y % grid === 0, `${JSON.stringify(p)} off grid`);
  });
}

test('card size grows with the text between 200 and 320 and wraps to two lines', () => {
  const small = cardSize({ name: 'API', description: '' });
  const long = cardSize({ name: 'Notes, tasks & workspaces service with a very long title indeed, longer than any card', description: 'x '.repeat(80) });
  assert.ok(small.w >= 200 && long.w <= 320 && long.w >= small.w);
  assert.ok(long.h > small.h);
  assert.deepEqual(cardSize({ name: 'x', description: '' }, { w: 400, h: 150 }), { w: 400, h: 150 });
  assert.equal(Object.keys(sizesOf([{ id: 'a', name: 'A', description: '' }])).length, 1);
});
