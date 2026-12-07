// Flow auto layout with hints (shared/flowLayout.ts) and the layout quality report (shared/flowQuality.ts).
// docs/flow/DESIGN.md §Auto layout, §Quality report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoLayout, spacingFor, type Positions, type Sizes } from '../shared/flowLayout.ts';
import { layoutQuality } from '../shared/flowQuality.ts';

type R = { x: number; y: number; w: number; h: number };
const rects = (o: Record<string, R>) => new Map(Object.entries(o));
const E = (pairs: [string, string][]) => pairs.map(([s, t], i) => ({ id: `e${i}`, sourceId: s, targetId: t }));

test('quality: a clean layout says "clean" and measures lengths and bounds', () => {
  const q = layoutQuality(rects({ a: { x: 0, y: 0, w: 200, h: 80 }, b: { x: 400, y: 0, w: 200, h: 80 } }), E([['a', 'b']]));
  assert.equal(q.verdict, 'clean');
  assert.equal(q.overlaps.count, 0);
  assert.equal(q.crossings.count, 0);
  assert.equal(q.edgesThroughCards.count, 0);
  assert.deepEqual(q.bounds, { x: 0, y: 0, w: 600, h: 80 });
  // Right side of a to left side of b, level: a straight 200 px line.
  assert.ok(Math.abs(q.edgeLength.total - 200) < 2, String(q.edgeLength.total));
  assert.equal(q.edgeLength.longestEdge, 'e0');
});

test('quality: overlapping cards are counted (touching edges are not)', () => {
  const q = layoutQuality(
    rects({ a: { x: 0, y: 0, w: 200, h: 80 }, b: { x: 100, y: 40, w: 200, h: 80 }, c: { x: 300, y: 40, w: 100, h: 80 } }),
    [],
  );
  assert.equal(q.overlaps.count, 1);
  assert.deepEqual(q.overlaps.pairs, [['a', 'b']]);
  assert.equal(q.verdict, '1 overlap');
});

test('quality: two relationships that cross are one crossing', () => {
  // a (top left) -> d (bottom right), c (bottom left) -> b (top right): an X between the columns.
  const q = layoutQuality(
    rects({ a: { x: 0, y: 0, w: 200, h: 80 }, c: { x: 0, y: 400, w: 200, h: 80 }, b: { x: 600, y: 0, w: 200, h: 80 }, d: { x: 600, y: 400, w: 200, h: 80 } }),
    E([['a', 'd'], ['c', 'b']]),
  );
  assert.equal(q.crossings.count, 1);
  assert.deepEqual(q.crossings.pairs, [['e0', 'e1']]);
  assert.match(q.verdict, /1 crossing/);
});

test('quality: a relationship that has to pass under a card is reported', () => {
  // a and c level with each other, b sitting right between them and taller than the gap allows a detour around.
  const q = layoutQuality(
    rects({ a: { x: 0, y: 0, w: 200, h: 80 }, b: { x: 260, y: -2000, w: 200, h: 4080 }, c: { x: 520, y: 0, w: 200, h: 80 } }),
    E([['a', 'c']]),
  );
  assert.equal(q.edgesThroughCards.count, 1);
  assert.deepEqual(q.edgesThroughCards.items, [{ edge: 'e0', node: 'b' }]);
  assert.match(q.verdict, /1 edge through cards/);
});

// A small architecture: ui -> api -> {auth, db, cache, mail}; three interfaces feeding different layers.
const N = ['ui', 'api', 'auth', 'db', 'cache', 'mail', 'i1', 'i2', 'i3'].map((id) => ({ id }));
const EDGES = E([['ui', 'api'], ['api', 'auth'], ['api', 'db'], ['auth', 'db'], ['api', 'cache'], ['api', 'mail'], ['ui', 'i1'], ['i1', 'api'], ['i2', 'db'], ['i3', 'mail']]);
const sizes: Sizes = Object.fromEntries(N.map((n) => [n.id, { w: 240, h: 80 }]));
const rectsOf = (p: Positions) => new Map(Object.entries(p).map(([id, v]) => [id, { ...v, ...sizes[id]! }]));

test('auto layout: plain run flows left to right with no overlaps', async () => {
  const r = await autoLayout(N, EDGES, sizes, { wrap: false });
  assert.equal(Object.keys(r.positions).length, N.length);
  assert.ok(r.positions.ui!.x < r.positions.api!.x && r.positions.api!.x < r.positions.db!.x);
  assert.equal(layoutQuality(rectsOf(r.positions), EDGES).overlaps.count, 0);
  assert.deepEqual(r.unmet, []);
});

test('auto layout: same_layer puts nodes in one column, order sets their order, top_to_bottom turns it', async () => {
  const r = await autoLayout(N, EDGES, sizes, { sameLayer: [['i1', 'i2', 'i3']], order: [['i3', 'i2', 'i1']] });
  const p = r.positions;
  assert.equal(p.i1!.x, p.i2!.x);
  assert.equal(p.i2!.x, p.i3!.x);
  assert.ok(p.i3!.y < p.i2!.y && p.i2!.y < p.i1!.y, JSON.stringify(p));
  assert.deepEqual(r.unmet, []);
  assert.equal(layoutQuality(rectsOf(p), EDGES).overlaps.count, 0);
  const d = (await autoLayout(N, EDGES, sizes, { direction: 'top_to_bottom', sameLayer: [['i1', 'i2', 'i3']], order: [['i1', 'i2', 'i3']] })).positions;
  assert.ok(d.ui!.y < d.api!.y && d.api!.y < d.db!.y);
  assert.equal(d.i1!.y, d.i3!.y);
  assert.ok(d.i1!.x < d.i2!.x && d.i2!.x < d.i3!.x);
});

test('auto layout: relative hints, centre, pin and grid', async () => {
  const r = await autoLayout(N, EDGES, sizes, { relative: [{ node: 'cache', relation: 'aligned_with', other: 'ui' }, { node: 'db', relation: 'left_of', other: 'mail' }] });
  assert.equal(r.positions.cache!.x, r.positions.ui!.x);
  assert.ok(r.positions.db!.x + 240 <= r.positions.mail!.x);
  assert.deepEqual(r.unmet, []);
  // centre: the middle of its layer.
  const c = (await autoLayout(N, EDGES, sizes, { sameLayer: [['auth', 'db', 'cache', 'mail', 'i3']], centre: 'mail' })).positions;
  const col = ['auth', 'db', 'cache', 'mail', 'i3'].map((id) => c[id]!.y).sort((a, b) => a - b);
  assert.equal(c.mail!.y, col[2]);
  // pin: the pinned card stays put, the rest stays clear of it, everything on the 16 px grid.
  const pin = await autoLayout(N, EDGES, sizes, { pin: { api: { x: 1000, y: 1000 } }, grid: 16 });
  assert.deepEqual(pin.positions.api, { x: 1000, y: 1000 });
  for (const [id, v] of Object.entries(pin.positions)) if (id !== 'api') assert.ok(v.x % 16 === 0 && v.y % 16 === 0, id);
  assert.equal(layoutQuality(rectsOf(pin.positions), EDGES).overlaps.count, 0);
  // A hint that can't hold is reported, not silently dropped.
  const bad = await autoLayout(N, EDGES, sizes, { sameLayer: [['ui', 'api']], relative: [{ node: 'api', relation: 'left_of', other: 'ui' }] });
  assert.ok(bad.unmet.length > 0);
});

test('auto layout: a long chain wraps into rows close to 16:10 (or columns top to bottom); wrap: false keeps one strip', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `n${i}`);
  const nodes = ids.map((id) => ({ id }));
  const edges = E(ids.slice(1).map((id, i) => [ids[i]!, id] as [string, string]));
  const sz: Sizes = Object.fromEntries(ids.map((id) => [id, { w: 240, h: 80 }]));
  const rects = (p: Positions) => new Map(Object.entries(p).map(([id, v]) => [id, { ...v, ...sz[id]! }]));
  const strip = layoutQuality(rects((await autoLayout(nodes, edges, sz, { wrap: false })).positions), edges);
  assert.ok(strip.aspectRatio > 10, `one strip is very wide (${strip.aspectRatio})`);
  const wrapped = await autoLayout(nodes, edges, sz);
  const q = layoutQuality(rects(wrapped.positions), edges);
  assert.equal(q.overlaps.count, 0);
  assert.ok(q.aspectRatio > 0.8 && q.aspectRatio < 3.2, `wrapped close to 1.6 (${q.aspectRatio})`);
  // Snake rows: the first row runs left to right, the next right to left, and so on; no line runs under a card.
  const p = wrapped.positions;
  const rows = [...new Set(ids.map((id) => p[id]!.y))].sort((a, b) => a - b);
  assert.ok(rows.length >= 2, 'wrapped into rows');
  for (let i = 1; i < ids.length; i++) {
    const [a, b] = [p[ids[i - 1]!]!, p[ids[i]!]!];
    const row = rows.indexOf(a.y);
    if (a.y === b.y) assert.ok(row % 2 === 0 ? b.x > a.x : b.x < a.x, `row ${row} runs ${row % 2 === 0 ? 'right' : 'left'}`);
    else assert.equal(a.x, b.x, 'the next row starts straight below the end of the last');
  }
  assert.equal(q.edgesThroughCards.count, 0);
  const down = layoutQuality(rects((await autoLayout(nodes, edges, sz, { direction: 'top_to_bottom' })).positions), edges);
  assert.ok(down.aspectRatio > 0.5 && down.aspectRatio < 3.2, `top to bottom wraps into columns (${down.aspectRatio})`);
  const square = layoutQuality(rects((await autoLayout(nodes, edges, sz, { aspectRatio: 1 })).positions), edges);
  assert.ok(square.aspectRatio < q.aspectRatio, 'aspect_ratio steers the wrapping');
});

test('auto layout: density compact < normal < roomy, sized by the labels; explicit spacing wins', async () => {
  const labelled = EDGES.map((e) => ({ ...e, label: 'reads and writes rows' }));
  const area = async (density: 'compact' | 'normal' | 'roomy') => {
    const q = layoutQuality(rectsOf((await autoLayout(N, labelled, sizes, { density, wrap: false })).positions), labelled);
    assert.equal(q.overlaps.count, 0, density);
    return q.bounds.w * q.bounds.h;
  };
  const [c, n, r] = [await area('compact'), await area('normal'), await area('roomy')];
  assert.ok(c < n && n < r, `${c} < ${n} < ${r}`);
  assert.deepEqual(spacingFor([], { spacing: 10, layerSpacing: 30 }), { node: 10, layer: 30, edgeNode: 20 });
  // Short labels need less room between layers than long ones.
  assert.ok(spacingFor(E([['a', 'b']]), {}).layer < spacingFor([{ id: 'x', sourceId: 'a', targetId: 'b', label: 'a long relationship label' }], { density: 'normal' }).layer);
});
