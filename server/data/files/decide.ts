// The decisions about files that are still owed (the `decide_after` mark, migration 050), made by a job: hourly and
// at server start (server/index.ts). The rules are in purge.ts (decideAgain); this is the part that runs them with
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
