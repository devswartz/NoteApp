// Where a task is (docs/design/task-model.md §1, §3-§5; phase 2). A task is a row of its own that may be PLACED on one
// page: the page holds its line (a taskRef node whose children are the task's notes), the row caches the page and box
// (tasks.page_id, tasks.box_id, migration 032). A task without a line keeps its notes on the row (tasks.notes, the
// same ProseMirror JSON), so notes always travel with the task. Everything here is a server operation, so a task never
// has to be deleted and made again to change where it is:
//
//   moveTasks       to a page (box, position, after a task) or into a task's notes (it becomes a subtask). Also
//                   "attach" for a task without a line. Its line goes with it: notes, checklists and subtask lines.
//   detachTasks     off its page: the line leaves, the notes go onto the row, its subtasks follow.
//   duplicateTasks  copy and paste: new ids, the same fields, open, notes copied, subtasks duplicated (or not).
//   batchTasks      the bulk bar: one request, all or nothing.
//   task notes      read (any task) and write (a task without a line) its notes.
//
// Rules:
//   - One placement per task (Devon, 2026-12-08). Nothing here ever writes a second line for a task: a move takes the
//     line out of wherever it is (its page, or its parent's notes on the row) and puts it in one place. A duplicate
//     gets new ids, nested subtask lines included. Pages that already hold a second line for a task (an old client's
//     paste) are left as they are: the first line counts (taskPlaces), and rewriting the others as link chips waits for
//     clients that know the chip (phase 3), so today's web app and native TestFlight builds never meet an unknown node.
//   - Permissions follow the unified grants (migration 029, server/access.ts). Moving or detaching needs a workspace
//     member (not a viewer) who can edit the task where it is (its page, or the task itself when it has no page) AND,
//     for a move, edit the target page (or the target parent task and its page). Across workspaces that means member
//     with edit rights on both sides. A copy needs only to see the source, plus edit rights at the target.
//   - Audience: a task on a page is seen by whoever can open the page, so placing a task sets audience 'workspace'
//     (the default; the page decides). Into an unplaced parent's notes: the parent's audience (and team). Detaching
//     never widens who sees it: 'workspace' only when the page's notebook is granted to the whole workspace, else
//     'private' (creator and assignee). A copy that ends up without a page keeps its source's audience.
//   - Across workspaces the task (and its subtasks and history) takes the target's workspace: an assignee who isn't a
//     member there is cleared, the team is dropped, tags are matched by name (else dropped). The result lists these.
//   - Subtasks are one level deep. A task with subtasks can't go into another task's notes. A subtask moved onto a page,
//     or detached, becomes a top-level task.
//   - Page documents are changed with editPageDoc, so open editors get the change live. The rows are changed first, in
//     one transaction; if a page edit then fails, the rows are put back as they were.
// Subtask parents are not re-derived from page nesting for existing data (the migration leaves parent_id alone), so
// every task list stays as it was; a page's next edit sets them as it always has (placePageTasks).
import * as Y from 'yjs';
import { db, newId, now } from './db.ts';
import { HttpError, atLeast, pageAccess, roleIn, taskVisible } from './access.ts';
import { holdEvents, publish } from './events.ts';
import { editPageDoc, pageDocState } from './collab.ts';
import { childIds, getTask, mustEditTask, taskTagIds, unassignOutsiders, updateTask } from './tasks.ts';
import { findTaskElement, notesMarkdown } from './taskNotes.ts';
import { pmToY, trashTasks, yToPm, type PmJson, type TaskTrashed } from './taskTrash.ts';
import { sanitizeYDoc } from './sanitizeDoc.ts';
import { DEFAULT_FIELD, boxField, boxGeoms, mainFragment, readingOrder } from '../shared/pageDoc.ts';
import type { Task, TaskAudience, TaskPatch } from '../shared/types.ts';

/** At most this many tasks per request. */
export const MAX_BATCH = 500;
/** Notes stored on a row: at most this much JSON. */
const MAX_NOTES_BYTES = 256 * 1024;

// ───────── Requests ─────────

/** Where tasks go. Either a page (`pageId`, optionally `boxId`, and `index` or `afterTaskId`) or a task (`parentTaskId`). */
export interface PlaceTo {
  pageId?: string;
  /** A canvas box of the page (read_page / the page's boxes); default: its first box in reading order. */
  boxId?: string | null;
  /** Position among the box's top-level blocks (or the parent task's notes) as they are now; default: the end. */
  index?: number;
  /** Right after this task's line (on the target page, or in the target parent's notes). */
  afterTaskId?: string;
  /** Into this task's notes: the tasks become its subtasks. */
  parentTaskId?: string;
  /**
   * Off any page, as tasks of their own in this workspace (phase 3: pasting into the Tasks view, "Promote" of a subtask
   * without a line, the Workspace menu). Across workspaces it is a move like any other.
   */
  workspaceId?: string;
}

export function parseIds(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length || v.length > MAX_BATCH || v.some((x) => typeof x !== 'string' || !x || x.length > 100))
    throw new HttpError(400, `ids must be a list of 1 to ${MAX_BATCH} task ids`);
  return [...new Set(v as string[])];
}

export function parseTo(v: unknown): PlaceTo {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Say where the tasks go (to: { pageId } or { parentTaskId })');
  const o = v as Record<string, unknown>;
  const str = (k: string) => {
    if (o[k] === undefined || o[k] === null) return undefined;
    if (typeof o[k] !== 'string' || !o[k] || (o[k] as string).length > 100) throw new HttpError(400, `Invalid ${k}`);
    return o[k] as string;
  };
  const to: PlaceTo = { pageId: str('pageId'), boxId: str('boxId'), afterTaskId: str('afterTaskId'), parentTaskId: str('parentTaskId'), workspaceId: str('workspaceId') };
  if (o.index !== undefined && o.index !== null) {
    if (!Number.isInteger(o.index) || (o.index as number) < 0 || (o.index as number) > 1_000_000) throw new HttpError(400, 'Invalid index');
    to.index = o.index as number;
  }
  if ([to.pageId, to.parentTaskId, to.workspaceId].filter(Boolean).length !== 1) throw new HttpError(400, 'Give one of pageId, parentTaskId or workspaceId');
  if (!to.pageId && to.boxId) throw new HttpError(400, 'boxId is for a page');
  if (to.workspaceId && (to.index !== undefined || to.afterTaskId)) throw new HttpError(400, 'A task off any page has no position');
  return to;
}

// ───────── Notes as JSON (the children of a taskRef) ─────────

function parseNotes(s: string | null | undefined): PmJson[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? (v as PmJson[]) : [];
  } catch {
    return [];
  }
}
const notesValue = (nodes: PmJson[] | undefined) => (nodes?.length ? JSON.stringify(nodes) : null);
const refId = (n: PmJson) => (n?.type === 'taskRef' && typeof n.attrs?.taskId === 'string' ? (n.attrs.taskId as string) : null);

/** The taskRef for `id` anywhere in `nodes`. */
function findRef(nodes: PmJson[], id: string): PmJson | null {
  for (const n of nodes) {
    if (refId(n) === id) return n;
    const hit = n?.content ? findRef(n.content, id) : null;
    if (hit) return hit;
  }
  return null;
}

/** `nodes` without the taskRef for `id`. */
function withoutRef(nodes: PmJson[], id: string): PmJson[] {
  return nodes.filter((n) => refId(n) !== id).map((n) => (n.content ? { ...n, content: withoutRef(n.content, id) } : n));
}

/** `nodes` with the taskRef for `id` given new content. */
function withRefContent(nodes: PmJson[], id: string, content: PmJson[]): PmJson[] {
  return nodes.map((n) => (refId(n) === id ? { ...n, content } : n.content ? { ...n, content: withRefContent(n.content, id, content) } : n));
}

/** Insert `lines` into `nodes`: after the line of `afterTaskId` (top level), at `index`, or at the end. */
function insertInto(nodes: PmJson[], lines: PmJson[], index?: number, afterTaskId?: string): PmJson[] {
  let at = nodes.length;
  if (afterTaskId) {
    const i = nodes.findIndex((n) => refId(n) === afterTaskId);
    if (i >= 0) at = i + 1;
  } else if (index !== undefined) at = Math.min(index, nodes.length);
  return [...nodes.slice(0, at), ...lines, ...nodes.slice(at)];
}

/** Ticked / all checklist items in `nodes`, not looking inside task lines (mirrors countChecklist in taskNotes.ts). */
export function countChecklistJson(nodes: PmJson[], acc = { done: 0, total: 0 }) {
  for (const n of nodes) {
    if (!n || n.type === 'taskRef' || n.type === 'text') continue;
    if (n.type === 'taskItem') {
      acc.total++;
      if (n.attrs?.checked === true || n.attrs?.checked === 'true') acc.done++;
    }
    if (n.content) countChecklistJson(n.content, acc);
  }
  return acc;
}

/** Copy of `nodes` with task lines renamed by `map` (a copy's subtasks); a task line not in `map` is left out. */
function remapRefs(nodes: PmJson[], map: Map<string, string>): PmJson[] {
  const out: PmJson[] = [];
  for (const n of nodes) {
    const id = refId(n);
    if (n?.type === 'taskRef') {
      if (!id || !map.has(id)) continue;
      out.push({ ...n, attrs: { ...n.attrs, taskId: map.get(id) }, ...(n.content ? { content: remapRefs(n.content, map) } : {}) });
    } else out.push(n.content ? { ...n, content: remapRefs(n.content, map) } : { ...n });
  }
  return out;
}

/** Ids of every task line in `nodes`. */
function refIds(nodes: PmJson[], out = new Set<string>()): Set<string> {
  for (const n of nodes) {
    const id = refId(n);
    if (id) out.add(id);
    if (n?.content) refIds(n.content, out);
  }
  return out;
}

const checklistCols = (nodes: PmJson[]) => {
  const c = countChecklistJson(nodes);
  return { done: c.total ? c.done : null, total: c.total || null };
};

// ───────── Reading pages ─────────

/** Scratch copies of pages' current content (the live room's when open), read once per request. */
class Docs {
  private docs = new Map<string, Y.Doc | null>();
  get(pageId: string): Y.Doc | null {
    if (!this.docs.has(pageId)) {
      const state = pageDocState(pageId);
      let doc: Y.Doc | null = null;
      if (state) {
        doc = new Y.Doc();
        Y.applyUpdate(doc, state);
      }
      this.docs.set(pageId, doc);
    }
    return this.docs.get(pageId)!;
  }
  destroy() {
    for (const d of this.docs.values()) d?.destroy();
  }
}

/** A task's line as it is now, and where it is: on a page, in its (unplaced) parent's notes, or nowhere (built from its row). */
interface Line {
  node: PmJson;
  from: { pageId: string } | { parentNotes: string } | null;
}

function currentLine(t: Task, docs: Docs): Line {
  if (t.pageId) {
    const doc = docs.get(t.pageId);
    const el = doc && findTaskElement(doc, t.id);
    if (el) return { node: yToPm(el), from: { pageId: t.pageId } };
  }
  if (t.parentId && !t.pageId) {
    const hit = findRef(parseNotes(rowNotes(t.parentId)), t.id);
    if (hit) return { node: structuredClone(hit), from: { parentNotes: t.parentId } };
  }
  const notes = parseNotes(rowNotes(t.id));
  return { node: { type: 'taskRef', attrs: { taskId: t.id }, ...(notes.length ? { content: notes } : {}) }, from: null };
}

const rowNotes = (id: string) => db.prepare('SELECT notes FROM tasks WHERE id = ?').pluck().get(id) as string | null | undefined;

// ───────── Who may ─────────

/** Throws unless `userId` may take this task from where it is (move, detach). */
function mustMoveFrom(userId: string, id: string): Task {
  const t = getTask(id);
  if (!t || !taskVisible(id, userId)) throw new HttpError(404, 'Task not found');
  if (db.prepare('SELECT 1 FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL').get(id)) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
  if (!atLeast(roleIn(t.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks');
  if (t.pageId) {
    const a = pageAccess(t.pageId, userId);
    if (!a || !a.canEdit || a.trashed) throw new HttpError(403, 'You can’t edit the note this task is in');
  } else mustEditTask(t, userId);
  return t;
}

/** Throws unless `userId` may see this task (a copy's source). */
function mustSee(userId: string, id: string): Task {
  const t = getTask(id);
  if (!t || !taskVisible(id, userId)) throw new HttpError(404, 'Task not found');
  if (db.prepare('SELECT 1 FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL').get(id)) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
  return t;
}

/** A target, checked and resolved. */
type Dest =
  | { kind: 'page'; workspaceId: string; pageId: string; box: string | null; index?: number; afterTaskId?: string }
  | { kind: 'parent'; workspaceId: string; parent: Task; placed: boolean; index?: number; afterTaskId?: string }
  | { kind: 'none'; workspaceId: string; audience: TaskAudience; teamId: string | null };

function mustEditPage(pageId: string, userId: string) {
  const a = pageAccess(pageId, userId);
  if (!a) throw new HttpError(404, 'Page not found');
  if (a.trashed || !a.canEdit) throw new HttpError(403, 'You can’t edit that page');
  if (!atLeast(roleIn(a.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks onto a page');
  return a;
}

function resolveDest(userId: string, to: PlaceTo, docs: Docs): Dest {
  if (to.workspaceId) {
    if (!atLeast(roleIn(to.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks there');
    return { kind: 'none', workspaceId: to.workspaceId, audience: 'workspace', teamId: null };
  }
  if (to.parentTaskId) {
    const parent = getTask(to.parentTaskId);
    if (!parent || !taskVisible(parent.id, userId)) throw new HttpError(404, 'Parent task not found');
    if (parent.parentId) throw new HttpError(400, 'Subtasks cannot have subtasks');
    if (db.prepare('SELECT 1 FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL').get(parent.id)) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
    if (!atLeast(roleIn(parent.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks');
    if (parent.pageId) mustEditPage(parent.pageId, userId);
    else mustEditTask(parent, userId);
    const doc = parent.pageId ? docs.get(parent.pageId) : null;
    const placed = !!doc && !!findTaskElement(doc, parent.id);
    if (parent.pageId && !placed) throw new HttpError(409, 'That task’s line isn’t on its page, so there is nowhere to put its subtasks');
    return { kind: 'parent', workspaceId: parent.workspaceId, parent, placed, index: to.index, afterTaskId: to.afterTaskId };
  }
  const pageId = to.pageId!;
  const a = mustEditPage(pageId, userId);
  const doc = docs.get(pageId);
  if (!doc) throw new HttpError(404, 'Page not found');
  const boxes = readingOrder(boxGeoms(doc)).map((b) => b.id);
  let box: string | null;
  if (to.boxId) {
    if (!boxes.includes(to.boxId)) throw new HttpError(404, 'That page has no box with that id');
    box = to.boxId;
  } else box = boxes[0] ?? null;
  if (to.afterTaskId && !findTaskElement(doc, to.afterTaskId)) throw new HttpError(400, 'That task is not on that page');
  return { kind: 'page', workspaceId: a.workspaceId, pageId, box, index: to.index, afterTaskId: to.afterTaskId };
}

/** The page (and box) a destination puts lines on, if any. */
const destPage = (d: Dest): { pageId: string; box: string | null } | null =>
  d.kind === 'page' ? { pageId: d.pageId, box: d.box } : d.kind === 'parent' && d.placed && d.parent.pageId ? { pageId: d.parent.pageId, box: parentBox(d.parent) } : null;
/** The box of a parent's line (the cache, else read). */
const parentBox = (p: Task) => p.boxId ?? null;

// ───────── Page edits ─────────

const removed = (t: Y.AbstractType<unknown>) => {
  for (let x: Y.AbstractType<unknown> | null = t; x; x = (x._item?.parent as Y.AbstractType<unknown> | null) ?? null) if (x._item?.deleted) return true;
  return false;
};

/** Take the lines of `ids` out of a page (every one of them: an old client may have pasted a second). */
function removeLines(doc: Y.Doc, ids: Iterable<string>) {
  for (const id of ids) {
    for (let guard = 0; guard < 100; guard++) {
      const el = findTaskElement(doc, id);
      const parent = el?.parent as Y.XmlElement | Y.XmlFragment | null | undefined;
      if (!el || !parent) break;
      const i = parent.toArray().indexOf(el);
      if (i < 0) break;
      parent.delete(i, 1);
    }
  }
}

/**
 * Put `lines` at a destination in a page: the lines of the same tasks are taken out first wherever they are on it (a
 * move within the page), then inserted where the destination says (positions count as the page was before).
 */
function placeLines(doc: Y.Doc, dest: Dest, lines: PmJson[]) {
  const moving = new Set(lines.map(refId).filter((x): x is string => !!x));
  // Where, before anything is taken out: the container and the node to insert before (null = the end).
  let container: Y.XmlFragment | Y.XmlElement;
  let ref: Y.XmlElement | Y.XmlText | null = null;
  const after = dest.kind !== 'none' ? dest.afterTaskId : undefined;
  const afterEl = after ? findTaskElement(doc, after) : null;
  if (afterEl && afterEl.parent) {
    container = afterEl.parent as Y.XmlFragment | Y.XmlElement;
    const sibs = container.toArray() as (Y.XmlElement | Y.XmlText)[];
    ref = sibs[sibs.indexOf(afterEl) + 1] ?? null;
  } else {
    if (dest.kind === 'parent') container = findTaskElement(doc, dest.parent.id) ?? mainFragment(doc);
    else if (dest.kind === 'page' && dest.box) container = doc.getXmlFragment(boxField(dest.box));
    else container = mainFragment(doc);
    const index = dest.kind !== 'none' ? dest.index : undefined;
    if (index !== undefined) ref = (container.toArray()[index] as Y.XmlElement | Y.XmlText | undefined) ?? null;
  }
  // Skip past lines that are themselves moving.
  const sibs = () => container.toArray() as (Y.XmlElement | Y.XmlText)[];
  while (ref && ref instanceof Y.XmlElement && ref.nodeName === 'taskRef' && moving.has(String(ref.getAttribute('taskId')))) {
    const s = sibs();
    ref = s[s.indexOf(ref) + 1] ?? null;
  }
  removeLines(doc, moving);
  if (removed(container as Y.AbstractType<unknown>)) {
    container = dest.kind === 'parent' ? (findTaskElement(doc, dest.parent.id) ?? mainFragment(doc)) : mainFragment(doc);
    ref = null;
  }
  const at = ref ? sibs().indexOf(ref) : -1;
  container.insert(at >= 0 ? at : container.length, lines.map((l) => pmToY(l)));
}

// ───────── Rows ─────────

/** The task, its live subtasks, and the recurring history of both: the rows that move together. */
function family(id: string): { kids: string[]; history: string[] } {
  const kids = (db.prepare('SELECT id FROM tasks WHERE parent_id = ? AND deleted_at IS NULL AND occurrence_of IS NULL').all(id) as { id: string }[]).map((r) => r.id);
  const roots = [id, ...kids];
  const history = (db.prepare(`SELECT id FROM tasks WHERE occurrence_of IN (${roots.map(() => '?').join(', ')})`).all(...roots) as { id: string }[]).map((r) => r.id);
  return { kids, history };
}

interface RowSnap {
  row: Record<string, unknown>;
  tags: string[];
}
const SNAP_COLS = ['workspace_id', 'page_id', 'box_id', 'parent_id', 'notes', 'audience', 'private_owner_only', 'team_id', 'assignee_id', 'assigned_by', 'checklist_done', 'checklist_total', 'updated_at'];

function snapshotRows(ids: string[]): RowSnap[] {
  return ids.map((id) => ({ row: db.prepare(`SELECT id, ${SNAP_COLS.join(', ')} FROM tasks WHERE id = ?`).get(id) as Record<string, unknown>, tags: taskTagIds(id) }));
}

function restoreRows(snaps: RowSnap[]) {
  db.transaction(() => {
    for (const s of snaps) {
      if (!s.row) continue;
      db.prepare(`UPDATE tasks SET ${SNAP_COLS.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run(s.row);
      db.prepare('DELETE FROM task_tags WHERE task_id = ?').run(s.row.id);
      for (const t of s.tags) db.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?, ?)').run(s.row.id, t);
    }
  })();
}

const userName = (id: string) => (db.prepare('SELECT name FROM users WHERE id = ?').pluck().get(id) as string | undefined) ?? 'someone';
const isMemberOf = (ws: string, user: string) => !!db.prepare('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, user);

/** The tag of `toWs` with the same name as `tagId` (case-insensitive), or null. */
function sameTag(tagId: string, toWs: string): string | null {
  return (
    (db
      .prepare('SELECT t2.id FROM tags t1 JOIN tags t2 ON lower(t2.name) = lower(t1.name) WHERE t1.id = ? AND t2.workspace_id = ? ORDER BY t2.id LIMIT 1')
      .pluck()
      .get(tagId, toWs) as string | undefined) ?? null
  );
}

/**
 * Rows going to another workspace: they take its id; an assignee who isn't a member there is cleared, the team dropped,
 * tags matched by name (else dropped). Returns what changed, for the summary toast. Call inside a transaction.
 */
function changeWorkspace(ids: string[], toWs: string): string[] {
  const changes = new Set<string>();
  for (const id of ids) {
    const r = db.prepare('SELECT assignee_id AS a, team_id AS team FROM tasks WHERE id = ?').get(id) as { a: string | null; team: string | null };
    if (r.a && !isMemberOf(toWs, r.a)) {
      changes.add(`Unassigned ${userName(r.a)} (not in that workspace)`);
      db.prepare('UPDATE tasks SET assignee_id = NULL, assigned_by = NULL WHERE id = ?').run(id);
    }
    if (r.team) changes.add('Team removed');
    const tags = taskTagIds(id);
    db.prepare('DELETE FROM task_tags WHERE task_id = ?').run(id);
    for (const tag of tags) {
      const same = sameTag(tag, toWs);
      if (same) db.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?, ?)').run(id, same);
      else changes.add(`Tag “${(db.prepare('SELECT name FROM tags WHERE id = ?').pluck().get(tag) as string | undefined) ?? '?'}” removed`);
    }
    db.prepare(
      `UPDATE tasks SET workspace_id = @toWs, team_id = NULL,
         audience = CASE WHEN audience = 'team' THEN 'private' ELSE audience END WHERE id = @id`,
    ).run({ toWs, id });
  }
  return [...changes];
}

/** Who sees a task taken off this page: the workspace only when its notebook is granted to the whole workspace. */
function detachAudience(pageId: string): TaskAudience {
  const open = db
    .prepare(
      `SELECT 1 FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebook_grants g ON g.notebook_id = s.notebook_id
       WHERE p.id = ? AND g.principal_kind = 'workspace'`,
    )
    .get(pageId);
  return open ? 'workspace' : 'private';
}

function publishTasks(ids: Iterable<string>) {
  for (const id of new Set(ids)) {
    const t = getTask(id);
    if (t) publish({ type: 'task', task: t });
  }
}

/** Old workspace's members drop tasks that moved to another workspace (they may not see the new one). */
function publishLeft(ids: string[], fromWs: string) {
  for (const id of ids) publish({ type: 'task-deleted', id, workspaceId: fromWs });
}

function touchTree(workspaceIds: Iterable<string>) {
  for (const ws of new Set(workspaceIds)) publish({ type: 'tree', workspaceId: ws });
}

// ───────── Move (and attach) ─────────

export interface MoveResult {
  /** The moved tasks as they are now (top-level ones of the request; subtasks moved with them). */
  tasks: Task[];
  /** What changed because they went to another workspace ("Unassigned Sam (not in that workspace)"); [] otherwise. */
  changes: string[];
}

/**
 * Move tasks to a page (at a box / position / after a task) or into a task's notes, with their lines (notes, checklists,
 * subtask lines), subtasks and recurring history. Works for tasks with or without a line ("attach"). All are checked
 * before anything changes. A task whose parent is also listed goes with its parent.
 */
export function moveTasks(userId: string, ids: string[], to: PlaceTo): MoveResult {
  const docs = new Docs();
  try {
    const tasks = ids.map((id) => mustMoveFrom(userId, id));
    const dest = resolveDest(userId, to, docs);
    const listed = new Set(ids);
    const tops = tasks.filter((t) => !(t.parentId && listed.has(t.parentId)));
    const families = new Map(tops.map((t) => [t.id, family(t.id)]));
    const moving = new Set(tops.flatMap((t) => [t.id, ...families.get(t.id)!.kids]));
    if (dest.kind === 'parent') {
      if (moving.has(dest.parent.id)) throw new HttpError(400, 'A task can’t go into its own notes');
      for (const t of tops) if (families.get(t.id)!.kids.length) throw new HttpError(400, 'A task with subtasks cannot become a subtask');
    }
    if (dest.kind !== 'none' && dest.afterTaskId && moving.has(dest.afterTaskId)) throw new HttpError(400, 'Put them after a task that isn’t moving');
    const lines = tops.map((t) => ({ task: t, line: currentLine(t, docs) }));
    const target = destPage(dest);
    const allIds = tops.flatMap((t) => [t.id, ...families.get(t.id)!.kids, ...families.get(t.id)!.history]);
    const parentNotesOwners = lines.flatMap((l) => (l.line.from && 'parentNotes' in l.line.from ? [l.line.from.parentNotes] : []));
    const snaps = snapshotRows([...allIds, ...parentNotesOwners, ...(dest.kind === 'parent' ? [dest.parent.id] : [])]);
    const changes: string[] = [];
    const left = new Map<string, string[]>(); // old workspace → ids that left it
    const ts = now();
    db.transaction(() => {
      for (const { task, line } of lines) {
        const fam = families.get(task.id)!;
        const rows = [task.id, ...fam.kids, ...fam.history];
        if (line.from && 'parentNotes' in line.from) {
          const owner = line.from.parentNotes;
          db.prepare('UPDATE tasks SET notes = ? WHERE id = ?').run(notesValue(withoutRef(parseNotes(rowNotes(owner)), task.id)), owner);
        }
        if (task.workspaceId !== dest.workspaceId) {
          changes.push(...changeWorkspace(rows, dest.workspaceId));
          left.set(task.workspaceId, [...(left.get(task.workspaceId) ?? []), ...rows]);
        }
        let pageId: string | null = null;
        let box: string | null = null;
        let parentId: string | null = null;
        let audience: TaskAudience = 'workspace';
        let teamId: string | null | undefined;
        if (dest.kind === 'page') ({ pageId, box } = dest);
        else if (dest.kind === 'parent') {
          parentId = dest.parent.id;
          if (dest.parent.pageId) {
            pageId = dest.parent.pageId;
            box = parentBox(dest.parent);
          } else {
            audience = dest.parent.audience ?? 'workspace';
            if (audience === 'team') teamId = dest.parent.teamId;
          }
        } else {
          // Off any page: as a detach, never seen by more people than before (a team only within its workspace).
          const parent = task.parentId ? getTask(task.parentId) : null;
          audience = task.pageId ? detachAudience(task.pageId) : (parent?.audience ?? task.audience ?? 'workspace');
          if (audience === 'team') {
            const team = parent && !task.pageId ? parent.teamId : task.teamId;
            if (team && task.workspaceId === dest.workspaceId) teamId = team;
            else audience = 'private';
          }
        }
        const upd = db.prepare(
          `UPDATE tasks SET page_id = @pageId, box_id = @box, audience = @audience, private_owner_only = @priv,
             team_id = CASE WHEN @setTeam THEN @teamId ELSE team_id END, updated_at = @ts WHERE id = @id`,
        );
        for (const id of rows)
          upd.run({ id, pageId, box, audience, priv: audience === 'workspace' ? 0 : 1, setTeam: teamId !== undefined ? 1 : 0, teamId: teamId ?? null, ts });
        // Its notes travel in its line (onto the page, or into the parent's notes), so none stay on the row; off any
        // page, they go onto the row (as a detach).
        const own = line.node.content ?? [];
        db.prepare('UPDATE tasks SET parent_id = ?, notes = ? WHERE id = ?').run(parentId, dest.kind === 'none' ? notesValue(own) : null, task.id);
        const c = checklistCols(own);
        db.prepare('UPDATE tasks SET checklist_done = ?, checklist_total = ? WHERE id = ?').run(c.done, c.total, task.id);
      }
      // Into a parent without a line: the lines go into its notes on the row.
      if (dest.kind === 'parent' && !dest.placed) {
        const cur = parseNotes(rowNotes(dest.parent.id));
        db.prepare('UPDATE tasks SET notes = ? WHERE id = ?').run(notesValue(insertInto(cur, lines.map((l) => l.line.node), dest.index, dest.afterTaskId)), dest.parent.id);
      }
    })();
    // The pages: the target gets the lines (taking them out first if they're already on it), then each other page
    // they were on loses them. If a page edit fails, the rows go back as they were.
    try {
      if (target) {
        editPageDoc(target.pageId, (doc) => {
          // Read lines on this page afresh (a move within the page keeps edits made a moment ago).
          const fresh = lines.map((l) => {
            const el = l.line.from && 'pageId' in l.line.from && l.line.from.pageId === target.pageId ? findTaskElement(doc, l.task.id) : null;
            return el ? yToPm(el) : l.line.node;
          });
          placeLines(doc, dest, fresh);
        });
      }
      const sources = new Map<string, string[]>();
      for (const l of lines)
        if (l.line.from && 'pageId' in l.line.from && l.line.from.pageId !== target?.pageId)
          sources.set(l.line.from.pageId, [...(sources.get(l.line.from.pageId) ?? []), l.task.id]);
      for (const [pageId, lineIds] of sources) editPageDoc(pageId, (doc) => removeLines(doc, lineIds));
    } catch (e) {
      restoreRows(snaps);
      throw e;
    }
    for (const [ws, rows] of left) publishLeft(rows, ws);
    // An assignee who had the task only through its old page's share can't keep it.
    unassignOutsiders(`t.id IN (${allIds.map(() => '?').join(', ')})`, ...allIds);
    publishTasks([...allIds, ...(dest.kind === 'parent' ? [dest.parent.id] : []), ...parentNotesOwners]);
    touchTree([dest.workspaceId, ...tasks.map((t) => t.workspaceId)]);
    return { tasks: tops.map((t) => getTask(t.id)!), changes: [...new Set(changes)] };
  } finally {
    docs.destroy();
  }
}

// ───────── Detach ─────────

/**
 * Take tasks off their pages ("Break free from page"): the line leaves, its notes (subtask lines included) go onto the
 * row, and the subtasks and history follow. A subtask detached on its own becomes a top-level task. A task that is
 * already standalone is left as it is. Who sees them afterwards: detachAudience (never wider than before).
 */
export function detachTasks(userId: string, ids: string[]): Task[] {
  const docs = new Docs();
  try {
    const tasks = ids.map((id) => mustMoveFrom(userId, id));
    const listed = new Set(ids);
    const tops = tasks.filter((t) => !(t.parentId && listed.has(t.parentId)) && (t.pageId || t.parentId));
    const families = new Map(tops.map((t) => [t.id, family(t.id)]));
    const lines = tops.map((t) => ({ task: t, line: currentLine(t, docs) }));
    const allIds = tops.flatMap((t) => [t.id, ...families.get(t.id)!.kids, ...families.get(t.id)!.history]);
    const parentNotesOwners = lines.flatMap((l) => (l.line.from && 'parentNotes' in l.line.from ? [l.line.from.parentNotes] : []));
    const snaps = snapshotRows([...allIds, ...parentNotesOwners]);
    const ts = now();
    db.transaction(() => {
      for (const { task, line } of lines) {
        const fam = families.get(task.id)!;
        let audience: TaskAudience;
        let teamId: string | null = task.teamId;
        if (task.pageId) audience = detachAudience(task.pageId);
        else {
          const parent = task.parentId ? getTask(task.parentId) : null;
          audience = parent?.audience ?? task.audience ?? 'workspace';
          if (audience === 'team') teamId = parent?.teamId ?? teamId;
        }
        if (audience === 'team' && !teamId) audience = 'private';
        if (line.from && 'parentNotes' in line.from) {
          const owner = line.from.parentNotes;
          db.prepare('UPDATE tasks SET notes = ? WHERE id = ?').run(notesValue(withoutRef(parseNotes(rowNotes(owner)), task.id)), owner);
        }
        const upd = db.prepare(
          'UPDATE tasks SET page_id = NULL, box_id = NULL, audience = @audience, private_owner_only = @priv, team_id = @teamId, updated_at = @ts WHERE id = @id',
        );
        for (const id of [task.id, ...fam.kids, ...fam.history]) upd.run({ id, audience, priv: audience === 'workspace' ? 0 : 1, teamId: id === task.id || audience === 'team' ? teamId : (getTask(id)?.teamId ?? null), ts });
        db.prepare('UPDATE tasks SET parent_id = NULL, notes = ? WHERE id = ?').run(notesValue(line.node.content), task.id);
      }
    })();
    try {
      const sources = new Map<string, string[]>();
      for (const l of lines) if (l.line.from && 'pageId' in l.line.from) sources.set(l.line.from.pageId, [...(sources.get(l.line.from.pageId) ?? []), l.task.id]);
      for (const [pageId, lineIds] of sources) editPageDoc(pageId, (doc) => removeLines(doc, lineIds));
    } catch (e) {
      restoreRows(snaps);
      throw e;
    }
    if (allIds.length) unassignOutsiders(`t.id IN (${allIds.map(() => '?').join(', ')})`, ...allIds);
    publishTasks([...allIds, ...parentNotesOwners]);
    touchTree(tasks.map((t) => t.workspaceId));
    return tasks.map((t) => getTask(t.id)!);
  } finally {
    docs.destroy();
  }
}

// ───────── Duplicate ─────────

export interface DuplicateResult {
  /** The copies (top-level ones), in the order asked for. */
  tasks: Task[];
  /** Original id → copy id, subtasks included. */
  ids: Record<string, string>;
  changes: string[];
}

/**
 * Copy and paste (Devon, 2026-12-08: a copy makes a duplicate; "Copy link" is the client's chip and makes nothing):
 * a new task with a new id and the same fields, open, notes and checklists copied, and (unless `subtasks` is false)
 * its subtasks duplicated too, their lines included. Reminders, comments and history are not copied. Without `to`, each
 * copy goes right after its original (on its page, or in its parent's notes), or stands alone as its original does.
 */
export function duplicateTasks(userId: string, ids: string[], opts: { subtasks?: boolean; to?: PlaceTo } = {}): DuplicateResult {
  const withSubtasks = opts.subtasks !== false;
  const docs = new Docs();
  try {
    const sources = ids.map((id) => mustSee(userId, id));
    const listed = new Set(ids);
    const tops = sources.filter((t) => !(withSubtasks && t.parentId && listed.has(t.parentId)));
    const shared = opts.to ? resolveDest(userId, opts.to, docs) : null;
    const plans = tops.map((t) => {
      let dest: Dest;
      if (shared) dest = shared;
      else if (t.parentId) dest = resolveDest(userId, { parentTaskId: t.parentId, afterTaskId: t.id }, docs);
      else if (t.pageId && docs.get(t.pageId) && findTaskElement(docs.get(t.pageId)!, t.id)) dest = resolveDest(userId, { pageId: t.pageId, boxId: t.boxId ?? undefined, afterTaskId: t.id }, docs);
      else if (t.pageId) dest = resolveDest(userId, { pageId: t.pageId }, docs);
      else {
        if (!atLeast(roleIn(t.workspaceId, userId), 'member')) throw new HttpError(403, 'You do not have permission to do that');
        dest = { kind: 'none', workspaceId: t.workspaceId, audience: t.audience ?? 'workspace', teamId: t.teamId };
      }
      if (dest.kind === 'parent' && withSubtasks && childIds(t.id).length) throw new HttpError(400, 'A task with subtasks cannot become a subtask');
      if (dest.kind === 'parent' && dest.parent.id === t.id) throw new HttpError(400, 'A task can’t go into its own notes');
      const kids = withSubtasks ? family(t.id).kids : [];
      const map = new Map<string, string>([[t.id, newId()], ...kids.map((k) => [k, newId()] as [string, string])]);
      const line = currentLine(t, docs).node;
      const copyLine = remapRefs([line], map)[0];
      return { src: t, dest, kids, map, line: copyLine };
    });
    const changes = new Set<string>();
    const created: string[] = [];
    const ts = now();
    db.transaction(() => {
      for (const p of plans) {
        const { dest } = p;
        let pageId: string | null = null;
        let box: string | null = null;
        let parentId: string | null = null;
        let audience: TaskAudience = 'workspace';
        let teamId: string | null = null;
        if (dest.kind === 'page') ({ pageId, box } = dest);
        else if (dest.kind === 'parent') {
          parentId = dest.parent.id;
          if (dest.parent.pageId) {
            pageId = dest.parent.pageId;
            box = parentBox(dest.parent);
          } else {
            audience = dest.parent.audience ?? 'workspace';
            if (audience === 'team') teamId = dest.parent.teamId;
          }
        } else {
          audience = dest.audience;
          teamId = dest.teamId;
        }
        const onPageLine = !!destPage(dest);
        const intoParentNotes = dest.kind === 'parent' && !dest.placed;
        const insert = (src: Task, id: string, parent: string | null, notes: PmJson[] | null, checklist: PmJson[]) => {
          const sameWs = src.workspaceId === dest.workspaceId;
          let assignee = src.assigneeId;
          if (assignee && !isMemberOf(dest.workspaceId, assignee)) {
            changes.add(`Unassigned ${userName(assignee)} (not in that workspace)`);
            assignee = null;
          }
          const team = sameWs ? (audience === 'team' ? teamId : src.teamId) : audience === 'team' ? teamId : null;
          if (!sameWs && src.teamId) changes.add('Team removed');
          const aud = audience === 'team' && !team ? 'private' : audience;
          const c = checklistCols(checklist);
          db.prepare(
            `INSERT INTO tasks (id, workspace_id, title, description, priority, due_date, due_time, recurrence, assignee_id, assigned_by,
               team_id, created_by, page_id, box_id, parent_id, private_owner_only, audience, notes, copied_from, checklist_done, checklist_total,
               created_at, updated_at)
             VALUES (@id, @ws, @title, @description, @priority, @dueDate, @dueTime, @recurrence, @assignee, @assignedBy,
               @team, @userId, @pageId, @box, @parent, @priv, @aud, @notes, @from, @done, @total, @ts, @ts)`,
          ).run({
            id,
            ws: dest.workspaceId,
            title: src.title,
            description: src.description,
            priority: src.priority,
            dueDate: src.dueDate,
            dueTime: src.dueTime,
            recurrence: src.recurrence ? JSON.stringify(src.recurrence) : null,
            assignee,
            assignedBy: assignee ? userId : null,
            team,
            userId,
            pageId,
            box: onPageLine ? box : null,
            parent,
            priv: aud === 'workspace' ? 0 : 1,
            aud,
            notes: notes?.length ? JSON.stringify(notes) : null,
            from: src.id,
            done: c.done,
            total: c.total,
            ts,
          });
          for (const tag of src.tagIds) {
            const t2 = sameWs ? tag : sameTag(tag, dest.workspaceId);
            if (t2) db.prepare('INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?, ?)').run(id, t2);
            else changes.add(`Tag “${(db.prepare('SELECT name FROM tags WHERE id = ?').pluck().get(tag) as string | undefined) ?? '?'}” removed`);
          }
          created.push(id);
        };
        const own = p.line.content ?? [];
        const topId = p.map.get(p.src.id)!;
        insert(p.src, topId, parentId, onPageLine || intoParentNotes ? null : own, own);
        for (const k of p.kids) {
          const kt = getTask(k);
          if (!kt) continue;
          const kidNode = findRef(own, p.map.get(k)!);
          // A subtask with a line has its notes in it (inside the copy's line); one without keeps its own on its row.
          const rowOwn = kidNode ? null : parseNotes(rowNotes(k));
          insert(kt, p.map.get(k)!, topId, rowOwn, kidNode?.content ?? rowOwn ?? []);
        }
        if (intoParentNotes && dest.kind === 'parent') {
          const cur = parseNotes(rowNotes(dest.parent.id));
          db.prepare('UPDATE tasks SET notes = ? WHERE id = ?').run(notesValue(insertInto(cur, [p.line], dest.index, dest.afterTaskId)), dest.parent.id);
        }
      }
    })();
    try {
      for (const p of plans) {
        const target = destPage(p.dest);
        if (target) editPageDoc(target.pageId, (doc) => placeLines(doc, p.dest, [p.line]));
      }
    } catch (e) {
      db.transaction(() => {
        for (const id of [...created].reverse()) db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
      })();
      throw e;
    }
    publishTasks([...created, ...plans.flatMap((p) => (p.dest.kind === 'parent' ? [p.dest.parent.id] : []))]);
    touchTree(plans.map((p) => p.dest.workspaceId));
    const idMap: Record<string, string> = {};
    for (const p of plans) for (const [a, b] of p.map) if (created.includes(b)) idMap[a] = b;
    return { tasks: plans.map((p) => getTask(p.map.get(p.src.id)!)!), ids: idMap, changes: [...changes] };
  } finally {
    docs.destroy();
  }
}

// ───────── Bulk ─────────

export type BatchAction = 'complete' | 'reopen' | 'set' | 'move' | 'detach' | 'delete' | 'duplicate';
const BATCH_ACTIONS: BatchAction[] = ['complete', 'reopen', 'set', 'move', 'detach', 'delete', 'duplicate'];
/** Fields the bulk bar may set on many tasks at once (where a task is: move / detach). */
const SETTABLE: (keyof TaskPatch)[] = ['status', 'priority', 'dueDate', 'dueTime', 'assigneeId', 'tagIds', 'teamId', 'reminderAt'];

export interface BatchResult {
  action: BatchAction;
  /** The tasks as they are now (for duplicate: the copies; for delete: none). */
  tasks: Task[];
  /** delete: the Trash entries (one per workspace); restore with POST /trash/task/:trashId/restore (= Undo). */
  trash?: TaskTrashed[];
  /** move / duplicate across workspaces: what changed. */
  changes?: string[];
  /** duplicate: original id → copy id. */
  ids?: Record<string, string>;
}

/**
 * One request from the bulk bar, all or nothing: every task is checked (and, for field changes, changed inside one
 * transaction) before anything is kept; if one fails, nothing changes and nothing is sent to other clients.
 */
export function batchTasks(userId: string, body: Record<string, unknown>): BatchResult {
  const action = body.action as BatchAction;
  if (!BATCH_ACTIONS.includes(action)) throw new HttpError(400, `action must be one of ${BATCH_ACTIONS.join(', ')}`);
  const ids = parseIds(body.ids);
  switch (action) {
    case 'complete':
    case 'reopen':
    case 'set': {
      let patch: TaskPatch;
      if (action === 'set') {
        const p = body.patch as Record<string, unknown> | undefined;
        if (!p || typeof p !== 'object' || Array.isArray(p) || !Object.keys(p).length) throw new HttpError(400, 'patch is missing');
        const bad = Object.keys(p).filter((k) => !SETTABLE.includes(k as keyof TaskPatch));
        if (bad.length) throw new HttpError(400, `These can’t be set in bulk: ${bad.join(', ')} (use move or detach for where tasks are)`);
        patch = p as TaskPatch;
      } else patch = { status: action === 'complete' ? 'done' : 'open' };
      const tasks = holdEvents(() => db.transaction(() => ids.map((id) => updateTask(userId, id, patch)))());
      return { action, tasks };
    }
    case 'move': {
      const r = moveTasks(userId, ids, parseTo(body.to));
      return { action, tasks: r.tasks, changes: r.changes };
    }
    case 'detach':
      return { action, tasks: detachTasks(userId, ids) };
    case 'delete':
      return { action, tasks: [], trash: trashTasks(userId, ids) };
    case 'duplicate': {
      const r = duplicateTasks(userId, ids, { subtasks: body.subtasks !== false, to: body.to ? parseTo(body.to) : undefined });
      return { action, tasks: r.tasks, ids: r.ids, changes: r.changes };
    }
  }
}

// ───────── Notes ─────────

export interface TaskNotes {
  /** The notes as Markdown ('' without any); subtask lines left out (the panel lists them under Subtasks). */
  markdown: string;
  /** The notes as ProseMirror JSON (the children of the task's line); [] without any. */
  notes: PmJson[];
  /** Whether they are on its page (edit them there) or on the task (PUT /tasks/:id/notes). */
  placed: boolean;
}

/** Markdown of notes JSON (through a scratch doc, as notesMarkdown reads Yjs). */
function jsonMarkdown(id: string, notes: PmJson[]): string {
  if (!notes.length) return '';
  const doc = new Y.Doc();
  try {
    const frag = doc.getXmlFragment(DEFAULT_FIELD);
    frag.insert(0, [pmToY({ type: 'taskRef', attrs: { taskId: id }, content: notes })]);
    return notesMarkdown(frag.get(0) as Y.XmlElement, () => null);
  } catch {
    return '';
  } finally {
    doc.destroy();
  }
}

/** A task's notes, wherever they are. The caller has checked the task is visible. */
export function readTaskNotes(userId: string, task: Task): TaskNotes {
  const docs = new Docs();
  try {
    if (task.pageId) {
      if (!pageAccess(task.pageId, userId)) return { markdown: '', notes: [], placed: true };
      const doc = docs.get(task.pageId);
      const el = doc && findTaskElement(doc, task.id);
      if (el) return { markdown: notesMarkdown(el, () => null), notes: yToPm(el).content ?? [], placed: true };
    }
    const line = currentLine(task, docs);
    const notes = line.node.content ?? [];
    return { markdown: jsonMarkdown(task.id, notes), notes, placed: false };
  } finally {
    docs.destroy();
  }
}

/**
 * Replace the notes of a task that isn't on a page (they live on the row, or in its standalone parent's notes; a task
 * on a page has its notes edited in the page). Checked like the page's content: node and attribute names, nesting, safe links and images, a size cap.
 * Task lines in them may only be this task's own subtasks (each once); anything else is unwrapped to its notes.
 */
export function writeTaskNotes(userId: string, id: string, input: unknown): TaskNotes {
  const task = getTask(id);
  if (!task || !taskVisible(id, userId)) throw new HttpError(404, 'Task not found');
  mustEditTask(task, userId);
  // On a page (with its line there, or about to get it: clients create a task before inserting its line), its notes
  // belong in the page.
  if (task.pageId) throw new HttpError(409, 'This task is on a page: edit its notes there');
  if (!Array.isArray(input) || input.length > 2000) throw new HttpError(400, 'notes must be a list of nodes');
  if (JSON.stringify(input).length > MAX_NOTES_BYTES) throw new HttpError(413, 'Those notes are too long');
  const docs = new Docs();
  let notes: PmJson[];
  try {
    const line = currentLine(task, docs);
    // Only its own subtasks may have lines in its notes, once each.
    const own = new Set(childIds(id));
    notes = cleanNotes(id, input as PmJson[], (rid) => (own.has(rid) ? rid : null));
    const c = checklistCols(notes);
    db.transaction(() => {
      if (line.from && 'parentNotes' in line.from) {
        const owner = line.from.parentNotes;
        db.prepare('UPDATE tasks SET notes = ? WHERE id = ?').run(notesValue(withRefContent(parseNotes(rowNotes(owner)), id, notes)), owner);
      } else db.prepare('UPDATE tasks SET notes = ? WHERE id = ?').run(notesValue(notes), id);
      db.prepare('UPDATE tasks SET checklist_done = ?, checklist_total = ?, updated_at = ? WHERE id = ?').run(c.done, c.total, now(), id);
    })();
  } finally {
    docs.destroy();
  }
  publishTasks([id]);
  return { markdown: jsonMarkdown(id, notes), notes, placed: false };
}

/**
 * Notes from outside (a client, an import), cleaned as page content is: through Yjs and back (the same node and
 * attribute name rules, nesting and value checks as the page), then the page's safety rules (links, images, colours).
 * `keepRef` says what a task line inside may stay as: its (possibly renamed) id, or null to unwrap it to its notes.
 * A task line kept twice is unwrapped the second time. Throws 400 on malformed input.
 */
export function cleanNotes(taskId: string, input: PmJson[], keepRef: (id: string) => string | null): PmJson[] {
  const seen = new Set<string>();
  const keep = (nodes: PmJson[]): PmJson[] =>
    nodes.flatMap((n) => {
      if (!n || typeof n !== 'object') return [];
      if (n.type === 'taskRef') {
        const rid = refId(n);
        const to = rid ? keepRef(rid) : null;
        if (!to || seen.has(to)) return keep(Array.isArray(n.content) ? n.content : []);
        seen.add(to);
        return [{ ...n, attrs: { ...n.attrs, taskId: to }, ...(Array.isArray(n.content) ? { content: keep(n.content) } : {}) }];
      }
      return [Array.isArray(n.content) ? { ...n, content: keep(n.content) } : n];
    });
  const cleaned = keep(input);
  const doc = new Y.Doc();
  try {
    const frag = doc.getXmlFragment(DEFAULT_FIELD);
    frag.insert(0, [pmToY({ type: 'taskRef', attrs: { taskId }, content: cleaned })]);
    sanitizeYDoc(doc, {}, DEFAULT_FIELD);
    return yToPm(frag.get(0) as Y.XmlElement).content ?? [];
  } finally {
    doc.destroy();
  }
}

/** Ids of task lines in a task's stored notes (tests, the connector). */
export const notesTaskIds = (id: string) => [...refIds(parseNotes(rowNotes(id)))];
