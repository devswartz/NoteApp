// Snap to grid and card sizes (docs/flow/DESIGN.md §Layout).
import './helpers/env.ts'; // before any server module: no default data/noteapp.db
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardSize, sizesOf, snapResize, snapTo } from '../src/flow/layout.ts';
import { planPorts, routeEdge } from '../src/flow/edgeRoute.ts';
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

test('content-sized cards round up to whole grid steps on the grid, and stay as they are without one', () => {
  for (const g of [8, 16, 24, 32]) {
    const c = cardSize({ name: 'Notes, tasks & workspaces', description: 'The API server' }, undefined, g);
    assert.ok(c.w % g === 0 && c.h % g === 0, `${JSON.stringify(c)} on ${g}`);
    assert.ok(c.w >= cardSize({ name: 'Notes, tasks & workspaces', description: 'The API server' }).w);
  }
  assert.deepEqual(cardSize({ name: 'x', description: '' }, { w: 250, h: 90 }, 16), { w: 250, h: 90 });
});

test('a resize on the grid gives whole grid steps and puts a moved left/top edge on a grid line', () => {
  // Right/bottom handle: the card stays, its size snaps.
  assert.deepEqual(snapResize({ x: 32, y: 48, w: 251, h: 83 }, false, false, 16), { x: 32, y: 48, w: 256, h: 80 });
  // Left handle: the right edge (32 + 240 = 272) stays, the left edge lands on the grid.
  const l = snapResize({ x: 37, y: 48, w: 235, h: 80 }, true, false, 16);
  assert.equal(l.x + l.w, 272);
  assert.ok(l.x % 16 === 0 && l.w % 16 === 0);
  // Two cards with their left edges on one grid line: widths snap, so the right edges can share a grid line too.
  const a = snapResize({ x: 0, y: 0, w: 297, h: 80 }, false, false, 16);
  const b = snapResize({ x: 0, y: 160, w: 301, h: 80 }, false, false, 16);
  assert.equal(a.x + a.w, b.x + b.w);
  // Limits: never below the minimum, rounded up to the grid (160 on 24 -> 168).
  assert.equal(snapResize({ x: 0, y: 0, w: 100, h: 40 }, false, false, 24).w, 168);
  // No grid: unchanged.
  assert.deepEqual(snapResize({ x: 3, y: 5, w: 251, h: 83 }, true, true, 0), { x: 3, y: 5, w: 251, h: 83 });
});

test('ends sharing a side are ordered by where the other end is, so lines into one side never swap', () => {
  const rects = new Map([
    ['up', { x: 0, y: 0, w: 240, h: 80 }],
    ['low', { x: 0, y: 160, w: 200, h: 120 }],
    ['t', { x: 480, y: 120, w: 240, h: 80 }],
    ['top1', { x: 400, y: -300, w: 200, h: 80 }],
    ['top2', { x: 700, y: -260, w: 200, h: 80 }],
  ]);
  const ports = planPorts(rects, [
    // Ids in the "wrong" order on purpose: the tie-break must not decide.
    { id: 'a', source: 'low', target: 't' },
    { id: 'b', source: 'up', target: 't' },
    { id: 'c', source: 'top2', target: 't' },
    { id: 'd', source: 'top1', target: 't' },
  ]);
  const a = ports.get('a')!;
  const b = ports.get('b')!;
  assert.equal(a.t.side, 'left');
  assert.equal(b.t.side, 'left');
  assert.ok(b.t.y < a.t.y, 'the upper source enters higher');
  const c = ports.get('c')!;
  const d = ports.get('d')!;
  assert.equal(c.t.side, 'top');
  assert.ok(d.t.x < c.t.x, 'the left source enters further left');
  // One path style: every line is a curve.
  for (const p of ports.values()) assert.match(routeEdge(p.s, p.t, [...rects.values()]).path, / C /);
});
