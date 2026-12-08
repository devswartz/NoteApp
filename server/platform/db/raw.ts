// Hand-written SQL run through Kysely, with bound parameters: `@name` (an object of values) or `?` (an array, in
// order). For queries that are clearer, or only exactly equivalent, as SQL text: big joins, correlated subqueries,
// the access predicates. Generic: no app imports.
//
//   const rows = await all<{ id: string }>(db, 'SELECT id FROM t WHERE a = @a AND b IN (SELECT …)', { a, b });
//   const n = await run(db, 'UPDATE t SET x = ? WHERE id = ?', [x, id]);
//
// Parameters are always bound, never spliced in; `@` and `?` inside '…' string literals are left alone. A missing
// name, or a count of `?` that doesn't match the array, throws. SQL text is engine-specific: a query written this way
// that uses SQLite-only syntax needs a Postgres twin before the flip (docs/design/postgres-migration-progress.md).
import { sql, type Kysely, type RawBuilder } from 'kysely';

export type Params = Record<string, unknown> | unknown[];

/** Split SQL text into literal chunks and parameter markers, skipping quoted strings and identifiers. */
function tokens(text: string): (string | { name: string } | { positional: true })[] {
  const out: (string | { name: string } | { positional: true })[] = [];
  let buf = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      const stop = end < 0 ? text.length : end;
      buf += text.slice(i, stop + 1);
      i = stop;
    } else if (c === '?') {
      out.push(buf, { positional: true });
      buf = '';
    } else if (c === '@' && /[A-Za-z_]/.test(text[i + 1] ?? '')) {
      let j = i + 1;
      while (j < text.length && /\w/.test(text[j]!)) j++;
      out.push(buf, { name: text.slice(i + 1, j) });
      buf = '';
      i = j - 1;
    } else buf += c;
  }
  out.push(buf);
  return out;
}

/** Build a raw query from SQL text with `@name` or `?` parameters. */
export function sqlNamed<R = unknown>(text: string, params: Params = {}): RawBuilder<R> {
  const parts: RawBuilder<unknown>[] = [];
  let next = 0;
  for (const t of tokens(text)) {
    if (typeof t === 'string') parts.push(sql.raw(t));
    else if ('name' in t) {
      if (Array.isArray(params) || !Object.hasOwn(params, t.name)) throw new Error(`sql: no value for @${t.name}`);
      parts.push(sql.val(params[t.name]));
    } else {
      if (!Array.isArray(params) || next >= params.length) throw new Error('sql: more ? than values');
      parts.push(sql.val(params[next++]));
    }
  }
  if (Array.isArray(params) && next !== params.length) throw new Error('sql: more values than ?');
  return sql<R>`${sql.join(parts, sql.raw(''))}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = Kysely<any>;

/** Every row (better-sqlite3's `.all()`). */
export async function all<R>(exec: Exec, text: string, params: Params = {}): Promise<R[]> {
  return (await sqlNamed<R>(text, params).execute(exec)).rows;
}

/** The first row, or undefined (`.get()`). */
export async function first<R>(exec: Exec, text: string, params: Params = {}): Promise<R | undefined> {
  return (await sqlNamed<R>(text, params).execute(exec)).rows[0];
}

/** The first column of the first row, or undefined (`.pluck().get()`). */
export async function value<V>(exec: Exec, text: string, params: Params = {}): Promise<V | undefined> {
  const row = (await sqlNamed<Record<string, unknown>>(text, params).execute(exec)).rows[0];
  return row ? (Object.values(row)[0] as V) : undefined;
}

/** The first column of every row (`.pluck().all()`). */
export async function column<V>(exec: Exec, text: string, params: Params = {}): Promise<V[]> {
  return (await sqlNamed<Record<string, unknown>>(text, params).execute(exec)).rows.map((r) => Object.values(r)[0] as V);
}

/** A write. Returns the number of rows changed (`.run().changes`). */
export async function run(exec: Exec, text: string, params: Params = {}): Promise<number> {
  return Number((await sqlNamed(text, params).execute(exec)).numAffectedRows ?? 0n);
}
