// SQLite SQL → Postgres SQL, for the synchronous compatibility layer (compat.ts). Generic: no app imports.
//
// The app's SQL was written for SQLite. On the Night-A schema (server/migrations/pg/) the column types stay
// SQLite-compatible (text ids and ISO times, integer flags, text JSON), so most statements run unchanged; this
// rewrites what differs in syntax or semantics:
//
//   ?, ?NNN, @name, :name, $name   → $1, $2, … (named parameters may be used several times)
//   ? IS [NOT] NULL                → $n::text IS [NOT] NULL (Postgres can't infer an untyped parameter there)
//   INSERT OR IGNORE               → INSERT … ON CONFLICT DO NOTHING
//   INSERT OR REPLACE, REPLACE INTO→ INSERT … ON CONFLICT (pk) DO UPDATE SET every other column
//   a IS b, a IS NOT b             → IS NOT DISTINCT FROM / IS DISTINCT FROM (SQLite's IS compares any values)
//   LIKE                           → ILIKE (SQLite's LIKE ignores ASCII case)
//   x COLLATE NOCASE               → lower(x) COLLATE "C"
//   ORDER BY items                 → NULLS FIRST (ascending) / NULLS LAST (descending), SQLite's NULL ordering
//   max(a, b, …), min(a, b, …)     → greatest / least (the scalar forms)
//   ifnull(a, b)                   → coalesce(a, b)
//   strftime, datetime, date, time, julianday, unixepoch, json_each, json_extract
//                                  → sqlite_* twins (server/migrations/pg/000-sqlite-compat.sql)
//   BEGIN IMMEDIATE/DEFERRED/EXCLUSIVE → BEGIN;  `x`, [x] → "x";  == → =;  LIMIT -1 → LIMIT ALL
//
// Not rewritten (fix the SQL instead, portably): an integer used as a condition (`WHERE flag`), bare columns in
// GROUP BY, DISTINCT with ORDER BY on a column not selected, implicit row order without ORDER BY.

export interface Catalog {
  /** Primary-key columns of a table (for INSERT OR REPLACE). */
  primaryKey(table: string): string[] | undefined;
  /** All columns of a table, in order. */
  columns(table: string): string[] | undefined;
}

export interface Translated {
  sql: string;
  /** For each $k (k = index + 1): the positional argument index (number) or the named parameter (string). */
  params: (number | string)[];
  /** The statement returns rows (SELECT, VALUES, WITH … SELECT, … RETURNING, SHOW). */
  reader: boolean;
  /** begin / commit / rollback / savepoint / release / rollback-to: transaction control. */
  control: null | 'begin' | 'commit' | 'rollback' | 'savepoint' | 'release' | 'rollback_to';
  /** The first keyword (lower case): select, insert, update, delete, with, create, … */
  verb: string;
  /** INSERT target table (lower case), when the statement is an INSERT. */
  insertTable?: string;
  /** The statement has a RETURNING clause (after translation). */
  returning: boolean;
}

type Kind = 'ws' | 'comment' | 'str' | 'ident' | 'word' | 'num' | 'param' | 'op' | 'lp' | 'rp' | 'comma' | 'semi' | 'blob';
interface Tok {
  k: Kind;
  v: string;
}

const isWordStart = (c: string) => /[A-Za-z_\u0080-￿]/.test(c);
const isWordChar = (c: string) => /[A-Za-z0-9_$\u0080-￿]/.test(c);

export function tokenize(sql: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < n && /\s/.test(sql[j])) j++;
      out.push({ k: 'ws', v: sql.slice(i, j) });
      i = j;
    } else if (c === '-' && d === '-') {
      let j = sql.indexOf('\n', i);
      if (j < 0) j = n;
      out.push({ k: 'comment', v: sql.slice(i, j) });
      i = j;
    } else if (c === '/' && d === '*') {
      let j = sql.indexOf('*/', i + 2);
      j = j < 0 ? n : j + 2;
      out.push({ k: 'comment', v: sql.slice(i, j) });
      i = j;
    } else if (c === "'" || ((c === 'x' || c === 'X') && d === "'")) {
      const start = i;
      if (c !== "'") i++;
      let j = i + 1;
      for (;;) {
        if (j >= n) break;
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out.push({ k: c === "'" ? 'str' : 'blob', v: sql.slice(start, j) });
      i = j;
    } else if (c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      let name = '';
      for (;;) {
        if (j >= n) break;
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) {
            name += close;
            j += 2;
            continue;
          }
          j++;
          break;
        }
        name += sql[j++];
      }
      out.push({ k: 'ident', v: '"' + name.replace(/"/g, '""') + '"' });
      i = j;
    } else if (c === '?') {
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      out.push({ k: 'param', v: sql.slice(i, j) });
      i = j;
    } else if ((c === '@' || c === ':' || c === '$') && d && isWordStart(d) && !(c === ':' && sql[i - 1] === ':')) {
      let j = i + 1;
      while (j < n && isWordChar(sql[j]) && sql[j] !== '$') j++;
      out.push({ k: 'param', v: sql.slice(i, j) });
      i = j;
    } else if (/[0-9]/.test(c) || (c === '.' && d && /[0-9]/.test(d))) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxX._eE]/.test(sql[j])) {
        if ((sql[j] === 'e' || sql[j] === 'E') && (sql[j + 1] === '-' || sql[j + 1] === '+')) j++;
        j++;
      }
      out.push({ k: 'num', v: sql.slice(i, j) });
      i = j;
    } else if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWordChar(sql[j])) j++;
      out.push({ k: 'word', v: sql.slice(i, j) });
      i = j;
    } else if (c === '(') {
      out.push({ k: 'lp', v: c });
      i++;
    } else if (c === ')') {
      out.push({ k: 'rp', v: c });
      i++;
    } else if (c === ',') {
      out.push({ k: 'comma', v: c });
      i++;
    } else if (c === ';') {
      out.push({ k: 'semi', v: c });
      i++;
    } else {
      // Operators: keep multi-character ones together.
      const two = sql.slice(i, i + 2);
      if (['==', '!=', '<>', '<=', '>=', '||', '<<', '>>', '->', '::'].includes(two)) {
        const three = sql.slice(i, i + 3);
        if (three === '->>') {
          out.push({ k: 'op', v: three });
          i += 3;
        } else {
          out.push({ k: 'op', v: two });
          i += 2;
        }
      } else {
        out.push({ k: 'op', v: c });
        i++;
      }
    }
  }
  return out;
}

const W = (t: Tok | undefined, ...words: string[]) => !!t && t.k === 'word' && words.includes(t.v.toLowerCase());
const sig = (t: Tok) => t.k !== 'ws' && t.k !== 'comment';

/** Index of the next significant token at or after i (or toks.length). */
function nextSig(toks: Tok[], i: number) {
  while (i < toks.length && !sig(toks[i])) i++;
  return i;
}
function prevSig(toks: Tok[], i: number) {
  while (i >= 0 && !sig(toks[i])) i--;
  return i;
}

const COMPAT_FUNCS: Record<string, string> = {
  strftime: 'sqlite_strftime',
  datetime: 'sqlite_datetime',
  date: 'sqlite_date',
  time: 'sqlite_time',
  julianday: 'sqlite_julianday',
  unixepoch: 'sqlite_unixepoch',
  json_each: 'sqlite_json_each',
  json_extract: 'sqlite_json_extract',
  ifnull: 'coalesce',
};

const ORDER_END = new Set(['limit', 'offset', 'union', 'except', 'intersect', 'for', 'window', 'returning', 'rows', 'range', 'groups', 'on', 'do']);

const unquote = (v: string) => (v.startsWith('"') ? v.slice(1, -1).replace(/""/g, '"') : v).toLowerCase();

export function translate(sqlite: string, catalog?: Catalog): Translated {
  let toks = tokenize(sqlite);

  // ── Simple token rewrites ──
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'op' && t.v === '==') t.v = '=';
    if (t.k === 'word') {
      // camelCase aliases and names: SQLite keeps their case, Postgres would fold them to lower case.
      if (/[a-z]/.test(t.v) && /[A-Z]/.test(t.v) && toks[nextSig(toks, i + 1)]?.k !== 'lp') {
        t.k = 'ident';
        t.v = `"${t.v}"`;
        continue;
      }
      const lw = t.v.toLowerCase();
      // Function renames: a bare word followed by "(" that isn't a qualified column (x.date).
      if (COMPAT_FUNCS[lw] && toks[nextSig(toks, i + 1)]?.k === 'lp') {
        const p = prevSig(toks, i - 1);
        if (!(p >= 0 && toks[p].k === 'op' && toks[p].v === '.')) t.v = COMPAT_FUNCS[lw];
      }
      if (lw === 'like') t.v = 'ILIKE';
      // rowid only breaks ties (insertion order); ctid is Postgres's physical row address, close enough for that.
      if (lw === 'rowid') t.v = 'ctid';
      if (lw === 'blob' && W(toks[prevSig(toks, i - 1)], 'as')) t.v = 'bytea';
      if (lw === 'limit') {
        const a = nextSig(toks, i + 1);
        if (toks[a]?.k === 'op' && toks[a].v === '-' && toks[nextSig(toks, a + 1)]?.v === '1') {
          const b = nextSig(toks, a + 1);
          toks.splice(a, b - a + 1, { k: 'word', v: 'ALL' });
        }
      }
    }
    if (t.k === 'blob') t.v = `'\\x${t.v.slice(2, -1)}'::bytea`;
    if (t.k === 'ident' && t.v === '"rowid"') t.v = 'ctid';
  }

  rewriteFts(toks);

  // ── WITH RECURSIVE: an untyped parameter in the anchor's select list gets the columns' collation ──
  if (W(toks[nextSig(toks, 0)], 'with') && W(toks[nextSig(toks, nextSig(toks, 0) + 1)], 'recursive')) {
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].k === 'param' && W(toks[prevSig(toks, i - 1)], 'select')) toks.splice(i + 1, 0, { k: 'word', v: '::text COLLATE "C"' });
    }
  }

  // ── max(a, b) / min(a, b) → greatest / least ──
  for (let i = 0; i < toks.length; i++) {
    if (!W(toks[i], 'max', 'min')) continue;
    const lp = nextSig(toks, i + 1);
    if (toks[lp]?.k !== 'lp') continue;
    let depth = 0;
    let commas = 0;
    for (let j = lp; j < toks.length; j++) {
      if (toks[j].k === 'lp') depth++;
      else if (toks[j].k === 'rp') {
        depth--;
        if (depth === 0) break;
      } else if (toks[j].k === 'comma' && depth === 1) commas++;
    }
    if (commas > 0) toks[i] = { k: 'word', v: toks[i].v.toLowerCase() === 'max' ? 'greatest' : 'least' };
  }

  // ── IS / IS NOT with a non-NULL operand ──
  for (let i = 0; i < toks.length; i++) {
    if (!W(toks[i], 'is')) continue;
    let j = nextSig(toks, i + 1);
    let not = false;
    if (W(toks[j], 'not')) {
      not = true;
      j = nextSig(toks, j + 1);
    }
    if (W(toks[j], 'null', 'true', 'false', 'distinct', 'unknown')) continue;
    toks.splice(i, j - i, { k: 'word', v: not ? 'IS DISTINCT FROM' : 'IS NOT DISTINCT FROM' }, { k: 'ws', v: ' ' });
  }

  // ── x COLLATE NOCASE → lower(x) ──
  for (let i = 0; i < toks.length; i++) {
    if (!W(toks[i], 'collate')) continue;
    const c = nextSig(toks, i + 1);
    if (!W(toks[c], 'nocase', 'rtrim', 'binary')) continue;
    const nocase = W(toks[c], 'nocase');
    // The operand: a (qualified) name, a parameter, a string, or a parenthesised expression / function call.
    const e = prevSig(toks, i - 1);
    let s = e;
    if (s >= 0 && toks[s].k === 'rp') {
      let depth = 0;
      for (; s >= 0; s--) {
        if (toks[s].k === 'rp') depth++;
        else if (toks[s].k === 'lp' && --depth === 0) break;
      }
      const f = prevSig(toks, s - 1);
      if (f >= 0 && toks[f].k === 'word' && !W(toks[f], 'and', 'or', 'not', 'in', 'by', 'select', 'where', 'on', 'when', 'then', 'else')) s = f;
    } else {
      while (s >= 2 && toks[s - 1].k === 'op' && toks[s - 1].v === '.' && (toks[s - 2].k === 'word' || toks[s - 2].k === 'ident')) s -= 2;
    }
    if (s < 0) continue;
    const operand = toks.slice(s, e + 1);
    // COLLATE "C" after lower(): byte order like SQLite's NOCASE, also for citext operands (whose lower() result would
    // otherwise sort in the database's locale, where e.g. '-' and '_' are ignored).
    const repl: Tok[] = nocase ? [{ k: 'word', v: 'lower' }, { k: 'lp', v: '(' }, ...operand, { k: 'rp', v: ')' }, { k: 'word', v: 'COLLATE "C"' }] : operand;
    toks.splice(s, c - s + 1, ...repl);
    i = s + repl.length - 1;
  }

  // ── ORDER BY: SQLite sorts NULLs first ascending and last descending ──
  for (let i = 0; i < toks.length; i++) {
    if (!W(toks[i], 'order')) continue;
    const by = nextSig(toks, i + 1);
    if (!W(toks[by], 'by')) continue;
    let j = by + 1;
    let depth = 0;
    let itemStart = j;
    const inserts: { at: number; text: string }[] = [];
    const closeItem = (end: number) => {
      // end: index of the token after the item. Find the item's significant tokens.
      const last = prevSig(toks, end - 1);
      if (last < itemStart) return;
      let hasNulls = false;
      let d = 0;
      for (let x = itemStart; x <= last; x++) {
        if (toks[x].k === 'lp') d++;
        else if (toks[x].k === 'rp') d--;
        else if (d === 0 && W(toks[x], 'nulls')) hasNulls = true;
      }
      if (hasNulls) return;
      inserts.push({ at: last + 1, text: W(toks[last], 'desc') ? ' NULLS LAST' : ' NULLS FIRST' });
    };
    for (; j < toks.length; j++) {
      const t = toks[j];
      if (t.k === 'lp') depth++;
      else if (t.k === 'rp') {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0) {
        if (t.k === 'semi') break;
        if (t.k === 'word' && ORDER_END.has(t.v.toLowerCase())) break;
        if (t.k === 'comma') {
          closeItem(j);
          itemStart = j + 1;
        }
      }
    }
    closeItem(j);
    for (const ins of inserts.reverse()) toks.splice(ins.at, 0, { k: 'word', v: ins.text });
    i = by;
  }

  // ── Statement shape ──
  const first = toks.find(sig);
  const verb = first && first.k === 'word' ? first.v.toLowerCase() : '';
  let control: Translated['control'] = null;
  if (verb === 'begin') {
    control = 'begin';
    // BEGIN IMMEDIATE / DEFERRED / EXCLUSIVE [TRANSACTION]
    toks = [{ k: 'word', v: 'BEGIN' }];
  } else if (verb === 'commit' || verb === 'end') control = 'commit';
  else if (verb === 'savepoint') control = 'savepoint';
  else if (verb === 'release') control = 'release';
  else if (verb === 'rollback') {
    const a = nextSig(toks, toks.indexOf(first!) + 1);
    let b = a;
    if (W(toks[b], 'transaction')) b = nextSig(toks, b + 1);
    control = W(toks[b], 'to') ? 'rollback_to' : 'rollback';
  }

  // ── INSERT OR IGNORE / OR REPLACE / REPLACE INTO ──
  let insertTable: string | undefined;
  let conflict: null | 'ignore' | 'replace' = null;
  let insertCols: string[] | undefined;
  {
    const fi = toks.indexOf(first!);
    if (verb === 'insert' || verb === 'replace') {
      let j = nextSig(toks, fi + 1);
      if (verb === 'replace') {
        conflict = 'replace';
        toks[fi] = { k: 'word', v: 'INSERT' };
      } else if (W(toks[j], 'or')) {
        const what = nextSig(toks, j + 1);
        conflict = W(toks[what], 'ignore') ? 'ignore' : W(toks[what], 'replace') ? 'replace' : null;
        toks.splice(j, what - j + 1);
        j = nextSig(toks, j);
        if (toks[j]?.k === 'ws') j = nextSig(toks, j);
      }
      j = nextSig(toks, fi + 1);
      if (W(toks[j], 'into')) {
        const tn = nextSig(toks, j + 1);
        let name = unquote(toks[tn].v);
        let after = nextSig(toks, tn + 1);
        if (toks[after]?.k === 'op' && toks[after].v === '.') {
          const t2 = nextSig(toks, after + 1);
          name = unquote(toks[t2].v);
          after = nextSig(toks, t2 + 1);
        }
        insertTable = name;
        if (toks[after]?.k === 'lp') {
          insertCols = [];
          for (let x = after + 1; x < toks.length && toks[x].k !== 'rp'; x++) if (toks[x].k === 'word' || toks[x].k === 'ident') insertCols.push(unquote(toks[x].v));
        }
      }
    }
  }

  // Top-level positions of RETURNING / ON CONFLICT / end, for the upsert rewrite and the reader flag.
  let returningAt = -1;
  let hasConflictClause = false;
  {
    let depth = 0;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.k === 'lp') depth++;
      else if (t.k === 'rp') depth--;
      else if (depth === 0 && W(t, 'returning') && returningAt < 0) returningAt = i;
      else if (depth === 0 && W(t, 'conflict') && W(toks[prevSig(toks, i - 1)], 'on')) hasConflictClause = true;
    }
  }
  if (conflict && !hasConflictClause) {
    let clause = ' ON CONFLICT DO NOTHING';
    if (conflict === 'replace') {
      const pk = insertTable ? catalog?.primaryKey(insertTable) : undefined;
      const cols = insertCols ?? (insertTable ? catalog?.columns(insertTable) : undefined);
      if (!pk || !cols) throw new Error(`INSERT OR REPLACE into ${insertTable ?? '?'}: primary key unknown`);
      const set = cols.filter((c) => !pk.includes(c));
      clause = set.length
        ? ` ON CONFLICT (${pk.map((c) => `"${c}"`).join(', ')}) DO UPDATE SET ${set.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ')}`
        : ` ON CONFLICT (${pk.map((c) => `"${c}"`).join(', ')}) DO NOTHING`;
    }
    // Before RETURNING, or before a trailing semicolon, or at the end.
    let at = returningAt >= 0 ? returningAt : toks.length;
    if (returningAt < 0) {
      let e = toks.length - 1;
      while (e >= 0 && (!sig(toks[e]) || toks[e].k === 'semi')) e--;
      at = e + 1;
    }
    toks.splice(at, 0, { k: 'word', v: clause + (returningAt >= 0 ? ' ' : '') });
    if (returningAt >= 0) returningAt++;
  }

  // ── Parameters ──
  const params: (number | string)[] = [];
  let positional = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== 'param') continue;
    let ref: number | string;
    if (t.v[0] === '?') ref = t.v.length > 1 ? Number(t.v.slice(1)) - 1 : positional++;
    else ref = t.v.slice(1);
    // Reuse the $k of an earlier use of the same named parameter, except where it needs its own cast.
    const a = nextSig(toks, i + 1);
    let isNullTest = false;
    if (W(toks[a], 'is')) {
      let b = nextSig(toks, a + 1);
      if (W(toks[b], 'not')) b = nextSig(toks, b + 1);
      isNullTest = W(toks[b], 'null');
    }
    let k = -1;
    if (typeof ref === 'string' && !isNullTest) k = params.findIndex((p, idx) => p === ref && !castAt.has(idx));
    if (k < 0) {
      params.push(ref);
      k = params.length - 1;
      if (isNullTest) castAt.add(k);
    }
    t.v = `$${k + 1}${isNullTest ? '::text' : ''}`;
  }
  castAt.clear();

  const sql = toks.map((t) => t.v).join('');
  const returning = returningAt >= 0;
  const reader = ['select', 'values', 'show', 'explain', 'pragma', 'table'].includes(verb) || returning || (verb === 'with' && !/\b(insert|update|delete)\b/i.test(sqlBody(toks)));
  return { sql, params, reader, control, verb, insertTable, returning };
}

// ── FTS5 → Postgres full-text search ──
// pages_fts / tasks_fts are plain tables on Postgres with a `tsv` column (server/migrations/pg/034-baseline.sql).
//   <fts> MATCH q                      → <alias>.tsv @@ sqlite_fts_query(q)
//   snippet(<fts>, col, a, b, ell, n)  → ts_headline over that column, the same query
//   bm25(<fts>, w…)                    → -ts_rank(weights, <alias>.tsv, query, 1) (lower is better, as bm25)
const FTS_TABLES: Record<string, string[]> = {
  pages_fts: ['page_id', 'title', 'text'],
  tasks_fts: ['task_id', 'title', 'description'],
};

function rewriteFts(toks: Tok[]) {
  for (const table of Object.keys(FTS_TABLES)) {
    const matchAt = toks.findIndex((t, i) => W(t, table) && W(toks[nextSig(toks, i + 1)], 'match'));
    if (matchAt < 0) continue;
    // The alias from "FROM pages_fts f" / "JOIN pages_fts AS f", else the table name.
    let alias = table;
    for (let i = 0; i < toks.length; i++) {
      if (i === matchAt || !W(toks[i], table)) continue;
      if (!W(toks[prevSig(toks, i - 1)], 'from', 'join')) continue;
      let a = nextSig(toks, i + 1);
      if (W(toks[a], 'as')) a = nextSig(toks, a + 1);
      if (toks[a] && (toks[a].k === 'word' || toks[a].k === 'ident') && !W(toks[a], 'join', 'where', 'on', 'left', 'inner', 'cross', 'order', 'group', 'limit'))
        alias = toks[a].v;
    }
    const kw = nextSig(toks, matchAt + 1);
    const qAt = nextSig(toks, kw + 1);
    const qTok = toks[qAt];
    // A bare positional ? can't simply be repeated (each copy would take the next argument): the copies refer to it
    // by number (?N), which the parameter pass maps to the same argument without consuming one.
    let ref: Tok | undefined = qTok;
    if (qTok?.k === 'param' && qTok.v === '?') {
      let n = 0;
      for (let i = 0; i < qAt; i++) if (toks[i].k === 'param' && toks[i].v === '?') n++;
      ref = { k: 'param', v: `?${n + 1}` };
    }
    const reusable = !!ref && (ref.k === 'str' || ref.k === 'param');
    // Where the query goes in the replacement text (split out again below, so it stays a parameter token).
    const Q = '\u0001q\u0001';
    const query = (): Tok[] => [{ k: 'word', v: 'sqlite_fts_query' }, { k: 'lp', v: '(' }, { ...qTok }, { k: 'rp', v: ')' }];
    toks.splice(matchAt, qAt - matchAt + 1, { k: 'word', v: `${alias}.tsv @@ ` }, ...query());
    // snippet(...) and bm25(...) on this table
    for (let i = 0; i < toks.length; i++) {
      if (!W(toks[i], 'snippet', 'bm25')) continue;
      const lp = nextSig(toks, i + 1);
      if (toks[lp]?.k !== 'lp' || !W(toks[nextSig(toks, lp + 1)], table)) continue;
      // Collect the arguments at depth 1.
      const args: Tok[][] = [[]];
      let depth = 0;
      let end = lp;
      for (let j = lp; j < toks.length; j++) {
        const t = toks[j];
        if (t.k === 'lp' && depth++ === 0) continue;
        if (t.k === 'rp' && --depth === 0) {
          end = j;
          break;
        }
        if (t.k === 'comma' && depth === 1) args.push([]);
        else args[args.length - 1].push(t);
      }
      const text = (a: Tok[] | undefined) => (a ?? []).filter(sig).map((t) => t.v).join('');
      let repl: string;
      if (W(toks[i], 'bm25')) {
        // bm25(t, w0, w1, w2): per-column weights (here title = A, body = B in tsv); ts_rank takes {D, C, B, A}.
        // Normalisation 1 (rank / (1 + log(length))) stands in for BM25's document-length term.
        const wt = Number(text(args[2]) || 1);
        const wb = Number(text(args[3]) || 1);
        const top = Math.max(wt, wb, 1e-9);
        const weights = `'{0, 0, ${wb / top}, ${wt / top}}'::float4[]`;
        repl = reusable ? `(-ts_rank(${weights}, ${alias}.tsv, sqlite_fts_query(${Q}), 1))` : '0';
      } else {
        const col = FTS_TABLES[table][Number(text(args[1])) || 0];
        const open = text(args[2]) || "'<b>'";
        const close = text(args[3]) || "'</b>'";
        const n = Number(text(args[5])) || 15;
        repl = reusable
          ? `coalesce(ts_headline('nv_porter', coalesce(${alias}.${col}, ''), sqlite_fts_query(${Q}), 'StartSel=' || ${open} || ', StopSel=' || ${close} || ', MaxWords=${n}, MinWords=${Math.max(1, Math.floor(n / 2))}, HighlightAll=false'), '')`
          : `coalesce(${alias}.${col}, '')`;
      }
      // Keep parameter tokens as tokens so the parameter pass numbers them.
      const parts = repl.split(Q);
      const out: Tok[] = [];
      parts.forEach((p, idx) => {
        if (idx > 0) out.push({ ...ref! });
        if (p) out.push({ k: 'word', v: p });
      });
      toks.splice(i, end - i + 1, ...out);
    }
  }
}

// Shared scratch set for the parameter pass (indexes of $k that carry a ::text cast).
const castAt = new Set<number>();

/** The statement text after its WITH clauses, roughly: the words at depth 0. */
function sqlBody(toks: Tok[]) {
  let depth = 0;
  const words: string[] = [];
  for (const t of toks) {
    if (t.k === 'lp') depth++;
    else if (t.k === 'rp') depth--;
    else if (depth === 0 && t.k === 'word') words.push(t.v);
  }
  return words.join(' ');
}
