// Page content storage (pages.ydoc, pages.text, the pages_fts index) as dual-mode computations
// (server/platform/db/dual.ts; Postgres migration domain 5). Written once; run synchronously by server/collab.ts (the
// save timers, room loads and server-side edits keep their exact timing: a save is still one synchronous run, so
// only one is ever in flight per page) and asynchronously by repositories (server/data/pages/repo.ts).
//
// pages_fts is an SQLite FTS5 table: the DELETE + INSERT pairs here need a Postgres twin (plan §10).
import { now } from '../../db.ts';
import { first, run, tx, value, type Q } from '../../platform/db/dual.ts';

/**
 * What goes into pages_fts.text for a page: nothing while it is locked. The same query as `searchableText` in
 * server/locks.ts (domain 13a), which keeps its own for its callers.
 */
export function* searchableText(pageId: string, text: string): Q<string> {
  return (yield* value('SELECT locked_by FROM pages WHERE id = ?', [pageId])) ? '' : text;
}

/** A page's stored doc and kind, for opening a collab room. */
export const roomRow = (pageId: string) => first<{ ydoc: Buffer | null; kind: string }>('SELECT ydoc, kind FROM pages WHERE id = ?', [pageId]);

export function* pageExists(pageId: string): Q<boolean> {
  return !!(yield* first('SELECT 1 FROM pages WHERE id = ?', [pageId]));
}

/** A page's stored doc and title (server-side edits of a page nobody has open). */
export const storedDocRow = (pageId: string) => first<{ ydoc: Buffer | null; title: string }>('SELECT ydoc, title FROM pages WHERE id = ?', [pageId]);

/** A page's stored doc only; undefined if the page doesn't exist. */
export const storedDoc = (pageId: string) => first<{ ydoc: Buffer | null }>('SELECT ydoc FROM pages WHERE id = ?', [pageId]);

export const pageKind = (pageId: string) => value<string>('SELECT kind FROM pages WHERE id = ?', [pageId]);

/** A live room's save: content, search text and index, in one transaction (collab persistNow). */
export function* saveRoom(pageId: string, state: Buffer, text: string, lastEditor: string | null): Q<void> {
  yield* tx(function* () {
    yield* run('UPDATE pages SET ydoc = ?, text = ?, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?', [state, text, now(), lastEditor, pageId]);
    const title = (yield* first<{ title: string }>('SELECT title FROM pages WHERE id = ?', [pageId]))!.title;
    yield* run('DELETE FROM pages_fts WHERE page_id = ?', [pageId]);
    yield* run('INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [pageId, title, yield* searchableText(pageId, text)]);
  });
}

/** A server-side edit of a page nobody has open: content and index, in one transaction (collab editPageDoc). */
export function* saveStoredDoc(pageId: string, state: Buffer, text: string, title: string): Q<void> {
  yield* tx(function* () {
    yield* run('UPDATE pages SET ydoc = ?, text = ? WHERE id = ?', [state, text, pageId]);
    yield* run('DELETE FROM pages_fts WHERE page_id = ?', [pageId]);
    yield* run('INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [pageId, title, yield* searchableText(pageId, text)]);
  });
}

/** A seeded page's first content (collab seedPageDoc): not a transaction of its own, as before (callers hold one). */
export function* saveSeededDoc(pageId: string, state: Buffer, text: string): Q<void> {
  yield* run("UPDATE pages SET ydoc = ?, text = ?, kind = 'canvas' WHERE id = ?", [state, text, pageId]);
  const title = (yield* first<{ title: string }>('SELECT title FROM pages WHERE id = ?', [pageId]))!.title;
  yield* run('DELETE FROM pages_fts WHERE page_id = ?', [pageId]);
  yield* run('INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [pageId, title, yield* searchableText(pageId, text)]);
}

/** A task that lives on this page as a top-level task (collab's guard for outside editors). */
export function* taskLivesOnPage(taskId: string, pageId: string): Q<boolean> {
  return !!(yield* first('SELECT 1 FROM tasks WHERE id = ? AND page_id = ? AND parent_id IS NULL AND occurrence_of IS NULL AND deleted_at IS NULL', [taskId, pageId]));
}
