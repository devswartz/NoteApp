// Search parity, SQLite FTS5 ⇄ Postgres tsvector (docs/design/postgres-cutover-runbook.md, "Search parity").
//
// Compares the FULL set of matches (no LIMIT, no access rules) of each query in pages_fts and tasks_fts on both
// engines: the search API returns the best 20 by rank, and FTS5's bm25 and Postgres's ts_rank order close matches
// differently, so a limited answer can hold different hits even when both engines match the same rows.
//
// The one difference allowed: Postgres's parser keeps URLs, e-mail addresses, file paths and dotted numbers as one
// token where FTS5's unicode61 splits them into words, so "bar" finds "foo@bar.com" only on SQLite (the whole token,
// or its start, is found on both). A differing row is "explained" when Postgres, given the row's text with every
// non-letter/digit run turned into a space (FTS5's split), answers as SQLite does for that row. Anything else fails.
import type Database from 'better-sqlite3';
import type { PgCompatDatabase } from '../../server/platform/db/pg/index.ts';
import { ftsQuery } from '../../server/data/search/query.ts';
import { pgQuery } from './lib.ts';

/** Queries the API check sends (GET /workspaces/:id/search?q=…), also checked here. */
export const API_SEARCH_QUERIES = ['a', 'the', 'chu', 'plan', 'running', 'cafe', 'to do'];

const TABLES = [
  { name: 'pages_fts', id: 'page_id', cols: ['title', 'text'] },
  { name: 'tasks_fts', id: 'task_id', cols: ['title', 'description'] },
];

export interface SearchParity {
  queries: number;
  /** Rows whose difference the tokenizer explains, per query text (ids of pages and tasks). */
  explained: Map<string, Set<string>>;
  explainedCount: number;
  unexplained: string[];
}

/**
 * The queries: the API's, then from the data itself: frequent words, whole and as 1-, 2- and 3-letter prefixes
 * (search is prefix-as-you-type). Two-letter words ending in s ("is", "as", "us") are left to the API set: Porter
 * stems them on Postgres ("is" → 'i'), so "is" also finds a lone "I" there (server/migrations/pg/000-sqlite-compat.sql).
 */
function queriesFrom(sq: Database.Database, max: number): string[] {
  const freq = new Map<string, number>();
  for (const t of TABLES) {
    const rows = sq.prepare(`SELECT ${t.cols.join(', ')} FROM ${t.name}`).raw().all() as (string | null)[][];
    for (const r of rows)
      for (const v of r)
        for (const w of String(v ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w) freq.set(w, (freq.get(w) ?? 0) + 1);
  }
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w]) => w);
  const out = new Set(API_SEARCH_QUERIES);
  for (const w of top) {
    if (out.size >= max) break;
    for (const q of [w, w.slice(0, 1), w.slice(0, 2), w.slice(0, 3)])
      if (q && !(q.length === 2 && q.endsWith('s') && q !== 'ss') && out.size < max) out.add(q);
  }
  return [...out];
}

export function searchParity(sq: Database.Database, pg: PgCompatDatabase, max = 400): SearchParity {
  const queries = queriesFrom(sq, max);
  const explained = new Map<string, Set<string>>();
  const unexplained: string[] = [];
  let explainedCount = 0;
  for (const q of queries) {
    const fts = ftsQuery(q);
    if (!fts) continue;
    for (const t of TABLES) {
      const a = new Set((sq.prepare(`SELECT ${t.id} AS id FROM ${t.name} WHERE ${t.name} MATCH ?`).all(fts) as { id: string }[]).map((r) => String(r.id)));
      const b = new Set((pgQuery(pg, `SELECT ${t.id} AS id FROM ${t.name} WHERE tsv @@ sqlite_fts_query($1)`, [fts]).rows as { id: string }[]).map((r) => String(r.id)));
      const diff = [...a].filter((id) => !b.has(id)).concat([...b].filter((id) => !a.has(id)));
      if (!diff.length) continue;
      const split = (c: string) => `to_tsvector('nv_porter', regexp_replace(coalesce(${c}, ''), '[^[:alnum:]]+', ' ', 'g'))`;
      const asFts5 = new Set(
        (pgQuery(pg, `SELECT ${t.id} AS id FROM ${t.name} WHERE ${t.id} = ANY($2) AND (${t.cols.map(split).join(' || ')}) @@ sqlite_fts_query($1)`, [fts, diff]).rows as { id: string }[]).map(
          (r) => String(r.id),
        ),
      );
      for (const id of diff) {
        if (asFts5.has(id) === a.has(id)) {
          explainedCount++;
          if (!explained.has(q)) explained.set(q, new Set());
          explained.get(q)!.add(id);
        } else unexplained.push(`${t.name} q=${JSON.stringify(q)} ${t.id}=${id}: ${a.has(id) ? 'only SQLite' : 'only Postgres'} matches`);
      }
    }
  }
  return { queries: queries.length, explained, explainedCount, unexplained };
}
