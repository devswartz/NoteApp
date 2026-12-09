// Tags, teams and saved task views (migration 014, track 1 of docs/PLAN_FEEDBACK_1.md). Owner: Tasks.
//   Tags: every member sees them; anyone who can edit creates one; owners/admins rename, recolour and delete.
//   Teams: every member sees them; owners/admins manage teams, subteams (one level) and members.
//   Task views: personal by default (only the owner sees them); owners/admins can share one with everyone.
import { Router, type Request } from 'express';
import { newId, now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import { atLeast, requireRole, roleIn } from '../data/access/repo.ts';
import * as repo from '../data/teams/repo.ts';
import type { TagRow, TeamRow, ViewRow } from '../data/teams/repo.ts';
import { publish } from '../events.ts';
import { getTask } from '../data/tasks/repo.ts';
import { HttpError, h, param, str } from '../http.ts';
import type { Tag, TaskView, Team } from '../../shared/types.ts';

export const teamRoutes = Router();

const HEX = /^#[0-9a-fA-F]{6}$/;
/** Tag and team colours picked when none is given. */
export const LABEL_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#14b8a6', '#64748b'];
const color = (v: unknown, fallback: string) => {
  if (v === undefined) return fallback;
  if (typeof v !== 'string' || !HEX.test(v)) throw new HttpError(400, 'Invalid colour');
  return v.toLowerCase();
};
const nextColor = async (db: Db, table: 'tags' | 'teams', wsId: string) => LABEL_COLORS[(await repo.countIn(db, table, wsId)) % LABEL_COLORS.length];
const MAX_TAGS = 500;
const MAX_TEAMS = 200;
const MAX_VIEWS = 200;

/** Re-publish tasks whose tags or team just changed underneath them (delete, merge), with a fresh updated_at. */
async function republishTasks(db: Db, ids: string[]) {
  if (!ids.length) return;
  await repo.touchTasks(db, ids, now());
  for (const id of ids) {
    const t = await getTask(db, id);
    if (t) publish({ type: 'task', task: t });
  }
}

// ───────────── Tags ─────────────

const toTag = (r: TagRow): Tag => ({ id: r.id, workspaceId: r.workspace_id, name: r.name, color: r.color, createdBy: r.created_by, createdAt: r.created_at });
const tagName = (v: unknown) => {
  const name = str(v, 'Name', 40).replace(/^#+/, '').trim();
  if (!name) throw new HttpError(400, 'Name is required');
  return name;
};

export async function listTags(db: Db, wsId: string): Promise<Tag[]> {
  return (await repo.listTags(db, wsId)).map(toTag);
}

async function tagOr404(id: string, userId: string, min: 'viewer' | 'admin'): Promise<TagRow> {
  return withAccountScope(userId, async (db) => {
    const r = await repo.getTag(db, id);
    if (!r || !(await roleIn(db, r.workspace_id, userId))) throw new HttpError(404, 'Tag not found');
    await requireRole(db, r.workspace_id, userId, min);
    return r;
  });
}

teamRoutes.get(
  '/workspaces/:id/tags',
  h((req) =>
    withOrgScope(param(req, 'id'), async (db) => {
      await requireRole(db, param(req, 'id'), req.user.id, 'viewer');
      return listTags(db, param(req, 'id'));
    }),
  ),
);

// Creating an existing name (any case) returns that tag, so two people adding "#waiting" at once get one tag.
teamRoutes.post(
  '/workspaces/:id/tags',
  h((req) => {
    const wsId = param(req, 'id');
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'member');
      const name = tagName(req.body?.name);
      // Check and insert in one transaction, as the synchronous code was one uninterrupted run.
      const tag = await inTx(db, async (tx) => {
        const existing = await repo.tagByName(tx, wsId, name);
        if (existing) return { row: existing, created: false };
        if ((await repo.countIn(tx, 'tags', wsId)) >= MAX_TAGS) throw new HttpError(400, `A workspace can have up to ${MAX_TAGS} tags`);
        const id = newId();
        await repo.insertTag(tx, { id, workspace_id: wsId, name, color: color(req.body?.color, await nextColor(tx, 'tags', wsId)), created_by: req.user.id, created_at: now() });
        return { row: (await repo.getTag(tx, id))!, created: true };
      });
      if (tag.created) publish({ type: 'tags', workspaceId: wsId });
      return toTag(tag.row);
    });
  }),
);

teamRoutes.patch(
  '/tags/:id',
  h(async (req) => {
    const r = await tagOr404(param(req, 'id'), req.user.id, 'admin');
    const name = req.body?.name !== undefined ? tagName(req.body.name) : r.name;
    const c = color(req.body?.color, r.color);
    return withOrgScope(r.workspace_id, async (db) => {
      const row = await inTx(db, async (tx) => {
        if (await repo.tagNameTaken(tx, r.workspace_id, name, r.id)) throw new HttpError(409, 'A tag with that name already exists');
        await repo.updateTag(tx, r.id, name, c);
        return (await repo.getTag(tx, r.id))!;
      });
      publish({ type: 'tags', workspaceId: r.workspace_id });
      return toTag(row);
    });
  }),
);

teamRoutes.delete(
  '/tags/:id',
  h(async (req) => {
    const r = await tagOr404(param(req, 'id'), req.user.id, 'admin');
    return withOrgScope(r.workspace_id, async (db) => {
      const tasks = await inTx(db, async (tx) => {
        const ids = await repo.taggedTaskIds(tx, r.id);
        await repo.deleteTag(tx, r.id); // task_tags cascade
        return ids;
      });
      publish({ type: 'tags', workspaceId: r.workspace_id });
      await republishTasks(db, tasks);
      return { ok: true };
    });
  }),
);

// ───────────── Teams ─────────────

export async function listTeams(db: Db, wsId: string): Promise<Team[]> {
  const rows = await repo.listTeamRows(db, wsId);
  const members = await repo.teamMembersIn(db, wsId);
  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    parentId: r.parent_id,
    name: r.name,
    color: r.color,
    position: r.position,
    memberIds: members.filter((m) => m.team_id === r.id).map((m) => m.user_id),
  }));
}

async function teamOr404(id: string, userId: string): Promise<TeamRow> {
  return withAccountScope(userId, async (db) => {
    const r = await repo.getTeam(db, id);
    if (!r || !(await roleIn(db, r.workspace_id, userId))) throw new HttpError(404, 'Team not found');
    await requireRole(db, r.workspace_id, userId, 'admin');
    return r;
  });
}

/** A valid parent for a subteam: a top-level team in the same workspace (subteams are one level deep). */
async function checkParent(db: Db, wsId: string, parentId: unknown, selfId?: string): Promise<string | null> {
  if (parentId === null || parentId === undefined) return null;
  if (typeof parentId !== 'string') throw new HttpError(400, 'Invalid parent team');
  const p = await repo.teamIn(db, parentId, wsId);
  if (!p) throw new HttpError(400, 'Invalid parent team');
  if (p.parent_id) throw new HttpError(400, 'Subteams can’t have subteams');
  if (selfId && (p.id === selfId || (await repo.hasSubteams(db, selfId)))) throw new HttpError(400, 'A team with subteams can’t become a subteam');
  return p.id;
}

const teamsChanged = (wsId: string) => publish({ type: 'teams', workspaceId: wsId });

teamRoutes.get(
  '/workspaces/:id/teams',
  h((req) =>
    withOrgScope(param(req, 'id'), async (db) => {
      await requireRole(db, param(req, 'id'), req.user.id, 'viewer');
      return listTeams(db, param(req, 'id'));
    }),
  ),
);

teamRoutes.post(
  '/workspaces/:id/teams',
  h((req) => {
    const wsId = param(req, 'id');
    return withOrgScope(wsId, async (db) => {
      await requireRole(db, wsId, req.user.id, 'admin');
      const name = str(req.body?.name, 'Name', 60);
      const parentId = await checkParent(db, wsId, req.body?.parentId);
      // Count, position and insert in one transaction (one uninterrupted run before).
      const id = await inTx(db, async (tx) => {
        const { n, maxPos } = await repo.teamStats(tx, wsId);
        if (n >= MAX_TEAMS) throw new HttpError(400, `A workspace can have up to ${MAX_TEAMS} teams`);
        const id = newId();
        const c = color(req.body?.color, await nextColor(tx, 'teams', wsId));
        await repo.insertTeam(tx, { id, workspace_id: wsId, parent_id: parentId, name, color: c, position: (maxPos ?? 0) + 1, created_at: now() });
        return id;
      });
      if (Array.isArray(req.body?.memberIds)) await setMembers(db, id, wsId, req.body.memberIds);
      teamsChanged(wsId);
      return (await listTeams(db, wsId)).find((t) => t.id === id);
    });
  }),
);

teamRoutes.patch(
  '/teams/:id',
  h(async (req) => {
    const r = await teamOr404(param(req, 'id'), req.user.id);
    const b = req.body ?? {};
    return withOrgScope(r.workspace_id, async (db) => {
      const name = b.name !== undefined ? str(b.name, 'Name', 60) : r.name;
      const parentId = b.parentId !== undefined ? await checkParent(db, r.workspace_id, b.parentId, r.id) : r.parent_id;
      const position = b.position !== undefined ? Number(b.position) : r.position;
      if (!Number.isFinite(position)) throw new HttpError(400, 'Invalid position');
      await repo.updateTeam(db, r.id, { name, color: color(b.color, r.color), parentId, position });
      teamsChanged(r.workspace_id);
      return (await listTeams(db, r.workspace_id)).find((t) => t.id === r.id);
    });
  }),
);

teamRoutes.delete(
  '/teams/:id',
  h(async (req) => {
    const r = await teamOr404(param(req, 'id'), req.user.id);
    return withOrgScope(r.workspace_id, async (db) => {
      // Its subteams go with it; their tasks keep everything else and lose the team.
      const tasks = await inTx(db, async (tx) => {
        const ids = await repo.teamTaskIds(tx, r.id);
        await repo.deleteTeam(tx, r.id);
        return ids;
      });
      teamsChanged(r.workspace_id);
      await republishTasks(db, tasks);
      return { ok: true };
    });
  }),
);

async function setMembers(db: Db, teamId: string, wsId: string, userIds: unknown) {
  if (!Array.isArray(userIds) || userIds.length > 1000 || userIds.some((u) => typeof u !== 'string')) throw new HttpError(400, 'Invalid members');
  for (const u of userIds as string[]) if (!(await roleIn(db, wsId, u))) throw new HttpError(400, 'Only workspace members can join a team');
  await inTx(db, (tx) => repo.replaceTeamMembers(tx, teamId, userIds as string[]));
}

teamRoutes.put(
  '/teams/:id/members',
  h(async (req) => {
    const r = await teamOr404(param(req, 'id'), req.user.id);
    return withOrgScope(r.workspace_id, async (db) => {
      await setMembers(db, r.id, r.workspace_id, req.body?.userIds);
      teamsChanged(r.workspace_id);
      return (await listTeams(db, r.workspace_id)).find((t) => t.id === r.id);
    });
  }),
);

// ───────────── Saved task views ─────────────

const toView = (r: ViewRow): TaskView => ({
  id: r.id,
  workspaceId: r.workspace_id,
  ownerId: r.owner_id,
  shared: !!r.shared,
  name: r.name,
  query: JSON.parse(r.query),
  position: r.position,
  createdAt: r.created_at,
});

export async function listViews(db: Db, wsId: string, userId: string): Promise<TaskView[]> {
  return (await repo.listViews(db, wsId, userId)).map(toView);
}

/**
 * The view's query: { filters: object, sort: string, group: string } plus, since the Tasks page redesign, the view it
 * starts from (base), its layout and the Completed toggle (showCompleted); at most 8 KB. The client validates field
 * values. Optional `order`: the view's manual order, up to 1500 task ids.
 */
function viewQuery(v: unknown): string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Invalid view');
  const q = v as Record<string, unknown>;
  if (!q.filters || typeof q.filters !== 'object' || Array.isArray(q.filters) || typeof q.sort !== 'string' || typeof q.group !== 'string')
    throw new HttpError(400, 'Invalid view');
  const json = JSON.stringify({
    filters: q.filters,
    sort: q.sort.slice(0, 20),
    group: q.group.slice(0, 20),
    ...(typeof q.base === 'string' ? { base: q.base.slice(0, 20) } : {}),
    ...(typeof q.layout === 'string' ? { layout: q.layout.slice(0, 20) } : {}),
    ...(typeof q.showCompleted === 'boolean' ? { showCompleted: q.showCompleted } : {}),
  });
  if (json.length > 8192) throw new HttpError(400, 'That view is too large');
  // The view's manual order ("Manual" sort): top-level task ids, on top of the 8 KB above.
  if (q.order === undefined) return json;
  if (!Array.isArray(q.order) || q.order.length > 1500 || !q.order.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 64))
    throw new HttpError(400, 'Invalid view order');
  return JSON.stringify({ ...JSON.parse(json), order: [...new Set(q.order as string[])] });
}

/** Notify whoever can see the view: everyone for a shared one, else only its owner. */
function viewsChanged(wsId: string, ownerId: string, shared: boolean) {
  publish({ type: 'task-views', workspaceId: wsId }, shared ? {} : { userIds: [ownerId] });
}

/** A view the caller may change: their own, or a shared one if they're an owner/admin. Others' personal views are 404. */
async function viewForChange(id: string, userId: string): Promise<ViewRow> {
  return withAccountScope(userId, async (db) => {
    const r = await repo.getView(db, id);
    const role = r ? await roleIn(db, r.workspace_id, userId) : null;
    if (!r || !role || (r.owner_id !== userId && !r.shared)) throw new HttpError(404, 'View not found');
    if (r.owner_id !== userId && !atLeast(role, 'admin')) throw new HttpError(403, 'Only owners and admins can change shared views');
    return r;
  });
}

teamRoutes.get(
  '/workspaces/:id/task-views',
  h((req) =>
    withOrgScope(param(req, 'id'), async (db) => {
      await requireRole(db, param(req, 'id'), req.user.id, 'viewer');
      return listViews(db, param(req, 'id'), req.user.id);
    }),
  ),
);

// Anyone who can read the workspace can save personal views; sharing one needs owner/admin.
// A client-chosen id makes the upload of device-only views idempotent.
teamRoutes.post(
  '/workspaces/:id/task-views',
  h((req) => withOrgScope(param(req, 'id'), (db) => createView(db, req))),
);

async function createView(db: Db, req: Request): Promise<TaskView> {
  const wsId = param(req, 'id');
  const role = await requireRole(db, wsId, req.user.id, 'viewer');
  const b = req.body ?? {};
  const shared = b.shared === true;
  if (shared && !atLeast(role, 'admin')) throw new HttpError(403, 'Only owners and admins can share views');
  const name = str(b.name, 'Name', 60);
  const query = viewQuery(b.query);
  let id = newId();
  if (b.id !== undefined) {
    if (typeof b.id !== 'string' || !/^[\w-]{8,64}$/.test(b.id)) throw new HttpError(400, 'Invalid id');
    const existing = await repo.getView(db, b.id);
    if (existing) {
      if (existing.owner_id !== req.user.id || existing.workspace_id !== wsId) throw new HttpError(409, 'View id already used');
      return toView(existing);
    }
    id = b.id;
  }
  // Count, position and insert in one transaction (one uninterrupted run before).
  const row = await inTx(db, async (tx) => {
    const { n, maxPos } = await repo.viewStats(tx, wsId, req.user.id);
    if (n >= MAX_VIEWS) throw new HttpError(400, `You can save up to ${MAX_VIEWS} views`);
    await repo.insertView(tx, { id, workspace_id: wsId, owner_id: req.user.id, shared: shared ? 1 : 0, name, query, position: (maxPos ?? 0) + 1, created_at: now() });
    return (await repo.getView(tx, id))!;
  });
  viewsChanged(wsId, req.user.id, shared);
  return toView(row);
}

teamRoutes.patch(
  '/task-views/:id',
  h(async (req) => {
    const r = await viewForChange(param(req, 'id'), req.user.id);
    const b = req.body ?? {};
    const name = b.name !== undefined ? str(b.name, 'Name', 60) : r.name;
    const query = b.query !== undefined ? viewQuery(b.query) : r.query;
    const position = b.position !== undefined ? Number(b.position) : r.position;
    if (!Number.isFinite(position)) throw new HttpError(400, 'Invalid position');
    let shared = !!r.shared;
    if (b.shared !== undefined) {
      if (typeof b.shared !== 'boolean') throw new HttpError(400, 'Invalid shared');
      if (b.shared !== shared && !atLeast(await withAccountScope(req.user.id, (db) => roleIn(db, r.workspace_id, req.user.id)), 'admin'))
        throw new HttpError(403, 'Only owners and admins can share views');
      shared = b.shared;
    }
    const row = await withOrgScope(r.workspace_id, async (db) => {
      await repo.updateView(db, r.id, { name, query, position, shared });
      return (await repo.getView(db, r.id))!;
    });
    viewsChanged(r.workspace_id, r.owner_id, shared || !!r.shared);
    return toView(row);
  }),
);

teamRoutes.delete(
  '/task-views/:id',
  h(async (req) => {
    const r = await viewForChange(param(req, 'id'), req.user.id);
    await withOrgScope(r.workspace_id, (db) => repo.deleteView(db, r.id));
    viewsChanged(r.workspace_id, r.owner_id, !!r.shared);
    return { ok: true };
  }),
);
