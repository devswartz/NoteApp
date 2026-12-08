// Trash: deleting a page, section, notebook or task moves it here for 60 days (see migrations 019-trash.sql and
// 031-task-trash.sql for how it is stored; tasks trashed on their own: server/taskTrash.ts). A page's tasks go to Trash
// with it, in its batch. Everything that reads the tree, search, tasks or exports filters trashed rows out through the shared
// predicates in access.ts (NOTEBOOK_VISIBLE, PAGE_VISIBLE, TASK_VISIBLE) or an explicit "deleted_at IS NULL"; this
// module is where rows enter and leave Trash, and where the Trash view's list and its permissions live.
import * as Y from 'yjs';
import { HttpError, accessChanged, atLeast, notebookAccessAny, roleIn } from './access.ts';
import { db, now } from './db.ts';
import { publish } from './events.ts';
import { closeRoom, extractPage } from './collab.ts';
import { detachPagesTasks, sectionSubtree } from './tree.ts';
import { getTask, keepPrivateWhenDetaching, rowToTask } from './tasks.ts';
import { mayActOnTrashedTask, purgeTask, restoreTask, taskTrashRoot } from './taskTrash.ts';
import type { TrashItem, TrashKind } from '../shared/types.ts';

/** How long trashed items are kept before the daily job removes them for good. */
export const TRASH_DAYS = 60;
const DAY_MS = 86_400_000;

type TaskRow = Parameters<typeof rowToTask>[0];
export type { TrashKind };
const TABLE = { page: 'pages', section: 'sections', notebook: 'notebooks', task: 'tasks' } as const;

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/**
 * The live tasks on these pages (with their subtasks and recurring history) go to Trash in the pages' batch: hidden while
 * there, back with a restore, gone with a purge (Devon, 2026-12-07; docs/design/task-model.md §6). Tasks already in
 * Trash on their own keep their own entry. Returns how many tasks (top-level ones) went.
 */
function trashPagesTasks(pageIds: string[], trashId: string, userId: string, at: string): string[] {
  if (!pageIds.length) return [];
  const ids = (
    db.prepare(`SELECT id FROM tasks WHERE page_id IN (${placeholders(pageIds.length)}) AND deleted_at IS NULL`).all(...pageIds) as { id: string }[]
  ).map((r) => r.id);
  if (ids.length)
    db.prepare(`UPDATE tasks SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE page_id IN (${placeholders(pageIds.length)}) AND deleted_at IS NULL`).run(at, userId, trashId, ...pageIds);
  return ids;
}

const topLevelCount = (ids: string[]) =>
  ids.length ? (db.prepare(`SELECT COUNT(*) FROM tasks WHERE id IN (${placeholders(ids.length)}) AND parent_id IS NULL AND occurrence_of IS NULL`).pluck().get(...ids) as number) : 0;

/**
 * "Keep the open tasks" when trashing a page: its open top-level tasks (with all their subtasks and history) leave the
 * page first and stay in the task list as standalone tasks. Their lines stay in the page, so restoring the page puts
 * them back on it (reattachPagesTasks). Returns their ids.
 */
function detachOpenTasks(pageId: string): string[] {
  const open = (
    db.prepare(`SELECT id FROM tasks WHERE page_id = ? AND status = 'open' AND parent_id IS NULL AND occurrence_of IS NULL AND deleted_at IS NULL`).all(pageId) as { id: string }[]
  ).map((r) => r.id);
  if (!open.length) return [];
  const list = placeholders(open.length);
  const where = `page_id = ? AND deleted_at IS NULL AND (id IN (${list}) OR parent_id IN (${list}) OR occurrence_of IN (${list}) OR occurrence_of IN (SELECT id FROM tasks WHERE parent_id IN (${list})))`;
  const args = [pageId, ...open, ...open, ...open, ...open];
  const moved = (db.prepare(`SELECT id FROM tasks WHERE ${where}`).all(...args) as { id: string }[]).map((r) => r.id);
  keepPrivateWhenDetaching(where, ...args);
  db.prepare(`UPDATE tasks SET page_id = NULL, updated_at = ? WHERE ${where}`).run(now(), ...args);
  return moved;
}

/** A restored page's lines for tasks that are standalone now (kept when it was trashed): they go back on the page. */
function reattachPagesTasks(pageIds: string[]): string[] {
  const back: string[] = [];
  for (const pid of pageIds) {
    const row = db.prepare('SELECT ydoc FROM pages WHERE id = ?').get(pid) as { ydoc: Buffer | null } | undefined;
    if (!row?.ydoc) continue;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, new Uint8Array(row.ydoc));
      const ws = db.prepare('SELECT n.workspace_id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ?').pluck().get(pid) as string;
      for (const id of extractPage(doc).taskIds) {
        const r = db
          .prepare("UPDATE tasks SET page_id = ?, private_owner_only = 0, updated_at = ? WHERE id = ? AND workspace_id = ? AND page_id IS NULL AND parent_id IS NULL AND occurrence_of IS NULL AND deleted_at IS NULL")
          .run(pid, now(), id, ws);
        if (!r.changes) continue;
        back.push(id);
        db.prepare('UPDATE tasks SET page_id = ?, private_owner_only = 0 WHERE (parent_id = ? OR occurrence_of = ?) AND page_id IS NULL AND deleted_at IS NULL').run(pid, id, id);
      }
    } finally {
      doc.destroy();
    }
  }
  return back;
}

/** Tell clients about tasks that left or came back (trashed ones reach members as task-deleted: events.ts). */
function publishTasks(ids: string[]) {
  for (const id of ids) {
    const t = getTask(id);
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
function trashSections(sectionIds: string[], trashId: string, userId: string, at: string) {
  let pageIds: string[] = [];
  if (sectionIds.length) {
    pageIds = (
      db.prepare(`SELECT id FROM pages WHERE section_id IN (${placeholders(sectionIds.length)}) AND deleted_at IS NULL`).all(...sectionIds) as { id: string }[]
    ).map((r) => r.id);
    db.prepare(`UPDATE sections SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE id IN (${placeholders(sectionIds.length)})`).run(at, userId, trashId, ...sectionIds);
    db.prepare(`UPDATE pages SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE section_id IN (${placeholders(sectionIds.length)}) AND deleted_at IS NULL`).run(at, userId, trashId, ...sectionIds);
  }
  return pageIds;
}

function afterTrash(workspaceId: string, pageIds: string[]) {
  for (const id of pageIds) {
    db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(id); // out of search while in Trash (restored on restore)
    closeRoom(id); // anyone editing it is let go; they can still open it read-only
  }
  accessChanged();
  publish({ type: 'tree', workspaceId });
}

/** Move a page to Trash with its tasks; with `keepOpenTasks`, its open tasks stay (as standalone tasks). */
export function trashPage(pageId: string, workspaceId: string, userId: string, at = now(), opts: { keepOpenTasks?: boolean } = {}): Trashed {
  let trashed: string[] = [];
  let kept: string[] = [];
  db.transaction(() => {
    db.prepare('UPDATE pages SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE id = ? AND deleted_at IS NULL').run(at, userId, pageId, pageId);
    if (opts.keepOpenTasks) kept = detachOpenTasks(pageId);
    trashed = trashPagesTasks([pageId], pageId, userId, at);
  })();
  afterTrash(workspaceId, [pageId]);
  publishTasks([...kept, ...trashed]);
  return { trashId: pageId, tasks: topLevelCount(trashed), kept: topLevelCount(kept) };
}

/** Move a section, its subsections and their pages to Trash. */
export function trashSection(sectionId: string, workspaceId: string, userId: string, at = now()): Trashed {
  let pageIds: string[] = [];
  let trashed: string[] = [];
  db.transaction(() => {
    // Subsections already in Trash on their own keep their own entry (and their own 60 days).
    const live = sectionSubtree(sectionId).filter((id) => !db.prepare('SELECT deleted_at FROM sections WHERE id = ?').pluck().get(id));
    pageIds = trashSections(live, sectionId, userId, at);
    trashed = trashPagesTasks(pageIds, sectionId, userId, at);
  })();
  afterTrash(workspaceId, pageIds);
  publishTasks(trashed);
  return { trashId: sectionId, tasks: topLevelCount(trashed) };
}

/** Move a notebook, with its sections and pages, to Trash. */
export function trashNotebook(notebookId: string, workspaceId: string, userId: string, at = now()): Trashed {
  let pageIds: string[] = [];
  let trashed: string[] = [];
  db.transaction(() => {
    const sections = (db.prepare('SELECT id FROM sections WHERE notebook_id = ? AND deleted_at IS NULL').all(notebookId) as { id: string }[]).map((r) => r.id);
    pageIds = trashSections(sections, notebookId, userId, at);
    db.prepare('UPDATE notebooks SET deleted_at = ?, deleted_by = ?, trash_id = ? WHERE id = ?').run(at, userId, notebookId, notebookId);
    trashed = trashPagesTasks(pageIds, notebookId, userId, at);
  })();
  afterTrash(workspaceId, pageIds);
  publishTasks(trashed);
  return { trashId: notebookId, tasks: topLevelCount(trashed) };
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
function rootOf(kind: TrashKind, id: string): Root | null {
  if (kind === 'task') {
    const t = taskTrashRoot(id);
    return t ? { kind, id, workspaceId: t.workspaceId, notebookId: '', deletedAt: t.deletedAt, deletedBy: t.deletedBy, name: t.title } : null;
  }
  const common = `deleted_at AS deletedAt, deleted_by AS deletedBy`;
  const row =
    kind === 'notebook'
      ? db.prepare(`SELECT 'notebook' AS kind, id, workspace_id AS workspaceId, id AS notebookId, ${common}, name FROM notebooks WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL`).get(id)
      : kind === 'section'
        ? db
            .prepare(
              `SELECT 'section' AS kind, s.id, n.workspace_id AS workspaceId, s.notebook_id AS notebookId, s.deleted_at AS deletedAt, s.deleted_by AS deletedBy, s.name
               FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE s.id = ? AND s.trash_id = s.id AND s.deleted_at IS NOT NULL`,
            )
            .get(id)
        : db
            .prepare(
              `SELECT 'page' AS kind, p.id, n.workspace_id AS workspaceId, s.notebook_id AS notebookId, p.deleted_at AS deletedAt, p.deleted_by AS deletedBy, p.title AS name, p.locked_by AS lockedBy
               FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ? AND p.trash_id = p.id AND p.deleted_at IS NOT NULL`,
            )
            .get(id);
  return (row as Root | undefined) ?? null;
}

/**
 * May `userId` see this trash entry and restore or delete it? The same people who could delete it: members who can see
 * its notebook (a private notebook's trash is visible only to people who could see the notebook), and for a notebook
 * its creator or a workspace admin. Viewers and page-share holders see nothing.
 */
function canActOn(root: Root, userId: string): boolean {
  if (root.kind === 'task') return mayActOnTrashedTask(root.id, userId);
  if (root.lockedBy && root.lockedBy !== userId) return false; // someone else's locked page doesn't exist for anyone else (server/locks.ts)
  const a = notebookAccessAny(root.notebookId, userId);
  if (!a || !a.canEdit) return false;
  if (root.kind === 'notebook') return a.manage; // Manage on it (migration 029), as for deleting it
  return true;
}

function mustActOn(kind: TrashKind, id: string, userId: string): Root {
  const root = rootOf(kind, id);
  if (!root || !canActOn(root, userId)) throw new HttpError(404, 'That is not in the Trash');
  return root;
}

/** The workspace's Trash as `userId` may see it, newest first. */
export function listTrash(workspaceId: string, userId: string, at = new Date()): TrashItem[] {
  const role = roleIn(workspaceId, userId);
  if (!role || !atLeast(role, 'member')) return [];
  const rows = [
    ...(db
      .prepare(`SELECT 'notebook' AS kind, n.id FROM notebooks n WHERE n.workspace_id = ? AND n.trash_id = n.id AND n.deleted_at IS NOT NULL`)
      .all(workspaceId) as { kind: TrashKind; id: string }[]),
    ...(db
      .prepare(
        `SELECT 'section' AS kind, s.id FROM sections s JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ? AND s.trash_id = s.id AND s.deleted_at IS NOT NULL`,
      )
      .all(workspaceId) as { kind: TrashKind; id: string }[]),
    ...(db
      .prepare(
        `SELECT 'page' AS kind, p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = ? AND p.trash_id = p.id AND p.deleted_at IS NOT NULL`,
      )
      .all(workspaceId) as { kind: TrashKind; id: string }[]),
    ...(db
      .prepare(`SELECT 'task' AS kind, t.id FROM tasks t WHERE t.workspace_id = ? AND t.trash_id = t.id AND t.deleted_at IS NOT NULL`)
      .all(workspaceId) as { kind: TrashKind; id: string }[]),
  ];
  const out: TrashItem[] = [];
  for (const r of rows) {
    const root = rootOf(r.kind, r.id);
    if (!root || !canActOn(root, userId)) continue;
    const by = root.deletedBy ? (db.prepare('SELECT name FROM users WHERE id = ?').pluck().get(root.deletedBy) as string | undefined) : undefined;
    const pages = root.kind === 'page' ? 0 : (db.prepare('SELECT COUNT(*) FROM pages WHERE trash_id = ?').pluck().get(root.id) as number);
    const sections = root.kind === 'notebook' ? (db.prepare('SELECT COUNT(*) FROM sections WHERE trash_id = ?').pluck().get(root.id) as number) : root.kind === 'section' ? (db.prepare('SELECT COUNT(*) FROM sections WHERE trash_id = ?').pluck().get(root.id) as number) - 1 : 0;
    const where = trashPath(root);
    // A task's subtasks; the top-level tasks that went with a page, section or notebook.
    const tasks = db
      .prepare(`SELECT COUNT(*) FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL AND occurrence_of IS NULL AND ${root.kind === 'task' ? 'id != trash_id' : 'parent_id IS NULL'}`)
      .pluck()
      .get(root.id) as number;
    const expires = new Date(new Date(root.deletedAt).getTime() + TRASH_DAYS * DAY_MS);
    out.push({
      kind: root.kind,
      id: root.id,
      name: root.name,
      icon: root.kind === 'page' ? ((db.prepare('SELECT icon FROM pages WHERE id = ?').pluck().get(root.id) as string | null) ?? null) : null,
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
function trashPath(root: Root): string {
  if (root.kind === 'task') {
    const pageId = getTask(root.id)?.pageId;
    if (!pageId) return '';
    const p = db
      .prepare('SELECT p.title, p.locked_by, s.notebook_id AS nb FROM pages p JOIN sections s ON s.id = p.section_id WHERE p.id = ?')
      .get(pageId) as { title: string; locked_by: string | null; nb: string } | undefined;
    if (!p) return '';
    return [trashPath({ ...root, kind: 'page', id: pageId, notebookId: p.nb }), p.title || 'Untitled'].filter(Boolean).join(' › ');
  }
  const nb = db.prepare('SELECT name FROM notebooks WHERE id = ?').pluck().get(root.notebookId) as string | undefined;
  if (root.kind === 'notebook') return '';
  const parts: string[] = [];
  let sectionId = root.kind === 'page' ? (db.prepare('SELECT section_id FROM pages WHERE id = ?').pluck().get(root.id) as string) : (db.prepare('SELECT parent_id FROM sections WHERE id = ?').pluck().get(root.id) as string | null);
  for (let i = 0; sectionId && i < 20; i++) {
    const s = db.prepare('SELECT name, parent_id FROM sections WHERE id = ?').get(sectionId) as { name: string; parent_id: string | null } | undefined;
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
export function restoreItem(kind: TrashKind, id: string, userId: string, opts: { placeLine?: boolean } = {}): Restored {
  if (kind === 'task') return { movedTo: restoreTask(userId, id, opts).movedTo };
  const root = mustActOn(kind, id, userId);
  let movedTo = '';
  let restoredTasks: string[] = [];
  const restoredPages = (db.prepare('SELECT id FROM pages WHERE trash_id = ?').all(id) as { id: string }[]).map((r) => r.id);
  db.transaction(() => {
    if (kind !== 'notebook') {
      const nbLive = db.prepare('SELECT 1 FROM notebooks WHERE id = ? AND deleted_at IS NULL').get(root.notebookId);
      if (!nbLive) throw new HttpError(409, 'Its notebook is in the Trash too. Restore the notebook first.');
    }
    if (kind === 'page') {
      const sectionId = db.prepare('SELECT section_id FROM pages WHERE id = ?').pluck().get(id) as string;
      const ok = db.prepare('SELECT 1 FROM sections WHERE id = ? AND deleted_at IS NULL').get(sectionId);
      if (!ok) {
        const first = db
          .prepare('SELECT id, name FROM sections WHERE notebook_id = ? AND deleted_at IS NULL ORDER BY (parent_id IS NOT NULL), position LIMIT 1')
          .get(root.notebookId) as { id: string; name: string } | undefined;
        if (!first) throw new HttpError(409, 'Its notebook has no section to put it in. Add a section, or restore the one it was in.');
        db.prepare('UPDATE pages SET section_id = ? WHERE id = ?').run(first.id, id);
        movedTo = first.name;
      }
    } else if (kind === 'section') {
      const parentId = db.prepare('SELECT parent_id FROM sections WHERE id = ?').pluck().get(id) as string | null;
      if (parentId && !db.prepare('SELECT 1 FROM sections WHERE id = ? AND deleted_at IS NULL').get(parentId)) {
        db.prepare('UPDATE sections SET parent_id = NULL WHERE id = ?').run(id);
        movedTo = (db.prepare('SELECT name FROM notebooks WHERE id = ?').pluck().get(root.notebookId) as string) ?? '';
      }
    }
    db.prepare('UPDATE pages SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = ?').run(id);
    db.prepare('UPDATE sections SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = ?').run(id);
    db.prepare('UPDATE notebooks SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = ?').run(id);
    restoredTasks = (db.prepare('SELECT id FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL').all(id) as { id: string }[]).map((r) => r.id);
    db.prepare('UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL, updated_at = ? WHERE trash_id = ? AND deleted_at IS NOT NULL').run(now(), id);
    restoredTasks.push(...reattachPagesTasks(restoredPages));
    for (const pid of restoredPages) {
      const p = db.prepare('SELECT title, text, locked_by FROM pages WHERE id = ?').get(pid) as { title: string; text: string; locked_by: string | null };
      db.prepare('DELETE FROM pages_fts WHERE page_id = ?').run(pid);
      db.prepare('INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)').run(pid, p.title, p.locked_by ? '' : p.text); // a locked page's body is never searchable
    }
  })();
  accessChanged();
  publish({ type: 'tree', workspaceId: root.workspaceId });
  publishTasks(restoredTasks);
  return { movedTo };
}

// ───────── Delete forever ─────────

/**
 * Remove a trash entry for good: the item and everything in it, with its versions, comments, shares and Yjs docs (they
 * cascade). Its files become private to the uploader and its tasks standalone, as deleting always did: that is the
 * point where that happens now.
 */
export function purgeItem(kind: TrashKind, id: string, userId: string | null) {
  const root = userId ? mustActOn(kind, id, userId) : rootOf(kind, id);
  if (!root) return;
  purgeRoot(root);
}

function purgeRoot(root: Root) {
  if (root.kind === 'task') return purgeTask(root.id, null);
  const pageIds = (db.prepare('SELECT id FROM pages WHERE trash_id = ?').all(root.id) as { id: string }[]).map((r) => r.id);
  // A section or page trashed on its own earlier, inside a notebook trashed later, goes with the notebook (it cascades).
  const inside =
    root.kind === 'notebook'
      ? (db.prepare('SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ?').all(root.id) as { id: string }[]).map((r) => r.id)
      : root.kind === 'section'
        ? (db.prepare(`SELECT id FROM pages WHERE section_id IN (${placeholders(sectionSubtreeAll(root.id).length)})`).all(...sectionSubtreeAll(root.id)) as { id: string }[]).map((r) => r.id)
        : pageIds;
  const all = [...new Set([...pageIds, ...inside])];
  // Tasks that went to Trash with these pages go with them for good (their history too). Tasks trashed on their own keep
  // their own entry (restoring one then gives a standalone task); live tasks (on pages trashed before tasks went with
  // their page) become standalone, as deleting always did.
  db.prepare('DELETE FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL').run(root.id);
  if (all.length)
    db.prepare(
      `DELETE FROM tasks WHERE page_id IN (${placeholders(all.length)}) AND deleted_at IS NOT NULL AND trash_id IN (SELECT trash_id FROM pages WHERE id IN (${placeholders(all.length)}) AND trash_id IS NOT NULL)`,
    ).run(...all, ...all);
  const standalone = all.length ? (db.prepare(`SELECT id FROM tasks WHERE page_id IN (${placeholders(all.length)}) AND deleted_at IS NULL`).all(...all) as { id: string }[]).map((r) => r.id) : [];
  detachPagesTasks(all, () => {
    db.prepare(`DELETE FROM ${TABLE[root.kind]} WHERE id = ?`).run(root.id);
  });
  for (const tid of standalone) {
    const r = db.prepare('SELECT * FROM tasks WHERE id = ?').get(tid) as TaskRow | undefined;
    if (r) publish({ type: 'task', task: rowToTask(r) });
  }
  accessChanged();
  publish({ type: 'tree', workspaceId: root.workspaceId });
}

/** A section and everything nested under it, trashed or not. */
function sectionSubtreeAll(sectionId: string): string[] {
  return (
    db
      .prepare(
        `WITH RECURSIVE sub(id, lvl) AS (SELECT ?, 0 UNION SELECT s.id, sub.lvl + 1 FROM sections s JOIN sub ON s.parent_id = sub.id WHERE sub.lvl < 20) SELECT id FROM sub`,
      )
      .all(sectionId) as { id: string }[]
  ).map((r) => r.id);
}

/** Delete forever everything in a workspace's Trash that `userId` can see. Returns how many entries went. */
export function emptyTrash(workspaceId: string, userId: string): number {
  const role = roleIn(workspaceId, userId);
  if (!role || !atLeast(role, 'admin')) throw new HttpError(403, 'Only workspace owners and admins can empty the Trash');
  const items = listTrash(workspaceId, userId);
  for (const it of items) {
    const root = rootOf(it.kind, it.id);
    if (root) purgeRoot(root); // an earlier one may have taken it with it
  }
  return items.length;
}

/** The daily job: delete forever whatever has been in Trash longer than TRASH_DAYS. `at` is injectable for tests. */
export function purgeExpired(at = new Date()): number {
  const cutoff = new Date(at.getTime() - TRASH_DAYS * DAY_MS).toISOString();
  const expired: Root[] = [];
  for (const kind of ['notebook', 'section', 'page', 'task'] as const) {
    const t = TABLE[kind];
    const ids = db.prepare(`SELECT id FROM ${t} WHERE trash_id = id AND deleted_at IS NOT NULL AND deleted_at < ?`).all(cutoff) as { id: string }[];
    for (const r of ids) {
      const root = rootOf(kind, r.id);
      if (root) expired.push(root);
    }
  }
  // Notebooks first: they take their separately trashed sections and pages with them.
  const order = { notebook: 0, section: 1, page: 2, task: 3 } as const;
  expired.sort((a, b) => order[a.kind] - order[b.kind]);
  let n = 0;
  for (const root of expired) {
    if (!rootOf(root.kind, root.id)) continue; // already taken by one above
    purgeRoot(root);
    n++;
  }
  return n;
}
