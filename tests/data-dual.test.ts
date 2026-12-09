// Dual-mode database logic (server/platform/db/dual.ts): one generator, run synchronously on better-sqlite3 or
// through Kysely, must give the same results and leave the same rows, including nested transactions and failures
// the logic catches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createDb } from '../server/platform/db/index.ts';
import { all, column, first, run, runAsync, runSync, tx, value, type Q } from '../server/platform/db/dual.ts';

function fresh() {
  const raw = new Database(':memory:');
  raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL UNIQUE, n INTEGER)');
  return { raw, kdb: createDb({ mode: 'sqlite', database: raw, strict: true }) };
}

const snapshot = (raw: Database.Database) => raw.prepare('SELECT id, v, n FROM t ORDER BY id').all();

/** Inserts, reads back with every method, a nested transaction that fails and is caught, then one that commits. */
function* scenario(): Q<unknown> {
  return yield* tx(function* () {
    const ins = yield* run('INSERT INTO t (v, n) VALUES (?, ?), (?, ?)', ['a', 1, 'b', 2]);
    let caught = '';
    try {
      yield* tx(function* () {
        yield* run('INSERT INTO t (v, n) VALUES (?, ?)', ['c', 3]);
        yield* run('INSERT INTO t (v, n) VALUES (?, ?)', ['a', 9]); // unique violation: the savepoint rolls back 'c'
      });
    } catch (e) {
      caught = (e as Error).message.includes('UNIQUE') ? 'unique' : String(e);
    }
    yield* tx(function* () {
      yield* run('UPDATE t SET n = n + 10 WHERE v = @v', { v: 'b' });
    });
    return {
      ins,
      caught,
      all: yield* all('SELECT v, n FROM t ORDER BY v'),
      first: yield* first('SELECT v FROM t WHERE n > ?', [5]),
      none: yield* first('SELECT v FROM t WHERE n > ?', [500]),
      value: yield* value('SELECT COUNT(*) FROM t'),
      column: yield* column('SELECT v FROM t ORDER BY v DESC'),
      flag: yield* value('SELECT ? AS b', [true]),
    };
  });
}

test('the same generator gives the same results and rows in both modes', async () => {
  const s = fresh();
  const syncResult = runSync(s.raw, scenario());
  const a = fresh();
  const asyncResult = await runAsync(a.kdb, scenario());
  assert.deepEqual(asyncResult, syncResult);
  assert.deepEqual(snapshot(a.raw), snapshot(s.raw));
  assert.deepEqual(syncResult, {
    ins: 2,
    caught: 'unique',
    all: [
      { v: 'a', n: 1 },
      { v: 'b', n: 12 },
    ],
    first: { v: 'b' },
    none: undefined,
    value: 2,
    column: ['b', 'a'],
    flag: 1,
  });
});

test('an uncaught failure rolls the whole transaction back in both modes', async () => {
  function* failing(): Q<void> {
    yield* tx(function* () {
      yield* run("INSERT INTO t (v) VALUES ('x')");
      throw new Error('boom');
    });
  }
  const s = fresh();
  assert.throws(() => runSync(s.raw, failing()), /boom/);
  const a = fresh();
  await assert.rejects(runAsync(a.kdb, failing()), /boom/);
  assert.deepEqual(snapshot(s.raw), []);
  assert.deepEqual(snapshot(a.raw), []);
});

test('async mode joins the caller transaction (no new BEGIN) and honours its rollback', async () => {
  const a = fresh();
  await assert.rejects(
    a.kdb.transaction().execute(async (t) => {
      await runAsync(t, (function* () {
        yield* tx(function* () {
          yield* run("INSERT INTO t (v) VALUES ('inner')");
        });
      })());
      throw new Error('outer fails');
    }),
    /outer fails/,
  );
  assert.deepEqual(snapshot(a.raw), []);
});
