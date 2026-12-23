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
//
// Dual-mode (server/platform/db/dual.ts; Postgres migration domain 6): written once, run synchronously by
// server/taskPlacement.ts for code not ported yet (the AI connector) and asynchronously by the task routes. Page
// documents are still edited synchronously through collab.ts (editPageDoc, pageDocState: domain 5), outside the
// row transactions as before.
import * as Y from 'yjs';
import { newId, now } from '../../db.ts';
import { HttpError, atLeast } from '../../access.ts';
import { pageAccess, roleIn, taskVisible } from '../access/core.ts';
import { publish } from '../../events.ts';
import { editPageDoc, pageDocState } from '../../collab.ts';
import { checkAssignee, childIds, getTask, mustEditTask, taskTagIds, unassignOutsiders, updateTask, validate } from './core.ts';
import { findTaskElement, notesMarkdown } from '../../taskNotes.ts';
import { mustTrash, pmToY, trashTasks, yToPm, type PmJson, type TaskTrashed } from './trash.ts';
import { sanitizeYDoc } from '../../sanitizeDoc.ts';
import { DEFAULT_FIELD, boxField, boxGeoms, mainFragment, readingOrder } from '../../../shared/pageDoc.ts';
import { all, first, run, tx, value, type Q } from '../../platform/db/dual.ts';
import type { Task, TaskAudience, TaskPatch } from '../../../shared/types.ts';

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

function* currentLine(t: Task, docs: Docs): Q<Line> {
  if (t.pageId) {
    const doc = docs.get(t.pageId);
    const el = doc && findTaskElement(doc, t.id);
    if (el) return { node: yToPm(el), from: { pageId: t.pageId } };
  }
  if (t.parentId && !t.pageId) {
    const hit = findRef(parseNotes(yield* rowNotes(t.parentId)), t.id);
    if (hit) return { node: structuredClone(hit), from: { parentNotes: t.parentId } };
  }
  const notes = parseNotes(yield* rowNotes(t.id));
  return { node: { type: 'taskRef', attrs: { taskId: t.id }, ...(notes.length ? { content: notes } : {}) }, from: null };
}

function* rowNotes(id: string): Q<string | null | undefined> {
  return yield* value<string | null>('SELECT notes FROM tasks WHERE id = ?', [id]);
}

// ───────── Who may ─────────

/** Throws unless `userId` may take this task from where it is (move, detach). */
function* mustMoveFrom(userId: string, id: string): Q<Task> {
  const t = yield* getTask(id);
  if (!t || !(yield* taskVisible(id, userId))) throw new HttpError(404, 'Task not found');
  if ((yield* first('SELECT 1 FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL', [id]))) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
  if (!atLeast(yield* roleIn(t.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks');
  if (t.pageId) {
    const a = yield* pageAccess(t.pageId, userId);
    if (!a || !a.canEdit || a.trashed) throw new HttpError(403, 'You can’t edit the note this task is in');
  } else yield* mustEditTask(t, userId);
  return t;
}

/**
 * Throws unless `userId` may see this task (a copy's source). On a page they must be able to open it too, since the
 * copy is read from there: taskVisible alone also passes the caller's own locked page that this sign-in hasn't unlocked.
 */
function* mustSee(userId: string, id: string): Q<Task> {
  const t = yield* getTask(id);
  if (!t || !(yield* taskVisible(id, userId)) || (t.pageId && !(yield* pageAccess(t.pageId, userId)))) throw new HttpError(404, 'Task not found');
  if ((yield* first('SELECT 1 FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL', [id]))) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
  return t;
}

/** A target, checked and resolved. */
type Dest =
  | { kind: 'page'; workspaceId: string; pageId: string; box: string | null; index?: number; afterTaskId?: string }
  | { kind: 'parent'; workspaceId: string; parent: Task; placed: boolean; index?: number; afterTaskId?: string }
  | { kind: 'none'; workspaceId: string; audience: TaskAudience; teamId: string | null };

function* mustEditPage(pageId: string, userId: string) {
  const a = yield* pageAccess(pageId, userId);
  if (!a) throw new HttpError(404, 'Page not found');
  if (a.trashed || !a.canEdit) throw new HttpError(403, 'You can’t edit that page');
  if (!atLeast(yield* roleIn(a.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks onto a page');
  return a;
}

function* resolveDest(userId: string, to: PlaceTo, docs: Docs): Q<Dest> {
  if (to.workspaceId) {
    if (!atLeast(yield* roleIn(to.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks there');
    return { kind: 'none', workspaceId: to.workspaceId, audience: 'workspace', teamId: null };
  }
  if (to.parentTaskId) {
    const parent = yield* getTask(to.parentTaskId);
    if (!parent || !(yield* taskVisible(parent.id, userId))) throw new HttpError(404, 'Parent task not found');
    if (parent.parentId) throw new HttpError(400, 'Subtasks cannot have subtasks');
    if ((yield* first('SELECT 1 FROM tasks WHERE id = ? AND occurrence_of IS NOT NULL', [parent.id]))) throw new HttpError(400, 'That is a completed occurrence of a recurring task');
    if (!atLeast(yield* roleIn(parent.workspaceId, userId), 'member')) throw new HttpError(403, 'Only workspace members can move tasks');
    if (parent.pageId) yield* mustEditPage(parent.pageId, userId);
    else yield* mustEditTask(parent, userId);
    const doc = parent.pageId ? docs.get(parent.pageId) : null;
    const placed = !!doc && !!findTaskElement(doc, parent.id);
    if (parent.pageId && !placed) throw new HttpError(409, 'That task’s line isn’t on its page, so there is nowhere to put its subtasks');
    return { kind: 'parent', workspaceId: parent.workspaceId, parent, placed, index: to.index, afterTaskId: to.afterTaskId };
  }
  const pageId = to.pageId!;
  const a = yield* mustEditPage(pageId, userId);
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
function* family(id: string): Q<{ kids: string[]; history: string[] }> {
  const kids = ((yield* all('SELECT id FROM tasks WHERE parent_id = ? AND deleted_at IS NULL AND occurrence_of IS NULL', [id])) as { id: string }[]).map((r) => r.id);
  const roots = [id, ...kids];
  const history = ((yield* all(`SELECT id FROM tasks WHERE occurrence_of IN (${roots.map(() => '?').join(', ')})`, [...roots])) as { id: string }[]).map((r) => r.id);
  return { kids, history };
}

interface RowSnap {
  row: Record<string, unknown>;
  tags: string[];
}
const SNAP_COLS = ['workspace_id', 'page_id', 'box_id', 'parent_id', 'notes', 'audience', 'private_owner_only', 'team_id', 'assignee_id', 'assigned_by', 'checklist_done', 'checklist_total', 'updated_at'];

function* snapshotRows(ids: string[]): Q<RowSnap[]> {
  const out: RowSnap[] = [];
  for (const id of ids) out.push({ row: (yield* first(`SELECT id, ${SNAP_COLS.join(', ')} FROM tasks WHERE id = ?`, [id])) as Record<string, unknown>, tags: yield* taskTagIds(id) });
  return out;
}

function* restoreRows(snaps: RowSnap[]): Q<void> {
  yield* tx(function* () {
    for (const s of snaps) {
      if (!s.row) continue;
      (yield* run(`UPDATE tasks SET ${SNAP_COLS.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`, s.row));
      (yield* run('DELETE FROM task_tags WHERE task_id = ?', [s.row.id]));
      for (const t of s.tags) (yield* run('INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [s.row.id, t]));
    }
  });
}

function* userName(id: string): Q<string> {
  return (yield* value<string>('SELECT name FROM users WHERE id = ?', [id])) ?? 'someone';
}
function* isMemberOf(ws: string, user: string): Q<boolean> {
  return !!(yield* first('SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [ws, user]));
}

/** The tag of `toWs` with the same name as `tagId` (case-insensitive), or null. */
function* sameTag(tagId: string, toWs: string): Q<string | null> {
  return (
    (yield* value<string>('SELECT t2.id FROM tags t1 JOIN tags t2 ON lower(t2.name) = lower(t1.name) WHERE t1.id = ? AND t2.workspace_id = ? ORDER BY t2.id LIMIT 1', [
      tagId,
      toWs,
    ])) ?? null
  );
}

/**
 * Rows going to another workspace: they take its id; an assignee who isn't a member there is cleared, the team dropped,
 * tags matched by name (else dropped). Returns what changed, for the summary toast. Call inside a transaction.
 */
function* changeWorkspace(ids: string[], toWs: string): Q<string[]> {
  const changes = new Set<string>();
  for (const id of ids) {
    const r = (yield* first('SELECT assignee_id AS a, team_id AS team FROM tasks WHERE id = ?', [id])) as { a: string | null; team: string | null };
    if (r.a && !(yield* isMemberOf(toWs, r.a))) {
      changes.add(`Unassigned ${yield* userName(r.a)} (not in that workspace)`);
      (yield* run('UPDATE tasks SET assignee_id = NULL, assigned_by = NULL WHERE id = ?', [id]));
    }
    if (r.team) changes.add('Team removed');
    const tags = yield* taskTagIds(id);
    (yield* run('DELETE FROM task_tags WHERE task_id = ?', [id]));
    for (const tag of tags) {
      const same = yield* sameTag(tag, toWs);
      if (same) (yield* run('INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [id, same]));
      else changes.add(`Tag “${((yield* value('SELECT name FROM tags WHERE id = ?', [tag])) as string | undefined) ?? '?'}” removed`);
    }
    (yield* run(`UPDATE tasks SET workspace_id = @toWs, team_id = NULL,
         audience = CASE WHEN audience = 'team' THEN 'private' ELSE audience END WHERE id = @id`, { toWs, id }));
  }
  return [...changes];
}

/** Who sees a task taken off this page: the workspace only when its notebook is granted to the whole workspace. */
function* detachAudience(pageId: string): Q<TaskAudience> {
  const open = yield* first(
    `SELECT 1 AS x FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebook_grants g ON g.notebook_id = s.notebook_id
     WHERE p.id = ? AND g.principal_kind = 'workspace'`,
    [pageId],
  );
  return open ? 'workspace' : 'private';
}

function* publishTasks(ids: Iterable<string>): Q<void> {
  for (const id of new Set(ids)) {
    const t = yield* getTask(id);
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
export function* moveTasks(userId: string, ids: string[], to: PlaceTo): Q<MoveResult> {
  const docs = new Docs();
  try {
    const tasks: Task[] = [];
    for (const id of ids) tasks.push(yield* mustMoveFrom(userId, id));
    const dest = yield* resolveDest(userId, to, docs);
    const listed = new Set(ids);
    const tops = tasks.filter((t) => !(t.parentId && listed.has(t.parentId)));
    const families = new Map<string, { kids: string[]; history: string[] }>();
    for (const t of tops) families.set(t.id, yield* family(t.id));
    const moving = new Set(tops.flatMap((t) => [t.id, ...families.get(t.id)!.kids]));
    if (dest.kind === 'parent') {
      if (moving.has(dest.parent.id)) throw new HttpError(400, 'A task can’t go into its own notes');
      for (const t of tops) if (families.get(t.id)!.kids.length) throw new HttpError(400, 'A task with subtasks cannot become a subtask');
    }
    if (dest.kind !== 'none' && dest.afterTaskId && moving.has(dest.afterTaskId)) throw new HttpError(400, 'Put them after a task that isn’t moving');
    const lines: { task: Task; line: Line }[] = [];
    for (const t of tops) lines.push({ task: t, line: yield* currentLine(t, docs) });
    const target = destPage(dest);
    const allIds = tops.flatMap((t) => [t.id, ...families.get(t.id)!.kids, ...families.get(t.id)!.history]);
    const parentNotesOwners = lines.flatMap((l) => (l.line.from && 'parentNotes' in l.line.from ? [l.line.from.parentNotes] : []));
    const snaps = yield* snapshotRows([...allIds, ...parentNotesOwners, ...(dest.kind === 'parent' ? [dest.parent.id] : [])]);
    const changes: string[] = [];
    const left = new Map<string, string[]>(); // old workspace → ids that left it
    const ts = now();
    yield* tx(function* () {
      for (const { task, line } of lines) {
        const fam = families.get(task.id)!;
        const rows = [task.id, ...fam.kids, ...fam.history];
        if (line.from && 'parentNotes' in line.from) {
          const owner = line.from.parentNotes;
          (yield* run('UPDATE tasks SET notes = ? WHERE id = ?', [notesValue(withoutRef(parseNotes(yield* rowNotes(owner)), task.id)), owner]));
        }
        if (task.workspaceId !== dest.workspaceId) {
          changes.push(...(yield* changeWorkspace(rows, dest.workspaceId)));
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
          const parent = task.parentId ? yield* getTask(task.parentId) : null;
          audience = task.pageId ? yield* detachAudience(task.pageId) : (parent?.audience ?? task.audience ?? 'workspace');
          if (audience === 'team') {
            const team = parent && !task.pageId ? parent.teamId : task.teamId;
            if (team && task.workspaceId === dest.workspaceId) teamId = team;
            else audience = 'private';
          }
        }
        for (const id of rows)
          yield* run(
            `UPDATE tasks SET page_id = @pageId, box_id = @box, audience = @audience, private_owner_only = @priv,
               team_id = CASE WHEN @setTeam THEN @teamId ELSE team_id END, updated_at = @ts WHERE id = @id`,
            { id, pageId, box, audience, priv: audience === 'workspace' ? 0 : 1, setTeam: teamId !== undefined ? 1 : 0, teamId: teamId ?? null, ts },
          );
        // Its notes travel in its line (onto the page, or into the parent's notes), so none stay on the row; off any
        // page, they go onto the row (as a detach).
        const own = line.node.content ?? [];
        (yield* run('UPDATE tasks SET parent_id = ?, notes = ? WHERE id = ?', [parentId, dest.kind === 'none' ? notesValue(own) : null, task.id]));
        const c = checklistCols(own);
        (yield* run('UPDATE tasks SET checklist_done = ?, checklist_total = ? WHERE id = ?', [c.done, c.total, task.id]));
      }
      // Into a parent without a line: the lines go into its notes on the row.
      if (dest.kind === 'parent' && !dest.placed) {
        const cur = parseNotes(yield* rowNotes(dest.parent.id));
        (yield* run('UPDATE tasks SET notes = ? WHERE id = ?', [notesValue(insertInto(cur, lines.map((l) => l.line.node), dest.index, dest.afterTaskId)), dest.parent.id]));
      }
    });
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
      yield* restoreRows(snaps);
      throw e;
    }
    for (const [ws, rows] of left) publishLeft(rows, ws);
    // An assignee who had the task only through its old page's share can't keep it.
    yield* unassignOutsiders(`t.id IN (${allIds.map(() => '?').join(', ')})`, ...allIds);
    yield* publishTasks([...allIds, ...(dest.kind === 'parent' ? [dest.parent.id] : []), ...parentNotesOwners]);
    touchTree([dest.workspaceId, ...tasks.map((t) => t.workspaceId)]);
    const out: Task[] = [];
    for (const t of tops) out.push((yield* getTask(t.id))!);
    return { tasks: out, changes: [...new Set(changes)] };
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
export function* detachTasks(userId: string, ids: string[]): Q<Task[]> {
  const docs = new Docs();
  try {
    const tasks: Task[] = [];
    for (const id of ids) tasks.push(yield* mustMoveFrom(userId, id));
    const listed = new Set(ids);
    const tops = tasks.filter((t) => !(t.parentId && listed.has(t.parentId)) && (t.pageId || t.parentId));
    const families = new Map<string, { kids: string[]; history: string[] }>();
    for (const t of tops) families.set(t.id, yield* family(t.id));
    const lines: { task: Task; line: Line }[] = [];
    for (const t of tops) lines.push({ task: t, line: yield* currentLine(t, docs) });
    const allIds = tops.flatMap((t) => [t.id, ...families.get(t.id)!.kids, ...families.get(t.id)!.history]);
    const parentNotesOwners = lines.flatMap((l) => (l.line.from && 'parentNotes' in l.line.from ? [l.line.from.parentNotes] : []));
    const snaps = yield* snapshotRows([...allIds, ...parentNotesOwners]);
    const ts = now();
    yield* tx(function* () {
      for (const { task, line } of lines) {
        const fam = families.get(task.id)!;
        let audience: TaskAudience;
        let teamId: string | null = task.teamId;
        if (task.pageId) audience = yield* detachAudience(task.pageId);
        else {
          const parent = task.parentId ? yield* getTask(task.parentId) : null;
          audience = parent?.audience ?? task.audience ?? 'workspace';
          if (audience === 'team') teamId = parent?.teamId ?? teamId;
        }
        if (audience === 'team' && !teamId) audience = 'private';
        if (line.from && 'parentNotes' in line.from) {
          const owner = line.from.parentNotes;
          (yield* run('UPDATE tasks SET notes = ? WHERE id = ?', [notesValue(withoutRef(parseNotes(yield* rowNotes(owner)), task.id)), owner]));
        }
        for (const id of [task.id, ...fam.kids, ...fam.history])
          yield* run(
            'UPDATE tasks SET page_id = NULL, box_id = NULL, audience = @audience, private_owner_only = @priv, team_id = @teamId, updated_at = @ts WHERE id = @id',
            { id, audience, priv: audience === 'workspace' ? 0 : 1, teamId: id === task.id || audience === 'team' ? teamId : ((yield* getTask(id))?.teamId ?? null), ts },
          );
        (yield* run('UPDATE tasks SET parent_id = NULL, notes = ? WHERE id = ?', [notesValue(line.node.content), task.id]));
      }
    });
    try {
      const sources = new Map<string, string[]>();
      for (const l of lines) if (l.line.from && 'pageId' in l.line.from) sources.set(l.line.from.pageId, [...(sources.get(l.line.from.pageId) ?? []), l.task.id]);
      for (const [pageId, lineIds] of sources) editPageDoc(pageId, (doc) => removeLines(doc, lineIds));
    } catch (e) {
      yield* restoreRows(snaps);
      throw e;
    }
    if (allIds.length) yield* unassignOutsiders(`t.id IN (${allIds.map(() => '?').join(', ')})`, ...allIds);
    yield* publishTasks([...allIds, ...parentNotesOwners]);
    touchTree(tasks.map((t) => t.workspaceId));
    const out: Task[] = [];
    for (const t of tasks) out.push((yield* getTask(t.id))!);
    return out;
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
export function* duplicateTasks(userId: string, ids: string[], opts: { subtasks?: boolean; to?: PlaceTo } = {}): Q<DuplicateResult> {
  const withSubtasks = opts.subtasks !== false;
  const docs = new Docs();
  try {
    const sources: Task[] = [];
    for (const id of ids) sources.push(yield* mustSee(userId, id));
    const listed = new Set(ids);
    const tops = sources.filter((t) => !(withSubtasks && t.parentId && listed.has(t.parentId)));
    const shared = opts.to ? yield* resolveDest(userId, opts.to, docs) : null;
    const plans: { src: Task; dest: Dest; kids: string[]; map: Map<string, string>; line: PmJson }[] = [];
    for (const t of tops) {
      let dest: Dest;
      if (shared) dest = shared;
      else if (t.parentId) dest = yield* resolveDest(userId, { parentTaskId: t.parentId, afterTaskId: t.id }, docs);
      else if (t.pageId && docs.get(t.pageId) && findTaskElement(docs.get(t.pageId)!, t.id)) dest = yield* resolveDest(userId, { pageId: t.pageId, boxId: t.boxId ?? undefined, afterTaskId: t.id }, docs);
      else if (t.pageId) dest = yield* resolveDest(userId, { pageId: t.pageId }, docs);
      else {
        if (!atLeast(yield* roleIn(t.workspaceId, userId), 'member')) throw new HttpError(403, 'You do not have permission to do that');
        dest = { kind: 'none', workspaceId: t.workspaceId, audience: t.audience ?? 'workspace', teamId: t.teamId };
      }
      if (dest.kind === 'parent' && withSubtasks && (yield* childIds(t.id)).length) throw new HttpError(400, 'A task with subtasks cannot become a subtask');
      if (dest.kind === 'parent' && dest.parent.id === t.id) throw new HttpError(400, 'A task can’t go into its own notes');
      const kids = withSubtasks ? (yield* family(t.id)).kids : [];
      const map = new Map<string, string>([[t.id, newId()], ...kids.map((k) => [k, newId()] as [string, string])]);
      const line = (yield* currentLine(t, docs)).node;
      const copyLine = remapRefs([line], map)[0];
      plans.push({ src: t, dest, kids, map, line: copyLine });
    }
    const changes = new Set<string>();
    const created: string[] = [];
    const ts = now();
    yield* tx(function* () {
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
        const insert = function* (src: Task, id: string, parent: string | null, notes: PmJson[] | null, checklist: PmJson[]): Q<void> {
          const sameWs = src.workspaceId === dest.workspaceId;
          let assignee = src.assigneeId;
          if (assignee && !(yield* isMemberOf(dest.workspaceId, assignee))) {
            changes.add(`Unassigned ${yield* userName(assignee)} (not in that workspace)`);
            assignee = null;
          }
          const team = sameWs ? (audience === 'team' ? teamId : src.teamId) : audience === 'team' ? teamId : null;
          if (!sameWs && src.teamId) changes.add('Team removed');
          const aud = audience === 'team' && !team ? 'private' : audience;
          const c = checklistCols(checklist);
          (yield* run(`INSERT INTO tasks (id, workspace_id, title, description, priority, due_date, due_time, recurrence, assignee_id, assigned_by,
               team_id, created_by, page_id, box_id, parent_id, private_owner_only, audience, notes, copied_from, checklist_done, checklist_total,
               created_at, updated_at)
             VALUES (@id, @ws, @title, @description, @priority, @dueDate, @dueTime, @recurrence, @assignee, @assignedBy,
               @team, @userId, @pageId, @box, @parent, @priv, @aud, @notes, @from, @done, @total, @ts, @ts)`, {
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
          }));
          for (const tag of src.tagIds) {
            const t2 = sameWs ? tag : yield* sameTag(tag, dest.workspaceId);
            if (t2) (yield* run('INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [id, t2]));
            else changes.add(`Tag “${((yield* value('SELECT name FROM tags WHERE id = ?', [tag])) as string | undefined) ?? '?'}” removed`);
          }
          created.push(id);
        };
        const own = p.line.content ?? [];
        const topId = p.map.get(p.src.id)!;
        yield* insert(p.src, topId, parentId, onPageLine || intoParentNotes ? null : own, own);
        for (const k of p.kids) {
          const kt = yield* getTask(k);
          if (!kt) continue;
          const kidNode = findRef(own, p.map.get(k)!);
          // A subtask with a line has its notes in it (inside the copy's line); one without keeps its own on its row.
          const rowOwn = kidNode ? null : parseNotes(yield* rowNotes(k));
          yield* insert(kt, p.map.get(k)!, topId, rowOwn, kidNode?.content ?? rowOwn ?? []);
        }
        if (intoParentNotes && dest.kind === 'parent') {
          const cur = parseNotes(yield* rowNotes(dest.parent.id));
          (yield* run('UPDATE tasks SET notes = ? WHERE id = ?', [notesValue(insertInto(cur, [p.line], dest.index, dest.afterTaskId)), dest.parent.id]));
        }
      }
    });
    try {
      for (const p of plans) {
        const target = destPage(p.dest);
        if (target) editPageDoc(target.pageId, (doc) => placeLines(doc, p.dest, [p.line]));
      }
    } catch (e) {
      yield* tx(function* () {
        for (const id of [...created].reverse()) (yield* run('DELETE FROM tasks WHERE id = ?', [id]));
      });
      throw e;
    }
    yield* publishTasks([...created, ...plans.flatMap((p) => (p.dest.kind === 'parent' ? [p.dest.parent.id] : []))]);
    touchTree(plans.map((p) => p.dest.workspaceId));
    const idMap: Record<string, string> = {};
    for (const p of plans) for (const [a, b] of p.map) if (created.includes(b)) idMap[a] = b;
    const out: Task[] = [];
    for (const p of plans) out.push((yield* getTask(p.map.get(p.src.id)!))!);
    return { tasks: out, ids: idMap, changes: [...changes] };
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
  /**
   * With `partial: true` (complete, reopen, set, delete): the tasks left unchanged and why. view-only: the caller can't
   * edit it (viewer in its workspace, or a view-only note); not-found: gone or not visible; invalid: the change doesn't
   * apply to it (a completed occurrence of a recurring task, a tag or team of another workspace, …).
   */
  skipped?: { id: string; reason: 'view-only' | 'not-found' | 'invalid'; message: string }[];
}

const skipReason = (e: unknown): 'view-only' | 'not-found' | 'invalid' | null =>
  e instanceof HttpError ? (e.status === 403 ? 'view-only' : e.status === 404 ? 'not-found' : e.status === 400 ? 'invalid' : null) : null;

/**
 * `partial`: check each task as the action would (in its own workspace, with the caller's role and grants there) and
 * split off the ones that would fail. The rest then run all or nothing as usual.
 */
function* splitEditable(userId: string, ids: string[], action: BatchAction, patch: TaskPatch | null): Q<{ ok: string[]; skipped: NonNullable<BatchResult['skipped']> }> {
  const ok: string[] = [];
  const skipped: NonNullable<BatchResult['skipped']> = [];
  for (const id of ids) {
    try {
      if (action === 'delete') yield* mustTrash(userId, id);
      else {
        const task = yield* getTask(id);
        if (!task || !(yield* taskVisible(id, userId))) throw new HttpError(404, 'Task not found');
        const member = yield* mustEditTask(task, userId, patch ?? undefined);
        if (patch && !member && (patch.teamId !== undefined || patch.tagIds !== undefined)) throw new HttpError(400, 'Teams and tags are for workspace members');
        if (patch) {
          yield* validate(patch, task.workspaceId);
          if (patch.assigneeId !== undefined) yield* checkAssignee(patch.assigneeId, task.workspaceId, task.pageId, member);
          if (yield* foreignTags(task.workspaceId, patch)) throw new HttpError(400, 'That tag is in another workspace');
        }
      }
      ok.push(id);
    } catch (e) {
      const reason = skipReason(e);
      if (!reason) throw e;
      skipped.push({ id, reason, message: (e as Error).message });
    }
  }
  return { ok, skipped };
}

/** Does the patch name a tag that isn't in this workspace? (Teams: validate.) */
function* foreignTags(wsId: string, patch: TaskPatch): Q<boolean> {
  for (const tag of Array.isArray(patch.tagIds) ? patch.tagIds : [])
    if (typeof tag === 'string' && !(yield* first('SELECT 1 AS x FROM tags WHERE id = ? AND workspace_id = ?', [tag, wsId]))) return true;
  return false;
}

/**
 * One request from the bulk bar, all or nothing: every task is checked (and, for field changes, changed inside one
 * transaction) before anything is kept; if one fails, nothing changes and nothing is sent to other clients.
 */
/**
 * `hold` runs the bulk field change with events held back until it commits (events.holdEvents). It is the caller's:
 * holding is synchronous today (events.ts, not ported yet), so the sync entry point passes holdEvents and the async
 * one runs that step synchronously (server/data/tasks/repo.ts).
 */
export function* batchTasks(userId: string, body: Record<string, unknown>, setMany: (ids: string[], patch: TaskPatch) => Q<Task[]>): Q<BatchResult> {
  const action = body.action as BatchAction;
  if (!BATCH_ACTIONS.includes(action)) throw new HttpError(400, `action must be one of ${BATCH_ACTIONS.join(', ')}`);
  const ids = parseIds(body.ids);
  // partial (tasks across workspaces, docs/rewrite/tasks-workspaces-calendar.md §4): tasks the caller can't change are
  // skipped and listed instead of failing the whole request. Only for complete, reopen, set and delete.
  const partial = body.partial === true;
  if (partial && !['complete', 'reopen', 'set', 'delete'].includes(action)) throw new HttpError(400, 'partial works with complete, reopen, set and delete');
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
      if (!partial) return { action, tasks: yield* setMany(ids, patch) };
      const { ok, skipped } = yield* splitEditable(userId, ids, action, patch);
      return { action, tasks: ok.length ? yield* setMany(ok, patch) : [], skipped };
    }
    case 'move': {
      const r = yield* moveTasks(userId, ids, parseTo(body.to));
      return { action, tasks: r.tasks, changes: r.changes };
    }
    case 'detach':
      return { action, tasks: yield* detachTasks(userId, ids) };
    case 'delete': {
      if (!partial) return { action, tasks: [], trash: yield* trashTasks(userId, ids) };
      const { ok, skipped } = yield* splitEditable(userId, ids, action, null);
      return { action, tasks: [], trash: ok.length ? yield* trashTasks(userId, ok) : [], skipped };
    }
    case 'duplicate': {
      const r = yield* duplicateTasks(userId, ids, { subtasks: body.subtasks !== false, to: body.to ? parseTo(body.to) : undefined });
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

/** The bulk "set" step: every task changed inside one transaction (all or nothing). */
export function* updateMany(userId: string, ids: string[], patch: TaskPatch): Q<Task[]> {
  return yield* tx(function* () {
    const out: Task[] = [];
    for (const id of ids) out.push(yield* updateTask(userId, id, patch));
    return out;
  });
}

/** A task's notes, wherever they are. The caller has checked the task is visible. */
export function* readTaskNotes(userId: string, task: Task): Q<TaskNotes> {
  const docs = new Docs();
  try {
    if (task.pageId) {
      if (!(yield* pageAccess(task.pageId, userId))) return { markdown: '', notes: [], placed: true };
      const doc = docs.get(task.pageId);
      const el = doc && findTaskElement(doc, task.id);
      if (el) return { markdown: notesMarkdown(el, () => null), notes: yToPm(el).content ?? [], placed: true };
    }
    const line = yield* currentLine(task, docs);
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
export function* writeTaskNotes(userId: string, id: string, input: unknown): Q<TaskNotes> {
  const task = yield* getTask(id);
  if (!task || !(yield* taskVisible(id, userId))) throw new HttpError(404, 'Task not found');
  yield* mustEditTask(task, userId);
  // On a page (with its line there, or about to get it: clients create a task before inserting its line), its notes
  // belong in the page.
  if (task.pageId) throw new HttpError(409, 'This task is on a page: edit its notes there');
  if (!Array.isArray(input) || input.length > 2000) throw new HttpError(400, 'notes must be a list of nodes');
  if (JSON.stringify(input).length > MAX_NOTES_BYTES) throw new HttpError(413, 'Those notes are too long');
  const docs = new Docs();
  let notes: PmJson[];
  try {
    const line = yield* currentLine(task, docs);
    // Only its own subtasks may have lines in its notes, once each.
    const own = new Set(yield* childIds(id));
    notes = cleanNotes(id, input as PmJson[], (rid) => (own.has(rid) ? rid : null));
    const c = checklistCols(notes);
    yield* tx(function* () {
      if (line.from && 'parentNotes' in line.from) {
        const owner = line.from.parentNotes;
        (yield* run('UPDATE tasks SET notes = ? WHERE id = ?', [notesValue(withRefContent(parseNotes(yield* rowNotes(owner)), id, notes)), owner]));
      } else (yield* run('UPDATE tasks SET notes = ? WHERE id = ?', [notesValue(notes), id]));
      (yield* run('UPDATE tasks SET checklist_done = ?, checklist_total = ?, updated_at = ? WHERE id = ?', [c.done, c.total, now(), id]));
    });
  } finally {
    docs.destroy();
  }
  yield* publishTasks([id]);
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
export function* notesTaskIds(id: string): Q<string[]> {
  return [...refIds(parseNotes(yield* rowNotes(id)))];
}
