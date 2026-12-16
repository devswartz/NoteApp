// METRICS_EXCLUDE_SUBS: demo accounts (users.external_sub) are left out of the user counts in metrics and admin stats.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp } from './helpers/app.ts';

let app: TestApp;
before(async () => { app = await startTestApp(); });
after(async () => { await app.close(); delete process.env.METRICS_EXCLUDE_SUBS; });

test('excluded subs drop out of users totals and sign-ups', async () => {
  const { withSystemScope } = await import('../server/data/db.ts');
  const { run } = await import('../server/platform/db/index.ts');
  const metrics = await import('../server/data/metrics/repo.ts');
  const admin = await import('../server/data/admin/repo.ts');
  const now = new Date().toISOString();
  await withSystemScope('test', async (db) => {
    for (const [id, sub] of [['mx-1', 'sub-keep'], ['mx-2', 'sub-demo'], ['mx-3', null]] as const) {
      await run(db, 'INSERT INTO users (id, email, name, password_hash, color, created_at, external_sub) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, `${id}@x.test`, id, 'x', '#000', now, sub]);
    }
  });
  const totals = () => withSystemScope('test', async (db) => ({
    m: (await metrics.contentTotals(db, Date.now())).users,
    a: (await admin.stats(db, now)).users,
    s: [...(await metrics.signupsByDay(db, now.slice(0, 10))).values()].reduce((x, y) => x + y, 0),
  }));
  delete process.env.METRICS_EXCLUDE_SUBS;
  const before = await totals();
  process.env.METRICS_EXCLUDE_SUBS = ' sub-demo , ,other ';
  const after = await totals();
  assert.equal(after.m, before.m - 1);
  assert.equal(after.a, before.a - 1);
  assert.equal(after.s, before.s - 1);
});
