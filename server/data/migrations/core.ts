// Data migrations (Postgres migration domain 13e; rules and docs in server/dataMigrations.ts) as dual-mode computations
// (server/platform/db/dual.ts): run asynchronously at startup (server/data/migrations/repo.ts, a system scope) and
// synchronously by server/dataMigrations.ts (tests, and the fixture databases of tests/task-placement-migration.test.ts).
// Same statements, same order, same transactions as the synchronous code before.
import * as Y from 'yjs';
import { all, column, first, run, tx, type Q } from '../../platform/db/dual.ts';
import { clearPositionMigrations, newBoxId } from '../../collab.ts';
import { snapshot } from '../versions/core.ts';
import { convertPageDoc } from '../../../shared/pageDoc.ts';
import { taskPlaces } from '../../taskNotes.ts';

export const BATCH = 100;

const nextDocumentPages = (after: string, batch: number) =>
  column<string>("SELECT id FROM pages WHERE kind = 'document' AND id > ? ORDER BY id LIMIT ?", [after, batch]);
const readDoc = (id: string) => first<{ ydoc: Buffer | null }>('SELECT ydoc FROM pages WHERE id = ?', [id]);

/** Every remaining `kind = 'document'` page becomes a canvas (see server/dataMigrations.ts). Returns the count. */
export function* convertDocumentPages(batch = BATCH): Q<number> {
  let converted = 0;
  let after = '';
  for (;;) {
    const ids = yield* nextDocumentPages(after, batch);
    if (!ids.length) break;
    after = ids[ids.length - 1]!;
    for (const id of ids) {
      try {
        yield* tx(function* () {
          yield* snapshot(id, 'manual'); // nothing to keep for a page that was never written in
          const row = yield* readDoc(id);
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
          if (yield* run("UPDATE pages SET kind = 'canvas', ydoc = COALESCE(?, ydoc) WHERE id = ? AND kind = 'document'", [state, id])) converted++;
        });
      } catch (e) {
        // A damaged doc is left as it is (the server still reads a document's content); the rest go on.
        console.error(`Could not convert page ${id} to a canvas`, e);
      }
    }
  }
  return converted;
}

/** Empty the position-migration maps left in stored docs (see server/dataMigrations.ts). Returns the count. */
export function* clearStoredPositionMigrations(batch = BATCH): Q<number> {
  let cleaned = 0;
  let after = '';
  for (;;) {
    const ids = yield* column<string>(
      "SELECT id FROM pages WHERE id > ? AND instr(ydoc, CAST('__tiptap_position_migrations:' AS BLOB)) > 0 ORDER BY id LIMIT ?",
      [after, batch],
    );
    if (!ids.length) break;
    after = ids[ids.length - 1]!;
    for (const id of ids) {
      const doc = new Y.Doc();
      try {
        const row = yield* readDoc(id);
        if (!row?.ydoc?.length) continue;
        Y.applyUpdate(doc, new Uint8Array(row.ydoc));
        if (clearPositionMigrations(doc)) {
          yield* run('UPDATE pages SET ydoc = ? WHERE id = ?', [Buffer.from(Y.encodeStateAsUpdate(doc)), id]);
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

export const TASK_BOXES_STEP = '032-task-boxes';

/** Has the data step `name` finished (data_migrations, migration 032)? */
function* stepDone(name: string): Q<boolean> {
  return !!(yield* first('SELECT 1 FROM data_migrations WHERE name = ?', [name]));
}
const markDone = (name: string) => run('INSERT OR IGNORE INTO data_migrations (name, done_at) VALUES (?, ?)', [name, new Date().toISOString()]);

/** Fill tasks.box_id for tasks that were on a page before migration 032 (see server/dataMigrations.ts). */
export function* backfillTaskBoxes(batch = BATCH, stopAfter = Infinity): Q<number> {
  if (yield* stepDone(TASK_BOXES_STEP)) return 0;
  let changed = 0;
  let pages = 0;
  let after = '';
  for (;;) {
    const ids = yield* column<string>('SELECT DISTINCT page_id AS id FROM tasks WHERE page_id IS NOT NULL AND page_id > ? ORDER BY page_id LIMIT ?', [after, batch]);
    if (!ids.length) break;
    after = ids[ids.length - 1]!;
    for (const id of ids) {
      if (pages++ >= stopAfter) throw new Error('backfillTaskBoxes: stopped (test)');
      const doc = new Y.Doc();
      try {
        const row = yield* readDoc(id);
        if (!row?.ydoc?.length) continue;
        Y.applyUpdate(doc, new Uint8Array(row.ydoc));
        const box = new Map(taskPlaces(doc).map((p) => [p.id, p.box]));
        yield* tx(function* () {
          for (const t of yield* all<{ id: string; b: string | null }>('SELECT id, box_id AS b FROM tasks WHERE page_id = ?', [id])) {
            if (!box.has(t.id)) continue; // no line on its page: nothing to cache
            const b = box.get(t.id) ?? null;
            if (b !== t.b && (yield* run('UPDATE tasks SET box_id = ? WHERE id = ? AND page_id = ?', [b, t.id, id]))) changed++;
          }
        });
      } catch (e) {
        console.error(`Could not read the task boxes of page ${id}`, e);
      } finally {
        doc.destroy();
      }
    }
  }
  yield* markDone(TASK_BOXES_STEP);
  return changed;
}
