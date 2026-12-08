// Data migrations: changes to stored content (Yjs docs) that SQL can't make. They run at
// startup, after the schema migrations (server/db.ts) and before the server takes requests.
// Each step must be idempotent (safe to run on every start): it finds what still needs doing
// and does only that, in small batches so a large database is never held in memory at once.
import * as Y from 'yjs';
import type Database from 'better-sqlite3';
import { db } from './db.ts';
import { clearPositionMigrations, newBoxId } from './collab.ts';
import { snapshot } from './versions.ts';
import { convertPageDoc } from '../shared/pageDoc.ts';
import { taskPlaces } from './taskNotes.ts';

const BATCH = 100;

/**
 * Every page is a canvas (docs/PLAN_CANVAS.md, decision of 2026-11-11): turn each remaining
 * `kind = 'document'` page into a canvas whose one wide box holds its content (lossless, the
 * same conversion as POST /pages/:id/convert). The page as it was is kept as a version first,
 * so it can be restored from Version history. Edit times are left alone. Returns the count.
 */
export function convertDocumentPages(batch = BATCH): number {
  const next = db.prepare("SELECT id FROM pages WHERE kind = 'document' AND id > ? ORDER BY id LIMIT ?");
  const read = db.prepare('SELECT ydoc FROM pages WHERE id = ?');
  const write = db.prepare("UPDATE pages SET kind = 'canvas', ydoc = COALESCE(?, ydoc) WHERE id = ? AND kind = 'document'");
  let converted = 0;
  let after = '';
  for (;;) {
    const ids = (next.all(after, batch) as { id: string }[]).map((r) => r.id);
    if (!ids.length) break;
    after = ids[ids.length - 1]!;
    for (const id of ids) {
      try {
        db.transaction(() => {
          snapshot(id, 'manual'); // nothing to keep for a page that was never written in
          const row = read.get(id) as { ydoc: Buffer | null } | undefined;
          if (!row) return;
          let state: Buffer | null = null;
          if (row.ydoc?.length) {
            const doc = new Y.Doc();
            try {
              Y.applyUpdate(doc, new Uint8Array(row.ydoc));
              convertPageDoc(doc, 'canvas', newBoxId);
              state = Buffer.from(Y.encodeStateAsUpdate(doc));
            } finally {
              doc.destroy();
            }
          }
          if (write.run(state, id).changes) converted++;
        })();
      } catch (e) {
        // A damaged doc is left as it is (the server still reads a document's content); the rest go on.
        console.error(`Could not convert page ${id} to a canvas`, e);
      }
    }
  }
  return converted;
}

/**
 * Empty the position-migration maps that @tiptap/y-tiptap 3.0.x left in stored docs (see
 * clearPositionMigrations). Only pages whose doc mentions the map are read; a page is written
 * only if something was removed, so later starts just re-read those pages. Returns the count.
 */
export function clearStoredPositionMigrations(batch = BATCH): number {
  const next = db.prepare("SELECT id FROM pages WHERE id > ? AND instr(ydoc, CAST('__tiptap_position_migrations:' AS BLOB)) > 0 ORDER BY id LIMIT ?");
  const read = db.prepare('SELECT ydoc FROM pages WHERE id = ?');
  const write = db.prepare('UPDATE pages SET ydoc = ? WHERE id = ?');
  let cleaned = 0;
  let after = '';
  for (;;) {
    const ids = (next.all(after, batch) as { id: string }[]).map((r) => r.id);
    if (!ids.length) break;
    after = ids[ids.length - 1]!;
    for (const id of ids) {
      const doc = new Y.Doc();
      try {
        const row = read.get(id) as { ydoc: Buffer | null } | undefined;
        if (!row?.ydoc?.length) continue;
        Y.applyUpdate(doc, new Uint8Array(row.ydoc));
        if (clearPositionMigrations(doc)) {
          write.run(Buffer.from(Y.encodeStateAsUpdate(doc)), id);
          cleaned++;
        }
      } catch (e) {
        console.error(`Could not clean page ${id}`, e);
      } finally {
        doc.destroy();
      }
    }
  }
  return cleaned;
}

/** Has the data step `name` finished (data_migrations, migration 032)? */
const stepDone = (database: Database.Database, name: string) => !!database.prepare('SELECT 1 FROM data_migrations WHERE name = ?').get(name);
const markDone = (database: Database.Database, name: string) => database.prepare('INSERT OR IGNORE INTO data_migrations (name, done_at) VALUES (?, ?)').run(name, new Date().toISOString());

export const TASK_BOXES_STEP = '032-task-boxes';

/**
 * Fill the placement cache (tasks.box_id, migration 032) for tasks that were on a page before it existed: the box each
 * task's line is in, read from the page's stored document (docs/design/task-model.md §7). Pages are only read, never
 * written, and no other column changes, so every page and every task list stays exactly as it was. Subtask parents are
 * deliberately NOT re-derived from nesting here (that would change some users' task lists); see the design notes in
 * server/taskPlacement.ts. Each page is its own transaction and the step is recorded as done only at the end, so an
 * interrupted run just runs again (re-running computes the same values). `database` is for tests (default: the server's); `stopAfter` (tests) throws after that many
 * pages, like a crash. Returns how many tasks it changed.
 */
export function backfillTaskBoxes(database: Database.Database = db, batch = BATCH, stopAfter = Infinity): number {
  if (stepDone(database, TASK_BOXES_STEP)) return 0;
  const next = database.prepare('SELECT DISTINCT page_id AS id FROM tasks WHERE page_id IS NOT NULL AND page_id > ? ORDER BY page_id LIMIT ?');
  const read = database.prepare('SELECT ydoc FROM pages WHERE id = ?');
  const rows = database.prepare('SELECT id, box_id AS b FROM tasks WHERE page_id = ?');
  const write = database.prepare('UPDATE tasks SET box_id = ? WHERE id = ? AND page_id = ?');
  let changed = 0;
  let pages = 0;
  let after = '';
  for (;;) {
    const ids = (next.all(after, batch) as { id: string }[]).map((r) => r.id);
    if (!ids.length) break;
    after = ids[ids.length - 1]!;
    for (const id of ids) {
      if (pages++ >= stopAfter) throw new Error('backfillTaskBoxes: stopped (test)');
      const doc = new Y.Doc();
      try {
        const row = read.get(id) as { ydoc: Buffer | null } | undefined;
        if (!row?.ydoc?.length) continue;
        Y.applyUpdate(doc, new Uint8Array(row.ydoc));
        const box = new Map(taskPlaces(doc).map((p) => [p.id, p.box]));
        database.transaction(() => {
          for (const t of rows.all(id) as { id: string; b: string | null }[]) {
            if (!box.has(t.id)) continue; // no line on its page: nothing to cache
            const b = box.get(t.id) ?? null;
            if (b !== t.b && write.run(b, t.id, id).changes) changed++;
          }
        })();
      } catch (e) {
        console.error(`Could not read the task boxes of page ${id}`, e);
      } finally {
        doc.destroy();
      }
    }
  }
  markDone(database, TASK_BOXES_STEP);
  return changed;
}

/** Run every data migration; logs what each one changed. */
export function runDataMigrations() {
  const pages = convertDocumentPages();
  if (pages) console.log(`Data migration: converted ${pages} document page${pages === 1 ? '' : 's'} to canvas pages (each kept as a version)`);
  const cleaned = clearStoredPositionMigrations();
  if (cleaned) console.log(`Data migration: removed editor position records from ${cleaned} page${cleaned === 1 ? '' : 's'}`);
  const boxes = backfillTaskBoxes();
  if (boxes) console.log(`Data migration: recorded the box of ${boxes} task${boxes === 1 ? '' : 's'} on pages`);
}
