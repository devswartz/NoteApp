// The repository layer's SQLite driver (server/platform/db/): serialized access to the one connection,
// transactions, booleans, and the guards for the period while sync code and repositories share it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import type { Generated } from 'kysely';
import { all, column, createDb, createScopes, first, inTx, run, sql, value, type ScopeEvent } from '../server/platform/db/index.ts';

interface T {
  t: { id: Generated<number>; v: string; flag: number | null };
}

function setup(strict = true) {
  const raw = new Database(':memory:');
  raw.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL UNIQUE, flag INTEGER)');
  const warnings: string[] = [];
  const db = createDb<T>({ mode: 'sqlite', database: raw, strict, onWarning: (m) => warnings.push(m) });
  return { raw, db, warnings };
}

test('queries see writes made through the raw connection and vice versa', async () => {
  const { raw, db } = setup();
  raw.prepare("INSERT INTO t (v) VALUES ('a')").run();
  await db.insertInto('t').values({ v: 'b' }).execute();
  assert.deepEqual((await db.selectFrom('t').select('v').orderBy('id').execute()).map((r) => r.v), ['a', 'b']);
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n, 2);
});

test('booleans bind as 1 and 0', async () => {
  const { db } = setup();
  await db.insertInto('t').values({ v: 'x', flag: true as unknown as number }).execute();
  await db.insertInto('t').values({ v: 'y', flag: false as unknown as number }).execute();
  assert.deepEqual((await db.selectFrom('t').select('flag').orderBy('id').execute()).map((r) => r.flag), [1, 0]);
});

test('a transaction commits, and rolls back on a throw', async () => {
  const { db } = setup();
  await inTx(db, async (tx) => {
    await tx.insertInto('t').values({ v: 'kept' }).execute();
  });
  await assert.rejects(
    inTx(db, async (tx) => {
      await tx.insertInto('t').values({ v: 'dropped' }).execute();
      throw new Error('boom');
    }),
    /boom/,
  );
  // A constraint error inside the transaction also rolls back what came before it.
  await assert.rejects(
    inTx(db, async (tx) => {
      await tx.insertInto('t').values({ v: 'also dropped' }).execute();
      await tx.insertInto('t').values({ v: 'kept' }).execute();
    }),
  );
  assert.deepEqual((await db.selectFrom('t').select('v').execute()).map((r) => r.v), ['kept']);
});

test('inTx reuses the caller transaction, so repository functions compose', async () => {
  const { db } = setup();
  const add = (exec: typeof db, v: string) => inTx(exec, (tx) => tx.insertInto('t').values({ v }).execute());
  await assert.rejects(
    inTx(db, async (tx) => {
      await add(tx, 'one');
      await add(tx, 'two');
      throw new Error('undo both');
    }),
  );
  assert.equal((await db.selectFrom('t').select('v').execute()).length, 0);
});

test('concurrent work is serialized: a query from another chain never runs inside an open transaction', async () => {
  const { db } = setup();
  const seen: string[] = [];
  const txDone = inTx(db, async (tx) => {
    await tx.insertInto('t').values({ v: 'in-tx' }).execute();
    seen.push('tx-insert');
    await tx.selectFrom('t').selectAll().execute();
    seen.push('tx-read');
    throw new Error('rollback');
  }).catch(() => seen.push('tx-rolled-back'));
  const outside = db
    .selectFrom('t')
    .select('v')
    .execute()
    .then((rows) => seen.push(`outside saw ${rows.length}`));
  await Promise.all([txDone, outside]);
  // The outside read waited for the transaction and didn't see its rolled-back row.
  assert.deepEqual(seen, ['tx-insert', 'tx-read', 'tx-rolled-back', 'outside saw 0']);
});

test('two transactions started together run one after the other', async () => {
  const { db } = setup();
  await Promise.all(['a', 'b', 'c'].map((v) => inTx(db, (tx) => tx.insertInto('t').values({ v }).execute())));
  assert.equal((await db.selectFrom('t').select('v').execute()).length, 3);
});

test('guard: a repository query inside a synchronous better-sqlite3 transaction is refused', async () => {
  const { raw, db } = setup();
  let p: Promise<unknown> | undefined;
  raw.transaction(() => {
    raw.prepare("INSERT INTO t (v) VALUES ('sync')").run();
    p = db.insertInto('t').values({ v: 'escaped' }).execute();
  })();
  await assert.rejects(p!, /synchronous better-sqlite3 transaction/);
  assert.deepEqual((await db.selectFrom('t').select('v').execute()).map((r) => r.v), ['sync']);
});

test('sync code called inside a repository transaction joins it (same connection) and rolls back with it', async () => {
  const { raw, db } = setup();
  await assert.rejects(
    inTx(db, async (tx) => {
      await tx.insertInto('t').values({ v: 'repo' }).execute();
      raw.prepare("INSERT INTO t (v) VALUES ('legacy')").run();
      raw.transaction(() => raw.prepare("INSERT INTO t (v) VALUES ('legacy-nested')").run())();
      throw new Error('rollback all');
    }),
  );
  assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n, 0);
});

test('guard: strict mode rolls back a transaction that awaits something other than the database', async () => {
  const { db } = setup(true);
  await assert.rejects(
    inTx(db, async (tx) => {
      await tx.insertInto('t').values({ v: 'slow' }).execute();
      await new Promise((r) => setTimeout(r, 5));
    }),
    /across the event loop/,
  );
  assert.equal((await db.selectFrom('t').select('v').execute()).length, 0);
});

test('guard: outside strict mode the same transaction commits and is reported', async () => {
  const { db, warnings } = setup(false);
  await inTx(db, async (tx) => {
    await tx.insertInto('t').values({ v: 'slow' }).execute();
    await new Promise((r) => setTimeout(r, 5));
  });
  assert.equal((await db.selectFrom('t').select('v').execute()).length, 1);
  assert.equal(warnings.length, 1);
});

test('a transaction that only awaits the database never trips the guard, however many queries it runs', async () => {
  const { db, warnings } = setup(false);
  await inTx(db, async (tx) => {
    for (let i = 0; i < 2000; i++) await tx.insertInto('t').values({ v: `v${i}` }).execute();
  });
  assert.equal(warnings.length, 0);
  const n = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM t`.execute(db);
  assert.equal(n.rows[0].n, 2000);
});

test('insert returns the affected row count and the new rowid', async () => {
  const { db } = setup();
  const r = await db.insertInto('t').values({ v: 'r' }).executeTakeFirst();
  assert.equal(r.numInsertedOrUpdatedRows, 1n);
  assert.equal(r.insertId, 1n);
  const u = await db.updateTable('t').set({ v: 'r2' }).where('v', '=', 'nope').executeTakeFirst();
  assert.equal(u.numUpdatedRows, 0n);
});

test('scopes: on SQLite each hands over the root handle unchanged, reports itself, and needs its ids or reason', async () => {
  const { db } = setup();
  const seen: ScopeEvent[] = [];
  const s = createScopes<T>({ root: () => db, onScope: (e) => seen.push(e) });
  await s.withOrgScope('ws1', (x) => x.insertInto('t').values({ v: 'org' }).execute());
  await s.withTwoOrgScope('ws1', 'ws2', (x) => inTx(x, (tx) => tx.insertInto('t').values({ v: 'two' }).execute()));
  await s.withAccountScope('u1', async (x) => assert.equal(x as unknown, db));
  assert.equal(await s.withSystemScope('health check', async () => 42), 42);
  assert.deepEqual(seen, [
    { kind: 'org', ids: ['ws1'] },
    { kind: 'two-org', ids: ['ws1', 'ws2'] },
    { kind: 'account', ids: ['u1'] },
    { kind: 'system', ids: [], reason: 'health check' },
  ]);
  assert.throws(() => s.withSystemScope('', async () => 0), /needs a reason/);
  assert.throws(() => s.withOrgScope('', async () => 0), /needs ids/);
  assert.equal((await db.selectFrom('t').select('v').execute()).length, 2);
});

test('raw SQL helpers bind @name and ? parameters, never inside string literals', async () => {
  const { db } = setup();
  await assert.rejects(run(db, "INSERT INTO t (v, flag) VALUES (?, @flag)", ['x']), /no value for @flag/);
  assert.equal(await run(db, "INSERT INTO t (v, flag) VALUES (@v, @flag), ('lit @x ?', 0)", { v: 'x', flag: 1 }), 2);
  assert.deepEqual(await column(db, 'SELECT v FROM t ORDER BY id'), ['x', 'lit @x ?']);
  assert.deepEqual(await first(db, 'SELECT v, flag FROM t WHERE v = ?', ['x']), { v: 'x', flag: 1 });
  assert.equal(await value(db, 'SELECT COUNT(*) FROM t WHERE flag = @f', { f: 0 }), 1);
  assert.deepEqual(await all(db, 'SELECT v FROM t WHERE v = ?', ['none']), []);
  await assert.rejects(run(db, 'UPDATE t SET v = ? WHERE id = ?', ['only one']), /more \? than values/);
  await assert.rejects(run(db, 'UPDATE t SET v = ?', ['a', 'b']), /more values than \?/);
  // A value that looks like SQL stays a value.
  await run(db, 'UPDATE t SET v = @v WHERE flag = 1', { v: "'; DROP TABLE t; --" });
  assert.equal(await value(db, 'SELECT v FROM t WHERE flag = 1'), "'; DROP TABLE t; --");
});
