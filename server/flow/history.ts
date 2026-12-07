// Notivelo Flow graph history (migration 030; docs/flow/DESIGN.md §History). Every committed change to a graph records
// a revision holding the graph's whole state after it: name and description, nodes, relationships, positions and card
// sizes, grid. Undo, redo and "restore this revision" write a revision's state back and record that as a NEW revision,
// so nothing is ever rewound or lost, and an agent's flow_arrange can always be taken back.
//
//   Snapshots, not inverse ops: a graph is small (≤ 2,000 nodes), a gzipped snapshot is a few KB, and restoring a
//   snapshot can't drift the way replayed inverse ops can when people and agents edit at once.
//   The first change to a graph made before history existed first records a `base` revision: the state before it.
//   Undo/redo: the stack is worked out from the revisions themselves (stackOf), so every client and agent sees the
//   same one. Undo takes the graph back to the state before the latest change still in effect, whoever made it (the
//   app says so when that was someone else); redo puts an undone change back until a new change is made.
//   Kept: the last KEEP_MIN revisions, and any younger than KEEP_DAYS, while the graph's total stays under
//   MAX_BYTES (and never more than KEEP_MAX). The oldest one kept is the floor: it can be restored, not undone.
//   Everything here runs inside the caller's write transaction (better-sqlite3 transactions are synchronous).
import { AsyncLocalStorage } from 'node:async_hooks';
import { gzipSync, gunzipSync } from 'node:zlib';
import { db, now } from '../db.ts';

export const HISTORY_LIMITS = { keepMin: 100, keepDays: 30, keepMax: 1_000, maxBytes: 16 * 1024 * 1024 } as const;

export type RevisionKind = 'base' | 'created' | 'edit' | 'batch' | 'layout' | 'arrange' | 'graph' | 'undo' | 'redo' | 'restore';

/** Who is acting: set by the AI connector around its flow_* tools; unset means a person (the app or the REST API). */
export interface FlowActor {
  kind: 'agent';
  client: string | null;
}
export const flowActor = new AsyncLocalStorage<FlowActor>();

// ───────── State ─────────

interface NodeState {
  id: string;
  name: string;
  description: string;
  type: string;
  custom_type: string | null;
  status: string;
  metadata: string;
  links: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}
interface EdgeState {
  id: string;
  source_id: string;
  target_id: string;
  type: string;
  custom_type: string | null;
  label: string;
  description: string;
  metadata: string;
  status: string;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}
interface LayoutState {
  node_id: string;
  x: number;
  y: number;
  style: string;
}
/** A graph's whole state (raw rows, so a restore writes back exactly what was there). */
export interface GraphState {
  name: string;
  description: string;
  snap_to_grid: number;
  grid_size: number;
  nodes: NodeState[];
  edges: EdgeState[];
  layout: LayoutState[];
}

export function captureState(graphId: string): GraphState {
  const g = db.prepare('SELECT name, description, snap_to_grid, grid_size FROM flow_graphs WHERE id = ?').get(graphId) as Pick<GraphState, 'name' | 'description' | 'snap_to_grid' | 'grid_size'>;
  return {
    ...g,
    nodes: db
      .prepare('SELECT id, name, description, type, custom_type, status, metadata, links, parent_id, created_at, updated_at, updated_by FROM flow_nodes WHERE graph_id = ? ORDER BY created_at, id')
      .all(graphId) as NodeState[],
    edges: db
      .prepare('SELECT id, source_id, target_id, type, custom_type, label, description, metadata, status, created_at, updated_at, updated_by FROM flow_edges WHERE graph_id = ? ORDER BY created_at, id')
      .all(graphId) as EdgeState[],
    layout: db.prepare('SELECT node_id, x, y, style FROM flow_layout WHERE graph_id = ? ORDER BY node_id').all(graphId) as LayoutState[],
  };
}

const pack = (s: GraphState) => gzipSync(Buffer.from(JSON.stringify(s)), { level: 6 });
export const unpack = (b: Buffer): GraphState => JSON.parse(gunzipSync(b).toString('utf8')) as GraphState;

/** The meaning of a graph (no positions, no timestamps): two states with the same key differ only in layout. */
const semanticKey = (s: GraphState) =>
  JSON.stringify([
    s.name,
    s.description,
    s.nodes.map((n) => [n.id, n.name, n.description, n.type, n.custom_type, n.status, n.metadata, n.links, n.parent_id]),
    s.edges.map((e) => [e.id, e.source_id, e.target_id, e.type, e.custom_type, e.label, e.description, e.metadata, e.status]),
  ]);

/** What changed from `a` to `b`, in words ("2 cards added, 5 cards moved"). */
export function describeDiff(a: GraphState, b: GraphState): string {
  const parts: string[] = [];
  const count = (n: number, one: string, many: string, verb: string) => n && parts.push(`${n} ${n === 1 ? one : many} ${verb}`);
  const an = new Map(a.nodes.map((n) => [n.id, n]));
  const bn = new Map(b.nodes.map((n) => [n.id, n]));
  const ae = new Map(a.edges.map((e) => [e.id, e]));
  const be = new Map(b.edges.map((e) => [e.id, e]));
  const nodeKey = (n: NodeState) => JSON.stringify([n.name, n.description, n.type, n.custom_type, n.status, n.metadata, n.links, n.parent_id]);
  const edgeKey = (e: EdgeState) => JSON.stringify([e.source_id, e.target_id, e.type, e.custom_type, e.label, e.description, e.metadata, e.status]);
  if (a.name !== b.name || a.description !== b.description) parts.push('name or description changed');
  count([...bn.keys()].filter((id) => !an.has(id)).length, 'card', 'cards', 'added');
  count([...an.keys()].filter((id) => !bn.has(id)).length, 'card', 'cards', 'removed');
  count([...bn.values()].filter((n) => an.has(n.id) && nodeKey(an.get(n.id)!) !== nodeKey(n)).length, 'card', 'cards', 'edited');
  count([...be.keys()].filter((id) => !ae.has(id)).length, 'relationship', 'relationships', 'added');
  count([...ae.keys()].filter((id) => !be.has(id)).length, 'relationship', 'relationships', 'removed');
  count([...be.values()].filter((e) => ae.has(e.id) && edgeKey(ae.get(e.id)!) !== edgeKey(e)).length, 'relationship', 'relationships', 'edited');
  const al = new Map(a.layout.map((l) => [l.node_id, l]));
  const bl = new Map(b.layout.map((l) => [l.node_id, l]));
  let moved = 0;
  let resized = 0;
  for (const [id, l] of bl) {
    if (!bn.has(id) || !an.has(id)) continue;
    const o = al.get(id);
    if (!o || o.x !== l.x || o.y !== l.y) moved++;
    if ((o?.style ?? '{}') !== l.style) resized++;
  }
  moved += [...al.keys()].filter((id) => bn.has(id) && an.has(id) && !bl.has(id)).length;
  count(moved, 'card', 'cards', 'moved');
  count(resized, 'card size', 'card sizes', 'changed');
  if (a.snap_to_grid !== b.snap_to_grid) parts.push(b.snap_to_grid ? 'snap to grid on' : 'snap to grid off');
  if (a.grid_size !== b.grid_size) parts.push(`grid ${b.grid_size} px`);
  return parts.length ? parts.join(', ') : 'no change';
}

// ───────── Recording ─────────

const actorNow = (): { kind: 'user' | 'agent'; client: string | null } => {
  const a = flowActor.getStore();
  return a ? { kind: 'agent', client: a.client } : { kind: 'user', client: null };
};

function insert(graphId: string, userId: string | null, kind: RevisionKind, summary: string, state: GraphState, targetId: number | null, actor = actorNow()): number {
  const v = db.prepare('SELECT version, layout_version FROM flow_graphs WHERE id = ?').get(graphId) as { version: number; layout_version: number };
  const blob = pack(state);
  const r = db
    .prepare(
      `INSERT INTO flow_revisions (graph_id, created_at, user_id, actor_kind, client_name, kind, summary, target_id, version, layout_version, bytes, snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(graphId, now(), userId, actor.kind, actor.client, kind, summary.slice(0, 500), targetId, v.version, v.layout_version, blob.length, blob);
  return Number(r.lastInsertRowid);
}

/** The newest revision of a graph (its id), if any. */
export const headId = (graphId: string): number | null =>
  (db.prepare('SELECT MAX(id) AS id FROM flow_revisions WHERE graph_id = ?').get(graphId) as { id: number | null }).id;

/**
 * Call at the start of a write, before anything changes: a graph without history records its current state as the
 * `base` revision, so the first change can be undone. Returns the state before the write (for the summary).
 */
export function beginChange(graphId: string): GraphState {
  const before = captureState(graphId);
  if (headId(graphId) === null) insert(graphId, null, 'base', 'The graph as it was when history began', before, null, { kind: 'user', client: null });
  return before;
}

/** Call at the end of a write that changed something: records the state after it, then prunes. Returns its id. */
export function recordChange(graphId: string, userId: string, kind: RevisionKind, summary: string | ((before: GraphState, after: GraphState) => string), before: GraphState, targetId: number | null = null): number {
  const after = captureState(graphId);
  const text = typeof summary === 'function' ? summary(before, after) : summary;
  const id = insert(graphId, userId, kind, text, after, targetId);
  prune(graphId);
  return id;
}

/** A new graph starts its history empty: the `created` revision is the floor. */
export function recordCreated(graphId: string, userId: string) {
  insert(graphId, userId, 'created', 'Created the graph', captureState(graphId), null);
}

/** Drop old revisions beyond the limits (newest first: keep while within count/age and the size cap). */
export function prune(graphId: string, at = Date.now()) {
  const rows = db.prepare('SELECT id, created_at, bytes FROM flow_revisions WHERE graph_id = ? ORDER BY id DESC').all(graphId) as { id: number; created_at: string; bytes: number }[];
  const cutoff = at - HISTORY_LIMITS.keepDays * 86_400_000;
  let total = 0;
  const drop: number[] = [];
  rows.forEach((r, i) => {
    total += r.bytes;
    const wanted = i < HISTORY_LIMITS.keepMin || Date.parse(r.created_at) >= cutoff;
    // The newest two always stay, so the latest change can be undone whatever its size.
    if (i >= 2 && (!wanted || i >= HISTORY_LIMITS.keepMax || total > HISTORY_LIMITS.maxBytes)) drop.push(r.id);
  });
  if (!drop.length) return;
  const del = db.prepare('DELETE FROM flow_revisions WHERE id = ?');
  for (const id of drop) del.run(id);
}

// ───────── Undo / redo stack ─────────

export interface RevisionRow {
  id: number;
  graph_id: string;
  created_at: string;
  user_id: string | null;
  actor_kind: 'user' | 'agent';
  client_name: string | null;
  kind: RevisionKind;
  summary: string;
  target_id: number | null;
  version: number;
  layout_version: number;
  bytes: number;
}
const COLS = 'id, graph_id, created_at, user_id, actor_kind, client_name, kind, summary, target_id, version, layout_version, bytes';

export const revisionRows = (graphId: string): RevisionRow[] => db.prepare(`SELECT ${COLS} FROM flow_revisions WHERE graph_id = ? ORDER BY id`).all(graphId) as RevisionRow[];
export const revisionRow = (id: number): RevisionRow | undefined => db.prepare(`SELECT ${COLS} FROM flow_revisions WHERE id = ?`).get(id) as RevisionRow | undefined;
export const revisionState = (id: number): GraphState => unpack((db.prepare('SELECT snapshot FROM flow_revisions WHERE id = ?').get(id) as { snapshot: Buffer }).snapshot);

/**
 * The undo stack, from the revisions in order: `applied` are the revisions whose changes are in effect (the oldest kept
 * is the floor), `redo` the undone ones that can be put back (cleared by any new change). Undo restores the state of
 * the revision below the top of `applied`; redo restores the top of `redo`.
 */
export function stackOf(rows: Pick<RevisionRow, 'id' | 'kind' | 'target_id'>[]): { applied: number[]; redo: number[] } {
  const applied: number[] = [];
  let redo: number[] = [];
  rows.forEach((r, i) => {
    if (i === 0) return void applied.push(r.id);
    if (r.kind === 'undo') {
      if (applied.length > 1 && applied[applied.length - 1] === r.target_id) redo.push(applied.pop()!);
      else {
        // An undo whose target was pruned or doesn't match: treat it as an ordinary change.
        applied.push(r.id);
        redo = [];
      }
    } else if (r.kind === 'redo') {
      if (redo.length && redo[redo.length - 1] === r.target_id) applied.push(redo.pop()!);
      else {
        applied.push(r.id);
        redo = [];
      }
    } else {
      applied.push(r.id);
      redo = [];
    }
  });
  return { applied, redo };
}

// ───────── Restoring ─────────

/**
 * Write `s` back as the graph's state (inside a transaction). Nodes and relationships not in `s` are deleted, the
 * others are put back as they were (ids kept, so links to them stay valid); positions, sizes and grid are replaced.
 * Returns whether the graph's meaning changed (then the caller bumps `version`; layout_version is always bumped).
 */
export function applyState(graphId: string, s: GraphState): { semantic: boolean } {
  const cur = captureState(graphId);
  const semantic = semanticKey(cur) !== semanticKey(s);
  db.prepare('UPDATE flow_graphs SET name = ?, description = ?, snap_to_grid = ?, grid_size = ? WHERE id = ?').run(s.name, s.description, s.snap_to_grid, s.grid_size, graphId);
  const keepNodes = new Set(s.nodes.map((n) => n.id));
  const keepEdges = new Set(s.edges.map((e) => e.id));
  const delEdge = db.prepare('DELETE FROM flow_edges WHERE id = ?');
  for (const e of cur.edges) if (!keepEdges.has(e.id)) delEdge.run(e.id);
  const delNode = db.prepare('DELETE FROM flow_nodes WHERE id = ?');
  for (const n of cur.nodes) if (!keepNodes.has(n.id)) delNode.run(n.id);
  // Nodes first without parents (a parent may not exist yet), then the parents.
  const upNode = db.prepare(
    `INSERT INTO flow_nodes (id, graph_id, name, description, type, custom_type, status, metadata, links, parent_id, created_at, updated_at, updated_by)
     VALUES (@id, @graph_id, @name, @description, @type, @custom_type, @status, @metadata, @links, NULL, @created_at, @updated_at, @updated_by)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description, type = excluded.type, custom_type = excluded.custom_type,
       status = excluded.status, metadata = excluded.metadata, links = excluded.links, updated_at = excluded.updated_at, updated_by = excluded.updated_by
     WHERE flow_nodes.graph_id = excluded.graph_id`,
  );
  const userExists = db.prepare('SELECT 1 FROM users WHERE id = ?');
  const who = (id: string | null) => (id && userExists.get(id) ? id : null);
  for (const n of s.nodes) upNode.run({ ...n, graph_id: graphId, updated_by: who(n.updated_by) });
  const present = new Set((db.prepare('SELECT id FROM flow_nodes WHERE graph_id = ?').all(graphId) as { id: string }[]).map((r) => r.id));
  const setParent = db.prepare('UPDATE flow_nodes SET parent_id = ? WHERE id = ? AND graph_id = ?');
  for (const n of s.nodes) if (present.has(n.id)) setParent.run(n.parent_id && present.has(n.parent_id) ? n.parent_id : null, n.id, graphId);
  const upEdge = db.prepare(
    `INSERT INTO flow_edges (id, graph_id, source_id, target_id, type, custom_type, label, description, metadata, status, created_at, updated_at, updated_by)
     VALUES (@id, @graph_id, @source_id, @target_id, @type, @custom_type, @label, @description, @metadata, @status, @created_at, @updated_at, @updated_by)
     ON CONFLICT (id) DO UPDATE SET source_id = excluded.source_id, target_id = excluded.target_id, type = excluded.type, custom_type = excluded.custom_type,
       label = excluded.label, description = excluded.description, metadata = excluded.metadata, status = excluded.status,
       updated_at = excluded.updated_at, updated_by = excluded.updated_by
     WHERE flow_edges.graph_id = excluded.graph_id`,
  );
  for (const e of s.edges) if (present.has(e.source_id) && present.has(e.target_id)) upEdge.run({ ...e, graph_id: graphId, updated_by: who(e.updated_by) });
  db.prepare('DELETE FROM flow_layout WHERE graph_id = ?').run(graphId);
  const ins = db.prepare('INSERT INTO flow_layout (graph_id, node_id, x, y, style) VALUES (?, ?, ?, ?, ?)');
  for (const l of s.layout) if (present.has(l.node_id)) ins.run(graphId, l.node_id, l.x, l.y, l.style);
  return { semantic };
}
