// Reading the places that can name a file, for the search (purge.ts: searchReferences) and for the collection of
// candidates (purgeCandidates, namedByWorkspaces), without moving every document to the server process.
//
// Two routes per table:
//   filter  the database itself looks for the candidate ids and returns only the rows that contain one. A file id is
//           32 lower-case hex characters, and "the id is a substring of the value" is exactly what the check in
//           JavaScript (eachFileId) tests, so the filter never hides a row that names a candidate. The rows that come
//           back are still checked in JavaScript, as before: the filter only decides what travels.
//   read    every row travels and is checked in JavaScript, as before, in batches limited by rows AND by bytes.
// Which one is used: `PURGE_FILES_SEARCH` (auto, filter, read, old); `auto` filters on Postgres while the number of ids
// still looked for is small (searchTuning.filterMaxIds) and reads otherwise. `old` is the search as it was before
// this file existed (purge.ts keeps it), for comparison and as a switch.
//
// Time: one budget (PURGE_FILES_SEARCH_MS) is shared by a deletion's collection and its search. It is checked between
// statements, and on Postgres it is also the statement timeout of every statement run here (set inside the savepoint,
// put back afterwards), so a single slow statement ends when the time is up. Out of time means: the files are kept.
import { all, tx, value, type Q } from '../../platform/db/dual.ts';
import { DB_DRIVER } from '../../config.ts';
import { log } from '../../log.ts';

export type Dialect = 'sqlite' | 'postgres';
export type SearchRoute = 'auto' | 'filter' | 'read' | 'old';
/** How a binary document is searched by the filter on Postgres. */
export type BlobFilter = 'position' | 'copy' | 'escape';

/**
 * Sizes and thresholds. Changed only by tests and measurements.
 *  - filterMaxIds: with `auto`, the filter is used while at most this many ids are still looked for.
 *  - blobFilter (Postgres): `position` = position(id in document) per id; `copy` = the same on a copy of the document
 *    that is unpacked once per row; `escape` = the document as escaped text, once per row, then strpos per id.
 *  - docBytes / docRows: the most that one read of whole documents brings to the server (a single larger document
 *    travels alone). keyRows: keys and sizes per statement. textRows: rows per statement for tables of short text.
 *  - slowMs: one deletion's collection and search together taking longer than this is logged (a warning).
 */
export const searchTuning: { route: SearchRoute | null; filterMaxIds: number; blobFilter: BlobFilter; docBytes: number; docRows: number; filterDocRows: number; keyRows: number; textRows: number; slowMs: number } = {
  route: null,
  filterMaxIds: 20,
  blobFilter: 'escape',
  docBytes: 4 * 1024 * 1024,
  docRows: 200,
  filterDocRows: 20,
  keyRows: 500,
  textRows: 500,
  slowMs: 1000,
};

let warnedRoute = '';
/** `PURGE_FILES_SEARCH`: auto (default), filter, read or old. Anything else is `auto`, with a warning once. */
export const searchRoute = (): SearchRoute => {
  if (searchTuning.route) return searchTuning.route;
  const v = (process.env.PURGE_FILES_SEARCH ?? '').trim().toLowerCase();
  if (!v || v === 'auto') return 'auto';
  if (v === 'filter' || v === 'read' || v === 'old') return v;
  if (warnedRoute !== v) {
    warnedRoute = v;
    log.warn('trash: setting not understood, treated as auto', { setting: 'PURGE_FILES_SEARCH', value: v.slice(0, 20) });
  }
  return 'auto';
};

/** The route for one table, given how many ids are still looked for. */
export const routeFor = (ids: number): 'filter' | 'read' => {
  const r = searchRoute();
  if (r === 'filter') return 'filter';
  if (r === 'read' || r === 'old') return 'read';
  return DB_DRIVER === 'postgres' && ids <= searchTuning.filterMaxIds ? 'filter' : 'read';
};

// ── Time ──

/** `PURGE_FILES_SEARCH_MS`: the longest one deletion's collection and search may take together; past it the files are kept. Default 30 s. */
export const searchBudgetMs = () => {
  const n = Number.parseInt(process.env.PURGE_FILES_SEARCH_MS ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 30_000;
};

export class SearchTimeout extends Error {}

/** The time one deletion has for its collection and its search. */
export interface Budget {
  deadline: number;
  /** Postgres, inside `limited`: the session's own statement timeout (ms, 0 = none) and the one set now. */
  pg: { base: number; set: number | null } | null;
  /** Time spent inside `limited` so far (ms), and how deep `limited` is nested now. */
  used: number;
  depth: number;
}
export const newBudget = (ms: number = searchBudgetMs()): Budget => ({ deadline: Date.now() + ms, pg: null, used: 0, depth: 0 });
/** Out of time from now on: what follows keeps the files. */
export const spend = (b: Budget) => {
  b.deadline = 0;
};

/** The time is up (our own check), or Postgres ended a statement at its timeout (57014). */
export const isTimeout = (e: unknown): boolean => e instanceof SearchTimeout || (e as { pgCode?: string } | null)?.pgCode === '57014';

/** The smallest statement timeout tick sets (ms). */
const STATEMENT_FLOOR_MS = 50;

/**
 * Before each statement: throws when the time is up; on Postgres makes the time left the statement timeout (never
 * above the session's own, never below a small floor), set again only when it has shrunk by a quarter of a second.
 */
export function* tick(b: Budget): Q<void> {
  const left = b.deadline - Date.now();
  if (left <= 0) throw new SearchTimeout('file search took too long');
  const st = b.pg;
  if (!st) return;
  // Never below a small floor (nor above the session's own value): the statements that clean up after a timeout
  // (rollback to the savepoint, release) run under this value too and must not be ended by it. The check above,
  // between statements, stays the real deadline.
  const ms = Math.max(STATEMENT_FLOOR_MS, Math.ceil(left));
  const want = st.base > 0 ? Math.min(st.base, ms) : ms;
  if (st.set !== null && st.set - want <= 250) return;
  yield* value<string>("SELECT set_config('statement_timeout', @ms, true)", { ms: String(want) });
  st.set = want;
}

/**
 * Runs `body` in a savepoint in which, on Postgres, the statement timeout follows the budget (tick). The session's
 * own timeout is put back when the body ends; when it throws, the rollback to the savepoint puts it back.
 */
export function* limited<R>(b: Budget, body: () => Q<R>, dialect: Dialect = DB_DRIVER): Q<R> {
  const outer = b.depth++ === 0;
  const t = performance.now();
  try {
    return yield* limitedTx(b, body, dialect);
  } finally {
    b.depth--;
    if (outer) {
      b.used += performance.now() - t;
      // The sign that the database has outgrown one search per deletion (docs/design/delete-forever-files.md, §8).
      if (b.used >= searchTuning.slowMs) {
        scanHooks.slow++;
        log.warn('files: looking for uses of files held the database connection for long', { ms: Math.round(b.used), route: searchRoute() });
      }
    }
  }
}
function* limitedTx<R>(b: Budget, body: () => Q<R>, dialect: Dialect): Q<R> {
  return yield* tx(function* () {
    if (dialect !== 'postgres') return yield* body();
    const base = Number(yield* value<string>("SELECT setting FROM pg_settings WHERE name = 'statement_timeout'"));
    const before = b.pg;
    b.pg = { base: Number.isFinite(base) && base > 0 ? base : 0, set: null };
    try {
      const r = yield* body();
      if (b.pg.set !== null) yield* value<string>("SELECT set_config('statement_timeout', @ms, true)", { ms: String(b.pg.base) });
      return r;
    } finally {
      b.pg = before;
    }
  });
}

// ── SQL ──

export interface Place {
  table: string;
  /** Paging key: one or two columns. */
  key: string[];
  /** The first key column is a whole number (Postgres bigint), not text. */
  intKey?: boolean;
  text: string[];
  blob: string[];
  /** Columns that must always travel (gzipped content the database can't search): no filter for this table. */
  packed?: string[];
  /** Whole documents: read in two steps, keys and sizes first, then the documents in groups limited by bytes. */
  docs?: boolean;
  /** Only these rows: SQL over the alias `t`, with its own `@name` parameters. */
  scope?: { sql: string; params: Record<string, unknown> };
}

/** `col IN (the JSON array in @param)`: one statement text for any number of values. */
export const inList = (col: string, param: string, dialect: Dialect = DB_DRIVER, int = false) =>
  dialect === 'postgres' ? `${col} IN (SELECT ${int ? 'CAST(k.v AS bigint)' : 'k.v COLLATE "C"'} FROM json_array_elements_text(CAST(@${param} AS json)) AS k(v))` : `${col} IN (SELECT value FROM json_each(@${param}))`;

const keyset = (key: string[]) => (key.length === 1 ? `t.${key[0]} > @k0` : `(t.${key[0]} > @k0 OR (t.${key[0]} = @k0 AND t.${key[1]} > @k1))`);

/**
 * "This row contains one of the ids in @ids (a JSON array)". NULL values give no match. Postgres: the id is compared
 * as bytes (`COLLATE "C"`, so no collation has to be guessed for a citext or default-collated value), and a value
 * of any type is searched as its text.
 */
function filterSql(p: Place, dialect: Dialect, blobFilter: BlobFilter): { from: string; where: string } {
  if (dialect === 'sqlite') {
    const terms = [...p.text.map((c) => `instr(t.${c}, i.value) > 0`), ...p.blob.map((c) => `instr(t.${c}, CAST(i.value AS BLOB)) > 0`)];
    return { from: '', where: `EXISTS (SELECT 1 FROM json_each(@ids) AS i WHERE ${terms.join(' OR ')})` };
  }
  const terms = p.text.map((c) => `strpos(CAST(t.${c} AS text), i.v COLLATE "C") > 0`);
  let from = '';
  if (p.blob.length && blobFilter !== 'position') {
    // Once per row (OFFSET 0 keeps the subquery as it is): the document unpacked, or as escaped text. In escaped
    // text every hex character stands for itself, so a run of 32 of them is found as it is.
    const made = p.blob.map((c, n) => (blobFilter === 'escape' ? `encode(t.${c}, 'escape') AS b${n}` : `t.${c} || CAST('' AS bytea) AS b${n}`));
    from = ` CROSS JOIN LATERAL (SELECT ${made.join(', ')} OFFSET 0) x`;
    terms.push(...p.blob.map((_, n) => (blobFilter === 'escape' ? `strpos(x.b${n}, i.v COLLATE "C") > 0` : `position(convert_to(i.v, 'UTF8') in x.b${n}) > 0`)));
  } else terms.push(...p.blob.map((c) => `position(convert_to(i.v, 'UTF8') in t.${c}) > 0`));
  return { from, where: `EXISTS (SELECT 1 FROM json_array_elements_text(CAST(@ids AS json)) AS i(v) WHERE ${terms.join(' OR ')})` };
}

export interface PlaceSql {
  /** Rows (key and content) in key order: all of them, or those that contain an id. */
  rows: (first: boolean) => string;
  /** Keys and sizes in key order, for `docs` places. */
  keys: (first: boolean) => string;
  /** The documents of the keys in @keys. */
  fetch: string;
}

/** The statements for one place. Fixed texts: the ids, keys and positions are parameters. */
export function placeSql(p: Place, filter: boolean, dialect: Dialect = DB_DRIVER, blobFilter: BlobFilter = searchTuning.blobFilter, extraWhere: string | null = null): PlaceSql {
  const t = searchTuning;
  const cols = [...p.text, ...p.blob, ...(p.packed ?? [])];
  const f = filter ? filterSql(p, dialect, blobFilter) : { from: '', where: '' };
  const conds = (first: boolean) => [first ? '' : keyset(p.key), p.scope?.sql ?? '', f.where, extraWhere ?? ''].filter(Boolean);
  const where = (first: boolean) => (conds(first).length ? ` WHERE ${conds(first).join(' AND ')}` : '');
  const order = ` ORDER BY ${p.key.map((k) => `t.${k}`).join(', ')}`;
  const size = cols.map((c) => (dialect === 'postgres' ? `COALESCE(octet_length(t.${c}), 0)` : `COALESCE(length(t.${c}), 0)`)).join(' + ');
  const select = (what: string, first: boolean, limit: number) => `SELECT ${what} FROM ${p.table} t${f.from}${where(first)}${order} LIMIT ${limit}`;
  return {
    rows: (first) => select([...p.key, ...cols].map((c) => `t.${c}`).join(', '), first, t.textRows),
    keys: (first) => select(`${p.key.map((k) => `t.${k}`).join(', ')}, ${size} AS n`, first, t.keyRows),
    fetch: `SELECT ${[...p.key, ...cols].map((c) => `t.${c}`).join(', ')} FROM ${p.table} t WHERE ${inList(`t.${p.key[0]}`, 'keys', dialect, !!p.intKey)}${order}`,
  };
}

/**
 * For tests and measurements: `where` adds a condition to every scan statement of a table (to make one slow),
 * `before` is called before each statement; the rest counts statements, rows and document bytes that travelled, and
 * keeps the largest single read of documents (bytes) and the longest single statement (ms). `slow` counts the
 * warnings for a long hold.
 */
export const scanHooks: { where: ((table: string) => string | null) | null; before: ((table: string) => void) | null; statements: number; rows: number; bytes: number; largestRead: number; longestMs: number; slow: number } = {
  where: null,
  before: null,
  statements: 0,
  rows: 0,
  bytes: 0,
  largestRead: 0,
  longestMs: 0,
  slow: 0,
};
function* timed<T>(table: string, b: Budget, q: () => Q<T>): Q<T> {
  scanHooks.before?.(table);
  yield* tick(b);
  scanHooks.statements++;
  const t = performance.now();
  const r = yield* q();
  scanHooks.longestMs = Math.max(scanHooks.longestMs, performance.now() - t);
  return r;
}

type Row = Record<string, unknown>;

/**
 * Reads one place and hands its rows to `see`, which answers true when nothing more needs reading.
 * `ids`: null reads every row; otherwise the ids still looked for, asked again before each statement (found ids drop
 * out), and only rows containing one of them travel. An empty list ends the scan.
 */
export function* scan(p: Place, ids: (() => string[]) | null, b: Budget, see: (rows: Row[]) => boolean): Q<void> {
  const filter = !!ids && !p.packed?.length;
  if (p.docs && p.key.length !== 1) throw new Error(`scan: ${p.table} needs a single key`);
  const sql = placeSql(p, filter, DB_DRIVER, searchTuning.blobFilter, scanHooks.where?.(p.table) ?? null);
  let after: unknown[] | null = null;
  const params = (list: string | null): Record<string, unknown> => ({
    ...(p.scope?.params ?? {}),
    ...(after ? Object.fromEntries(after.map((v, n) => [`k${n}`, v])) : {}),
    ...(list === null ? {} : { ids: list }),
  });
  for (;;) {
    const want = filter ? ids!() : null;
    if (want && !want.length) return;
    const list = want ? JSON.stringify(want) : null;
    if (!p.docs) {
      const rows: Row[] = yield* timed(p.table, b, () => all<Row>(sql.rows(!after), params(list)));
      scanHooks.rows += rows.length;
      if (rows.length && see(rows)) return;
      if (rows.length < searchTuning.textRows) return;
      after = p.key.map((k) => rows[rows.length - 1][k]);
      continue;
    }
    const keys: Row[] = yield* timed(p.table, b, () => all<Row>(sql.keys(!after), params(list)));
    // The documents, in groups limited by bytes and rows; a document larger than the limit travels alone.
    const maxRows = filter ? searchTuning.filterDocRows : searchTuning.docRows;
    let at = 0;
    let again = false;
    while (at < keys.length && !again) {
      const group: unknown[] = [];
      let bytes = 0;
      while (at < keys.length && group.length < maxRows && (!group.length || bytes + Number(keys[at].n ?? 0) <= searchTuning.docBytes)) {
        bytes += Number(keys[at].n ?? 0);
        group.push(keys[at][p.key[0]]);
        at++;
      }
      const rows: Row[] = yield* timed(p.table, b, () => all<Row>(sql.fetch, { keys: JSON.stringify(group) }));
      scanHooks.rows += rows.length;
      scanHooks.bytes += bytes;
      scanHooks.largestRead = Math.max(scanHooks.largestRead, bytes);
      if (rows.length && see(rows)) return;
      after = [group[group.length - 1]];
      // An id was found: ask the database again from here, without it, so rows that only repeat it stay there.
      if (filter && JSON.stringify(ids!()) !== list) again = true;
    }
    if (!again && keys.length < searchTuning.keyRows) return;
  }
}

/** Splits a list for `inList` parameters. */
export const parts = <T>(list: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
};
