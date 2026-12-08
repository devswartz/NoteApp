// One delete for tasks (docs/design/task-model.md §6, phase 1). Every way of deleting a task (its line deleted in a
// note, the task panel, the Tasks view, the bulk bar, the AI connector's delete_task, and old clients' DELETE) ends
// here: the task, its subtasks and its recurring history go to Trash as one batch (tasks.trash_id = the task's id,
// migration 031) and its line leaves its page. The batch remembers where the line was (the anchor), so a restore,
// which is also what Undo does, puts the task and its line back where they were, notes and subtasks included.
//
// Tasks on a page that goes to Trash go with the page's batch instead (server/trash.ts); this module is only about
// tasks trashed on their own. The Trash view lists, restores and purges both (server/trash.ts).
import * as Y from 'yjs';
import { HttpError, TASK_VISIBLE, TASK_VISIBLE_ANY } from './access.ts';
import { db, now } from './db.ts';
import { publish } from './events.ts';
import { editPageDoc, pageDocState } from './collab.ts';
import { childIds, getTask, isTrashed, keepPrivateWhenDetaching, mustEditTask } from './tasks.ts';
import { findTaskElement } from './taskNotes.ts';
import { isContentField, mainFragment, pageFragments } from '../shared/pageDoc.ts';
import type { Task } from '../shared/types.ts';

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

const isLivePage = (pageId: string) => !!db.prepare('SELECT 1 FROM pages WHERE id = ? AND deleted_at IS NULL').get(pageId);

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
export function trashTask(userId: string, id: string, opts: { clientAnchor?: ClientAnchor } = {}): TaskTrashed {
  const task = getTask(id);
  if (task && isTrashed(id) && db.prepare(`SELECT 1 FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE_ANY}`).get({ id, userId })) {
    mustEditTask(task, userId);
    return { trashId: (db.prepare('SELECT trash_id FROM tasks WHERE id = ?').pluck().get(id) as string) ?? id, ids: [id], removedFromPage: false };
  }
  const [r] = trashTasks(userId, [id], { clientAnchors: opts.clientAnchor ? { [id]: opts.clientAnchor } : undefined });
  return r;
}

/** Throws unless `userId` may move this live task to Trash (as trashTask checks it). */
export function mustTrash(userId: string, id: string): Task {
  const task = getTask(id);
  if (!task || !db.prepare(`SELECT 1 FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE}`).get({ id, userId })) throw new HttpError(404, 'Task not found');
  if (db.prepare('SELECT 1 FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL').get(id)) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
  mustEditTask(task, userId);
  return task;
}

/**
 * Move several live tasks to Trash at once (the bulk bar, POST /tasks/batch): every one is checked before anything
 * changes, then they go as ONE Trash entry per workspace (trash_id = the first of them there), each with its own anchor,
 * so one restore (= one Undo) puts them all, and their lines, back. A task whose parent is also listed goes with its
 * parent. Returns one result per Trash entry.
 */
export function trashTasks(userId: string, ids: string[], opts: { clientAnchors?: Record<string, ClientAnchor> } = {}): TaskTrashed[] {
  const tasks = [...new Set(ids)].map((id) => mustTrash(userId, id));
  const listed = new Set(tasks.map((t) => t.id));
  const tops = tasks.filter((t) => !(t.parentId && listed.has(t.parentId)));
  const byWs = new Map<string, Task[]>();
  for (const t of tops) byWs.set(t.workspaceId, [...(byWs.get(t.workspaceId) ?? []), t]);
  const out: TaskTrashed[] = [];
  for (const group of byWs.values()) {
    const batchId = group[0].id;
    const plan = group.map((task) => {
      const id = task.id;
      const kids = childIds(id).filter((c) => !isTrashed(c));
      const roots = [id, ...kids];
      const history = (
        db.prepare(`SELECT id FROM tasks WHERE occurrence_of IN (${roots.map(() => '?').join(', ')}) AND deleted_at IS NULL`).all(...roots) as { id: string }[]
      ).map((r) => r.id);
      // Share holders outside the workspace saw it on its page: tell them directly (broadcasts skip them).
      const outsiders = task.pageId
        ? (
            db
              .prepare(
                `SELECT ps.user_id FROM page_shares ps WHERE ps.page_id = ?
                   AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ? AND m.user_id = ps.user_id)`,
              )
              .all(task.pageId, task.workspaceId) as { user_id: string }[]
          ).map((r) => r.user_id)
        : [];
      // Where its line is (the server's copy of the page), else where the editor says it was.
      let anchor: TaskAnchor | null = null;
      let lineOnPage = false;
      if (task.pageId && isLivePage(task.pageId)) {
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
      return { task, roots, all: [...roots, ...history], outsiders, anchor, lineOnPage };
    });
    const ts = now();
    db.transaction(() => {
      const mark = db.prepare('UPDATE tasks SET deleted_at = ?, deleted_by = ?, trash_id = ?, trash_anchor = ? WHERE id = ?');
      for (const p of plan) for (const tid of p.all) mark.run(ts, userId, batchId, tid === p.task.id && p.anchor ? JSON.stringify(p.anchor) : null, tid);
    })();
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
export function trashBatchOf(id: string): string | null {
  return (db.prepare('SELECT trash_id FROM tasks WHERE id = ? AND deleted_at IS NOT NULL').pluck().get(id) as string | null | undefined) ?? null;
}

// ───────── Who may act on a trashed task ─────────

/** The root of a task batch (a task trashed on its own), or null. */
export function taskTrashRoot(id: string): { id: string; workspaceId: string; deletedAt: string; deletedBy: string | null; title: string; anchor: TaskAnchor | null } | null {
  const r = db
    .prepare('SELECT id, workspace_id AS workspaceId, deleted_at AS deletedAt, deleted_by AS deletedBy, title, trash_anchor AS anchor FROM tasks WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL')
    .get(id) as { id: string; workspaceId: string; deletedAt: string; deletedBy: string | null; title: string; anchor: string | null } | undefined;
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
export function mayActOnTrashedTask(id: string, userId: string): boolean {
  const task = getTask(id);
  if (!task || !db.prepare(`SELECT 1 FROM tasks t WHERE t.id = @id AND ${TASK_VISIBLE_ANY}`).get({ id, userId })) return false;
  try {
    mustEditTask(task, userId);
    return true;
  } catch {
    return false;
  }
}

function mustActOnTask(id: string, userId: string) {
  const root = taskTrashRoot(id);
  if (!root || !mayActOnTrashedTask(id, userId)) throw new HttpError(404, 'That is not in the Trash');
  return root;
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
export function restoreTask(userId: string, id: string, opts: { placeLine?: boolean } = {}): TaskRestored {
  mustActOnTask(id, userId);
  const rows = db
    .prepare('SELECT id, page_id AS pageId, parent_id AS parentId, occurrence_of AS occ, trash_anchor AS anchor FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL')
    .all(id) as { id: string; pageId: string | null; parentId: string | null; occ: string | null; anchor: string | null }[];
  const inBatch = new Set(rows.map((r) => r.id));
  let movedTo = '';
  const lines: TaskAnchor[] = [];
  db.transaction(() => {
    for (const r of rows) {
      // Its page is gone or in Trash: it comes back without a page (as private as the page was).
      if (r.pageId && !isLivePage(r.pageId)) {
        keepPrivateWhenDetaching('id = ?', r.id);
        db.prepare('UPDATE tasks SET page_id = NULL, box_id = NULL WHERE id = ?').run(r.id);
        if (!r.occ) movedTo = 'Tasks';
        continue;
      }
      // A batch root (a task deleted on its own, or one of a bulk delete) whose parent is in Trash or gone: top-level.
      if (r.parentId && !inBatch.has(r.parentId) && (isTrashed(r.parentId) || !getTask(r.parentId))) db.prepare('UPDATE tasks SET parent_id = NULL WHERE id = ?').run(r.id);
      if (!r.anchor) continue;
      try {
        const a = JSON.parse(r.anchor) as TaskAnchor;
        if (a?.node && a.pageId === r.pageId) lines.push(a);
      } catch {
        /* a damaged anchor: the task comes back without its line */
      }
    }
    db.prepare('UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL, trash_anchor = NULL, updated_at = ? WHERE trash_id = ?').run(now(), id);
  })();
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
    const t = getTask(r.id);
    if (t) publish({ type: 'task', task: t });
  }
  return { movedTo, task: getTask(id)! };
}

// ───────── Delete forever ─────────

/** Remove a trashed task batch for good: the task, its subtasks and its recurring history. */
export function purgeTask(id: string, userId: string | null) {
  if (userId) mustActOnTask(id, userId);
  else if (!taskTrashRoot(id)) return;
  db.prepare('DELETE FROM tasks WHERE trash_id = ? AND deleted_at IS NOT NULL').run(id);
}
