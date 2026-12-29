// The closed-org retention job against a reopening, on REAL concurrent Postgres connections (tests/helpers/pgConn.ts).
// Postgres only: it runs in the Postgres CI job and is skipped on SQLite, where one connection cannot be in two
// transactions. tests/closed-org-retention.test.ts forces the orders on one connection (retentionHooks.beforeDelete).
//
// What only separate sessions can show: the job's deleting transaction starts with a claim on the mapping row
// (data/coreAuthority/repo.ts claimClosedDue), a reopening writes the same row (setOrgStatus), and whichever comes
// second WAITS for the first and then looks at the row as it is now:
//   - a reopening that commits first: the waiting claim matches nothing, the job deletes nothing;
//   - a claim that comes first: the reopening waits, and finds no row left to reopen.
// The two sides run the server's own statements (claimClosedDueSql, setOrgStatusSql; the delete is
// data/workspaces/repo.ts deleteWorkspace's statement), each on its own session. The rest of the job (the read at the
// core, the files, the events) is not part of the race and is not run here.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { PgConn, gate, guardServerConnection, untilWaitingForLock, type StepHooks } from './helpers/pgConn.ts';
import { run, tx, type Op, type Q } from '../server/platform/db/dual.ts';
import { claimClosedDueSql, setOrgStatusSql } from '../server/data/coreAuthority/repo.ts';

const PG = process.env.DB_DRIVER === 'postgres';
const skip = !PG && 'needs Postgres: two sessions in two transactions (runs in the Postgres CI job)';
const DAY = 86_400_000;

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let owner: TestUser;
let A: PgConn; // the retention job
let B: PgConn; // the reopening
let monitor: PgConn;

before(async () => {
  if (!PG) return;
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  owner = await app.signUp('Race Owner');
  await guardServerConnection();
  A = await PgConn.open('retention');
  B = await PgConn.open('reopen');
  monitor = await PgConn.open('monitor');
});
after(async () => {
  if (!PG) return;
  await Promise.allSettled([A?.close(), B?.close(), monitor?.close()]);
  await app.close();
});

const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const cutoff = () => ago(30);
const exists = (ws: string) => !!db.prepare('SELECT 1 AS x FROM workspaces WHERE id = ?').get(ws);
const row = (org: string) => db.prepare('SELECT org_status, closed_at FROM org_workspaces WHERE org_id = ?').get(org) as { org_status: string | null; closed_at: string | null } | undefined;

/** A team workspace mapped to an org that closed 40 days ago: due. */
async function closedOrg(name: string) {
  const r = await app.call('POST', '/workspaces', owner.token, { name });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ws = r.data.id as string;
  const closedAt = ago(40);
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_version, org_status, closed_at, mapped_by) VALUES (?, ?, ?, ?, 'team', 2, 'closed', ?, 'kept')").run(ws, ws, name, ago(100), closedAt);
  return { ws, closedAt };
}

/** The job's deleting transaction, as far as the race goes: the claim first, the delete only when it matched. */
function* jobDeletes(o: { ws: string; closedAt: string }): Q<boolean> {
  return yield* tx(function* () {
    const [claim, params] = claimClosedDueSql(o.ws, o.ws, o.closedAt, cutoff());
    if ((yield* run(claim, params as never)) !== 1) return false;
    yield* run('DELETE FROM workspaces WHERE id = ?', [o.ws]);
    return true;
  });
}
/** The org is no longer closed (what applying a fresh read does). Returns the rows changed. */
function* reopens(org: string): Q<number> {
  return yield* tx(function* () {
    const [sql, params] = setOrgStatusSql(org, 'active', new Date().toISOString());
    return yield* run(sql, params as never);
  });
}

/** Stop (once) right after the first write to org_workspaces: inside the transaction, with the row's lock held. */
function pauseAfterRowWrite() {
  const g = gate();
  let done = false;
  const hooks: StepHooks = {
    after: async (op: Exclude<Op, { m: 'tx' }>, at) => {
      if (done || !op.sql.startsWith('UPDATE org_workspaces SET')) return;
      done = true;
      assert.ok(at.inTx, 'the pause is inside the transaction');
      await g.wait();
    },
  };
  return { hooks, reached: g.reached, open: g.open };
}

test('Postgres: a reopening inside its transaction when the job claims the row: the claim waits, then matches nothing; nothing is deleted', { skip }, async () => {
  const o = await closedOrg('Reopened first');
  const pause = pauseAfterRowWrite();
  const reopening = B.run(reopens(o.ws), pause.hooks);
  await pause.reached; // the reopening is written, not committed: another session still sees "closed"
  const job = A.run(jobDeletes(o));
  await untilWaitingForLock(monitor, A.pid, 'the claim');
  assert.ok(exists(o.ws), 'nothing is decided while both are open');
  pause.open();
  assert.equal(await reopening, 1);
  assert.equal(await job, false, 'the claim looked at the row again after the reopening committed');
  assert.ok(exists(o.ws));
  assert.deepEqual({ ...row(o.ws) }, { org_status: 'active', closed_at: null });
});

test('Postgres: the job holds its claim when a reopening arrives: the reopening waits, the workspace is deleted, nothing is left to reopen', { skip }, async () => {
  const o = await closedOrg('Claimed first');
  const pause = pauseAfterRowWrite();
  const job = A.run(jobDeletes(o), pause.hooks);
  await pause.reached;
  const reopening = B.run(reopens(o.ws));
  await untilWaitingForLock(monitor, B.pid, 'the reopening');
  assert.ok(exists(o.ws), 'nothing is decided while both are open');
  pause.open();
  assert.equal(await job, true);
  assert.equal(await reopening, 0, 'the row went with the workspace');
  assert.ok(!exists(o.ws));
  assert.equal(row(o.ws), undefined);
});

test('Postgres: the job and a reopening started together, ten times: deleted and nothing reopened, or kept and open, never a mix', { skip }, async () => {
  const outcome = { deleted: 0, kept: 0 };
  for (let i = 0; i < 10; i++) {
    const o = await closedOrg(`Together ${i}`);
    const both = i % 2 ? [B.run(reopens(o.ws)), A.run(jobDeletes(o))].reverse() : [A.run(jobDeletes(o)), B.run(reopens(o.ws))];
    const [deleted, reopened] = [(await both[0]) as boolean, (await both[1]) as number];
    if (deleted) {
      assert.ok(!exists(o.ws), `round ${i}: deleted`);
      assert.equal(reopened, 0, `round ${i}: no row was reopened`);
      outcome.deleted++;
    } else {
      assert.equal(reopened, 1, `round ${i}: the reopening won`);
      assert.ok(exists(o.ws), `round ${i}: kept`);
      assert.deepEqual({ ...row(o.ws) }, { org_status: 'active', closed_at: null }, `round ${i}`);
      outcome.kept++;
    }
  }
  assert.equal(outcome.deleted + outcome.kept, 10, JSON.stringify(outcome));
});
