// Reuse a test fixture for as long as nothing has written to the database since it was built. For tests that run many
// cases against "fresh" resources where most cases (reads, refusals) change nothing: tests/authz-audit.test.ts and
// tests/permissions.test.ts.
import assert from 'node:assert/strict';

/**
 * A counter that moves whenever a row is inserted, updated or deleted in this process's database (any table, by any
 * code, committed or rolled back). Only equality means anything.
 * Not seen: TRUNCATE on Postgres (its statistics skip it; no server code uses it), and a write that a request leaves
 * for after its response, if it lands between this count and the next request. It counts from the next case on.
 */
async function writeCount(): Promise<string> {
  const { db } = await import('../../server/db.ts');
  if (process.env.DB_DRIVER !== 'postgres') return String((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
  // Each test process has its own schema, so its table statistics count only its own writes. Postgres reports a
  // session's counts with a delay unless told to flush them, which it then does as this statement ends.
  db.prepare('SELECT pg_stat_force_next_flush()').get();
  const r = db.prepare('SELECT CAST(SUM(n_tup_ins + n_tup_upd + n_tup_del) AS TEXT) AS n FROM pg_stat_user_tables WHERE schemaname = current_schema()').get() as { n: string | null };
  assert.ok(r.n && r.n !== '0', 'Postgres table statistics are on (track_counts): without them a used fixture would look untouched');
  return r.n;
}

/**
 * Wraps `build`: gives the last fixture if the database is still exactly as it was when that fixture was finished, else
 * a new one. This asks the database rather than trusting the method or the status, so a GET that records something, a
 * refusal that writes anyway and a background write all cost a new fixture instead of leaking into the next case.
 */
export function untouched<F>(build: () => Promise<F>): () => Promise<F> {
  let last: { fx: F; writes: string } | undefined;
  return async () => {
    if (!last || last.writes !== (await writeCount())) {
      const fx = await build();
      last = { fx, writes: await writeCount() };
    }
    return last.fx;
  };
}
