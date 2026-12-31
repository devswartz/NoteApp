// Trash: deleting a page, section, notebook or task moves it here for 60 days (see migrations 019-trash.sql and
// 031-task-trash.sql for how it is stored; tasks trashed on their own: server/taskTrash.ts). A page's tasks go to Trash
// with it, in its batch. Everything that reads the tree, search, tasks or exports filters trashed rows out through the shared
// predicates in access.ts (NOTEBOOK_VISIBLE, PAGE_VISIBLE, TASK_VISIBLE) or an explicit "deleted_at IS NULL"; this
// module is where rows enter and leave Trash, and where the Trash view's list and its permissions live.
//
// Dual-mode (server/platform/db/dual.ts; Postgres migration domain 7): written once, run synchronously by
// server/trash.ts for code not ported yet (the page routes, housekeeping) and asynchronously by the Trash and tree
// routes. Collab rooms (closeRoom, extractPage: domain 5) are still called synchronously.
import * as Y from 'yjs';
import { HttpError, accessChanged, atLeast } from '../../access.ts';
import { notebookAccessAny, roleIn } from '../access/core.ts';
import { now } from '../../db.ts';
import { publish } from '../../events.ts';
import { closeRoom, extractPage } from '../../collab.ts';
import { getTask, keepPrivateWhenDetaching, rowToTask, type TaskRow } from '../tasks/core.ts';
import { NOT_IN_TRASH, mayActOnTrashedTask, purgeTask, restoreTask, taskTrashRoot } from '../tasks/trash.ts';
import { all, column, first, run, tx, value, type Q } from '../../platform/db/dual.ts';
import { newBudget, type Budget } from '../files/scan.ts';
import { NO_FILES, deleteUnreferenced, expiryDeletesFiles, logFilePurge, markToDecide, purgeCandidates, purgeDeletesFiles, type DecideWhy, type FilePurge } from '../files/purge.ts';
import { sweepSoon } from '../../storage/files.ts';
import { readRetentionHold, settleRetentionHold } from '../../identity/retentionHold.ts';
import { log } from '../../log.ts';
import type { TrashItem, TrashKind } from '../../../shared/types.ts';

/** How long trashed items are kept before the daily job removes them for good. */
export const TRASH_DAYS = 60;
const DAY_MS = 86_400_000;

export type { TrashKind };
const TABLE = { page: 'pages', section: 'sections', notebook: 'notebooks', task: 'tasks' } as const;

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/**
 * Restore and "Delete forever" (and Empty Trash, and the daily job) decide the same thing about one Trash entry, and
 * may run at the same moment: on Postgres from another server process, or whenever one of them gives the event loop a
 * turn. Both therefore start their transaction with this statement and stop when it changes no row.
 *
 * It writes nothing (the value stays), so no feed trigger fires, but on Postgres it takes the row's lock and its WHERE
 * is evaluated again on the row as it is once a concurrent transaction that held the lock has ended. So exactly one of
 * the two goes on, and the other sees an entry that is no longer in the Trash: restored, or gone. Reading the entry
 * first and writing later (what the purge did) is not enough: a restore can commit in between.
 *
 * Lock order is always the entry first, then what is in it, so a restore and a purge of the same entry cannot deadlock.
 */
function* claimEntry(kind: 'page' | 'section' | 'notebook', id: string): Q<boolean> {
  return (yield* run(`UPDATE ${TABLE[kind]} SET deleted_at = deleted_at WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL`, [id])) > 0;
}

/**
 * The live tasks on these pages (with their subtasks and recurring history) go to Trash in the pages' batch: hidden while
 * there, back with a restore, gone with a purge (Devon, 2026-12-07; docs/design/task-model.md §6). Tasks already in
 * Trash on their own keep their own entry. Returns how many tasks (top-level ones) went.
 */
function* trashPagesTasks(pageIds: string[], trashId: string, userId: string, at: string): Q<string[]> {
  if (!pageIds.length) return [];
  const ids = (
    (yield* all(`SELECT id FROM tasks WHERE page_id IN (${placeholders(pageIds.length)}) AND deleted_at IS NULL`, [...pageIds])) as { id: string }[]
  ).map((r) => r.id);
  if (ids.length)
    (yield* run(`UPDATE tasks SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE page_id IN (${placeholders(pageIds.length)}) AND deleted_at IS NULL`, [at, userId, trashId, ...pageIds]));
  return ids;
}

function* topLevelCount(ids: string[]): Q<number> {
  return ids.length ? ((yield* value(`SELECT COUNT(*) FROM tasks WHERE id IN (${placeholders(ids.length)}) AND parent_id IS NULL AND occurrence_of IS NULL`, [...ids])) as number) : 0;
}

/**
 * "Keep the open tasks" when trashing a page: its open top-level tasks (with all their subtasks and history) leave the
 * page first and stay in the task list as standalone tasks. Their lines stay in the page, so restoring the page puts
 * them back on it (reattachPagesTasks). Returns their ids.
 */
function* detachOpenTasks(pageId: string): Q<string[]> {
  const open = (
    (yield* all(`SELECT id FROM tasks WHERE page_id = ? AND status = 'open' AND parent_id IS NULL AND occurrence_of IS NULL AND deleted_at IS NULL`, [pageId])) as { id: string }[]
  ).map((r) => r.id);
  if (!open.length) return [];
  const list = placeholders(open.length);
  const where = `page_id = ? AND deleted_at IS NULL AND (id IN (${list}) OR parent_id IN (${list}) OR occurrence_of IN (${list}) OR occurrence_of IN (SELECT id FROM tasks WHERE parent_id IN (${list})))`;
  const args = [pageId, ...open, ...open, ...open, ...open];
  const moved = ((yield* all(`SELECT id FROM tasks WHERE ${where}`, [...args])) as { id: string }[]).map((r) => r.id);
  yield* keepPrivateWhenDetaching(where, ...args);
  (yield* run(`UPDATE tasks SET page_id = NULL, updated_at = ? WHERE ${where}`, [now(), ...args]));
  return moved;
}

/** A restored page's lines for tasks that are standalone now (kept when it was trashed): they go back on the page. */
function* reattachPagesTasks(pageIds: string[]): Q<string[]> {
  const back: string[] = [];
  for (const pid of pageIds) {
    const row = (yield* first('SELECT ydoc FROM pages WHERE id = ?', [pid])) as { ydoc: Buffer | null } | undefined;
    if (!row?.ydoc) continue;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, new Uint8Array(row.ydoc));
      const ws = (yield* value('SELECT n.workspace_id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ?', [pid])) as string;
      for (const id of extractPage(doc).taskIds) {
        const changes = yield* run(
          'UPDATE tasks SET page_id = ?, private_owner_only = 0, updated_at = ? WHERE id = ? AND workspace_id = ? AND page_id IS NULL AND parent_id IS NULL AND occurrence_of IS NULL AND deleted_at IS NULL',
          [pid, now(), id, ws],
        );
        if (!changes) continue;
        back.push(id);
        (yield* run('UPDATE tasks SET page_id = ?, private_owner_only = 0 WHERE (parent_id = ? OR occurrence_of = ?) AND page_id IS NULL AND deleted_at IS NULL', [pid, id, id]));
      }
    } finally {
      doc.destroy();
    }
  }
  return back;
}

/** Tell clients about tasks that left or came back (trashed ones reach members as task-deleted: events.ts). */
function* publishTasks(ids: string[]): Q<void> {
  for (const id of ids) {
    const t = yield* getTask(id);
    if (t) publish({ type: 'task', task: t });
  }
}

/** What a trash action did, for the toast: how many tasks went to Trash with it, and how many were kept. */
export interface Trashed {
  trashId: string;
  tasks: number;
  kept?: number;
}

/** Flag these live sections and their live pages (and the pages' tasks) as one batch. */
function* trashSections(sectionIds: string[], trashId: string, userId: string, at: string): Q<string[]> {
  let pageIds: string[] = [];
  if (sectionIds.length) {
    pageIds = (
      (yield* all(`SELECT id FROM pages WHERE section_id IN (${placeholders(sectionIds.length)}) AND deleted_at IS NULL`, [...sectionIds])) as { id: string }[]
    ).map((r) => r.id);
    (yield* run(`UPDATE sections SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE id IN (${placeholders(sectionIds.length)})`, [at, userId, trashId, ...sectionIds]));
    (yield* run(`UPDATE pages SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE section_id IN (${placeholders(sectionIds.length)}) AND deleted_at IS NULL`, [at, userId, trashId, ...sectionIds]));
  }
  return pageIds;
}

function* afterTrash(workspaceId: string, pageIds: string[]): Q<void> {
  for (const id of pageIds) {
    (yield* run('DELETE FROM pages_fts WHERE page_id = ?', [id])); // out of search while in Trash (restored on restore)
    closeRoom(id); // anyone editing it is let go; they can still open it read-only
  }
  accessChanged();
  publish({ type: 'tree', workspaceId });
}

/** One page becomes a Trash entry of its own, with its tasks (inside the caller's transaction). */
function* flagPage(pageId: string, userId: string, at: string, opts: { keepOpenTasks?: boolean }): Q<{ flagged: boolean; trashed: string[]; kept: string[] }> {
  const flagged = (yield* run('UPDATE pages SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE id = ? AND deleted_at IS NULL', [at, userId, pageId, pageId])) > 0;
  const kept = opts.keepOpenTasks ? yield* detachOpenTasks(pageId) : [];
  const trashed = yield* trashPagesTasks([pageId], pageId, userId, at);
  return { flagged, trashed, kept };
}

/** Move a page to Trash with its tasks; with `keepOpenTasks`, its open tasks stay (as standalone tasks). */
export function* trashPage(pageId: string, workspaceId: string, userId: string, at = now(), opts: { keepOpenTasks?: boolean } = {}): Q<Trashed> {
  let trashed: string[] = [];
  let kept: string[] = [];
  yield* tx(function* () {
    ({ trashed, kept } = yield* flagPage(pageId, userId, at, opts));
  });
  yield* afterTrash(workspaceId, [pageId]);
  yield* publishTasks([...kept, ...trashed]);
  return { trashId: pageId, tasks: yield* topLevelCount(trashed), kept: yield* topLevelCount(kept) };
}

/** What moving several pages to Trash did, for the toast. */
export interface TrashedPages {
  /** The pages that went (one that was in the Trash already is not counted). */
  pages: number;
  tasks: number;
  kept: number;
}

/**
 * Move several pages of one workspace to Trash in one transaction: all of them or none. Each page is a Trash entry of
 * its own, exactly as when they are deleted one by one, so each can be restored (or deleted forever) alone.
 */
export function* trashPages(pageIds: string[], workspaceId: string, userId: string, at = now(), opts: { keepOpenTasks?: boolean } = {}): Q<TrashedPages> {
  const trashed: string[] = [];
  const kept: string[] = [];
  let pages = 0;
  yield* tx(function* () {
    for (const pageId of pageIds) {
      const r = yield* flagPage(pageId, userId, at, opts);
      if (r.flagged) pages++;
      trashed.push(...r.trashed);
      kept.push(...r.kept);
    }
  });
  yield* afterTrash(workspaceId, pageIds);
  yield* publishTasks([...kept, ...trashed]);
  return { pages, tasks: yield* topLevelCount(trashed), kept: yield* topLevelCount(kept) };
}

/** Move a section, its subsections and their pages to Trash. */
export function* trashSection(sectionId: string, workspaceId: string, userId: string, at = now()): Q<Trashed> {
  let pageIds: string[] = [];
  let trashed: string[] = [];
  yield* tx(function* () {
    // Subsections already in Trash on their own keep their own entry (and their own 60 days).
    const live: string[] = [];
    for (const id of yield* sectionSubtree(sectionId)) if (!(yield* value('SELECT deleted_at FROM sections WHERE id = ?', [id]))) live.push(id);
    pageIds = yield* trashSections(live, sectionId, userId, at);
    trashed = yield* trashPagesTasks(pageIds, sectionId, userId, at);
  });
  yield* afterTrash(workspaceId, pageIds);
  yield* publishTasks(trashed);
  return { trashId: sectionId, tasks: yield* topLevelCount(trashed) };
}

/** Move a notebook, with its sections and pages, to Trash. */
export function* trashNotebook(notebookId: string, workspaceId: string, userId: string, at = now()): Q<Trashed> {
  let pageIds: string[] = [];
  let trashed: string[] = [];
  yield* tx(function* () {
    const sections = ((yield* all('SELECT id FROM sections WHERE notebook_id = ? AND deleted_at IS NULL', [notebookId])) as { id: string }[]).map((r) => r.id);
    pageIds = yield* trashSections(sections, notebookId, userId, at);
    (yield* run('UPDATE notebooks SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE id = ?', [at, userId, notebookId, notebookId]));
    trashed = yield* trashPagesTasks(pageIds, notebookId, userId, at);
  });
  yield* afterTrash(workspaceId, pageIds);
  yield* publishTasks(trashed);
  return { trashId: notebookId, tasks: yield* topLevelCount(trashed) };
}

// ───────── Who may see and act on what is in Trash ─────────

interface Root {
  kind: TrashKind;
  id: string;
  workspaceId: string;
  notebookId: string;
  deletedAt: string;
  deletedBy: string | null;
  name: string;
  /** Pages only: who locked it (server/locks.ts). */
  lockedBy?: string | null;
}

/** The item at the top of a trash batch (the one the Trash lists), or null if there is no such entry. */
function* rootOf(kind: TrashKind, id: string): Q<Root | null> {
  if (kind === 'task') {
    const t = yield* taskTrashRoot(id);
    return t ? { kind, id, workspaceId: t.workspaceId, notebookId: '', deletedAt: t.deletedAt, deletedBy: t.deletedBy, name: t.title } : null;
  }
  const common = `deleted_at AS deletedAt, deleted_by AS deletedBy`;
  const row =
    kind === 'notebook'
      ? yield* first<Root>(`SELECT 'notebook' AS kind, id, workspace_id AS workspaceId, id AS notebookId, ${common}, name FROM notebooks WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL`, [id])
      : kind === 'section'
        ? yield* first<Root>(
            `SELECT 'section' AS kind, s.id, n.workspace_id AS workspaceId, s.notebook_id AS notebookId, s.deleted_at AS deletedAt, s.deleted_by AS deletedBy, s.name
             FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE s.id = ? AND s.trash_id = s.id AND s.deleted_at IS NOT NULL`,
            [id],
          )
        : yield* first<Root>(
            `SELECT 'page' AS kind, p.id, n.workspace_id AS workspaceId, s.notebook_id AS notebookId, p.deleted_at AS deletedAt, p.deleted_by AS deletedBy, p.title AS name, p.locked_by AS lockedBy
             FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ? AND p.trash_id = p.id AND p.deleted_at IS NOT NULL`,
            [id],
          );
  return row ?? null;
}

/**
 * May `userId` see this trash entry and restore or delete it? The same people who could delete it: members who can see
 * its notebook (a private notebook's trash is visible only to people who could see the notebook), and for a notebook
 * its creator or a workspace admin. Viewers and page-share holders see nothing.
 */
function* canActOn(root: Root, userId: string): Q<boolean> {
  if (root.kind === 'task') return yield* mayActOnTrashedTask(root.id, userId);
  if (root.lockedBy && root.lockedBy !== userId) return false; // someone else's locked page doesn't exist for anyone else (server/locks.ts)
  const a = yield* notebookAccessAny(root.notebookId, userId);
  if (!a || !a.canEdit) return false;
  if (root.kind === 'notebook') return a.manage; // Manage on it (migration 029), as for deleting it
  return true;
}

function* mustActOn(kind: TrashKind, id: string, userId: string): Q<Root> {
  const root = yield* rootOf(kind, id);
  if (!root || !(yield* canActOn(root, userId))) throw new HttpError(404, NOT_IN_TRASH);
  return root;
}

/** The workspace's Trash as `userId` may see it, newest first. */
export function* listTrash(workspaceId: string, userId: string, at = new Date()): Q<TrashItem[]> {
  const role = yield* roleIn(workspaceId, userId);
  if (!role || !atLeast(role, 'member')) return [];
  type R = { kind: TrashKind; id: string };
  const rows = [
    ...(yield* all<R>(`SELECT 'notebook' AS kind, n.id FROM notebooks n WHERE n.workspace_id = ? AND n.trash_id = n.id AND n.deleted_at IS NOT NULL ORDER BY n.id`, [workspaceId])),
    ...(yield* all<R>(
      `SELECT 'section' AS kind, s.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ? AND s.trash_id = s.id AND s.deleted_at IS NOT NULL ORDER BY s.id`,
      [workspaceId],
    )),
    ...(yield* all<R>(
      `SELECT 'page' AS kind, p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ? AND p.trash_id = p.id AND p.deleted_at IS NOT NULL ORDER BY p.id`,
      [workspaceId],
    )),
    ...(yield* all<R>(`SELECT 'task' AS kind, t.id FROM tasks t WHERE t.workspace_id = ? AND t.trash_id = t.id AND t.deleted_at IS NOT NULL ORDER BY t.id`, [workspaceId])),
  ];
  const out: TrashItem[] = [];
  for (const r of rows) {
    const root = yield* rootOf(r.kind, r.id);
    if (!root || !(yield* canActOn(root, userId))) continue;
    const by = root.deletedBy ? ((yield* value('SELECT name FROM users WHERE id = ?', [root.deletedBy])) as string | undefined) : undefined;
    const pages = root.kind === 'page' ? 0 : ((yield* value('SELECT COUNT(*) FROM pages WHERE trash_id = ?', [root.id])) as number);
    const sections = root.kind === 'notebook' ? ((yield* value('SELECT COUNT(*) FROM sections WHERE trash_id = ?', [root.id])) as number) : root.kind === 'section' ? ((yield* value('SELECT COUNT(*) FROM sections WHERE trash_id = ?', [root.id])) as number) - 1 : 0;
    const where = yield* trashPath(root);
    // A task's subtasks; the top-level tasks that went with a page, section or notebook.
    const tasks = (yield* value<number>(
      `SELECT COUNT(*) FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL AND occurrence_of IS NULL AND ${root.kind === 'task' ? 'id != trash_id' : 'parent_id IS NULL'}`,
      [root.id],
    ))!;
    const expires = new Date(new Date(root.deletedAt).getTime() + TRASH_DAYS * DAY_MS);
    out.push({
      kind: root.kind,
      id: root.id,
      name: root.name,
      icon: root.kind === 'page' ? (((yield* value('SELECT icon FROM pages WHERE id = ?', [root.id])) as string | null) ?? null) : null,
      deletedAt: root.deletedAt,
      deletedBy: root.deletedBy,
      deletedByName: by ?? null,
      expiresAt: expires.toISOString(),
      daysLeft: Math.max(0, Math.ceil((expires.getTime() - at.getTime()) / DAY_MS)),
      path: where,
      pages,
      sections: Math.max(0, sections),
      tasks,
    });
  }
  return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/** Where a trashed item used to be: "Notebook › Section" (for a page or section); a task's page, "Notebook › Section › Page". */
function* trashPath(root: Root): Q<string> {
  if (root.kind === 'task') {
    const pageId = (yield* getTask(root.id))?.pageId;
    if (!pageId) return '';
    const p = yield* first<{ title: string; locked_by: string | null; nb: string }>(
      'SELECT p.title, p.locked_by, s.notebook_id AS nb FROM pages p JOIN sections s ON s.id = p.section_id WHERE p.id = ?',
      [pageId],
    );
    if (!p) return '';
    return [yield* trashPath({ ...root, kind: 'page', id: pageId, notebookId: p.nb }), p.title || 'Untitled'].filter(Boolean).join(' › ');
  }
  const nb = (yield* value('SELECT name FROM notebooks WHERE id = ?', [root.notebookId])) as string | undefined;
  if (root.kind === 'notebook') return '';
  const parts: string[] = [];
  let sectionId = root.kind === 'page' ? ((yield* value('SELECT section_id FROM pages WHERE id = ?', [root.id])) as string) : ((yield* value('SELECT parent_id FROM sections WHERE id = ?', [root.id])) as string | null);
  for (let i = 0; sectionId && i < 20; i++) {
    const s = (yield* first('SELECT name, parent_id FROM sections WHERE id = ?', [sectionId])) as { name: string; parent_id: string | null } | undefined;
    if (!s) break;
    parts.unshift(s.name);
    sectionId = s.parent_id as string;
  }
  return [nb, ...parts].filter(Boolean).join(' › ');
}

// ───────── Restore ─────────

export interface Restored {
  /** It could not go back where it was (its section or parent is gone) and went here instead; "" when it went back as it was. */
  movedTo: string;
}

/**
 * Put a trashed item (with everything that was trashed with it) back. A page goes back to its section, a section to its
 * parent section, a notebook as it was. If the parent is gone, a page goes to the first section of its notebook and a
 * section to the top of its notebook, and the result says so. If the notebook is in Trash too, restore that first.
 */
export function* restoreItem(kind: TrashKind, id: string, userId: string, opts: { placeLine?: boolean } = {}): Q<Restored> {
  if (kind === 'task') return { movedTo: (yield* restoreTask(userId, id, opts)).movedTo };
  const root = yield* mustActOn(kind, id, userId);
  let movedTo = '';
  let restoredTasks: string[] = [];
  yield* tx(function* () {
    // A purge may have taken it since it was read above: then there is nothing to put back.
    if (!(yield* claimEntry(kind, id))) throw new HttpError(404, NOT_IN_TRASH);
    const restoredPages = ((yield* all('SELECT id FROM pages WHERE trash_id = ?', [id])) as { id: string }[]).map((r) => r.id);
    if (kind !== 'notebook') {
      const nbLive = (yield* first('SELECT 1 FROM notebooks WHERE id = ? AND deleted_at IS NULL', [root.notebookId]));
      if (!nbLive) throw new HttpError(409, 'Its notebook is in the Trash too. Restore the notebook first.');
    }
    if (kind === 'page') {
      const sectionId = (yield* value('SELECT section_id FROM pages WHERE id = ?', [id])) as string;
      const ok = (yield* first('SELECT 1 FROM sections WHERE id = ? AND deleted_at IS NULL', [sectionId]));
      if (!ok) {
        const firstSection = yield* first<{ id: string; name: string }>(
          'SELECT id, name FROM sections WHERE notebook_id = ? AND deleted_at IS NULL ORDER BY (parent_id IS NOT NULL), position LIMIT 1',
          [root.notebookId],
        );
        if (!firstSection) throw new HttpError(409, 'Its notebook has no section to put it in. Add a section, or restore the one it was in.');
        (yield* run('UPDATE pages SET section_id = ? WHERE id = ?', [firstSection.id, id]));
        movedTo = firstSection.name;
      }
    } else if (kind === 'section') {
      const parentId = (yield* value('SELECT parent_id FROM sections WHERE id = ?', [id])) as string | null;
      if (parentId && !(yield* first('SELECT 1 FROM sections WHERE id = ? AND deleted_at IS NULL', [parentId]))) {
        (yield* run('UPDATE sections SET parent_id = NULL WHERE id = ?', [id]));
        movedTo = ((yield* value('SELECT name FROM notebooks WHERE id = ?', [root.notebookId])) as string) ?? '';
      }
    }
    (yield* run('UPDATE pages SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = ?', [id]));
    (yield* run('UPDATE sections SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = ?', [id]));
    (yield* run('UPDATE notebooks SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = ?', [id]));
    restoredTasks = ((yield* all('SELECT id FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL', [id])) as { id: string }[]).map((r) => r.id);
    (yield* run('UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL, updated_at = ? WHERE trash_id = ? AND deleted_at IS NOT NULL', [now(), id]));
    restoredTasks.push(...(yield* reattachPagesTasks(restoredPages)));
    for (const pid of restoredPages) {
      const p = (yield* first('SELECT title, text, locked_by FROM pages WHERE id = ?', [pid])) as { title: string; text: string; locked_by: string | null };
      (yield* run('DELETE FROM pages_fts WHERE page_id = ?', [pid]));
      (yield* run('INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [pid, p.title, p.locked_by ? '' : p.text])); // a locked page's body is never searchable
    }
  });
  accessChanged();
  publish({ type: 'tree', workspaceId: root.workspaceId });
  yield* publishTasks(restoredTasks);
  return { movedTo };
}

// ───────── Delete forever ─────────

/**
 * Remove a trash entry for good: the item and everything in it, with its versions, comments, shares and Yjs docs (they
 * cascade). Its tasks become standalone, as deleting always did. Its files go too, unless something else still uses
 * them (server/data/files/purge.ts, docs/design/delete-forever-files.md); a file that stays becomes private to the
 * uploader. With PURGE_DELETES_FILES=0 every file stays, as before.
 *
 * Only an entry that is still in the Trash when the purge writes goes. One that was restored in the meantime (or that
 * another purge took) is left exactly as it is, its files included: 404 for a person, as for anything that is not in
 * the Trash.
 */
export function* purgeItem(kind: TrashKind, id: string, userId: string | null): Q<void> {
  const root = userId ? yield* mustActOn(kind, id, userId) : yield* rootOf(kind, id);
  if (!root) return;
  // One time budget for the whole deletion: looking for kept files the pages name, and the search afterwards.
  const budget = newBudget();
  const done = yield* purgeRoot(root, purgeDeletesFiles() ? 'later' : 'keep', 'trash', budget);
  if (!done) {
    if (userId) throw new HttpError(404, NOT_IN_TRASH);
    return;
  }
  // After the entry's transaction, in one of its own: the search for other uses can take up to its time limit, and
  // the entry's row locks must not be held that long (another server process waiting for them stands still).
  filesDone('delete-forever', yield* purgeFilesOf([done], budget), { kind: root.kind, pages: done.pages.length });
}

/**
 * What a purge does with the files of the pages it deletes:
 *   keep:  nothing (the kill switch, and the daily job unless its own setting is on);
 *   later: collects the candidates inside the entry's transaction, after the claim; the caller decides afterwards, in
 *          a transaction of its own, once for all its entries (purgeFilesOf). The search for other uses is never
 *          inside the transaction that holds an entry's locks. Stopped in between (a crash), the files stay stored
 *          and carry the `decide_after` mark set with the deletion: the hourly job decides them (decideAgain).
 */
type FilesMode = 'keep' | 'later';

interface Purged {
  pages: string[];
  /** Files that may go, read before the delete, after the claim. */
  candidates: string[];
}

/** Log line (counts only) and, when file rows went, the storage sweep that removes the objects: after the commit. */
function filesDone(trigger: 'delete-forever' | 'empty-trash' | 'trash-expiry', files: FilePurge, extra: { kind?: string; entries?: number; pages: number }): void {
  logFilePurge(trigger, files, extra);
  // The rows' transaction has committed here. Should a caller ever wrap the purge in a larger transaction, the sweep
  // (own connection, takes only what the database says is unused) would see the old state and the hourly sweep
  // would take the rest: late, never wrong.
  if (files.removed) void sweepSoon();
}

/** One decision for everything a run deleted, after the last entry went. */
function* purgeFilesOf(done: Purged[], budget: Budget): Q<FilePurge> {
  const candidates = [...new Set(done.flatMap((d) => d.candidates))];
  if (!candidates.length) return NO_FILES;
  return yield* deleteUnreferenced(candidates, new Set(done.flatMap((d) => d.pages)), now(), budget);
}

/**
 * Delete one Trash entry for good, in ONE transaction that begins by claiming the entry (claimEntry). Returns null,
 * having changed nothing (no file is looked at either), when the entry is not in the Trash any more.
 *
 * `root` was read before this transaction, so nothing in it is trusted for the decision; and what goes with the entry
 * is read inside the transaction, after its rows are locked, never before:
 *  - a notebook: nothing in it can be restored while the notebook is in the Trash (409), so the claim covers a
 *    restore. A page or section inside with its own, earlier entry can still be DELETED on its own, so the notebook's
 *    sections, then its pages, are locked before any task or file is touched: every purge takes its locks top-down
 *    (notebook, sections, pages) and containers before tasks, and two purges of nested entries wait for one another
 *    instead of deadlocking;
 *  - a section: a page or subsection inside with its own, earlier Trash entry can be restored on its own. That moves
 *    it out (the page to a live section, the subsection to the top of its notebook). So the subtree's sections are
 *    locked and read again, then the pages in them are locked and read: a restore that got there first has moved its
 *    item out and it is left alone (not deleted, still searchable, its files and tasks untouched); one that comes
 *    later waits for this transaction and then finds nothing (404);
 *  - a page: only itself.
 * The files that may go (purgeCandidates) are read in the same place: inside the transaction, from the pages it has
 * locked and is about to delete. So the files of an entry that was restored, or of a page or subsection restored out
 * of a section, are never candidates.
 */
function* purgeRoot(root: Root, filesMode: FilesMode, why: DecideWhy, budget: Budget): Q<Purged | null> {
  // A task deleted on its own: its files stay (they belong to a page or to nobody).
  if (root.kind === 'task') return (yield* purgeTask(root.id, null)) ? { pages: [], candidates: [] } : null;
  const kind = root.kind;
  let allPages: string[] = [];
  let standalone: string[] = [];
  const affected: string[] = [];
  let candidates: string[] = [];
  const purged = yield* tx(function* () {
    if (!(yield* claimEntry(kind, root.id))) return false;
    const pageIds = ((yield* all('SELECT id FROM pages WHERE trash_id = ?', [root.id])) as { id: string }[]).map((r) => r.id);
    // A section or page trashed on its own earlier, inside a notebook trashed later, goes with the notebook (it cascades).
    let inside = pageIds;
    if (kind === 'notebook') {
      // Lock what is in the notebook before any of its tasks or files is touched: its sections, then its pages. Every
      // purge then takes its locks top-down (notebook, sections, pages) and containers before tasks. Without this the
      // notebook purge held task rows and reached the pages only through the cascade of its last DELETE, while the purge
      // of a page with its own Trash entry inside the notebook held that page and wanted the same task rows: a deadlock
      // (an error and a stopped run on Postgres, never lost data). A page or section purged on its own while this
      // waited is gone when the lists below are read.
      yield* run('UPDATE sections SET deleted_at = deleted_at WHERE notebook_id = ?', [root.id]);
      yield* run('UPDATE pages SET deleted_at = deleted_at WHERE section_id IN (SELECT id FROM sections WHERE notebook_id = ?)', [root.id]);
      inside = ((yield* all('SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ?', [root.id])) as { id: string }[]).map((r) => r.id);
    } else if (kind === 'section') {
      const before = yield* sectionSubtreeAll(root.id);
      yield* run(`UPDATE sections SET deleted_at = deleted_at WHERE id IN (${placeholders(before.length)})`, [...before]);
      const subtree = yield* sectionSubtreeAll(root.id); // without a subsection that was restored (it left the subtree)
      yield* run(`UPDATE pages SET deleted_at = deleted_at WHERE section_id IN (${placeholders(subtree.length)})`, [...subtree]);
      inside = yield* column<string>(`SELECT id FROM pages WHERE section_id IN (${placeholders(subtree.length)})`, [...subtree]);
    }
    allPages = [...new Set([...pageIds, ...inside])];
    // Read before anything is deleted (afterwards the pages' content, which names the files, is gone) and after the
    // claim and the locks: only pages that really go are looked at.
    candidates = filesMode === 'keep' ? [] : yield* purgeCandidates(allPages, root.id, budget, why);
    // The decision is owed from here on, committed with the deletion: if it never comes (the server stops before
    // purgeFilesOf, or the search fails), decideAgain makes it later (server/data/files/purge.ts).
    yield* markToDecide(candidates, now(), why);
    // Tasks that went to Trash with these pages go with them for good (their history too). Tasks trashed on their own keep
    // their own entry (restoring one then gives a standalone task); live tasks (on pages trashed before tasks went with
    // their page) become standalone, as deleting always did.
    (yield* run('DELETE FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL', [root.id]));
    if (allPages.length)
      (yield* run(`DELETE FROM tasks WHERE page_id IN (${placeholders(allPages.length)}) AND deleted_at IS NOT NULL AND trash_id IN (SELECT trash_id FROM pages WHERE id IN (${placeholders(allPages.length)}) AND trash_id IS NOT NULL)`, [...allPages, ...allPages]));
    standalone = allPages.length ? ((yield* all(`SELECT id FROM tasks WHERE page_id IN (${placeholders(allPages.length)}) AND deleted_at IS NULL`, [...allPages])) as { id: string }[]).map((r) => r.id) : [];
    affected.push(...(yield* detachPagesTasks(allPages)));
    // The claim holds the row, so this finds it. Should it ever not, nothing above may stay: the throw rolls it back.
    const gone = yield* run(`DELETE FROM ${TABLE[kind]} WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL`, [root.id]);
    if (!gone) throw new Error(`trash purge: the ${kind} left the Trash inside its own transaction`);
    return true;
  });
  if (!purged) return null;
  for (const id of allPages) closeRoom(id);
  for (const tid of new Set([...affected, ...standalone])) {
    const r = (yield* first('SELECT * FROM tasks WHERE id = ?', [tid])) as TaskRow | undefined;
    if (r) publish({ type: 'task', task: yield* rowToTask(r) });
  }
  accessChanged();
  publish({ type: 'tree', workspaceId: root.workspaceId });
  return { pages: allPages, candidates };
}

/** A section and everything nested under it, trashed or not. */
function* sectionSubtreeAll(sectionId: string): Q<string[]> {
  return yield* column<string>(
    `WITH RECURSIVE sub(id, lvl) AS (SELECT ?, 0 UNION SELECT s.id, sub.lvl + 1 FROM sections s JOIN sub ON s.parent_id = sub.id WHERE sub.lvl < 20) SELECT id FROM sub`,
    [sectionId],
  );
}

/** Ids of `sectionId` and all sections nested under it, parents first (server/tree.ts sectionSubtree). */
function* sectionSubtree(sectionId: string): Q<string[]> {
  return yield* column<string>(
    `WITH RECURSIVE sub(id, lvl) AS (SELECT ?, 0 UNION SELECT s.id, sub.lvl + 1 FROM sections s JOIN sub ON s.parent_id = sub.id WHERE sub.lvl < 20)
     SELECT id FROM sub ORDER BY lvl`,
    [sectionId],
  );
}

/**
 * Deleting notes never deletes their tasks: they become standalone tasks. Their files become private to the uploader.
 * Runs inside the purge's transaction, on pages that transaction has locked and is about to delete; returns the tasks
 * it touched. (Was server/tree.ts detachPagesTasks; only the Trash purge uses it.)
 */
function* detachPagesTasks(pageIds: string[]): Q<string[]> {
  const affected: string[] = [];
  for (const id of pageIds) {
    affected.push(...(yield* column<string>('SELECT id FROM tasks WHERE page_id = ?', [id])));
    yield* run('DELETE FROM pages_fts WHERE page_id = ?', [id]);
    yield* keepPrivateWhenDetaching('page_id = ?', id); // tasks from a private notebook stay private
    // Files attached to a deleted page must not become visible to the whole workspace
    // (pages.id → files.page_id is ON DELETE SET NULL). Without a workspace, a file's
    // metadata is visible only to its uploader (GET /files/:id). The bytes stay at their
    // capability URL, so copies of the page that embed them keep working.
    // `from_workspace_id` remembers the workspace, for one purpose: when that workspace is deleted later, its
    // deletion still finds the file (server/data/files/workspaceFiles.ts). It gives nobody access.
    yield* run('UPDATE files SET from_workspace_id = COALESCE(workspace_id, from_workspace_id), workspace_id = NULL WHERE page_id = ?', [id]);
  }
  return affected;
}

/**
 * Delete forever everything in a workspace's Trash that `userId` can see. Returns how many entries went. One that was
 * restored while this ran is skipped and not counted; the rest still go.
 */
export function* emptyTrash(workspaceId: string, userId: string): Q<number> {
  const role = yield* roleIn(workspaceId, userId);
  if (!role || !atLeast(role, 'admin')) throw new HttpError(403, 'Only workspace owners and admins can empty the Trash');
  const items = yield* listTrash(workspaceId, userId);
  let removed = 0;
  let entries = 0;
  const done: Purged[] = [];
  const budget = newBudget();
  for (const it of items) {
    const root = yield* rootOf(it.kind, it.id);
    const d = root ? yield* purgeRoot(root, purgeDeletesFiles() ? 'later' : 'keep', 'trash', budget) : null;
    if (d) {
      done.push(d);
      entries++;
    }
    // Gone by this purge, or with an earlier entry (a notebook takes what was trashed inside it). Still there: restored.
    if (!(yield* first(`SELECT 1 AS x FROM ${TABLE[it.kind]} WHERE id = ?`, [it.id]))) removed++;
  }
  // One search for the whole Trash, not one per entry. Only what this run deleted is in it.
  filesDone('empty-trash', yield* purgeFilesOf(done, budget), { entries, pages: done.reduce((n, d) => n + d.pages.length, 0) });
  return removed;
}

/**
 * The daily job: delete forever whatever has been in Trash longer than TRASH_DAYS. `at` is injectable for tests.
 * It removes files only with TRASH_EXPIRY_DELETES_FILES=1 (default off: files stay, as before).
 */
export function* purgeExpired(at = new Date()): Q<number> {
  const cutoff = new Date(at.getTime() - TRASH_DAYS * DAY_MS).toISOString();
  const expired: Root[] = [];
  for (const kind of ['notebook', 'section', 'page', 'task'] as const) {
    const t = TABLE[kind];
    const ids = (yield* all(`SELECT id FROM ${t} WHERE trash_id = id AND deleted_at IS NOT NULL AND deleted_at < ?`, [cutoff])) as { id: string }[];
    for (const r of ids) {
      const root = yield* rootOf(kind, r.id);
      if (root) expired.push(root);
    }
  }
  // The operator's hold on a closed org (server/identity/retentionHold.ts) covers its Trash too: nothing in the Trash
  // of a held org's workspace expires. Ids are compared without regard to case. A value that can't be read, or that
  // names an id matching no org, holds the workspaces of every closed org.
  const named = readRetentionHold();
  const rows = named.orgs.size
    ? ((yield* all(`SELECT org_id, workspace_id FROM org_workspaces WHERE lower(org_id) IN (${[...named.orgs].map(() => '?').join(', ')})`, [...named.orgs])) as { org_id: string; workspace_id: string }[])
    : [];
  const hold = settleRetentionHold(named, rows.map((r) => r.org_id));
  const heldIn = hold.malformed ? yield* column<string>("SELECT workspace_id FROM org_workspaces WHERE org_status = 'closed'", []) : rows.map((r) => r.workspace_id);
  if (heldIn.length) {
    const held = new Set(heldIn);
    const kept = expired.filter((r) => held.has(r.workspaceId)).length;
    if (kept) {
      for (let i = expired.length - 1; i >= 0; i--) if (held.has(expired[i].workspaceId)) expired.splice(i, 1);
      log.info('trash expiry: entries kept by the closed-org retention hold', { entries: kept, workspaces: held.size });
    }
  }
  // Notebooks first: they take their separately trashed sections and pages with them.
  const order = { notebook: 0, section: 1, page: 2, task: 3 } as const;
  expired.sort((a, b) => order[a.kind] - order[b.kind]);
  let n = 0;
  const done: Purged[] = [];
  const filesMode: FilesMode = expiryDeletesFiles() ? 'later' : 'keep';
  const budget = newBudget();
  for (const root of expired) {
    if (!(yield* rootOf(root.kind, root.id))) continue; // already taken by one above, or restored since
    const d = yield* purgeRoot(root, filesMode, 'expiry', budget);
    if (!d) continue; // restored just now: it stays (its files too), the run goes on
    done.push(d);
    n++;
  }
  filesDone('trash-expiry', yield* purgeFilesOf(done, budget), { entries: n, pages: done.reduce((c, d) => c + d.pages.length, 0) });
  return n;
}
