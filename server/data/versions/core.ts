// Page version history as dual-mode computations (server/platform/db/dual.ts; Postgres migration domain 5): written
// once, run synchronously by server/versions.ts (collab's room load, the canvas data migration, the AI connector,
// tests) and asynchronously by the page routes (server/data/versions/repo.ts). Same statements, same order.
//
// Snapshots are full Yjs states copied from pages.ydoc. No hook into the collab server is needed: a snapshot is taken
//   - by a background sweep every SWEEP_MS for pages edited since their last snapshot
//     (at most one per page per MIN_GAP_MS), and when someone opens the history;
//   - before a restore, so a restore can itself be undone.
// Retention: every snapshot from the last 24 h, then one per hour for 7 days, then one per day, up to MAX_PER_PAGE.
import { newId } from '../../db.ts';
import { all, column, first, run, tx, type Q } from '../../platform/db/dual.ts';

export const MIN_GAP_MS = 10 * 60 * 1000;
export const SWEEP_MS = 5 * 60 * 1000;
const MAX_PER_PAGE = 200;

export interface VersionMeta {
  id: string;
  title: string;
  authorId: string | null;
  reason: 'auto' | 'restore' | 'manual';
  /** When the content was last edited before this snapshot. */
  at: string;
  createdAt: string;
}

type Reason = VersionMeta['reason'];

/**
 * Snapshot the page's stored state. For 'auto', skips if nothing changed since the last
 * snapshot or the last one is younger than MIN_GAP_MS. Returns the new version id, or null.
 */
export function* snapshot(pageId: string, reason: Reason = 'auto', at = Date.now()): Q<string | null> {
  const page = yield* first<{ ydoc: Buffer | null; title: string; updated_at: string; updated_by: string | null }>(
    'SELECT ydoc, title, updated_at, updated_by FROM pages WHERE id = ?',
    [pageId],
  );
  if (!page?.ydoc?.length) return null;
  const last = yield* first<{ page_updated_at: string; created_at: string; ydoc: Buffer }>(
    'SELECT page_updated_at, created_at, ydoc FROM page_versions WHERE page_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    [pageId],
  );
  if (last && last.ydoc.equals(page.ydoc)) return null; // identical content
  if (reason === 'auto' && last) {
    if (last.page_updated_at >= page.updated_at) return null;
    if (at - Date.parse(last.created_at) < MIN_GAP_MS) return null;
  }
  const id = newId();
  yield* run('INSERT INTO page_versions (id, page_id, ydoc, title, author_id, reason, page_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    id,
    pageId,
    page.ydoc,
    page.title,
    page.updated_by,
    reason,
    page.updated_at,
    new Date(at).toISOString(),
  ]);
  yield* prune(pageId, at);
  return id;
}

/** Thin out old snapshots: keep everything < 24 h, one per hour < 7 d, one per day after; cap the total. */
export function* prune(pageId: string, at = Date.now()): Q<void> {
  const rows = yield* all<{ id: string; created_at: string }>('SELECT id, created_at FROM page_versions WHERE page_id = ? ORDER BY created_at DESC, id DESC', [pageId]);
  const keep = new Set<string>();
  const buckets = new Set<string>();
  for (const r of rows) {
    const age = at - Date.parse(r.created_at);
    const t = r.created_at;
    const bucket = age < 864e5 ? r.id : age < 7 * 864e5 ? `h${t.slice(0, 13)}` : `d${t.slice(0, 10)}`;
    if (buckets.has(bucket)) continue;
    buckets.add(bucket);
    if (keep.size < MAX_PER_PAGE) keep.add(r.id);
  }
  const drop = rows.filter((r) => !keep.has(r.id));
  yield* tx(function* () {
    for (const r of drop) yield* run('DELETE FROM page_versions WHERE id = ?', [r.id]);
  });
}

export function* listVersions(pageId: string): Q<VersionMeta[]> {
  return yield* all<VersionMeta>(
    `SELECT id, title, author_id AS authorId, reason, page_updated_at AS at, created_at AS createdAt
       FROM page_versions WHERE page_id = ? ORDER BY created_at DESC, id DESC`,
    [pageId],
  );
}

export function* getVersion(pageId: string, id: string): Q<(VersionMeta & { ydoc: Buffer }) | undefined> {
  return yield* first<VersionMeta & { ydoc: Buffer }>(
    `SELECT id, title, author_id AS authorId, reason, page_updated_at AS at, created_at AS createdAt, ydoc
       FROM page_versions WHERE page_id = ? AND id = ?`,
    [pageId, id],
  );
}

/** Pages edited since their last snapshot (the sweep's candidates). */
export function* sweepIds(at = Date.now()): Q<string[]> {
  const since = new Date(at - 2 * SWEEP_MS - MIN_GAP_MS).toISOString();
  return yield* column<string>(
    `SELECT p.id FROM pages p WHERE p.deleted_at IS NULL AND p.updated_at > ? AND p.updated_at > COALESCE(
         (SELECT MAX(v.page_updated_at) FROM page_versions v WHERE v.page_id = p.id), '')`,
    [since],
  );
}

/** Snapshot every page edited since its last snapshot (respecting MIN_GAP_MS). */
export function* sweep(at = Date.now()): Q<void> {
  for (const id of yield* sweepIds(at)) yield* snapshot(id, 'auto', at);
}
