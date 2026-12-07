// Unified workspaces (chunk A): favourites and recent pages become account-wide; the older per-workspace lists merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrateLists } from '../src/components/shell/sidebarState.ts';

const base = { width: 216, collapsed: {}, pagesWidth: 200, notesSel: {}, lastSection: {}, lastPage: {}, pageSort: 'manual' as const, pagesPanel: true, lastLoc: {} };

test('per-workspace favourites and recents merge into one list each', () => {
  const v = migrateLists({
    ...base,
    favs: undefined as unknown as string[],
    recents: undefined as unknown as string[],
    favorites: { w1: ['a', 'b'], w2: ['c', 'a'] },
    recent: { w1: ['r1', 'r2', 'r3'], w2: ['s1', 's2'] },
  });
  assert.deepEqual(v.favs, ['a', 'b', 'c']);
  // Interleaved so each workspace keeps its newest first.
  assert.deepEqual(v.recents, ['r1', 's1', 'r2', 's2', 'r3']);
  assert.equal(v.favorites, undefined);
  assert.equal(v.recent, undefined);
});

test('already migrated state is kept as is', () => {
  const v = { ...base, favs: ['x'], recents: ['y'] };
  assert.equal(migrateLists(v), v);
});

test('recents are capped', () => {
  const v = migrateLists({ ...base, favs: [], recents: [], recent: { w: Array.from({ length: 20 }, (_, i) => `p${i}`) } });
  assert.equal(v.recents.length, 8);
  assert.equal(v.recents[0], 'p0');
});
