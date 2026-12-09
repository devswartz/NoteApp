// Full-text search over pages (title + text) and tasks (title + description). Owner: Editor & Notes.
//
//   GET /api/workspaces/:id/search?q=<text>&limit=<1..50, default 20>
//   → SearchResult (shared/types.ts): { pages: [...], tasks: [...] }, best match first.
//
// Each term is prefix-matched ("plan" finds "planning"), stemmed (porter), and all
// terms must match. Snippets wrap matched terms in « and ». Only notebooks/tasks
// the caller can see are searched.
import { Router } from 'express';
import { requireRole } from '../data/access/repo.ts';
import { withOrgScope, type Db } from '../data/db.ts';
import * as repo from '../data/search/repo.ts';
import { sectionChain } from '../data/tree/repo.ts';
import { rowToTask } from '../tasks.ts';
import { viewTasks } from '../data/locks/repo.ts';
import { h, param } from '../http.ts';
import type { SearchResult } from '../../shared/types.ts';

export const searchRoutes = Router();

/** Turn user input into a safe FTS5 query: every term quoted and prefix-matched, ANDed together. */
export function ftsQuery(q: string): string {
  return q
    .split(/\s+/)
    // A NUL ends the quoted string early ("unterminated string"), which was a 500.
    .map((t) => t.replace(/["«»\u0000]/g, '').trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((t) => `"${t}"*`)
    .join(' ');
}

export function search(exec: Db, workspaceId: string, userId: string, q: string, limit = 20): Promise<SearchResult> {
  return searchIn(exec, [workspaceId], userId, q, limit);
}

/** search() over several workspaces (callers pass only workspaces the user is a member of). Best match first overall. */
export async function searchIn(exec: Db, workspaceIds: string[], userId: string, q: string, limit = 20): Promise<SearchResult> {
  const fts = ftsQuery(q);
  if (!fts || !workspaceIds.length) return { pages: [], tasks: [] };
  const p = { fts, ws: JSON.stringify(workspaceIds), userId, limit };
  const pages: SearchResult['pages'] = [];
  for (const { sectionId, ...hit } of await repo.pageHits(exec, p)) {
    // "Notebook › Section › Subsection": sections share their notebook's access, so the whole path is visible.
    pages.push({ ...hit, path: [hit.notebookName, ...(await sectionChain(exec, sectionId)).map((s) => s.name)].join(' › ') });
  }
  const rows = await repo.taskHits<Parameters<typeof rowToTask>[0] & { fts_snippet: string }>(exec, p);
  const tasks = rows.map((r) => {
    const t = rowToTask(r);
    // Only a description match is worth a snippet; the title is shown anyway.
    return r.fts_snippet.includes('«') ? { ...t, snippet: r.fts_snippet } : t;
  });
  // Tasks on the caller's locked page match on their title only while unlocked; otherwise they are left out (a
  // "Locked task" hit would confirm what was searched for). Page bodies of locked pages are never indexed.
  return { pages, tasks: (await viewTasks(exec, tasks, userId)).filter((t) => !t.locked) };
}

searchRoutes.get(
  '/workspaces/:id/search',
  h((req) => {
    const workspaceId = param(req, 'id');
    return withOrgScope(workspaceId, async (db) => {
      await requireRole(db, workspaceId, req.user.id, 'viewer');
      const q = String(req.query.q ?? '').trim().slice(0, 200);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      return search(db, workspaceId, req.user.id, q, limit);
    });
  }),
);
