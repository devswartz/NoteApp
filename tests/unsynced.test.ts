// Edits the server hasn't got yet (src/lib/unsynced.ts): kept through a wipe, tied to the account that made them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import type { User } from '../shared/types.ts';

const ls = new Map<string, string>();
(globalThis as Record<string, unknown>).window = {
  localStorage: { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => void ls.set(k, v), removeItem: (k: string) => void ls.delete(k) },
};
const dbs = new Set<string>();
(globalThis as Record<string, unknown>).indexedDB = {
  open() {
    throw new Error('no cache here');
  },
  databases: async () => [...dbs].map((name) => ({ name })),
  deleteDatabase(name: string) {
    dbs.delete(name);
    const req: Record<string, unknown> = {};
    queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
    return req;
  },
};

const { clearUnsynced, covers, isUnsynced, markUnsynced, pageDbName, unsyncedOf } = await import('../src/lib/unsynced.ts');
const { clearLocalUserData } = await import('../src/lib/offlineCache.ts');
const { cacheOpened, dropPageCache, prunePageCaches } = await import('../src/lib/pageCache.ts');
const { useStore } = await import('../src/store/state.ts');
const as = (id: string) => useStore.setState({ user: { id } as User });

function reset(...names: string[]) {
  ls.clear();
  dbs.clear();
  for (const n of names) dbs.add(n);
}

test('a wipe keeps only the copies with unsent edits', async () => {
  reset('noteapp-page-p1', 'noteapp-page-p2', 'noteapp-cache');
  markUnsynced('noteapp-page-p1', 'p1', 'alice');
  await clearLocalUserData();
  assert.deepEqual([...dbs].sort(), ['noteapp-cache', 'noteapp-page-p1']);
  assert.deepEqual(unsyncedOf('alice'), [{ dbName: 'noteapp-page-p1', page: 'p1' }]);
});

test('a deleted account’s unsent edits go; another account’s stay', async () => {
  reset('noteapp-page-p1', 'noteapp-page-p2');
  markUnsynced('noteapp-page-p1', 'p1', 'alice');
  markUnsynced('noteapp-page-p2', 'p2', 'bob');
  await clearLocalUserData('alice');
  assert.deepEqual([...dbs], ['noteapp-page-p2']);
  assert.deepEqual(unsyncedOf('alice'), []);
});

test('another account never opens a copy with someone’s unsent edits', () => {
  reset();
  assert.equal(pageDbName('p1', 'bob'), 'noteapp-page-p1');
  markUnsynced('noteapp-page-p1', 'p1', 'alice');
  assert.equal(pageDbName('p1', 'alice'), 'noteapp-page-p1');
  assert.equal(pageDbName('p1', 'bob'), 'noteapp-page-p1.bob');
  assert.deepEqual(unsyncedOf('bob'), []);
  // Bob's own unsent edits stay his, also after Alice's were sent.
  markUnsynced('noteapp-page-p1.bob', 'p1', 'bob');
  clearUnsynced('noteapp-page-p1');
  assert.equal(pageDbName('p1', 'bob'), 'noteapp-page-p1.bob');
  assert.equal(pageDbName('p1', 'alice'), 'noteapp-page-p1');
});

test('pruning for one account leaves another’s unsent edits; one’s own go with the page', async () => {
  reset('noteapp-page-p1', 'noteapp-page-p1.bob');
  as('alice');
  cacheOpened('p1', 'w1', () => {})();
  markUnsynced('noteapp-page-p1', 'p1', 'alice');
  as('bob');
  await prunePageCaches('w1', { notebooks: [], sections: [], pages: [] });
  assert.deepEqual([...dbs], ['noteapp-page-p1']);
  assert.equal(isUnsynced('noteapp-page-p1'), true);
  as('alice');
  await dropPageCache('p1');
  assert.deepEqual([...dbs], []);
  assert.equal(isUnsynced('noteapp-page-p1'), false);
});

test('edits the server ignored are not taken for sent', () => {
  const local = new Y.Doc();
  local.getText('t').insert(0, 'hello');
  const server = new Y.Doc();
  assert.equal(covers(Y.encodeStateVector(server), local), false);
  Y.applyUpdate(server, Y.encodeStateAsUpdate(local));
  server.getText('t').insert(0, 'more ');
  assert.equal(covers(Y.encodeStateVector(server), local), true);
});
