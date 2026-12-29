// Two operator decisions on two kept workspaces of ONE deletion task at the same time, on REAL concurrent Postgres
// connections (tests/helpers/pgConn.ts). Postgres only: it runs in the Postgres CI job and is skipped on SQLite, where
// one connection cannot be in two transactions. tests/core-erasure-rule.test.ts has the decisions one after the other.
//
// What only separate sessions can show: a task's entries are one JSON list in one row, changed by reading the row,
// working out the new list and writing it back (data/accountDeletions/repo.ts swapEntries). Two decisions that each
// read the list before the other committed would each write a list that still holds the other one's entry: a
// workspace that was decided (or deleted) would be listed as kept again, and the task would never confirm. So the
// transaction of a decision first locks the task's row (repo.lockDeletion): the second decision waits for the first
// and then reads the list as it is.
// The two sides run the server's own statements (lockDeletionSql, swapReadSql, swapWriteSql), each on its own session.
// The rest of a decision (the checks, the read at the core, the workspace's deletion) is not part of the race and is
// not run there. The last test runs the server's own decideKept against a row lock held by another session.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { PgConn, gate, guardServerConnection, untilWaitingForLock, type StepHooks } from './helpers/pgConn.ts';
import { first, run, tx, type Op, type Q } from '../server/platform/db/dual.ts';
import { KEPT_UNTIL, aloneEntry, keptEntry, lockDeletionSql, swapReadSql, swapWriteSql, type DeletionRow } from '../server/data/accountDeletions/repo.ts';

const PG = process.env.DB_DRIVER === 'postgres';
const skip = !PG && 'needs Postgres: two sessions in two transactions (runs in the Postgres CI job)';

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let A: PgConn; // one decision
let B: PgConn; // the other
let monitor: PgConn;

before(async () => {
  if (!PG) return;
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  await guardServerConnection(3000);
  A = await PgConn.open('decision a');
  B = await PgConn.open('decision b');
  monitor = await PgConn.open('monitor');
});
after(async () => {
  if (!PG) return;
  await Promise.allSettled([A?.close(), B?.close(), monitor?.close()]);
  await app.close();
});

const entry = (target: string) => keptEntry({ reason: 'unknown', target });
const entries = (id: string) => JSON.parse((db.prepare('SELECT org_ids FROM core_account_deletions WHERE deletion_id = ?').get(id) as { org_ids: string }).org_ids) as string[];

/** An erased, unconfirmed task that keeps two workspaces as "unknown" (never shown as the person's own). */
function keptTask() {
  const id = `del_${randomUUID().replace(/-/g, '')}`;
  const [a, b] = [randomUUID(), randomUUID()];
  const ts = new Date().toISOString();
  db.prepare(
    "INSERT INTO core_account_deletions (deletion_id, sub, status, result, source, received_at, erased_at, next_attempt_at, org_ids) VALUES (?, ?, 'erased', 'no_data', 'event', ?, ?, ?, ?)",
  ).run(id, `sub-${id}`, ts, ts, KEPT_UNTIL, JSON.stringify([a, b, entry(a), entry(b)].sort()));
  return { id, a, b };
}

/** What a decision's transaction does to the task's row: (the lock,) the read, the list without this target's entry. Returns the kept entries left. */
function* decides(id: string, target: string, lock = true): Q<number> {
  return yield* tx(function* () {
    if (lock) {
      const [sql, params] = lockDeletionSql(id);
      yield* first(sql, params as never);
    }
    const [read, readParams] = swapReadSql(id);
    const row = (yield* first<Pick<DeletionRow, 'org_ids' | 'status'>>(read, readParams as never))!;
    const write = swapWriteSql(id, row, [entry(target), aloneEntry(target)], [])!;
    yield* run(write[0], write[1] as never);
    return (JSON.parse(write[1][0] as string) as string[]).filter((x) => x.startsWith('kept:')).length;
  });
}

/** Stop (once) right after the first statement that starts with `sqlStart`: inside the transaction. */
function pauseAfter(sqlStart: string) {
  const g = gate();
  let done = false;
  const hooks: StepHooks = {
    after: async (op: Exclude<Op, { m: 'tx' }>, at) => {
      if (done || !op.sql.startsWith(sqlStart)) return;
      done = true;
      assert.ok(at.inTx, 'the pause is inside the transaction');
      await g.wait();
    },
  };
  return { hooks, reached: g.reached, open: g.open };
}

test('Postgres: two decisions on two kept workspaces of one task: the second waits for the first, and neither entry is left', { skip }, async () => {
  const t = keptTask();
  const pause = pauseAfter(lockDeletionSql(t.id)[0]);
  const first_ = A.run(decides(t.id, t.a), pause.hooks);
  await pause.reached; // A holds the row and has read nothing yet
  const second = B.run(decides(t.id, t.b));
  await untilWaitingForLock(monitor, B.pid, 'the second decision');
  assert.deepEqual(entries(t.id).filter((x) => x.startsWith('kept:')).sort(), [entry(t.a), entry(t.b)].sort(), 'nothing is written while both are open');
  pause.open();
  assert.equal(await first_, 1, 'the first decision leaves the other entry');
  assert.equal(await second, 0, 'the second read the list after the first committed: nothing is left');
  assert.deepEqual(entries(t.id), [t.a, t.b].sort(), 'both entries are gone, the plain org ids stay');
});

test('Postgres: what the lock is for: without it the second decision writes the first one\'s entry back', { skip }, async () => {
  const t = keptTask();
  const pause = pauseAfter(swapReadSql(t.id)[0]);
  const slow = A.run(decides(t.id, t.a, false), pause.hooks);
  await pause.reached; // A has read the list, holds no lock
  assert.equal(await B.run(decides(t.id, t.b, false)), 1);
  assert.ok(!entries(t.id).includes(entry(t.b)), 'B decided and committed');
  pause.open();
  assert.equal(await slow, 1);
  assert.ok(entries(t.id).includes(entry(t.b)), "A's write, worked out from the list it read earlier, put B's entry back");
});

test('Postgres: two decisions on one task started together, ten times: never an entry left', { skip }, async () => {
  for (let i = 0; i < 10; i++) {
    const t = keptTask();
    const both = i % 2 ? [B.run(decides(t.id, t.b)), A.run(decides(t.id, t.a))] : [A.run(decides(t.id, t.a)), B.run(decides(t.id, t.b))];
    const left = (await Promise.all(both)).sort();
    assert.deepEqual(left, [0, 1], `round ${i}: one of them was second and left nothing`);
    assert.deepEqual(entries(t.id), [t.a, t.b].sort(), `round ${i}`);
  }
});

test("Postgres: the server's own decision asks for the task's row first: it does not go on while another session holds it", { skip }, async () => {
  const { decideKept } = await import('../server/identity/accountErasure.ts');
  const t = keptTask();
  const pause = pauseAfter(lockDeletionSql(t.id)[0]);
  const holder = A.run(decides(t.id, t.a), pause.hooks);
  await pause.reached;
  // The server has one connection and waits on it synchronously, so its wait cannot be watched from here: it ends
  // with the lock timeout (guardServerConnection). A decision that did not ask for the row would have gone through.
  await assert.rejects(decideKept(t.id, t.b, 'not_theirs'), /lock timeout/i);
  assert.ok(entries(t.id).includes(entry(t.b)), 'nothing was decided');
  pause.open();
  assert.equal(await holder, 1);
  assert.deepEqual(await decideKept(t.id, t.b, 'not_theirs'), { reason: 'unknown', left: 0 });
  assert.deepEqual(entries(t.id), [t.a, t.b].sort());
});
