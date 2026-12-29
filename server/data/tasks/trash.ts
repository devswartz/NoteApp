// One delete for tasks (docs/design/task-model.md §6, phase 1). Every way of deleting a task (its line deleted in a
// note, the task panel, the Tasks view, the bulk bar, the AI connector's delete_task, and old clients' DELETE) ends
// here: the task, its subtasks and its recurring history go to Trash as one batch (tasks.trash_id = the task's id,
// migration 031) and its line leaves its page. The batch remembers where the line was (the anchor), so a restore,
// which is also what Undo does, puts the task and its line back where they were, notes and subtasks included.
//
// Tasks on a page that goes to Trash go with the page's batch instead (server/trash.ts); this module is only about
// tasks trashed on their own. The Trash view lists, restores and purges both (server/trash.ts).
//
// Dual-mode (server/platform/db/dual.ts; Postgres migration domain 6): written once, run synchronously by
// server/taskTrash.ts for code not ported yet (server/trash.ts, the AI connector) and asynchronously by the task
// routes. Page documents are still edited synchronously through collab.ts (domain 5), after the row transaction.
import * as Y from 'yjs';
import { HttpError, TASK_VISIBLE, TASK_VISIBLE_ANY } from '../../access.ts';
import { now } from '../../db.ts';
import { publish } from '../../events.ts';
import { editPageDoc, pageDocState } from '../../collab.ts';
import { childIds, getTask, isTrashed, keepPrivateWhenDetaching, mustEditTask } from './core.ts';
import { findTaskElement } from '../../taskNotes.ts';
import { isContentField, mainFragment, pageFragments } from '../../../shared/pageDoc.ts';
import { all, column, first, run, tx, value, type Q } from '../../platform/db/dual.ts';
import type { Task } from '../../../shared/types.ts';

// ───────── The line as JSON (ProseMirror's shape, which the editor also sends) ─────────

/** A ProseMirror node as JSON: what `node.toJSON()` gives in the editor. */
export interface PmJson {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PmJson[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

/** A Yjs page element as ProseMirror JSON (y-prosemirror's mapping: elements are nodes, text carries marks as attributes). */
export function yToPm(el: Y.XmlElement): PmJson {
  const attrs = el.getAttributes() as Record<string, unknown>;
  const content: PmJson[] = [];
  for (const c of el.toArray()) {
    if (c instanceof Y.XmlText) {
      for (const d of c.toDelta() as { insert: unknown; attributes?: Record<string, Record<string, unknown> | null> }[]) {
        if (typeof d.insert !== 'string' || !d.insert) continue;
        const marks = Object.entries(d.attributes ?? {}).map(([type, a]) => (a && Object.keys(a).length ? { type, attrs: a } : { type }));
        content.push(marks.length ? { type: 'text', text: d.insert, marks } : { type: 'text', text: d.insert });
      }
    } else if (c instanceof Y.XmlElement) content.push(yToPm(c));
  }
  const out: PmJson = { type: el.nodeName };
  if (Object.keys(attrs).length) out.attrs = attrs;
  if (content.length) out.content = content;
  return out;
}

const NAME_RE = /^[A-Za-z][\w-]{0,40}$/;

/** ProseMirror JSON back into Yjs elements (the reverse of yToPm; how y-prosemirror stores what the editor has). */
export function pmToY(node: PmJson, depth = 0): Y.XmlElement {
  if (depth > 60 || typeof node?.type !== 'string' || !NAME_RE.test(node.type) || node.type === 'text') throw new HttpError(400, 'Invalid line');
  const el = new Y.XmlElement(node.type);
  for (const [k, v] of Object.entries(node.attrs ?? {})) {
    if (v === null || v === undefined || k === 'ychange' || !NAME_RE.test(k)) continue;
    if (typeof v === 'object' && JSON.stringify(v).length > 10_000) continue;
    el.setAttribute(k, v as never);
  }
  const kids: (Y.XmlElement | Y.XmlText)[] = [];
  let text: Y.XmlText | null = null;
  for (const c of Array.isArray(node.content) ? node.content : []) {
    if (c?.type === 'text') {
      if (typeof c.text !== 'string' || !c.text) continue;
      if (!text) kids.push((text = new Y.XmlText()));
      const attributes: Record<string, unknown> = {};
      for (const m of Array.isArray(c.marks) ? c.marks : []) if (typeof m?.type === 'string' && NAME_RE.test(m.type)) attributes[m.type] = m.attrs ?? {};
      text.insert(text.length, c.text, attributes);
    } else {
      text = null;
      kids.push(pmToY(c, depth + 1));
    }
  }
  if (kids.length) el.insert(0, kids);
  return el;
}

// ───────── Where a task's line was ─────────

/** Where a trashed task's line was, and the line itself (with its notes and subtask lines). Stored as tasks.trash_anchor. */
export interface TaskAnchor {
  pageId: string;
  /** The page's Yjs fragment ('default' or 'box:<id>'). */
  box: string;
  /** Child indexes from the fragment down to the line. */
  path: number[];
  /** The task whose notes it was in (a subtask's line), if any. */
  parentTaskId: string | null;
  /** The line itself. null when the page didn't have it (then a restore leaves the page as it is). */
  node: PmJson | null;
}

/** What the editor sends with a delete when it has already taken the line out (DELETE /tasks/:id { anchor }). */
export interface ClientAnchor {
  box?: unknown;
  path?: unknown;
  parentTaskId?: unknown;
  node?: unknown;
}

const MAX_ANCHOR_BYTES = 256 * 1024;

function parseClientAnchor(a: ClientAnchor | undefined, taskId: string, pageId: string): TaskAnchor | null {
  if (!a || typeof a !== 'object') return null;
  if (typeof a.box !== 'string' || !isContentField(a.box) || a.box.length > 100) return null;
  if (!Array.isArray(a.path) || a.path.length > 30 || !a.path.every((n) => Number.isInteger(n) && n >= 0 && n < 100_000)) return null;
  const node = a.node as PmJson | undefined;
  if (!node || typeof node !== 'object' || node.type !== 'taskRef' || node.attrs?.taskId !== taskId) return null;
  if (JSON.stringify(node).length > MAX_ANCHOR_BYTES) return null;
  try {
    pmToY(node).toJSON(); // it must convert; a malformed node is dropped rather than stored
  } catch {
    return null;
  }
  const parentTaskId = typeof a.parentTaskId === 'string' ? a.parentTaskId : null;
  return { pageId, box: a.box, path: a.path as number[], parentTaskId, node };
}

/** Find the task's line in a page: its fragment, path, enclosing task and the line as JSON. */
function locate(doc: Y.Doc, taskId: string): Omit<TaskAnchor, 'pageId'> | null {
  const el = findTaskElement(doc, taskId);
  if (!el) return null;
  const path: number[] = [];
  let parentTaskId: string | null = null;
  let cur: Y.XmlElement = el;
  let frag: Y.XmlFragment | null = null;
  for (let parent = cur.parent; parent; parent = cur.parent) {
    path.unshift((parent as Y.XmlFragment).toArray().indexOf(cur));
    if (!(parent instanceof Y.XmlElement)) {
      frag = parent as Y.XmlFragment;
      break;
    }
    if (parentTaskId === null && parent.nodeName === 'taskRef') {
      const pid = parent.getAttribute('taskId');
      if (typeof pid === 'string') parentTaskId = pid;
    }
    cur = parent;
  }
  let box = '';
  for (const [name, type] of doc.share) if ((type as unknown) === frag) box = name;
  if (!box || path.some((i) => i < 0)) return null;
  return { box, path, parentTaskId, node: yToPm(el) };
}

function* isLivePage(pageId: string): Q<boolean> {
  return !!(yield* first('SELECT 1 AS x FROM pages WHERE id = ? AND deleted_at IS NULL', [pageId]));
}

// ───────── Trash a task ─────────

export interface TaskTrashed {
  /** The Trash entry: the task's own id. Restore with POST /trash/task/:id/restore. */
  trashId: string;
  /** Every task id that went (the task and its subtasks; not the recurring history rows). */
  ids: string[];
  /** Whether its line was taken off its page (by the server or, before the request, by the editor). */
  removedFromPage: boolean;
}

/**
 * Move a task to Trash with its subtasks and recurring history. Its line leaves its page: the server takes it out when
 * it is still there (the Tasks view, the panel, bulk, the connector, old clients), or the editor already did and sends
 * where it was (`clientAnchor`). Deleting a task that's already in Trash is a no-op (an old client retrying).
 */
export function* trashTask(userId: string, id: string, opts: { clientAnchor?: ClientAnchor } = {}): Q<TaskTrashed> {
  const task = yield* getTask(id);
  if (task && (yield* isTrashed(id)) && (yield* first(`SELECT 1 AS x FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE_ANY}`, { id, userId }))) {
    yield* mustEditTask(task, userId);
    return { trashId: ((yield* value('SELECT trash_id FROM tasks WHERE id = ?', [id])) as string) ?? id, ids: [id], removedFromPage: false };
  }
  const [r] = yield* trashTasks(userId, [id], { clientAnchors: opts.clientAnchor ? { [id]: opts.clientAnchor } : undefined });
  return r;
}

/** Throws unless `userId` may move this live task to Trash (as trashTask checks it). */
export function* mustTrash(userId: string, id: string): Q<Task> {
  const task = yield* getTask(id);
  if (!task || !(yield* first(`SELECT 1 AS x FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE}`, { id, userId }))) throw new HttpError(404, 'Task not found');
  if (yield* first('SELECT 1 AS x FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL', [id])) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
  yield* mustEditTask(task, userId);
  return task;
}

/**
 * Move several live tasks to Trash at once (the bulk bar, POST /tasks/batch): every one is checked before anything
 * changes, then they go as ONE Trash entry per workspace (trash_id = the first of them there), each with its own anchor,
 * so one restore (= one Undo) puts them all, and their lines, back. A task whose parent is also listed goes with its
 * parent. Returns one result per Trash entry.
 */
export function* trashTasks(userId: string, ids: string[], opts: { clientAnchors?: Record<string, ClientAnchor> } = {}): Q<TaskTrashed[]> {
  const tasks: Task[] = [];
  for (const id of new Set(ids)) tasks.push(yield* mustTrash(userId, id));
  const listed = new Set(tasks.map((t) => t.id));
  const tops = tasks.filter((t) => !(t.parentId && listed.has(t.parentId)));
  const byWs = new Map<string, Task[]>();
  for (const t of tops) byWs.set(t.workspaceId, [...(byWs.get(t.workspaceId) ?? []), t]);
  const out: TaskTrashed[] = [];
  for (const group of byWs.values()) {
    const batchId = group[0].id;
    const plan: { task: Task; roots: string[]; all: string[]; outsiders: string[]; anchor: TaskAnchor | null; lineOnPage: boolean }[] = [];
    for (const task of group) {
      const id = task.id;
      const kids: string[] = [];
      for (const c of yield* childIds(id)) if (!(yield* isTrashed(c))) kids.push(c);
      const roots = [id, ...kids];
      const history = yield* column<string>(`SELECT id FROM tasks WHERE occurrence_of IN (${roots.map(() => '?').join(', ')}) AND deleted_at IS NULL`, [...roots]);
      // Share holders outside the workspace saw it on its page: tell them directly (broadcasts skip them).
      const outsiders = task.pageId
        ? yield* column<string>(
            `SELECT ps.user_id FROM page_shares ps WHERE ps.page_id = ?
               AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ? AND m.user_id = ps.user_id)`,
            [task.pageId, task.workspaceId],
          )
        : [];
      // Where its line is (the server's copy of the page), else where the editor says it was.
      let anchor: TaskAnchor | null = null;
      let lineOnPage = false;
      if (task.pageId && (yield* isLivePage(task.pageId))) {
        const state = pageDocState(task.pageId);
        if (state) {
          const doc = new Y.Doc();
          try {
            Y.applyUpdate(doc, state);
            const at = locate(doc, id);
            if (at) {
              anchor = { pageId: task.pageId, ...at };
              lineOnPage = true;
            }
          } finally {
            doc.destroy();
          }
        }
        anchor ??= parseClientAnchor(opts.clientAnchors?.[id], id, task.pageId);
      }
      plan.push({ task, roots, all: [...roots, ...history], outsiders, anchor, lineOnPage });
    }
    const ts = now();
    yield* tx(function* () {
      for (const p of plan)
        for (const tid of p.all)
          yield* run('UPDATE tasks SET deleted_at = ?, deleted_by = ?, trash_id = ?, trash_anchor = ? WHERE id = ?', [
            ts, userId, batchId, tid === p.task.id && p.anchor ? JSON.stringify(p.anchor) : null, tid,
          ]);
    });
    // Lines still on their pages leave them, one edit per page.
    const byPage = new Map<string, string[]>();
    for (const p of plan) if (p.lineOnPage && p.anchor) byPage.set(p.anchor.pageId, [...(byPage.get(p.anchor.pageId) ?? []), p.task.id]);
    for (const [pageId, lineIds] of byPage) {
      editPageDoc(pageId, (doc) => {
        for (const lid of lineIds) {
          const el = findTaskElement(doc, lid);
          const parent = el?.parent as Y.XmlElement | Y.XmlFragment | null | undefined;
          if (!el || !parent) continue;
          const idx = parent.toArray().indexOf(el);
          if (idx >= 0) parent.delete(idx, 1);
        }
      });
    }
    for (const p of plan) {
      for (const tid of p.all) {
        publish({ type: 'task-deleted', id: tid, workspaceId: p.task.workspaceId });
        if (p.outsiders.length) publish({ type: 'task-deleted', id: tid, workspaceId: p.task.workspaceId }, { userIds: p.outsiders });
      }
    }
    out.push({ trashId: batchId, ids: plan.flatMap((p) => p.roots), removedFromPage: plan.some((p) => !!p.anchor?.node) });
  }
  return out;
}

/** The Trash entry (batch) a trashed task is in: its trash_id, or null when it isn't in Trash. */
export function* trashBatchOf(id: string): Q<string | null> {
  return ((yield* value('SELECT trash_id FROM tasks WHERE id = ? AND deleted_at IS NOT NULL', [id])) as string | null | undefined) ?? null;
}

// ───────── Who may act on a trashed task ─────────

/** The root of a task batch (a task trashed on its own), or null. */
export type TaskTrashRoot = { id: string; workspaceId: string; deletedAt: string; deletedBy: string | null; title: string; anchor: TaskAnchor | null };
export function* taskTrashRoot(id: string): Q<TaskTrashRoot | null> {
  const r = yield* first<{ id: string; workspaceId: string; deletedAt: string; deletedBy: string | null; title: string; anchor: string | null }>(
    'SELECT id, workspace_id AS workspaceId, deleted_at AS deletedAt, deleted_by AS deletedBy, title, trash_anchor AS anchor FROM tasks WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL',
    [id],
  );
  if (!r) return null;
  let anchor: TaskAnchor | null = null;
  try {
    anchor = r.anchor ? (JSON.parse(r.anchor) as TaskAnchor) : null;
  } catch {
    anchor = null;
  }
  return { ...r, anchor };
}

/** May `userId` restore or purge this trashed task? Whoever could see it and change it before it went. */
export function* mayActOnTrashedTask(id: string, userId: string): Q<boolean> {
  const task = yield* getTask(id);
  if (!task || !(yield* first(`SELECT 1 AS x FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE_ANY}`, { id, userId }))) return false;
  try {
    yield* mustEditTask(task, userId);
    return true;
  } catch {
    return false;
  }
}

/** What restore and "Delete forever" answer (404) for something that is not, or no longer, in the Trash. */
export const NOT_IN_TRASH = 'That is not in the Trash';

function* mustActOnTask(id: string, userId: string): Q<TaskTrashRoot> {
  const root = yield* taskTrashRoot(id);
  if (!root || !(yield* mayActOnTrashedTask(id, userId))) throw new HttpError(404, NOT_IN_TRASH);
  return root;
}

/**
 * First statement of a task batch's restore and of its purge: true only while the batch is still in the Trash. It
 * writes nothing, but takes the root's row lock on Postgres, so of a restore and a purge at the same moment exactly
 * one goes on (server/data/trash/core.ts claimEntry has the reasoning).
 */
function* claimTaskBatch(id: string): Q<boolean> {
  return (yield* run('UPDATE tasks SET deleted_at = deleted_at WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL', [id])) > 0;
}

// ───────── Restore (= Undo) ─────────

export interface TaskRestored {
  /** '' when it went back where it was; else where it went instead ("Tasks": standalone, its page is gone or in Trash). */
  movedTo: string;
  task: Task;
}

/** Put the line back: at its old place when that's a box or a task's notes (never inside a paragraph or list), else nearby. */
function insertLine(doc: Y.Doc, anchor: TaskAnchor) {
  const el = pmToY(anchor.node!);
  const frags = pageFragments(doc); // only boxes that still exist
  const shared = doc.share.get(anchor.box) as unknown;
  const frag: Y.XmlFragment | null = frags.find((f) => f === shared) ?? null;
  // 1. The exact place, if the blocks around it are still there.
  if (frag && anchor.path.length) {
    let container: Y.XmlFragment | Y.XmlElement = frag;
    let ok = true;
    for (const i of anchor.path.slice(0, -1)) {
      const next: unknown = container.toArray()[i];
      if (!(next instanceof Y.XmlElement)) {
        ok = false;
        break;
      }
      container = next;
    }
    if (ok && (container === frag || (container instanceof Y.XmlElement && container.nodeName === 'taskRef'))) {
      const enclosing = container instanceof Y.XmlElement ? container.getAttribute('taskId') : null;
      if ((enclosing ?? null) === (anchor.parentTaskId ?? null) || container === frag) {
        container.insert(Math.min(anchor.path[anchor.path.length - 1], container.length), [el]);
        return;
      }
    }
  }
  // 2. Under its parent task, at the end of its notes.
  if (anchor.parentTaskId) {
    const p = findTaskElement(doc, anchor.parentTaskId);
    if (p) {
      p.push([el]);
      return;
    }
  }
  // 3. At the top level of its box, where its outermost block was; else the end of the page's first box.
  if (frag) frag.insert(Math.min(anchor.path.length ? anchor.path[0] + (anchor.path.length > 1 ? 1 : 0) : frag.length, frag.length), [el]);
  else mainFragment(doc).push([el]);
}

/**
 * Put a trashed task back, with its subtasks and history: the same ids, creator, reminders and tags. Its line goes back
 * where it was on its page (`placeLine`, unless it's already there, e.g. the editor's own undo put it back). If its
 * page is gone or in Trash it comes back as a standalone task; a subtask whose parent is in Trash comes back top-level.
 */
export function* restoreTask(userId: string, id: string, opts: { placeLine?: boolean } = {}): Q<TaskRestored> {
  yield* mustActOnTask(id, userId);
  type Row = { id: string; pageId: string | null; parentId: string | null; occ: string | null; anchor: string | null };
  let rows: Row[] = [];
  let movedTo = '';
  const lines: TaskAnchor[] = [];
  yield* tx(function* () {
    // A purge may have taken the batch since it was checked above: then there is nothing to put back.
    if (!(yield* claimTaskBatch(id))) throw new HttpError(404, NOT_IN_TRASH);
    rows = yield* all<Row>(
      'SELECT id, page_id AS pageId, parent_id AS parentId, occurrence_of AS occ, trash_anchor AS anchor FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL',
      [id],
    );
    const inBatch = new Set(rows.map((r) => r.id));
    for (const r of rows) {
      // Its page is gone or in Trash: it comes back without a page (as private as the page was).
      if (r.pageId && !(yield* isLivePage(r.pageId))) {
        yield* keepPrivateWhenDetaching('id = ?', r.id);
        (yield* run('UPDATE tasks SET page_id = NULL, box_id = NULL WHERE id = ?', [r.id]));
        if (!r.occ) movedTo = 'Tasks';
        continue;
      }
      // A batch root (a task deleted on its own, or one of a bulk delete) whose parent is in Trash or gone: top-level.
      if (r.parentId && !inBatch.has(r.parentId) && ((yield* isTrashed(r.parentId)) || !(yield* getTask(r.parentId)))) (yield* run('UPDATE tasks SET parent_id = NULL WHERE id = ?', [r.id]));
      if (!r.anchor) continue;
      try {
        const a = JSON.parse(r.anchor) as TaskAnchor;
        if (a?.node && a.pageId === r.pageId) lines.push(a);
      } catch {
        /* a damaged anchor: the task comes back without its line */
      }
    }
    (yield* run('UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL, trash_anchor = NULL, updated_at = ? WHERE trash_id = ?', [now(), id]));
  });
  if (opts.placeLine !== false) {
    const byPage = new Map<string, TaskAnchor[]>();
    for (const a of lines) byPage.set(a.pageId, [...(byPage.get(a.pageId) ?? []), a]);
    for (const [pageId, anchors] of byPage) {
      editPageDoc(pageId, (doc) => {
        for (const a of anchors) {
          const taskId = a.node?.attrs?.taskId;
          if (typeof taskId !== 'string' || findTaskElement(doc, taskId)) continue; // already back (the editor's undo)
          insertLine(doc, a);
        }
      });
    }
  }
  for (const r of rows) {
    const t = yield* getTask(r.id);
    if (t) publish({ type: 'task', task: t });
  }
  return { movedTo, task: (yield* getTask(id))! };
}

// ───────── Delete forever ─────────

/**
 * Remove a trashed task batch for good: the task, its subtasks and its recurring history. Only while it is still in
 * the Trash at that moment: false, and nothing changed, when it was restored (or purged) in the meantime; with a
 * `userId` that is a 404, as for anything that is not in the Trash.
 */
export function* purgeTask(id: string, userId: string | null): Q<boolean> {
  if (userId) yield* mustActOnTask(id, userId);
  else if (!(yield* taskTrashRoot(id))) return false;
  const purged = yield* tx(function* () {
    if (!(yield* claimTaskBatch(id))) return false;
    (yield* run('DELETE FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL', [id]));
    return true;
  });
  if (!purged && userId) throw new HttpError(404, NOT_IN_TRASH);
  return purged;
}
