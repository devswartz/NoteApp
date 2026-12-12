// Saved task views above workspaces (migration 037; docs/rewrite/tasks-workspaces-calendar.md §2). Owner: Tasks.
//
// A view belongs to its owner. Personal: its scope is all of the owner's workspaces or the picked ones (only the owner
// sees it). Shared: anchored to one workspace (shared_workspace_id), seen by every member there; only owners/admins
// of that workspace share, change or delete it (its owner too while they are a member).
//
// Two APIs over the same rows:
//   GET|POST /saved-views, PATCH|DELETE /saved-views/:id     the new, account-wide API (feature "saved-views")
//   GET|POST /workspaces/:id/task-views, PATCH|DELETE /task-views/:id
//                                                            the old per-workspace API, kept for older clients
//                                                            (shipped web/Tauri/Capacitor, TestFlight 1.99.x, Windows
//                                                            prototypes); §2.3 of the design.
// Every change sends {type:'saved-views'} (owner, or the shared workspace's members) and the old
// {type:'task-views', workspaceId} for each workspace whose old list changed.
import { HttpError, str } from './http.ts';
import { newId, now } from './db.ts';
import { inTx } from './platform/db/index.ts';
import { withAccountScope, type Db } from './data/db.ts';
import { atLeast, requireRole } from './data/access/repo.ts';
import * as repo from './data/savedViews/repo.ts';
import type { SavedViewRow } from './data/savedViews/repo.ts';
import { publish } from './events.ts';
import type { Role, SavedTaskView, TaskView, TaskViewQuery } from '../shared/types.ts';

/** Personal views one user may have. */
export const MAX_SAVED_VIEWS = 500;
/** Views shared in one workspace (the old per-workspace limit). */
export const MAX_SHARED_VIEWS = 200;
const MAX_PICKS = 200;

type Scope = 'all' | string[];

// ───────── Validation ─────────

interface ParsedQuery {
  /** What is stored: no filters.workspaces, no layout. */
  query: TaskViewQuery;
  /** filters.workspaces as sent (undefined when absent). */
  workspaces: unknown;
  /** layout as sent (old clients). */
  layout?: string;
}

/**
 * The view's query, whitelisted as before 037: { filters: object, sort, group } plus base, layout (old clients),
 * showCompleted, and `order` (the manual order, up to 1500 task ids, on top of the 8 KB limit for the rest).
 * filters.workspaces and layout are taken out: they are the view's scope and presentation.
 */
export function parseQuery(v: unknown): ParsedQuery {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Invalid view');
  const q = v as Record<string, unknown>;
  if (!q.filters || typeof q.filters !== 'object' || Array.isArray(q.filters) || typeof q.sort !== 'string' || typeof q.group !== 'string')
    throw new HttpError(400, 'Invalid view');
  const sized = JSON.stringify({
    filters: q.filters,
    sort: q.sort.slice(0, 20),
    group: q.group.slice(0, 20),
    ...(typeof q.base === 'string' ? { base: q.base.slice(0, 20) } : {}),
    ...(typeof q.layout === 'string' ? { layout: q.layout.slice(0, 20) } : {}),
    ...(typeof q.showCompleted === 'boolean' ? { showCompleted: q.showCompleted } : {}),
  });
  if (sized.length > 8192) throw new HttpError(400, 'That view is too large');
  let order: string[] | undefined;
  if (q.order !== undefined) {
    if (!Array.isArray(q.order) || q.order.length > 1500 || !q.order.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 64))
      throw new HttpError(400, 'Invalid view order');
    order = [...new Set(q.order as string[])];
  }
  const { workspaces, ...filters } = JSON.parse(JSON.stringify(q.filters)) as Record<string, unknown>;
  const query: TaskViewQuery = {
    filters,
    sort: q.sort.slice(0, 20),
    group: q.group.slice(0, 20),
    ...(typeof q.base === 'string' ? { base: q.base.slice(0, 20) } : {}),
    ...(typeof q.showCompleted === 'boolean' ? { showCompleted: q.showCompleted } : {}),
    ...(order ? { order } : {}),
  };
  return { query, workspaces, ...(typeof q.layout === 'string' ? { layout: q.layout.slice(0, 20) } : {}) };
}

const presentationOf = (v: unknown): SavedViewRow['presentation'] => {
  if (v !== 'list' && v !== 'calendar') throw new HttpError(400, 'presentation must be list or calendar');
  return v;
};
const calendarModeOf = (v: unknown): SavedViewRow['calendar_mode'] => {
  if (v !== null && v !== 'week' && v !== 'month') throw new HttpError(400, 'calendarMode must be week, month or null');
  return v;
};
const positionOf = (v: unknown): number => {
  const n = Number(v);
  if (v === null || typeof v === 'boolean' || !Number.isFinite(n)) throw new HttpError(400, 'Invalid position');
  return n;
};
const idOf = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[\w-]{8,64}$/.test(v)) throw new HttpError(400, 'Invalid id');
  return v;
};

/** The new API's `workspaces`: 'all', or ids of workspaces the caller is in (others are dropped; none left is a 400). */
function scopeOf(v: unknown, roles: Map<string, Role>): Scope {
  if (v === 'all') return 'all';
  if (!Array.isArray(v) || v.length > MAX_PICKS || !v.every((x) => typeof x === 'string' && x.length <= 64))
    throw new HttpError(400, 'workspaces must be "all" or a list of workspace ids');
  const picked = [...new Set(v as string[])].filter((id) => roles.has(id));
  if (!picked.length) throw new HttpError(400, 'Pick at least one of your workspaces');
  return picked;
}

/** The old API's filters.workspaces: [] = all, a list = those of the caller's workspaces (none left: undefined). */
function compatScope(raw: unknown, roles: Map<string, Role>): Scope | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (!raw.length) return 'all';
  const picked = [...new Set(raw.filter((x): x is string => typeof x === 'string'))].filter((id) => roles.has(id));
  return picked.length ? picked : undefined;
}

// ───────── Reading ─────────

interface Ctx {
  userId: string;
  /** The caller's workspaces (oldest first) and role in each. */
  roles: Map<string, Role>;
}

async function ctxOf(db: Db, userId: string): Promise<Ctx> {
  return { userId, roles: new Map((await repo.memberships(db, userId)).map((m) => [m.workspace_id, m.role])) };
}

/** A view's scope as ids for its owner: shared → [its workspace]; picked → picks the owner is still in; all → 'all'. */
function scopeFor(r: SavedViewRow, picks: string[], ownerRoles: Map<string, Role>): Scope {
  if (r.shared_workspace_id) return [r.shared_workspace_id];
  if (r.workspace_scope === 'all') return 'all';
  return picks.filter((id) => ownerRoles.has(id));
}

const canEdit = (r: SavedViewRow, c: Ctx) =>
  r.shared_workspace_id ? c.roles.has(r.shared_workspace_id) && (r.owner_id === c.userId || atLeast(c.roles.get(r.shared_workspace_id)!, 'admin')) : r.owner_id === c.userId;

function toSaved(r: SavedViewRow, picks: string[], c: Ctx): SavedTaskView {
  return {
    id: r.id,
    ownerId: r.owner_id,
    sharedWorkspaceId: r.shared_workspace_id,
    workspaces: scopeFor(r, picks, c.roles),
    presentation: r.presentation,
    calendarMode: r.calendar_mode,
    name: r.name,
    query: JSON.parse(r.query),
    position: r.position,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    canEdit: canEdit(r, c),
  };
}

/** The old shape, as seen from workspace `wsId`: filters.workspaces carries the scope ([] = all), layout is 'list'. */
function toCompat(r: SavedViewRow, picks: string[], c: Ctx, wsId: string): TaskView {
  const q = JSON.parse(r.query) as TaskViewQuery;
  const scope = scopeFor(r, picks, c.roles);
  return {
    id: r.id,
    workspaceId: wsId,
    ownerId: r.owner_id,
    shared: !!r.shared_workspace_id,
    name: r.name,
    query: { ...q, layout: 'list', filters: { ...q.filters, workspaces: scope === 'all' ? [] : scope } },
    position: r.position,
    createdAt: r.created_at,
  };
}

/** The workspace an old-API response names when no workspace was asked about (PATCH): shared, first pick, else first membership. */
function homeOf(r: SavedViewRow, picks: string[], c: Ctx): string {
  if (r.shared_workspace_id) return r.shared_workspace_id;
  const scope = scopeFor(r, picks, c.roles);
  return (scope === 'all' ? undefined : scope[0]) ?? picks[0] ?? [...c.roles.keys()][0] ?? '';
}

const picksOne = async (db: Db, id: string) => (await repo.picksOf(db, [id])).get(id) ?? [];

/** A view the caller may change: their own personal view, or a shared one of a workspace they are in (owner or admin). */
async function forChange(db: Db, id: string, c: Ctx): Promise<SavedViewRow> {
  const r = await repo.getView(db, id);
  if (!r) throw new HttpError(404, 'View not found');
  if (!r.shared_workspace_id) {
    if (r.owner_id !== c.userId) throw new HttpError(404, 'View not found');
    return r;
  }
  if (!c.roles.has(r.shared_workspace_id)) throw new HttpError(404, 'View not found');
  if (!canEdit(r, c)) throw new HttpError(403, 'Only owners and admins can change shared views');
  return r;
}

// ───────── Events ─────────

/** Who sees a view, before or after a change (null: it didn't exist). */
interface Audience {
  ownerId: string;
  sharedWs: string | null;
  /** Personal: the workspaces whose old list shows it. */
  workspaces: string[];
}

async function audienceOf(db: Db, r: SavedViewRow): Promise<Audience> {
  if (r.shared_workspace_id) return { ownerId: r.owner_id, sharedWs: r.shared_workspace_id, workspaces: [r.shared_workspace_id] };
  const workspaces = r.workspace_scope === 'all' ? (await repo.memberships(db, r.owner_id)).map((m) => m.workspace_id) : await picksOne(db, r.id);
  return { ownerId: r.owner_id, sharedWs: null, workspaces };
}

/** Members of the shared workspaces involved, looked up before publishing. */
async function notifyPlan(db: Db, audiences: (Audience | null)[]) {
  const sharedMembers = new Map<string, string[]>();
  for (const a of audiences) if (a?.sharedWs && !sharedMembers.has(a.sharedWs)) sharedMembers.set(a.sharedWs, await repo.memberIds(db, a.sharedWs));
  return () => {
    const savedTo = new Set<string>();
    const sharedWs = new Set<string>();
    const personal = new Map<string, Set<string>>();
    for (const a of audiences) {
      if (!a) continue;
      if (a.sharedWs) {
        for (const u of sharedMembers.get(a.sharedWs) ?? []) savedTo.add(u);
        sharedWs.add(a.sharedWs);
      } else {
        savedTo.add(a.ownerId);
        for (const ws of a.workspaces) personal.set(ws, new Set([...(personal.get(ws) ?? []), a.ownerId]));
      }
    }
    if (savedTo.size) publish({ type: 'saved-views' }, { userIds: [...savedTo] });
    for (const ws of sharedWs) publish({ type: 'task-views', workspaceId: ws });
    for (const [ws, users] of personal) if (!sharedWs.has(ws)) publish({ type: 'task-views', workspaceId: ws }, { userIds: [...users] });
  };
}

// ───────── Writing (shared by both APIs) ─────────

async function insertNew(db: Db, c: Ctx, row: Omit<SavedViewRow, 'position'> & { position?: number }, picks: string[]): Promise<SavedViewRow> {
  return inTx(db, async (tx) => {
    const { n, maxPos } = await repo.ownerStats(tx, c.userId);
    if (row.shared_workspace_id) {
      if ((await repo.sharedCount(tx, row.shared_workspace_id)) >= MAX_SHARED_VIEWS) throw new HttpError(400, `A workspace can have up to ${MAX_SHARED_VIEWS} shared views`);
    } else if (n >= MAX_SAVED_VIEWS) throw new HttpError(400, `You can save up to ${MAX_SAVED_VIEWS} views`);
    const full: SavedViewRow = { ...row, position: row.position ?? (maxPos ?? 0) + 1 };
    await repo.insertView(tx, full);
    await repo.setPicks(tx, full.id, picks);
    return (await repo.getView(tx, full.id))!;
  });
}

async function save(db: Db, next: SavedViewRow, picks: string[] | null): Promise<void> {
  await inTx(db, async (tx) => {
    await repo.updateView(tx, next);
    if (picks) await repo.setPicks(tx, next.id, picks);
  });
}

/** Apply a scope to a personal row: returns the picks to store. */
function applyScope(next: SavedViewRow, scope: Scope): string[] {
  next.workspace_scope = scope === 'all' ? 'all' : 'picked';
  return scope === 'all' ? [] : scope;
}

// ───────── New API ─────────

export function listSavedViews(userId: string): Promise<SavedTaskView[]> {
  return withAccountScope(userId, async (db) => {
    const c = await ctxOf(db, userId);
    const rows = await repo.listForAccount(db, userId);
    const picks = await repo.picksOf(db, rows.map((r) => r.id));
    return rows.map((r) => toSaved(r, picks.get(r.id) ?? [], c));
  });
}

/** POST /saved-views: a personal view. A client-chosen id makes the upload idempotent (409 only when the id is someone else's). */
export async function createSavedView(userId: string, b: Record<string, unknown>): Promise<SavedTaskView> {
  let notify = () => {};
  const out = await withAccountScope(userId, async (db) => {
    const c = await ctxOf(db, userId);
    const name = str(b.name, 'Name', 60);
    const pq = parseQuery(b.query);
    const presentation = b.presentation === undefined ? 'list' : presentationOf(b.presentation);
    const calendarMode = b.calendarMode === undefined ? null : calendarModeOf(b.calendarMode);
    let scope: Scope;
    if (b.workspaces !== undefined) scope = scopeOf(b.workspaces, c.roles);
    else if (Array.isArray(pq.workspaces)) scope = pq.workspaces.length ? scopeOf(pq.workspaces, c.roles) : 'all';
    else scope = 'all';
    let id = newId();
    if (b.id !== undefined) {
      id = idOf(b.id);
      const existing = await repo.getView(db, id);
      if (existing) {
        if (existing.owner_id !== userId) throw new HttpError(409, 'View id already used');
        return toSaved(existing, await picksOne(db, id), c);
      }
    }
    const ts = now();
    const row = await insertNew(
      db,
      c,
      {
        id,
        owner_id: userId,
        shared_workspace_id: null,
        workspace_scope: scope === 'all' ? 'all' : 'picked',
        presentation,
        calendar_mode: calendarMode,
        name,
        query: JSON.stringify(pq.query),
        created_at: ts,
        updated_at: ts,
        ...(b.position !== undefined ? { position: positionOf(b.position) } : {}),
      },
      scope === 'all' ? [] : scope,
    );
    const picks = await picksOne(db, id);
    notify = await notifyPlan(db, [await audienceOf(db, row)]);
    return toSaved(row, picks, c);
  });
  notify();
  return out;
}

/**
 * PATCH /saved-views/:id { name?, query?, workspaces?, presentation?, calendarMode?, position?, sharedWorkspaceId? }.
 * sharedWorkspaceId: a workspace id shares it there (admin there; the scope narrows to it); null unshares it (its
 * owner only; it keeps that workspace as its scope).
 */
export async function updateSavedView(userId: string, id: string, b: Record<string, unknown>): Promise<SavedTaskView> {
  let notify = () => {};
  const out = await withAccountScope(userId, async (db) => {
    const c = await ctxOf(db, userId);
    const r = await forChange(db, id, c);
    const before = await audienceOf(db, r);
    const next: SavedViewRow = { ...r };
    let picks: string[] | null = null;
    if (b.name !== undefined) next.name = str(b.name, 'Name', 60);
    if (b.query !== undefined) next.query = JSON.stringify(parseQuery(b.query).query);
    if (b.presentation !== undefined) next.presentation = presentationOf(b.presentation);
    if (b.calendarMode !== undefined) next.calendar_mode = calendarModeOf(b.calendarMode);
    if (b.position !== undefined) next.position = positionOf(b.position);
    if (b.sharedWorkspaceId !== undefined) {
      const to = b.sharedWorkspaceId;
      if (to === null) {
        if (r.shared_workspace_id) {
          if (r.owner_id !== userId) throw new HttpError(403, 'Only the person who made this view can stop sharing it');
          next.shared_workspace_id = null;
          picks = applyScope(next, [r.shared_workspace_id]);
        }
      } else {
        if (typeof to !== 'string') throw new HttpError(400, 'Invalid sharedWorkspaceId');
        if (to !== r.shared_workspace_id) {
          if (!c.roles.has(to)) throw new HttpError(404, 'Workspace not found');
          if (!atLeast(c.roles.get(to)!, 'admin')) throw new HttpError(403, 'Only owners and admins can share views');
          if (r.owner_id !== userId) throw new HttpError(403, 'Only the person who made this view can move it to another workspace');
          next.shared_workspace_id = to;
          next.workspace_scope = 'picked';
          picks = [];
        }
      }
    }
    if (b.workspaces !== undefined) {
      if (next.shared_workspace_id) {
        // A shared view covers its workspace only; sending that same scope back is fine.
        const sent: unknown = b.workspaces;
        const same = Array.isArray(sent) && sent.length === 1 && sent[0] === next.shared_workspace_id;
        if (!same) throw new HttpError(400, 'A shared view covers its own workspace only');
      } else picks = applyScope(next, scopeOf(b.workspaces, c.roles));
    }
    next.updated_at = now();
    await save(db, next, picks);
    const row = (await repo.getView(db, id))!;
    notify = await notifyPlan(db, [before, await audienceOf(db, row)]);
    return toSaved(row, await picksOne(db, id), c);
  });
  notify();
  return out;
}

/** DELETE /saved-views/:id and DELETE /task-views/:id: the one view, everywhere. */
export async function deleteSavedView(userId: string, id: string): Promise<{ ok: true }> {
  let notify = () => {};
  await withAccountScope(userId, async (db) => {
    const c = await ctxOf(db, userId);
    const r = await forChange(db, id, c);
    notify = await notifyPlan(db, [await audienceOf(db, r)]);
    await repo.deleteView(db, id);
  });
  notify();
  return { ok: true };
}

// ───────── Old API (per workspace) ─────────

/** GET /workspaces/:id/task-views: personal views whose scope includes the workspace, and its shared views. */
export function listCompat(userId: string, wsId: string): Promise<TaskView[]> {
  return withAccountScope(userId, async (db) => {
    await requireRole(db, wsId, userId, 'viewer');
    const c = await ctxOf(db, userId);
    const rows = await repo.listForWorkspace(db, wsId, userId);
    const picks = await repo.picksOf(db, rows.map((r) => r.id));
    return rows.map((r) => toCompat(r, picks.get(r.id) ?? [], c, wsId));
  });
}

/**
 * POST /workspaces/:id/task-views { id?, name, query, shared? }: a personal view, scoped by query.filters.workspaces
 * ([] = all, a list = picked) or else to this workspace; with shared: true a shared view of this workspace (admin).
 */
export async function createCompat(userId: string, wsId: string, b: Record<string, unknown>): Promise<TaskView> {
  let notify = () => {};
  const out = await withAccountScope(userId, async (db) => {
    const role = await requireRole(db, wsId, userId, 'viewer');
    const c = await ctxOf(db, userId);
    const shared = b.shared === true;
    if (shared && !atLeast(role, 'admin')) throw new HttpError(403, 'Only owners and admins can share views');
    const name = str(b.name, 'Name', 60);
    const pq = parseQuery(b.query);
    let id = newId();
    if (b.id !== undefined) {
      id = idOf(b.id);
      const existing = await repo.getView(db, id);
      if (existing) {
        if (existing.owner_id !== userId) throw new HttpError(409, 'View id already used');
        return toCompat(existing, await picksOne(db, id), c, wsId);
      }
    }
    const scope: Scope = shared ? [wsId] : (compatScope(pq.workspaces, c.roles) ?? [wsId]);
    const ts = now();
    const row = await insertNew(
      db,
      c,
      {
        id,
        owner_id: userId,
        shared_workspace_id: shared ? wsId : null,
        workspace_scope: scope === 'all' ? 'all' : 'picked',
        presentation: pq.layout === 'calendar' ? 'calendar' : 'list',
        calendar_mode: null,
        name,
        query: JSON.stringify(pq.query),
        created_at: ts,
        updated_at: ts,
      },
      shared || scope === 'all' ? [] : scope,
    );
    notify = await notifyPlan(db, [await audienceOf(db, row)]);
    return toCompat(row, await picksOne(db, id), c, wsId);
  });
  notify();
  return out;
}

/**
 * PATCH /task-views/:id { name?, position?, shared?, query? }. Old clients rebuild the whole query and drop fields
 * they don't know, so only what they own is replaced: filters (but not their workspaces), sort, group, showCompleted
 * and order; base is kept when omitted; the scope changes only when filters.workspaces is sent; presentation never.
 * shared: true shares a personal view in its one picked workspace (409 when it has none or several: pick one in a
 * newer app); changing shared needs owner/admin there, as before.
 */
export async function updateCompat(userId: string, id: string, b: Record<string, unknown>): Promise<TaskView> {
  let notify = () => {};
  const out = await withAccountScope(userId, async (db) => {
    const c = await ctxOf(db, userId);
    const r = await forChange(db, id, c);
    const before = await audienceOf(db, r);
    const next: SavedViewRow = { ...r };
    let picks: string[] | null = null;
    if (b.name !== undefined) next.name = str(b.name, 'Name', 60);
    if (b.position !== undefined) next.position = positionOf(b.position);
    if (b.query !== undefined) {
      const pq = parseQuery(b.query);
      const old = JSON.parse(r.query) as TaskViewQuery;
      const base = pq.query.base ?? old.base;
      const merged: TaskViewQuery = {
        filters: pq.query.filters,
        sort: pq.query.sort,
        group: pq.query.group,
        ...(base !== undefined ? { base } : {}),
        ...(pq.query.showCompleted !== undefined ? { showCompleted: pq.query.showCompleted } : {}),
        ...(pq.query.order ? { order: pq.query.order } : {}),
      };
      next.query = JSON.stringify(merged);
      if (!r.shared_workspace_id) {
        const scope = compatScope(pq.workspaces, c.roles);
        if (scope) picks = applyScope(next, scope);
      }
    }
    if (b.shared !== undefined) {
      if (typeof b.shared !== 'boolean') throw new HttpError(400, 'Invalid shared');
      if (b.shared && !next.shared_workspace_id) {
        const current = picks ?? (next.workspace_scope === 'picked' ? (await picksOne(db, id)).filter((w) => c.roles.has(w)) : []);
        if (next.workspace_scope !== 'picked' || current.length !== 1) throw new HttpError(409, 'Pick the one workspace to share this view in');
        if (!atLeast(c.roles.get(current[0]) ?? null, 'admin')) throw new HttpError(403, 'Only owners and admins can share views');
        next.shared_workspace_id = current[0];
        picks = [];
      } else if (!b.shared && next.shared_workspace_id) {
        const ws = next.shared_workspace_id;
        if (!atLeast(c.roles.get(ws) ?? null, 'admin')) throw new HttpError(403, 'Only owners and admins can share views');
        next.shared_workspace_id = null;
        picks = applyScope(next, [ws]);
      }
    }
    next.updated_at = now();
    await save(db, next, picks);
    const row = (await repo.getView(db, id))!;
    notify = await notifyPlan(db, [before, await audienceOf(db, row)]);
    const p = await picksOne(db, id);
    return toCompat(row, p, c, homeOf(row, p, c));
  });
  notify();
  return out;
}

// ───────── Export ─────────

/** The views a workspace export carries (the exporter's that cover it, and its shared ones), in both shapes. */
export async function viewsForExport(db: Db, wsId: string, userId: string) {
  const c = await ctxOf(db, userId);
  const rows = await repo.listForWorkspace(db, wsId, userId);
  const picks = await repo.picksOf(db, rows.map((r) => r.id));
  return {
    // The pre-037 rows, for older importers.
    taskViews: rows.map((r) => {
      const v = toCompat(r, picks.get(r.id) ?? [], c, wsId);
      return { id: v.id, owner_id: v.ownerId, shared: v.shared ? 1 : 0, name: v.name, query: v.query, position: v.position };
    }),
    savedViews: rows.map((r) => {
      const { canEdit: _canEdit, ...v } = toSaved(r, picks.get(r.id) ?? [], c);
      return v;
    }),
  };
}
