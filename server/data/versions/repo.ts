// Page version history for repository code: the dual-mode computations in core.ts, run through Kysely.
import { runAsync } from '../../platform/db/dual.ts';
import { inTx } from '../../platform/db/index.ts';
import * as core from './core.ts';
import type { Db } from '../db.ts';

type Reason = core.VersionMeta['reason'];

/** core.snapshot: its read-decide-write (identical content, the gap) was one synchronous run; now one transaction. */
export const snapshot = (exec: Db, pageId: string, reason: Reason = 'auto', at = Date.now()): Promise<string | null> =>
  inTx(exec, (tx) => runAsync(tx, core.snapshot(pageId, reason, at)));
export const listVersions = (exec: Db, pageId: string): Promise<core.VersionMeta[]> => runAsync(exec, core.listVersions(pageId));
export const getVersion = (exec: Db, pageId: string, id: string): Promise<(core.VersionMeta & { ydoc: Buffer }) | undefined> =>
  runAsync(exec, core.getVersion(pageId, id));
/** Each page's snapshot is its own transaction, as in the synchronous sweep (one run per page). */
export async function sweep(exec: Db, at = Date.now()): Promise<void> {
  for (const id of await runAsync(exec, core.sweepIds(at))) await snapshot(exec, id, 'auto', at);
}
