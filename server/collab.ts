// Real-time collaborative editing: a Yjs sync server speaking the y-websocket
// protocol. One shared Y.Doc per page, persisted to SQLite (debounced), with
// per-connection permission checks (viewers receive updates but can't send them).
// The SQL is in server/data/pages/core.ts (dual-mode, Postgres migration domain 5); this module runs it
// synchronously, so saves keep their timing (one synchronous run each, never two in flight for a page).
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { DEFAULT_FIELD, INK_KEY, adoptDefaultContent, convertPageDoc, hasStrayDefault, dropInvalidInk, inkSearchText, isStrokeValue, isContentField, mainFragment, observePageContent, pageFragments, upgradePageDoc } from '../shared/pageDoc.ts';
import { dropInvalidPrintouts } from '../shared/printout.ts';
import crypto from 'node:crypto';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import * as store from './data/pages/core.ts';
import { authenticateUpgrade, reauthenticate } from './identity/authenticate.ts';
import { untilMs, watchSocketSession } from './identity/sessions.ts';
import { onAccessChange, pageAccess, taskVisible } from './access.ts';
import { runAsViewer } from './viewer.ts';
import { keepUnlocked } from './data/locks/repo.ts';
import { withAccountScope } from './data/db.ts';
import { canMoveTask, syncPageTasks } from './tasks.ts';
import { publish } from './events.ts';
import { log } from './log.ts';
import { snapshot } from './versions.ts';

// Notes under a task: subtask parents and checklist counts follow the page (server/taskNotes.ts).
import { placePageTasks, setChecklistCounts } from './tasks.ts';
import { taskPlaces } from './taskNotes.ts';

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const SAVE_DEBOUNCE_MS = 1000;
const SAVE_RETRY_MS = 5000;
/**
 * Largest single message accepted on /collab. Normal typing sends bytes to a
 * few KB; pasting a long document or syncing a page edited offline can reach
 * hundreds of KB. Anything bigger is refused (close 1009) rather than applied,
 * so one client can't bloat a page for everyone. Images are uploads, not inline.
 */
export const MAX_SYNC_MESSAGE_BYTES = 4 * 1024 * 1024;
/** Presence (cursor, name, colour) is tiny; cap it hard. */
export const MAX_AWARENESS_MESSAGE_BYTES = 64 * 1024;
/** Save at least this often while people keep typing (the debounce alone would wait for a pause). */
const SAVE_MAX_WAIT_MS = 5000;

/**
 * @tiptap/y-tiptap 3.0.x kept a "position migration" record in a root map per edited fragment
 * for every structural edit (a paste, a list indent, a drag) and never removed them: on some
 * pages they were 90% of the doc (4.6 MB for 240 KB of text). 3.1+ stops writing them and
 * clears the maps; the server clears them too, for clients that haven't updated yet and for
 * pages nobody has opened since. Cleared entries leave only small tombstones.
 */
const POSITION_MIGRATIONS = '__tiptap_position_migrations:';

/** Empties every leftover position-migration map in the doc. Returns how many entries it removed. */
export function clearPositionMigrations(doc: Y.Doc): number {
  const stores: Y.Map<unknown>[] = [];
  doc.share.forEach((_type, name) => {
    if (!name.startsWith(POSITION_MIGRATIONS)) return;
    const store = doc.getMap(name);
    if (store.size) stores.push(store);
  });
  let removed = 0;
  if (stores.length) {
    doc.transact(() => {
      for (const store of stores) {
        removed += store.size;
        store.clear();
      }
    }, clearPositionMigrations);
  }
  return removed;
}


/**
 * Page content must be a tree of Y.XmlElement / Y.XmlText only, nested sanely. A client can send a
 * hand-built update with a Y.Map, Y.Array or Y.Text inside a content fragment or an element, or
 * thousands of levels of nesting: the server copes, but every editor that opens the page then
 * crashes in its renderer. The room removes such nodes in a follow-up transaction, so everyone converges.
 */
export const MAX_NODE_DEPTH = 64;
const SANITIZE_ORIGIN = Symbol('sanitize');
type AnyType = Y.AbstractType<any>;

const isXmlNode = (t: AnyType) => t instanceof Y.XmlElement || t instanceof Y.XmlText;
const typeOf = (item: Y.Item): AnyType | null => (!item.deleted && item.content instanceof Y.ContentType ? (item.content.type as AnyType) : null);
const contentRoots = (doc: Y.Doc) => {
  const roots = new Set<AnyType>();
  doc.share.forEach((t, name) => isContentField(name) && roots.add(t as AnyType));
  return roots;
};

/**
 * Checks `type`'s children (all of them, or only those `only` accepts), queuing bad ones in `bad`
 * and valid element children in `stack` (with their depth) to be swept in full.
 */
function checkChildren(type: AnyType, depth: number, bad: Y.Item[], stack: [AnyType, number][], only?: (i: Y.Item) => boolean) {
  for (let i = type._start; i; i = i.right) {
    if (i.deleted || (only && !only(i))) continue;
    const t = typeOf(i);
    if (!t) continue;
    if (!isXmlNode(t) || (t instanceof Y.XmlElement && depth + 1 > MAX_NODE_DEPTH)) bad.push(i);
    else if (t instanceof Y.XmlElement) stack.push([t, depth + 1]);
  }
}
/** Attribute values must be plain values too: queue any that is a Yjs type. */
function checkAttrs(type: AnyType, bad: Y.Item[], keys?: Iterable<string | null>) {
  const items = keys ? [...keys].map((k) => (k === null ? undefined : type._map.get(k))) : [...type._map.values()];
  for (const i of items) if (i && typeOf(i)) bad.push(i);
}
function drain(stack: [AnyType, number][], bad: Y.Item[]) {
  while (stack.length) {
    const [t, d] = stack.pop()!;
    checkChildren(t, d, bad, stack);
    checkAttrs(t, bad);
  }
}
function removeBad(doc: Y.Doc, bad: Y.Item[]): number {
  if (!bad.length) return 0;
  doc.transact((tr) => bad.forEach((i) => i.delete(tr)), SANITIZE_ORIGIN);
  return bad.length;
}

/** Full walk of every content fragment (a stored page, on room load). Returns how many nodes it removed. */
export function sanitizePageDoc(doc: Y.Doc): number {
  const bad: Y.Item[] = [];
  const stack: [AnyType, number][] = [];
  for (const root of contentRoots(doc)) stack.push([root, 0]);
  drain(stack, bad);
  // Ink entries must be stroke blobs (docs/PLAN_INK.md); live edits are checked in findOffenders.
  return removeBad(doc, bad) + dropInvalidInk(doc, SANITIZE_ORIGIN) + dropInvalidPrintouts(doc, SANITIZE_ORIGIN);
}

/** How many XmlElements `type` is nested in inside a content fragment (0 for the fragment itself); -1 if it is not in one. */
function depthIn(type: AnyType, roots: Set<AnyType>): number {
  let d = 0;
  for (let t: AnyType = type; ; ) {
    if (roots.has(t)) return d;
    const item = t._item;
    if (!item || !item.parent) return -1;
    if (t instanceof Y.XmlElement) d++;
    t = item.parent as AnyType;
  }
}

/**
 * Finds what a transaction put wrongly into page content, looking only at the types it changed
 * directly (typing in a paragraph changes just its text, which can hold no nodes).
 */
function findOffenders(doc: Y.Doc, tr: Y.Transaction): Y.Item[] {
  const bad: Y.Item[] = [];
  const stack: [AnyType, number][] = [];
  let roots: Set<AnyType> | null = null;
  const added = (i: Y.Item) => i.id.clock >= (tr.beforeState.get(i.id.client) ?? 0);
  for (const [type, keys] of tr.changed) {
    if (type instanceof Y.XmlText) continue;
    // Ink entries a client set must be stroke blobs of a sane size (a newer app's blob format is kept: its
    // version is the blob's business). Deleting strokes is always fine.
    if (type === doc.share.get(INK_KEY)) {
      for (const k of keys) {
        const i = k === null ? undefined : (type as AnyType)._map.get(k);
        if (i && !i.deleted && added(i) && !isStrokeValue((i.content as { getContent(): unknown[] }).getContent()[0])) bad.push(i);
      }
      continue;
    }
    roots ??= contentRoots(doc);
    const depth = depthIn(type as AnyType, roots);
    if (depth < 0) continue;
    checkChildren(type as AnyType, depth, bad, stack, added);
    if ([...keys].some((k) => k !== null)) checkAttrs(type as AnyType, bad, keys);
  }
  drain(stack, bad);
  return bad;
}

/** Sync timings for /admin/metrics: the collab socket is not part of the request log. */
const syncMetrics = { updates: 0, updateBytes: 0, applyMs: 0, applyMaxMs: 0, saves: 0, saveMs: 0, saveMaxMs: 0, docMaxBytes: 0, migrationsCleared: 0, nodesRemoved: 0 };
const ms = (start: bigint) => Number(process.hrtime.bigint() - start) / 1e6;

interface Room {
  pageId: string;
  workspaceId: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<WebSocket, Set<number>>; // socket -> awareness client ids it controls
  saveTimer: NodeJS.Timeout | null;
  /** When the oldest unsaved change arrived (0 = nothing pending). */
  dirtySince: number;
  lastEditor: string | null;
  /** Everyone who sent an edit since the last save (the activity feed and Catch up's "seen on edit"). */
  editors: Set<string>;
  /** People @mentioned in the doc as last saved; only new mentions notify. */
  mentioned: Set<string>;
  /** Who inserted each mention since the last save (mentioned user → the user whose socket sent it). */
  mentionAuthors: Map<string, string>;
  /** Who put each task reference into the doc since the last save (task id → user ids), see syncPageTasks. */
  taskAuthors: Map<string, Set<string>>;
  /** A client update that put invalid nodes in the page: held back until its cleanup is ready (see getRoom). */
  held: Uint8Array | null;
  /** Which task each task block sat under at the last save (server/taskNotes.ts): only changes since then set subtask parents. */
  taskPlaces: Map<string, string | null>;
  sanitizing: boolean;
}

const rooms = new Map<string, Room>();

/** Set by server/notifications.ts: called with people newly @mentioned when a page is saved, grouped by who added them (null = unknown). */
let pageMentionHook: ((pageId: string, workspaceId: string, userIds: string[], actorId: string | null) => void) | null = null;
export function onPageMentions(fn: typeof pageMentionHook) {
  pageMentionHook = fn;
}

/**
 * Called after a page's content is saved, with who edited it last and everyone who edited it since the previous save
 * (the activity feed, Catch up).
 */
type PageSavedHook = (pageId: string, actorId: string | null, editors: string[]) => void;
const pageSavedHooks: PageSavedHook[] = [];
export function onPageSaved(fn: PageSavedHook) {
  pageSavedHooks.push(fn);
}

/**
 * Called once per new Yjs client on a page, with the user whose socket created it (Catch up: highlights leave out
 * your own edits). Only clients whose first update (clock 0) arrives on a socket are attributed, and only from each
 * socket's first update, so it costs one decode per editing session.
 */
type PageClientHook = (pageId: string, workspaceId: string, clientId: number, userId: string) => void;
let pageClientHook: PageClientHook | null = null;
export function onPageClient(fn: PageClientHook | null) {
  pageClientHook = fn;
}
const clientChecked = new WeakSet<WebSocket>();

/** Who is on each socket, until when their token is valid, and whether they may edit. */
interface ConnAuth {
  userId: string;
  expiresAt: number;
  canEdit: boolean;
  /** A workspace member. False for someone editing through a page share from outside it (#98): see guardPageTasks. */
  member: boolean;
  /** The sign-in behind the socket: a locked page (server/locks.ts) stays open only while it is unlocked. */
  sid: string | null;
  /** The page is locked (by this user): edits keep the unlock alive. */
  locked: boolean;
  lastKeepAlive: number;
}
const connAuth = new WeakMap<WebSocket, ConnAuth>();
const REVALIDATE_MS = 30_000;

/**
 * Re-check every open collab socket: close it with 4401 when its access token
 * has expired (the client refreshes and reconnects) and with 4403 when the
 * user lost access to the page; pick up edit/view-only changes.
 */
export function revalidateCollab() {
  const t = Date.now();
  for (const room of rooms.values()) {
    for (const conn of [...room.conns.keys()]) {
      const a = connAuth.get(conn);
      if (!a) continue;
      if (t >= a.expiresAt) {
        revoke(conn, a, 4401, 'Token expired');
        continue;
      }
      const access = runAsViewer({ userId: a.userId, sid: a.sid }, () => pageAccess(room.pageId, a.userId));
      if (!access) revoke(conn, a, 4403, 'Access revoked');
      else {
        a.canEdit = access.canEdit;
        a.member = access.member;
        a.locked = !!access.locked;
      }
    }
  }
}
/** Stop accepting edits from this socket now, ask it to close, and cut it off if it doesn't. */
function revoke(conn: WebSocket, a: ConnAuth, code: number, reason: string) {
  a.canEdit = false;
  a.expiresAt = 0;
  conn.close(code, reason);
  setTimeout(() => conn.readyState !== WebSocket.CLOSED && conn.terminate(), 2000).unref();
}

onAccessChange(revalidateCollab);
setInterval(revalidateCollab, REVALIDATE_MS).unref();

/**
 * Task references removed by someone outside the workspace, per page, waiting to be checked
 * (see guardPageTasks). Saves don't take these tasks off the page meanwhile.
 */
const guarded = new Map<string, Set<string>>();
/** How long a removed reference waits for the task's own delete to land before it is put back. */
export const TASK_GUARD_MS = 1500;

/**
 * Someone outside the workspace may edit a page shared with them, and the tasks on it, but may
 * not move tasks off the page into the workspace (#98 follow-up). Removing a task's reference
 * from the doc would do that when the page is saved (syncPageTasks detaches it). So references
 * such a socket removes to tasks living on this page are held: if the task is deleted (the
 * editor deletes it over REST as it removes the reference) nothing more happens; if it still
 * exists after TASK_GUARD_MS and is still missing from the doc, its reference is put back at
 * the end of the page's first box. References they add only attach tasks whoever added them
 * may move (canMoveTask: members only), so they can't pull tasks in either. `before` is the
 * page's task references before the update.
 */
function guardPageTasks(room: Room, before: Set<string>) {
  const after = extractPage(room.doc).taskIds;
  const removed = [...before].filter((id) => !after.has(id));
  if (!removed.length) return;
  const onPage = (id: string, pageId: string) => runSync(db, store.taskLivesOnPage(id, pageId));
  const hold = removed.filter((id) => onPage(id, room.pageId));
  if (!hold.length) return;
  const pageId = room.pageId;
  let set = guarded.get(pageId);
  if (!set) guarded.set(pageId, (set = new Set()));
  for (const id of hold) set.add(id);
  setTimeout(() => {
    const s = guarded.get(pageId);
    for (const id of hold) s?.delete(id);
    if (s && !s.size) guarded.delete(pageId);
    const restore = hold.filter((id) => onPage(id, pageId));
    if (!restore.length) return;
    editPageDoc(pageId, (doc) => {
      const present = extractPage(doc).taskIds;
      const missing = restore.filter((id) => !present.has(id));
      if (!missing.length) return;
      mainFragment(doc).push(
        missing.map((id) => {
          const el = new Y.XmlElement('taskRef');
          el.setAttribute('taskId', id);
          return el;
        }),
      );
    });
  }, TASK_GUARD_MS).unref();
}

/** Text, task references and mentions of a whole page: every fragment (all canvas boxes) in reading order. */
export function extractPage(doc: Y.Doc): { text: string; taskIds: Set<string>; mentionIds: Set<string> } {
  const taskIds = new Set<string>();
  const mentionIds = new Set<string>();
  const texts: string[] = [];
  for (const frag of pageFragments(doc)) {
    const r = extractDoc(frag);
    r.taskIds.forEach((id) => taskIds.add(id));
    r.mentionIds.forEach((id) => mentionIds.add(id));
    if (r.text) texts.push(r.text);
  }
  // Handwriting is searchable through its recognised text (empty until PLAN_INK phase I7). Ink holds no tasks or mentions.
  const ink = inkSearchText(doc);
  if (ink) texts.push(ink);
  return { text: texts.join('\n\n'), taskIds, mentionIds };
}

/** Walk a ProseMirror-shaped Y.XmlFragment and collect plain text and task references. */
export function extractDoc(fragment: Y.XmlFragment): { text: string; taskIds: Set<string>; mentionIds: Set<string> } {
  const taskIds = new Set<string>();
  const mentionIds = new Set<string>();
  const parts: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment) => {
    // A client can put any Yjs type (a Y.Map, Y.Array, Y.Text) in a fragment with a hand-built update. Skip those:
    // walking one threw out of the save timer and took the server down.
    if (!(node instanceof Y.XmlText || node instanceof Y.XmlElement || node instanceof Y.XmlFragment)) return;
    if (node instanceof Y.XmlText) {
      parts.push(
        (node.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join(''),
      );
      return;
    }
    if (node instanceof Y.XmlElement) {
      if (node.nodeName === 'taskRef') {
        const id = node.getAttribute('taskId');
        if (typeof id === 'string' && id) taskIds.add(id);
      } else if (node.nodeName === 'mention') {
        const id = node.getAttribute('id');
        if (typeof id === 'string' && id) mentionIds.add(id);
        const label = node.getAttribute('label');
        if (typeof label === 'string' && label) parts.push(`@${label}`);
      }
    }
    for (const child of node.toArray()) walk(child as Y.XmlElement | Y.XmlText);
    // A mention sits inside a line: it must not end the line (search text, mention previews, export).
    if (node instanceof Y.XmlElement && node.nodeName !== 'mention') parts.push('\n');
  };
  walk(fragment);
  return { text: parts.join('').replace(/\n{3,}/g, '\n\n').trim(), taskIds, mentionIds };
}

/**
 * Save a room now. A failure is logged (ids only) and retried shortly: it must never throw out of a timer or socket event.
 * Returns whether the save went through. A room nobody has open any more is kept (unsaved edits in memory) until a
 * retry saves it, then dropped.
 */
function persist(room: Room, notifySaved = true): boolean {
  try {
    persistNow(room, notifySaved);
  } catch (err) {
    log.error('page save failed', { pageId: room.pageId, err });
    if (rooms.get(room.pageId) === room && !room.saveTimer) {
      room.saveTimer = setTimeout(() => persist(room), SAVE_RETRY_MS);
      room.saveTimer.unref();
    }
    return false;
  }
  if (room.conns.size === 0 && !room.saveTimer) dropRoom(room);
  return true;
}

function dropRoom(room: Room) {
  if (rooms.get(room.pageId) !== room) return;
  room.doc.destroy();
  rooms.delete(room.pageId);
}

function persistNow(room: Room, notifySaved = true) {
  room.saveTimer = null;
  room.dirtySince = 0;
  const exists = runSync(db, store.pageExists(room.pageId));
  if (!exists) return; // page deleted while open
  const started = process.hrtime.bigint();
  const cleared = clearPositionMigrations(room.doc);
  if (cleared) {
    syncMetrics.migrationsCleared += cleared;
    // The clear is an update, which scheduled another save: this one includes it.
    if (room.saveTimer) clearTimeout(room.saveTimer);
    room.saveTimer = null;
    room.dirtySince = 0;
  }
  const state = Buffer.from(Y.encodeStateAsUpdate(room.doc));
  const { text, taskIds, mentionIds } = extractPage(room.doc);
  runSync(db, store.saveRoom(room.pageId, state, text, room.lastEditor));
  // Only tasks that whoever inserted the reference may see and edit move onto this page (#98 review).
  const authors = room.taskAuthors;
  room.taskAuthors = new Map();
  const held = guarded.get(room.pageId);
  syncPageTasks(
    room.pageId,
    room.workspaceId,
    taskIds,
    (id) => [...(authors.get(id) ?? [])].some((u) => taskVisible(id, u) && !!pageAccess(room.pageId, u, { ignoreLock: true })?.canEdit && canMoveTask(id, u)),
    (id) => !held?.has(id), // removed by an outside editor: kept on the page until guardPageTasks decides
  );
  // A task block moved into (or out of) another task's notes: it becomes (or stops being) that task's subtask.
  const places = taskPlaces(room.doc);
  const changed = places.filter((p) => !room.taskPlaces.has(p.id) || room.taskPlaces.get(p.id) !== p.parent);
  const later = new Set(changed.length ? placePageTasks(room.pageId, changed) : []);
  room.taskPlaces = new Map(places.filter((p) => !later.has(p.id)).map((p) => [p.id, p.parent]));
  setChecklistCounts(room.pageId, places); // the "12/25" chip of a task's checklist, in the Tasks views
  const added = [...mentionIds].filter((id) => !room.mentioned.has(id));
  room.mentioned = mentionIds;
  const byActor = new Map<string | null, string[]>();
  for (const id of added) {
    const actor = room.mentionAuthors.get(id) ?? null;
    byActor.set(actor, [...(byActor.get(actor) ?? []), id]);
  }
  room.mentionAuthors.clear();
  for (const [actor, ids] of byActor) pageMentionHook?.(room.pageId, room.workspaceId, ids, actor);
  try {
    const editors = [...room.editors];
    room.editors.clear();
    if (notifySaved) for (const hook of pageSavedHooks) hook(room.pageId, room.lastEditor, editors);
  } catch (e) {
    console.error('page saved hook', e);
  }
  publish({ type: 'tree', workspaceId: room.workspaceId });
  const took = ms(started);
  syncMetrics.saves++;
  syncMetrics.saveMs += took;
  syncMetrics.saveMaxMs = Math.max(syncMetrics.saveMaxMs, took);
  syncMetrics.docMaxBytes = Math.max(syncMetrics.docMaxBytes, state.length);
}

function scheduleSave(room: Room) {
  if (room.saveTimer) clearTimeout(room.saveTimer);
  const t = Date.now();
  if (!room.dirtySince) room.dirtySince = t;
  const wait = Math.max(0, Math.min(SAVE_DEBOUNCE_MS, room.dirtySince + SAVE_MAX_WAIT_MS - t));
  room.saveTimer = setTimeout(() => persist(room), wait);
}

function getRoom(pageId: string, workspaceId: string): Room {
  let room = rooms.get(pageId);
  if (room) return room;
  const doc = new Y.Doc({ gc: true });
  const row = runSync(db, store.roomRow(pageId));
  if (row?.ydoc) Y.applyUpdate(doc, new Uint8Array(row.ydoc));
  syncMetrics.migrationsCleared += clearPositionMigrations(doc); // saved with the page's next save
  const stored = sanitizePageDoc(doc); // a bad doc stored before this check existed
  if (stored) {
    syncMetrics.nodesRemoved += stored;
    log.warn('removed invalid nodes from a stored page', { pageId, count: stored });
  }
  upgradePageDoc(doc); // page format steps (shared/pageDoc.ts); a no-op for every page today
  // One-time cleanup: text left in a canvas page's legacy `default` fragment moves into a real box (saved below).
  let adopted = false;
  if (row?.kind === 'canvas' && hasStrayDefault(doc)) {
    snapshot(pageId, 'manual'); // the page as stored, in Version history
    adopted = !!adoptDefaultContent(doc, newBoxId);
    log.info('moved default text into a box', { pageId });
  }
  const awareness = new awarenessProtocol.Awareness(doc);
  awareness.setLocalState(null);
  const r: Room = {
    pageId,
    workspaceId,
    doc,
    awareness,
    conns: new Map(),
    saveTimer: null,
    dirtySince: 0,
    lastEditor: null,
    editors: new Set(),
    mentioned: extractPage(doc).mentionIds,
    mentionAuthors: new Map(),
    taskAuthors: new Map(),
    held: null,
    sanitizing: false,
    // As stored: a page saved before this existed (or one whose tasks were arranged in the task panel) isn't rearranged on load.
    taskPlaces: new Map(taskPlaces(doc).map((p) => [p.id, p.parent])),
  };

  // Attribute new @mentions to whoever's update inserted them (not just the last editor).
  // Every content fragment, canvas boxes included (also boxes added later).
  observePageContent(doc, (events, tr) => {
    const actor = tr.origin instanceof WebSocket ? connAuth.get(tr.origin)?.userId : undefined;
    if (!actor) return;
    const addTask = (n: Y.XmlElement) => {
      const id = n.getAttribute('taskId');
      if (typeof id !== 'string' || !id) return;
      let set = r.taskAuthors.get(id);
      if (!set) r.taskAuthors.set(id, (set = new Set()));
      set.add(actor);
    };
    const collect = (n: unknown) => {
      if (!(n instanceof Y.XmlElement)) return;
      if (n.nodeName === 'taskRef') addTask(n);
      if (n.nodeName === 'mention') {
        const id = n.getAttribute('id');
        if (typeof id === 'string' && id && !r.mentionAuthors.has(id)) r.mentionAuthors.set(id, actor);
      }
      for (const c of n.toArray()) collect(c);
    };
    for (const ev of events) {
      for (const item of ev.changes.added) for (const c of (item.content as { getContent(): unknown[] }).getContent()) collect(c);
      // A task reference re-pointed at another task in place.
      if (ev instanceof Y.YXmlEvent && ev.target instanceof Y.XmlElement && ev.target.nodeName === 'taskRef' && ev.attributesChanged.has('taskId')) addTask(ev.target);
    }
  });

  // After each client update: remove anything invalid it put into page content, in a follow-up transaction.
  // The offending update is not forwarded on its own: it is merged with the cleanup and sent as one, so other
  // editors never render the bad nodes (inserted and deleted in one Yjs transaction they raise no change).
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (!(tr.origin instanceof WebSocket)) return;
    try {
      const bad = findOffenders(doc, tr);
      if (!bad.length) return;
      r.sanitizing = true; // the 'update' for this transaction fires after this handler, before the cleanup's
      const removed = removeBad(doc, bad);
      syncMetrics.nodesRemoved += removed;
      log.warn('removed invalid nodes from a page edit', { pageId, userId: connAuth.get(tr.origin)?.userId, count: removed });
    } catch (err) {
      r.sanitizing = false;
      log.error('page sanitize failed', { pageId, err });
    }
  });

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (r.sanitizing) {
      if (origin !== SANITIZE_ORIGIN) {
        r.held = update;
        scheduleSave(r);
        return;
      }
      r.sanitizing = false;
      if (r.held) update = Y.mergeUpdates([r.held, update]);
      r.held = null;
    }
    if (pageClientHook && origin instanceof WebSocket && !clientChecked.has(origin)) {
      clientChecked.add(origin);
      const who = connAuth.get(origin)?.userId;
      if (who) {
        try {
          for (const [client, clock] of Y.parseUpdateMeta(update).from) if (clock === 0) pageClientHook(r.pageId, r.workspaceId, client, who);
        } catch (err) {
          log.warn('page client attribution failed', { pageId, err: String(err) });
        }
      }
    }
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    const msg = encoding.toUint8Array(enc);
    for (const c of r.conns.keys()) if (c !== origin) send(r, c, msg);
    scheduleSave(r);
  });

  awareness.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
    const changed = added.concat(updated, removed);
    if (origin instanceof WebSocket) {
      const ids = r.conns.get(origin);
      if (ids) {
        for (const id of added) ids.add(id);
        for (const id of removed) ids.delete(id);
      }
    }
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, changed));
    const msg = encoding.toUint8Array(enc);
    for (const c of r.conns.keys()) send(r, c, msg);
  });

  rooms.set(pageId, r);
  if (adopted) scheduleSave(r);
  return r;
}

function send(room: Room, conn: WebSocket, msg: Uint8Array) {
  if (conn.readyState !== WebSocket.OPEN) return closeConn(room, conn);
  conn.send(msg, (err) => err && closeConn(room, conn));
}

function closeConn(room: Room, conn: WebSocket) {
  const ids = room.conns.get(conn);
  if (!ids) return;
  room.conns.delete(conn);
  awarenessProtocol.removeAwarenessStates(room.awareness, [...ids], null);
  if (room.conns.size === 0) {
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      persist(room); // drops the room once saved; a failed save keeps it (and its edits) for the retry
    } else dropRoom(room);
  }
  conn.close();
}

/** Force-disconnect everyone from a page (e.g. after it is deleted or access changes). */
export function closeRoom(pageId: string) {
  const room = rooms.get(pageId);
  if (!room) return;
  for (const c of [...room.conns.keys()]) c.close(4403, 'Access revoked');
}

/**
 * Close one user's collab sockets on pages of one workspace with 4403 (their membership there ended:
 * applyMembershipEnded, docs/design/core-org-authority.md). Returns how many were closed.
 */
export function closeUserWorkspaceCollab(userId: string, workspaceId: string, reason = 'Membership ended'): number {
  let n = 0;
  for (const room of rooms.values()) {
    if (room.workspaceId !== workspaceId) continue;
    for (const conn of [...room.conns.keys()]) {
      const a = connAuth.get(conn);
      if (a?.userId !== userId) continue;
      revoke(conn, a, 4403, reason);
      n++;
    }
  }
  return n;
}

/** Force-disconnect every collab socket of one user (their account was deleted). */
export function closeUserCollab(userId: string, reason = 'Account deleted') {
  for (const room of rooms.values()) {
    for (const conn of [...room.conns.keys()]) {
      const a = connAuth.get(conn);
      if (a?.userId === userId) revoke(conn, a, 4401, reason);
    }
  }
}

/**
 * Change a page's content on the server (e.g. converting it to a canvas) and save it now.
 * If the page is open, the change is made in its live room, so every client gets it as a
 * normal update (and an offline client merges it later); otherwise on the stored doc.
 * `notifySaved: false` skips the activity feed's "edited" entry for the room's last editor
 * (the AI connector records its own, attributed to the app; it flushes pending edits first).
 */
export function editPageDoc(pageId: string, fn: (doc: Y.Doc) => void, opts: { notifySaved?: boolean } = {}) {
  const room = rooms.get(pageId);
  if (room) {
    room.doc.transact(() => fn(room.doc));
    if (room.saveTimer) clearTimeout(room.saveTimer);
    persist(room, opts.notifySaved ?? true);
    return;
  }
  const doc = new Y.Doc();
  try {
    const row = runSync(db, store.storedDocRow(pageId));
    if (!row) return;
    if (row.ydoc) Y.applyUpdate(doc, new Uint8Array(row.ydoc));
    fn(doc);
    const { text } = extractPage(doc);
    runSync(db, store.saveStoredDoc(pageId, Buffer.from(Y.encodeStateAsUpdate(doc)), text, row.title));
    // The placement cache (box) and checklist counts, as a live room's save would (persistNow).
    setChecklistCounts(pageId, taskPlaces(doc));
  } finally {
    doc.destroy();
  }
}

/** Is this page a canvas (`kind = 'canvas'`, every page since 2026-11-11)? Others are classic document pages. */
export function isCanvasPage(pageId: string): boolean {
  return runSync(db, store.pageKind(pageId)) === 'canvas';
}

/**
 * The one-time cleanup of a canvas page's legacy `default` text (shared/pageDoc.ts adoptDefaultContent),
 * done now rather than when the page is next opened: the page as it was goes to Version history first.
 * Idempotent and cheap when there is nothing to move. Returns whether anything moved.
 */
export function tidyDefaultText(pageId: string): boolean {
  if (!isCanvasPage(pageId)) return false;
  const state = pageDocState(pageId);
  if (!state) return false;
  const probe = new Y.Doc();
  try {
    Y.applyUpdate(probe, state);
    if (!hasStrayDefault(probe)) return false;
  } finally {
    probe.destroy();
  }
  flushAll();
  snapshot(pageId, 'manual');
  editPageDoc(pageId, (doc) => adoptDefaultContent(doc, newBoxId), { notifySaved: false });
  log.info('moved default text into a box', { pageId });
  return true;
}

/**
 * A page's current content as a Yjs update, read-only: the live room's state if the page is
 * open (so unsaved edits are included), else the stored doc. null if the page doesn't exist.
 * Printing a section reads pages this way instead of opening a collab session for each.
 */
export function pageDocState(pageId: string): Uint8Array | null {
  return liveDocState(pageId) ?? storedDocState(runSync(db, store.storedDoc(pageId)));
}

/** The live room's state of an open page (unsaved edits included); null when nobody has it open. */
export function liveDocState(pageId: string): Uint8Array | null {
  const room = rooms.get(pageId);
  return room ? Y.encodeStateAsUpdate(room.doc) : null;
}

/**
 * The document of every page that is open right now, edits not saved yet included, except the pages in `except`
 * (the Trash purge asks: is a file still used in a page somebody is editing? server/data/files/purge.ts). Also an
 * update a room is holding back. A room stays in this list until its save has succeeded: saves are synchronous, and
 * `persist` only drops a room after `persistNow` returned (a failed save keeps the room and retries).
 */
export function liveDocStates(except: ReadonlySet<string> = new Set()): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const room of rooms.values()) {
    if (except.has(room.pageId)) continue;
    out.push(Y.encodeStateAsUpdate(room.doc));
    out.push(Buffer.from(extractPage(room.doc).text, 'utf8')); // a URL typed as text is whole here, even when the update holds it in pieces
    if (room.held) out.push(room.held);
  }
  return out;
}

/** The pages that have a room open right now (server/data/files/purge.ts decideAgain). */
export const openPageIds = (): string[] => [...rooms.values()].map((room) => room.pageId);

/** A stored page row's doc as a Yjs update (an empty doc for a page never written in); null for no row. */
export function storedDocState(row: { ydoc: Buffer | null } | undefined): Uint8Array | null {
  if (!row) return null;
  return row.ydoc ? new Uint8Array(row.ydoc) : Y.encodeStateAsUpdate(new Y.Doc());
}

/** A new canvas box id (the `box:<id>` fragment name) made on the server. */
export const newBoxId = () => crypto.randomBytes(8).toString('hex');

/**
 * Seed an empty page with initial content (onboarding and demo pages, imports). Every page is
 * a canvas: whatever `build` writes into the fragment it gets becomes the page's one wide box
 * (boxes it adds to the doc itself stay as they are).
 */
export function seedPageDoc(pageId: string, build: (frag: Y.XmlFragment) => void) {
  const { state, text } = buildSeedDoc(build);
  runSync(db, store.saveSeededDoc(pageId, state, text));
}

/** The doc seedPageDoc stores (async callers: server/data/pages/repo.ts seedPageDoc). */
export function buildSeedDoc(build: (frag: Y.XmlFragment) => void): { state: Buffer; text: string } {
  const doc = new Y.Doc();
  build(doc.getXmlFragment(DEFAULT_FIELD));
  convertPageDoc(doc, 'canvas', newBoxId);
  const { text } = extractPage(doc);
  return { state: Buffer.from(Y.encodeStateAsUpdate(doc)), text };
}

export function attachCollab(wss: WebSocketServer) {
  wss.on('connection', (conn: WebSocket, req: IncomingMessage) => void onCollabConnection(conn, req));
}

async function onCollabConnection(conn: WebSocket, req: IncomingMessage) {
  {
    // ws emits 'error' for protocol violations (a frame over maxPayload, bad opcodes, invalid UTF-8). With no
    // listener that is an uncaught exception that takes the whole server down, so this comes before auth.
    conn.on('error', () => setTimeout(() => conn.terminate(), 2000).unref()); // ws has already started closing (1009 etc.)
    // The user lookup below is async: hold incoming messages (the client's first sync step) until the message
    // handler is attached, so none is dropped. Resumed at the end of setup.
    conn.pause();
    // Resume before closing: the closing handshake needs the client's close frame read.
    const refuse = (code: number, reason: string) => {
      conn.resume();
      conn.close(code, reason);
    };
    const url = new URL(req.url ?? '', 'http://x');
    // y-websocket connects to `${serverUrl}/${roomName}`; room = page id.
    let pageId = '';
    try {
      pageId = decodeURIComponent(url.pathname.split('/').pop() ?? ''); // throws URIError on a bad escape like %E0%A4%A
    } catch {
      refuse(4403, 'No access to this page');
      return;
    }
    const auth = await authenticateUpgrade(req);
    if (!auth) {
      refuse(4401, 'Unauthorized');
      return;
    }
    // Closed while the user was looked up: its 'close' has already fired, so don't register it anywhere.
    if (conn.readyState !== conn.OPEN) return;
    const user = auth.user;
    if (!user.emailVerified) {
      refuse(4403, 'Email not verified');
      return;
    }
    // As this user and sign-in: a locked page opens only for its owner, on a sign-in that unlocked it.
    const access = runAsViewer({ userId: user.id, sid: auth.sid }, () => pageAccess(pageId, user.id));
    if (!access) {
      refuse(4403, 'No access to this page');
      return;
    }
    const state: ConnAuth = { userId: user.id, expiresAt: auth.expiresAt, canEdit: access.canEdit, member: access.member, sid: auth.sid, locked: !!access.locked, lastKeepAlive: 0 };
    connAuth.set(conn, state);
    // Close exactly when the token lapses (the 30 s sweep is a backstop).
    let expiry = setTimeout(() => revoke(conn, state, 4401, 'Token expired'), untilMs(auth.expiresAt));
    // A web-session socket: re-checked with the core every minute (server/identity/sessions.ts).
    const stopWatch = auth.bffSessionId ? watchSocketSession(auth.bffSessionId, () => revoke(conn, state, 4401, 'Signed out')) : null;
    /** A text frame {"type":"auth","token":…} (Yjs traffic is binary): a fresh token for the same user moves the expiry. */
    const reauth = async (text: string) => {
      let msg: { type?: unknown; token?: unknown };
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg?.type !== 'auth' || state.expiresAt === 0) return;
      const next = await reauthenticate({ userId: user.id }, msg.token).catch(() => null);
      if (conn.readyState !== WebSocket.OPEN || state.expiresAt === 0) return;
      if (!next) return revoke(conn, state, 4401, 'Unauthorized');
      state.expiresAt = next.expiresAt;
      clearTimeout(expiry);
      expiry = setTimeout(() => revoke(conn, state, 4401, 'Token expired'), untilMs(next.expiresAt));
      if (conn.readyState === WebSocket.OPEN) conn.send(JSON.stringify({ type: 'auth_ok', expiresAt: next.expiresAt }));
    };
    conn.binaryType = 'arraybuffer';
    const room = getRoom(pageId, access.workspaceId);
    room.conns.set(conn, new Set());

    let alive = true;
    conn.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return closeConn(room, conn);
      alive = false;
      conn.ping();
    }, 30_000);

    conn.on('message', (data: ArrayBuffer, isBinary: boolean) => {
      if (!isBinary) return void reauth(Buffer.from(data).toString('utf8'));
      try {
        const dec = decoding.createDecoder(new Uint8Array(data));
        const enc = encoding.createEncoder();
        const type = decoding.readVarUint(dec);
        const max = type === MSG_AWARENESS ? MAX_AWARENESS_MESSAGE_BYTES : MAX_SYNC_MESSAGE_BYTES;
        if (data.byteLength > max) {
          console.warn(`[collab] refused a ${data.byteLength}-byte message (type ${type}) on page ${pageId}`);
          conn.close(1009, 'Message too big');
          return;
        }
        if (type === MSG_SYNC) {
          encoding.writeVarUint(enc, MSG_SYNC);
          // Peek at the sync sub-type so read-only users can't push updates.
          const sub = decoding.peekVarUint(dec);
          if (sub !== syncProtocol.messageYjsSyncStep1 && !state.canEdit) return;
          if (sub !== syncProtocol.messageYjsSyncStep1) {
            room.lastEditor = user.id;
            room.editors.add(user.id);
          }
          // Typing in an unlocked locked page counts as activity: it stays unlocked (checked at most every 30 s).
          if (sub !== syncProtocol.messageYjsSyncStep1 && state.locked && Date.now() - state.lastKeepAlive > 30_000) {
            state.lastKeepAlive = Date.now();
            const sid = state.sid;
            withAccountScope(user.id, (db) => keepUnlocked(db, user.id, sid)).catch((err) => log.warn('keep unlocked failed', { err: String(err) }));
          }
          const guard = sub !== syncProtocol.messageYjsSyncStep1 && !state.member ? extractPage(room.doc).taskIds : null;
          const started = process.hrtime.bigint();
          syncProtocol.readSyncMessage(dec, enc, room.doc, conn);
          if (sub !== syncProtocol.messageYjsSyncStep1) {
            const took = ms(started);
            syncMetrics.updates++;
            syncMetrics.updateBytes += data.byteLength;
            syncMetrics.applyMs += took;
            syncMetrics.applyMaxMs = Math.max(syncMetrics.applyMaxMs, took);
          }
          if (guard) guardPageTasks(room, guard);
          if (encoding.length(enc) > 1) send(room, conn, encoding.toUint8Array(enc));
        } else if (type === MSG_AWARENESS) {
          if (state.expiresAt === 0) return; // revoked, closing
          awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(dec), conn);
        }
      } catch (err) {
        console.error('collab message error', err);
      }
    });

    conn.on('close', () => {
      clearInterval(ping);
      clearTimeout(expiry);
      stopWatch?.();
      closeConn(room, conn);
    });

    // Initial sync: send our state vector and current awareness states.
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, room.doc);
    send(room, conn, encoding.toUint8Array(enc));
    const states = room.awareness.getStates();
    if (states.size) {
      const a = encoding.createEncoder();
      encoding.writeVarUint(a, MSG_AWARENESS);
      encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]));
      send(room, conn, encoding.toUint8Array(a));
    }
    conn.resume();
  }
}

export function flushAll() {
  for (const room of rooms.values()) if (room.saveTimer) {
    clearTimeout(room.saveTimer);
    persist(room);
  }
}

/** Attempts per unsaved page at shutdown, and the pause between them. */
const SHUTDOWN_SAVE_TRIES = 3;
const SHUTDOWN_RETRY_MS = 300;

/**
 * Save every open document and disconnect its clients (on shutdown). 1012 = service restart; clients reconnect.
 * A failed save is retried a few times (nothing else runs during shutdown, so the pause blocks). Returns false
 * if any page still couldn't be saved: the caller exits non-zero, so the loss is never silent. Clients that
 * still have the edits send them again when they reconnect.
 */
export function shutdownCollab(): boolean {
  let ok = true;
  for (const room of [...rooms.values()]) {
    if (!room.saveTimer) continue;
    let saved = false;
    for (let i = 0; i < SHUTDOWN_SAVE_TRIES && !saved; i++) {
      if (i) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SHUTDOWN_RETRY_MS);
      if (room.saveTimer) clearTimeout(room.saveTimer);
      room.saveTimer = null;
      saved = persist(room);
    }
    if (room.saveTimer) clearTimeout(room.saveTimer);
    if (!saved) {
      ok = false;
      log.error('page not saved at shutdown: unsaved edits lost on the server', { pageId: room.pageId, connections: room.conns.size });
    }
  }
  for (const room of rooms.values()) for (const c of room.conns.keys()) c.close(1012, 'Server restarting');
  return ok;
}

/** For /api/admin/stats. */
export function collabStats() {
  let connections = 0;
  for (const r of rooms.values()) connections += r.conns.size;
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const m = syncMetrics;
  return {
    openPages: rooms.size,
    connections,
    // Totals since start: rate and average come from differences between two reads.
    sync: {
      updates: m.updates,
      updateBytes: m.updateBytes,
      applyMsTotal: r1(m.applyMs),
      applyMsMax: r1(m.applyMaxMs),
      saves: m.saves,
      saveMsTotal: r1(m.saveMs),
      saveMsMax: r1(m.saveMaxMs),
      docBytesMax: m.docMaxBytes,
      positionMigrationsCleared: m.migrationsCleared,
    },
  };
}
