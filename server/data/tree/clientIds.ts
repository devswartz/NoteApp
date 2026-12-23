// Client-chosen ids for new notebooks, sections and pages (feature "clientIds" in /api/health).
//
// An app that works offline makes a node under an id of its own and creates it here later. When the answer to that
// create is lost it asks again; with the same `id` the repeat answers the node that is there instead of making another,
// also when that node was renamed, moved or put in the Trash meanwhile. The same rule as for tasks (tasks/core.ts
// createTask). The id is the primary key, so two repeats at once can't make two either.
import { first, value } from '../../platform/db/index.ts';
import { notebookAccessAny } from '../access/repo.ts';
import { withAccountScope, type Db } from '../db.ts';
import { HttpError } from '../../http.ts';
import { UUID_RE } from '../tasks/core.ts';

/** The `id` a client sent with a create, or undefined when it leaves the id to the server. */
export function clientId(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new HttpError(400, 'Invalid id');
  return v;
}

type Table = 'notebooks' | 'sections' | 'pages';

/** Is there a row with this id, and did this caller make it? Answers nothing about other people's rows. */
async function lookup(db: Db, table: Table, id: string, userId: string): Promise<'none' | 'mine' | 'taken'> {
  if (table === 'sections') {
    // Sections don't record who made them: theirs if they may edit the notebook it is in.
    const nb = await value<string>(db, 'SELECT notebook_id FROM sections WHERE id = ?', [id]);
    if (!nb) return 'none';
    return (await notebookAccessAny(db, nb, userId))?.canEdit ? 'mine' : 'taken';
  }
  const row = await first<{ created_by: string | null }>(db, `SELECT created_by FROM ${table} WHERE id = ?`, [id]);
  if (!row) return 'none';
  return row.created_by === userId ? 'mine' : 'taken';
}

/** True when an earlier create by this caller already made `id`. 409 when the id is someone else's. */
export async function alreadyMade(table: Table, id: string | undefined, userId: string): Promise<boolean> {
  if (!id) return false;
  const found = await withAccountScope(userId, (db) => lookup(db, table, id, userId));
  if (found === 'taken') throw new HttpError(409, 'Id already used');
  return found === 'mine';
}

const isDuplicate = (e: unknown) => /^SQLITE_CONSTRAINT_(PRIMARYKEY|UNIQUE)$/.test(String((e as { code?: unknown } | null)?.code));

/**
 * Run a create. True when it made the node; false when a repeat sent at the same time made it first (the insert then
 * fails on the primary key). `insert` must be all or nothing.
 */
export async function createOnce(table: Table, id: string | undefined, userId: string, insert: () => Promise<unknown>): Promise<boolean> {
  try {
    await insert();
    return true;
  } catch (e) {
    if (!id || !isDuplicate(e)) throw e;
    if (await alreadyMade(table, id, userId)) return false;
    throw new HttpError(409, 'Id already used'); // there, but not visible to the caller
  }
}

/** The section a notebook was made with (its oldest one still there), for the answer to a repeated create. */
export const firstSection = async (db: Db, notebookId: string): Promise<string | null> =>
  (await value<string>(db, 'SELECT id FROM sections WHERE notebook_id = ? AND deleted_at IS NULL ORDER BY created_at, position, id LIMIT 1', [notebookId])) ?? null;
