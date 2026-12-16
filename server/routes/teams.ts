// Tags, teams and saved task views (migration 014, track 1 of docs/PLAN_FEEDBACK_1.md). Owner: Tasks.
//   Tags: every member sees them; anyone who can edit creates one; owners/admins rename, recolour and delete.
//   Teams: every member sees them; owners/admins manage teams, subteams (one level) and members.
//   Task views: personal by default (only the owner sees them); owners/admins can share one with everyone. Since
//   migration 037 they live above workspaces (server/savedViews.ts); the calls here are the old API over them.
import { Router } from 'express';
import { newId, now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import { requireRole, roleIn } from '../data/access/repo.ts';
import * as repo from '../data/teams/repo.ts';
import type { TagRow, TeamRow } from '../data/teams/repo.ts';
import * as savedViews from '../savedViews.ts';
import { publish } from '../events.ts';
import { getTask } from '../data/tasks/repo.ts';
import { HttpError, h, param, str } from '../http.ts';
import type { Tag, Team } from '../../shared/types.ts';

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
      const counts = await repo.tagTaskCounts(db, param(req, 'id'));
      return (await listTags(db, param(req, 'id'))).map((t) => ({ ...t, taskCount: counts.get(t.id) ?? 0 }));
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
      return { ok: true, removedFrom: tasks.length };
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

// ───────────── Saved task views (old per-workspace API) ─────────────
// Since migration 037 views live above workspaces (server/savedViews.ts, GET /saved-views). These calls keep their
// shapes for older clients and read and write the new tables (docs/rewrite/tasks-workspaces-calendar.md §2.3).

const viewBody = (b: unknown): Record<string, unknown> => (b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

teamRoutes.get('/workspaces/:id/task-views', h((req) => savedViews.listCompat(req.user.id, param(req, 'id'))));

// Anyone who can read the workspace can save personal views; sharing one needs owner/admin.
// A client-chosen id makes the upload of device-only views idempotent.
teamRoutes.post('/workspaces/:id/task-views', h((req) => savedViews.createCompat(req.user.id, param(req, 'id'), viewBody(req.body))));

teamRoutes.patch('/task-views/:id', h((req) => savedViews.updateCompat(req.user.id, param(req, 'id'), viewBody(req.body))));

teamRoutes.delete('/task-views/:id', h((req) => savedViews.deleteSavedView(req.user.id, param(req, 'id'))));
