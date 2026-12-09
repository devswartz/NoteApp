// Data migrations for the startup path: the dual-mode computations in core.ts, run through Kysely (a system scope,
// server/dataMigrations.ts). Each page's transaction is the same as in the synchronous runners.
import { runAsync } from '../../platform/db/dual.ts';
import * as core from './core.ts';
import type { Db } from '../db.ts';

export const convertDocumentPages = (exec: Db, batch = core.BATCH) => runAsync(exec, core.convertDocumentPages(batch));
export const clearStoredPositionMigrations = (exec: Db, batch = core.BATCH) => runAsync(exec, core.clearStoredPositionMigrations(batch));
export const backfillTaskBoxes = (exec: Db, batch = core.BATCH) => runAsync(exec, core.backfillTaskBoxes(batch));
