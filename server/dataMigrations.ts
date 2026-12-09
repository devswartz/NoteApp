// Data migrations: changes to stored content (Yjs docs) that SQL can't make. They run at
// startup, after the schema migrations (server/db.ts) and before the server takes requests.
// Each step must be idempotent (safe to run on every start): it finds what still needs doing
// and does only that, in small batches so a large database is never held in memory at once.
//
// The steps are dual-mode computations in server/data/migrations/core.ts (Postgres migration domain 13e). Startup runs
// them through the repository layer (runDataMigrations, a system scope); the synchronous runners below keep their
// names and signatures for tests (backfillTaskBoxes runs on a fixture database there).
import type Database from 'better-sqlite3';
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import { withSystemScope } from './data/db.ts';
import * as core from './data/migrations/core.ts';
import * as repo from './data/migrations/repo.ts';

export { TASK_BOXES_STEP } from './data/migrations/core.ts';

/**
 * Every page is a canvas (docs/PLAN_CANVAS.md, decision of 2026-11-11): turn each remaining
 * `kind = 'document'` page into a canvas whose one wide box holds its content (lossless, the
 * same conversion as POST /pages/:id/convert). The page as it was is kept as a version first,
 * so it can be restored from Version history. Edit times are left alone. Returns the count.
 */
export const convertDocumentPages = (batch = core.BATCH): number => runSync(db, core.convertDocumentPages(batch));

/**
 * Empty the position-migration maps that @tiptap/y-tiptap 3.0.x left in stored docs (see
 * clearPositionMigrations). Only pages whose doc mentions the map are read; a page is written
 * only if something was removed, so later starts just re-read those pages. Returns the count.
 */
export const clearStoredPositionMigrations = (batch = core.BATCH): number => runSync(db, core.clearStoredPositionMigrations(batch));

/**
 * Fill the placement cache (tasks.box_id, migration 032) for tasks that were on a page before it existed: the box each
 * task's line is in, read from the page's stored document (docs/design/task-model.md §7). Pages are only read, never
 * written, and no other column changes, so every page and every task list stays exactly as it was. Subtask parents are
 * deliberately NOT re-derived from nesting here (that would change some users' task lists); see the design notes in
 * server/taskPlacement.ts. Each page is its own transaction and the step is recorded as done only at the end, so an
 * interrupted run just runs again (re-running computes the same values). `database` is for tests (default: the server's); `stopAfter` (tests) throws after that many
 * pages, like a crash. Returns how many tasks it changed.
 */
export const backfillTaskBoxes = (database: Database.Database = db, batch = core.BATCH, stopAfter = Infinity): number =>
  runSync(database, core.backfillTaskBoxes(batch, stopAfter));

/** Run every data migration; logs what each one changed. */
export async function runDataMigrations() {
  await withSystemScope('data migration', async (exec) => {
    const pages = await repo.convertDocumentPages(exec);
    if (pages) console.log(`Data migration: converted ${pages} document page${pages === 1 ? '' : 's'} to canvas pages (each kept as a version)`);
    const cleaned = await repo.clearStoredPositionMigrations(exec);
    if (cleaned) console.log(`Data migration: removed editor position records from ${cleaned} page${cleaned === 1 ? '' : 's'}`);
    const boxes = await repo.backfillTaskBoxes(exec);
    if (boxes) console.log(`Data migration: recorded the box of ${boxes} task${boxes === 1 ? '' : 's'} on pages`);
  });
}
