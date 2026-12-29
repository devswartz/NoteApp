// The decisions about files that are still owed (the `decide_after` mark, migration 050), made by a job: shortly
// after the server starts listening and then hourly (startFileDecisions, called from server/index.ts). The rules are in purge.ts (decideAgain); this is the part that runs them with
// a database handle, writes the log line and starts the storage sweep.
import { runAsync } from '../../platform/db/dual.ts';
import { withSystemScope } from '../db.ts';
import { sweepSoon } from '../../storage/files.ts';
import { decideAgain, logDecidedAgain, type DecidedAgain } from './purge.ts';

export async function decideFilesAgain(at: Date = new Date(), graceMs?: number): Promise<DecidedAgain> {
  // A system scope: the search must see every workspace (purge.ts, ROW-LEVEL SECURITY).
  const r = await withSystemScope('file decisions', (db) => runAsync(db, decideAgain(at, graceMs)));
  logDecidedAgain(r);
  if (r.removed) void sweepSoon(); // the rows are committed; the objects go with the sweep
  return r;
}

const HOUR = 3600_000;
/**
 * How long the job waits before its next run. Normally an hour. After runs whose search ran out of time
 * (`timeouts` in a row): 1 h, 2 h, 4 h, 8 h, 16 h, then 24 h. The search holds the database connection while it
 * runs, so one that can't finish must not be repeated every hour. Any run that does not time out puts it back to an
 * hour. Kept in memory only: a restart begins again with the run after start.
 */
export const nextDecideDelayMs = (timeouts: number): number => Math.min(24 * HOUR, HOUR * 2 ** Math.max(0, Math.min(timeouts, 6) - 1));

/**
 * Starts the job: first run `firstDelayMs` after the call (the caller has started listening; the first run must not
 * hold up the start), then again after nextDecideDelayMs. Returns a function that stops it.
 */
export function startFileDecisions(opts: { firstDelayMs?: number; run?: () => Promise<DecidedAgain>; delay?: (timeouts: number) => number } = {}): () => void {
  const run = opts.run ?? (() => decideFilesAgain());
  const delay = opts.delay ?? nextDecideDelayMs;
  let timeouts = 0;
  let stopped = false;
  let timer: NodeJS.Timeout;
  const tick = async () => {
    try {
      const r = await run();
      timeouts = r.searchFailed && r.timedOut ? timeouts + 1 : 0;
    } catch (e) {
      timeouts = 0;
      console.error('file decisions crashed', e);
    }
    if (!stopped) timer = setTimeout(() => void tick(), delay(timeouts)).unref();
  };
  timer = setTimeout(() => void tick(), opts.firstDelayMs ?? 15_000).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
