// Which cached pages hold edits the server hasn't confirmed, and whose they are. A page's offline copy (y-indexeddb,
// src/editor/collab.ts) is marked on the first local edit and unmarked once the server has it. Marked copies survive a
// sign-out (src/store/session.ts) and belong to the account that made them: nobody else opens, sends or deletes them,
// and src/lib/unsyncedSync.ts sends them when that account is signed in again.
import * as Y from 'yjs';
import { platform } from '../platform/index.ts';

const KEY = 'noteapp.unsynced';
export interface UnsyncedMark {
  page: string;
  user: string;
}
/** Database name → the page it is a copy of and the account whose edits it holds. */
type Marks = Record<string, UnsyncedMark>;

function marks(): Marks {
  try {
    return (JSON.parse(platform.kv.get(KEY) ?? '{}') as Marks | null) ?? {};
  } catch {
    return {};
  }
}
function save(m: Marks) {
  if (Object.keys(m).length) platform.kv.set(KEY, JSON.stringify(m));
  else platform.kv.remove(KEY);
}

export const PAGE_DB_PREFIX = 'noteapp-page-';
const plainName = (page: string) => PAGE_DB_PREFIX + page;
const ownName = (page: string, user: string) => `${plainName(page)}.${user}`;

/** The database `user` reads and writes `page` in: never one holding someone else's unsent edits. */
export function pageDbName(page: string, user: string): string {
  const all = marks();
  for (const [name, m] of Object.entries(all)) if (m.page === page && m.user === user) return name;
  return all[plainName(page)] ? ownName(page, user) : plainName(page);
}

/** Every copy of `page` that may be deleted for `user`: all but the ones holding another account's unsent edits. */
export function droppablePageDbs(page: string, user: string | null): { names: string[]; othersKept: boolean } {
  const all = marks();
  const names = new Set([plainName(page), ...(user ? [ownName(page, user)] : [])]);
  for (const [name, m] of Object.entries(all)) if (m.page === page) names.add(name);
  const kept = [...names].filter((n) => all[n] && all[n].user !== user);
  // The plain copy always; the account's own second copy only when there can be one.
  const own = user ? ownName(page, user) : null;
  return { names: [...names].filter((n) => !kept.includes(n) && (n !== own || !!all[n] || kept.length > 0)), othersKept: kept.length > 0 };
}

const edits = new Map<string, number>();
/** How many local edits this tab made to a copy: changes when one is made while the copy is being sent. */
export const editsMade = (dbName: string) => edits.get(dbName) ?? 0;

export function markUnsynced(dbName: string, page: string, user: string) {
  edits.set(dbName, editsMade(dbName) + 1);
  const all = marks();
  if (all[dbName]?.user === user) return; // called on every keystroke
  save({ ...all, [dbName]: { page, user } });
}

/** The server has everything in this copy, or the copy is gone. */
export function clearUnsynced(dbName: string) {
  const all = marks();
  if (!(dbName in all)) return;
  delete all[dbName];
  save(all);
}

export const isUnsynced = (dbName: string) => dbName in marks();
export const unsyncedOf = (user: string) =>
  Object.entries(marks())
    .filter(([, m]) => m.user === user)
    .map(([dbName, m]) => ({ dbName, page: m.page }));

/** Open pages with unsent edits that have no offline copy (locked pages): these can't be kept past a sign-out. */
const uncached = new Set<string>();
export const markUncached = (page: string, on: boolean) => void (on ? uncached.add(page) : uncached.delete(page));
export const uncachedCount = () => uncached.size;

/** Does a server state vector cover everything `doc` has? (Edits from someone who may only view are ignored silently.) */
export function covers(serverVector: Uint8Array, doc: Y.Doc): boolean {
  const server = Y.decodeStateVector(serverVector);
  for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(doc))) if ((server.get(client) ?? 0) < clock) return false;
  return true;
}
