// A request to delete an account and its cancel, taken by two server processes at the same time, on REAL concurrent
// Postgres connections (tests/helpers/pgConn.ts). Postgres only: it runs in the Postgres CI job and is skipped on
// SQLite, where one connection cannot be in two transactions. tests/core-deletion-requests.test.ts has the rules one
// event after the other.
//
// What only separate sessions can show: an event's transaction reads the row under the deletion id and then writes
// (server/identity/deletionRequests.ts). A cancel that runs while the request's row is inserted but not yet committed
// sees no row, so it inserts its own `cancelled` row; that insert waits for the other transaction, finds the id taken
// and does nothing. The cancel is answered as done and the request stays pending. So every transaction first locks
// the person's account rows (repo.lockPerson): the second event waits for the first and then reads what it wrote.
// The two sides run the server's own statements (lockPersonSql, requestSql, insertRequestSql, cancelRequestSql), each
// on its own session. The last test runs the server's own recordRequestEvent against a lock held by another session.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { PgConn, gate, guardServerConnection, untilWaitingForLock, type StepHooks } from './helpers/pgConn.ts';
import { column, first, run, tx, type Op, type Q } from '../server/platform/db/dual.ts';
import { cancelRequestSql, insertRequestSql, lockPersonSql, requestSql, type RequestRow } from '../server/data/deletionRequests/repo.ts';

const PG = process.env.DB_DRIVER === 'postgres';
const skip = !PG && 'needs Postgres: two sessions in two transactions (runs in the Postgres CI job)';

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let A: PgConn; // the request
let B: PgConn; // the cancel
let monitor: PgConn;
let seq = 0;

before(async () => {
  if (!PG) return;
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  await guardServerConnection(3000);
  A = await PgConn.open('request');
  B = await PgConn.open('cancel');
  monitor = await PgConn.open('monitor');
});
after(async () => {
  if (!PG) return;
  await Promise.allSettled([A?.close(), B?.close(), monitor?.close()]);
  await app.close();
});

const status = (id: string) => (db.prepare('SELECT status FROM core_deletion_requests WHERE deletion_id = ?').get(id) as { status: string } | undefined)?.status;
const newId = () => `del_${randomUUID().replace(/-/g, '')}`;

/** A person with an account here, linked to the account service. */
async function person() {
  const u = await app.signUp(`RacePg${++seq}`);
  const sub = randomUUID();
  db.prepare('UPDATE users SET external_sub = ? WHERE id = ?').run(sub, u.user.id);
  return sub;
}

/** What a request event's transaction does: (the lock,) the read, the new pending row. */
function* requests(sub: string, id: string, lock = true): Q<string> {
  return yield* tx(function* () {
    if (lock) {
      const [sql, params] = lockPersonSql(sub);
      yield* column<string>(sql, params as never);
    }
    const [read, readParams] = requestSql(id);
    if (yield* first<RequestRow>(read, readParams as never)) return 'unchanged';
    const [sql, params] = insertRequestSql({ id, sub, version: 5, requestedAt: null, plannedAt: null, status: 'pending', source: 'webhook' }, new Date().toISOString());
    return (yield* run(sql, params as never)) ? 'stored' : 'unchanged';
  });
}

/** What a cancel event's transaction does: (the lock,) the read, then the row cancelled, or a cancelled row when there is none. */
function* cancels(sub: string, id: string, lock = true): Q<string> {
  return yield* tx(function* () {
    if (lock) {
      const [sql, params] = lockPersonSql(sub);
      yield* column<string>(sql, params as never);
    }
    const ts = new Date().toISOString();
    const [read, readParams] = requestSql(id);
    const row = yield* first<RequestRow>(read, readParams as never);
    const [sql, params] = row
      ? cancelRequestSql(id, sub, 6, ts)
      : insertRequestSql({ id, sub, version: 6, requestedAt: null, plannedAt: null, status: 'cancelled', source: 'webhook' }, ts);
    return (yield* run(sql, params as never)) ? 'stored' : 'unchanged';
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

const INSERT = 'INSERT INTO core_deletion_requests';

test('Postgres: a cancel that arrives while the request is being stored by another session waits for it, and then cancels it', { skip }, async () => {
  const sub = await person();
  const id = newId();
  const pause = pauseAfter(INSERT);
  const request = A.run(requests(sub, id), pause.hooks);
  await pause.reached; // A has inserted the pending row and not committed
  const cancel = B.run(cancels(sub, id));
  await untilWaitingForLock(monitor, B.pid, 'the cancel');
  assert.equal(status(id), undefined, 'nothing is committed while both are open');
  pause.open();
  assert.equal(await request, 'stored');
  assert.equal(await cancel, 'stored', 'the cancel read the row after the request committed');
  assert.equal(status(id), 'cancelled');
});

test('Postgres: what the lock is for: without it the cancel finds no row, its own insert does nothing, and the request stays pending', { skip }, async () => {
  const sub = await person();
  const id = newId();
  const pause = pauseAfter(INSERT);
  const request = A.run(requests(sub, id, false), pause.hooks);
  await pause.reached;
  const cancel = B.run(cancels(sub, id, false));
  await untilWaitingForLock(monitor, B.pid, 'the insert of the cancelled row'); // on the id the other session holds
  pause.open();
  assert.equal(await request, 'stored');
  assert.equal(await cancel, 'unchanged', 'the cancel wrote nothing');
  assert.equal(status(id), 'pending', 'the cancel is lost');
});

test('Postgres: a request and its cancel started together, ten times: always cancelled, in either order', { skip }, async () => {
  for (let i = 0; i < 10; i++) {
    const sub = await person();
    const id = newId();
    const both = i % 2 ? [B.run(cancels(sub, id)), A.run(requests(sub, id))] : [A.run(requests(sub, id)), B.run(cancels(sub, id))];
    await Promise.all(both);
    assert.equal(status(id), 'cancelled', `round ${i}`);
  }
});

test("Postgres: the server's own event handling asks for the person first: it does not go on while another session holds them", { skip }, async () => {
  const { recordRequestEvent } = await import('../server/identity/deletionRequests.ts');
  const sub = await person();
  const id = newId();
  const pause = pauseAfter(INSERT);
  const holder = A.run(requests(sub, id), pause.hooks);
  await pause.reached;
  // The server has one connection and waits on it synchronously, so its wait cannot be watched from here: it ends
  // with the lock timeout (guardServerConnection). Handling that did not ask for the person would have gone through
  // (the read finds no row yet) and lost the cancel.
  await assert.rejects(recordRequestEvent('account.deletion_cancelled', sub, { deletion_id: id, account_version: 6 }), /lock timeout/i);
  assert.equal(status(id), undefined, 'nothing was stored');
  pause.open();
  assert.equal(await holder, 'stored');
  assert.equal(await recordRequestEvent('account.deletion_cancelled', sub, { deletion_id: id, account_version: 6 }), 'stored');
  assert.equal(status(id), 'cancelled');
});
