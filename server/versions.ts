// Page version history. Owner: Editor & Notes.
//
// The logic and SQL are in server/data/versions/core.ts (dual-mode, Postgres migration domain 5). These are the
// synchronous runners, same names and signatures as before, for callers not ported yet (collab's room load, the
// canvas data migration, the AI connector, tests); the page routes use server/data/versions/repo.ts.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import { withSystemReadScope, withSystemScope } from './data/db.ts';
import * as core from './data/versions/core.ts';
import * as repo from './data/versions/repo.ts';

export { MIN_GAP_MS, type VersionMeta } from './data/versions/core.ts';

type Reason = core.VersionMeta['reason'];

/**
 * Snapshot the page's stored state. For 'auto', skips if nothing changed since the last
 * snapshot or the last one is younger than MIN_GAP_MS. Returns the new version id, or null.
 */
export const snapshot = (pageId: string, reason: Reason = 'auto', at = Date.now()): string | null => runSync(db, core.snapshot(pageId, reason, at));
/** Thin out old snapshots: keep everything < 24 h, one per hour < 7 d, one per day after; cap the total. */
export const prune = (pageId: string, at = Date.now()): void => runSync(db, core.prune(pageId, at));
export const listVersions = (pageId: string): core.VersionMeta[] => runSync(db, core.listVersions(pageId));
export const getVersion = (pageId: string, id: string): (core.VersionMeta & { ydoc: Buffer }) | undefined => runSync(db, core.getVersion(pageId, id));
/** Snapshot every page edited since its last snapshot (respecting MIN_GAP_MS). */
export const sweep = (at = Date.now()): void => runSync(db, core.sweep(at));

let timer: NodeJS.Timeout | null = null;
/** Start the background sweep (idempotent; doesn't keep the process alive). */
export function startVersionSweep() {
  if (timer) return;
  let running = false;
  timer = setInterval(() => {
    // The sweep yields between pages, so a very long one could still be running at the next tick: never two at once.
    if (running) return;
    running = true;
    withSystemReadScope('housekeeping', (read) => withSystemScope('housekeeping', (exec) => repo.sweep(exec, Date.now(), read)))
      .catch((e) => console.error('version sweep failed', e))
      .finally(() => (running = false));
  }, core.SWEEP_MS);
  timer.unref();
}
