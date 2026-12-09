// Full-text search queries (Postgres migration domain 5). SQLite FTS5: `MATCH`, `snippet()`, `bm25()` and
// `json_each(@ws)` need Postgres twins (plan §10: tsvector / pg_trgm, `= ANY`).
import { all } from '../../platform/db/raw.ts';
import { PAGE_VISIBLE, TASK_VISIBLE } from '../access/repo.ts';
import type { Db } from '../db.ts';

export interface PageHitRow {
  id: string;
  title: string;
  icon: string | null;
  snippet: string;
  notebookName: string;
  sectionName: string;
  sectionId: string;
  workspaceId: string;
}

/** Title matches weigh 10× text matches; recently edited pages win ties. */
export const pageHits = (exec: Db, p: { fts: string; ws: string; userId: string; limit: number }) =>
  all<PageHitRow>(
    exec,
    `SELECT pg.id, pg.title, pg.icon,
         CASE WHEN length(f.text) > 0 THEN snippet(pages_fts, 2, '«', '»', '…', 14) ELSE '' END AS snippet,
         n.name AS notebookName, s.name AS sectionName, s.id AS sectionId, n.workspace_id AS workspaceId
       FROM pages_fts f JOIN pages pg ON pg.id = f.page_id JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
       WHERE pages_fts MATCH @fts AND n.workspace_id IN (SELECT value FROM json_each(@ws)) AND ${PAGE_VISIBLE}
       ORDER BY bm25(pages_fts, 0, 10, 1), pg.updated_at DESC, pg.id LIMIT @limit`,
    p,
  );

/** Open tasks first, then by rank (title 10× description), then most recently edited. */
export const taskHits = <R>(exec: Db, p: { fts: string; ws: string; userId: string; limit: number }) =>
  all<R>(
    exec,
    `SELECT t.*, snippet(tasks_fts, 2, '«', '»', '…', 10) AS fts_snippet
       FROM tasks_fts f JOIN tasks t ON t.id = f.task_id
       WHERE tasks_fts MATCH @fts AND t.workspace_id IN (SELECT value FROM json_each(@ws)) AND t.occurrence_of IS NULL AND ${TASK_VISIBLE}
       ORDER BY t.status = 'done', bm25(tasks_fts, 0, 10, 1), t.updated_at DESC, t.id LIMIT @limit`,
    p,
  );
