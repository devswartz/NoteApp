// Workspace activity feed ("who changed what"). Owner: Collaboration & Access.
//
// Recording is passive: `activityRecorder` (registered right after
// requireAuth) watches mutating requests. For each one that matches a rule
// below it snapshots what's needed before the handler runs (e.g. the name of
// something about to be deleted), captures the JSON response, and on success
// writes one `activity` row. Other areas don't call anything; a failure here
// is logged and never affects the request. Page content edits come from the
// collab server (onPageSaved), coalesced per person and page.
//
// Reading (`GET /workspaces/:id/activity`) hides entries about notebooks and
// tasks the reader can't see.
//
// The lookups and writers are dual-mode computations in server/data/activity/core.ts (Postgres migration domain 13c);
// the feed runs them through the repository layer. `recordActivity`, `pageActivityCtx` and `taskActivityCtx` here are
// synchronous, for the AI connector (server/mcp/tools.ts, not ported yet); repository code uses
// server/data/activity/repo.ts.
import { Router, type Request, type RequestHandler } from 'express';
import { db as rawDb } from '../db.ts';
import { lockOpen, pageLockedBy, requireRole } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope, withSystemScope } from '../data/db.ts';
import * as core from '../data/activity/core.ts';
import { nbCtx, nbInfo, pageInfo, q, secInfo, taskCtx, taskInfo, userName, wsName, type NotebookInfo, type PageInfo, type SectionInfo, type TaskInfo } from '../data/activity/core.ts';
import * as repo from '../data/activity/repo.ts';
import { runAsync, runSync, type Q } from '../platform/db/dual.ts';
import { now } from '../db.ts';
import { onPageSaved } from '../collab.ts';
import { log } from '../log.ts';
import { h, param } from '../http.ts';
import type { ActivityItem } from '../../shared/types.ts';

export const activityRoutes = Router();

export type { ActivityEntry } from '../data/activity/core.ts';
type ActivityEntry = core.ActivityEntry;

/** Where an entry about a page or a task belongs, for callers outside the request recorder (the AI connector, server/mcp/). */
export const pageActivityCtx = (pageId: string) => runSync(rawDb, core.pageActivityCtx(pageId));
export const taskActivityCtx = (taskId: string) => runSync(rawDb, core.taskActivityCtx(taskId));
/** Write one entry, synchronously (the AI connector; repository code uses data/activity/repo.ts recordActivity). */
export const recordActivity = (e: ActivityEntry): void => runSync(rawDb, core.recordActivity(e));

// ───────────── Rules ─────────────

interface Ctx {
  userId: string;
  m: RegExpMatchArray;
  body: Record<string, unknown>;
  res: Record<string, unknown> | null;
  before: unknown;
}
interface Rule {
  method: string;
  re: RegExp;
  /** Snapshot taken before the handler runs. */
  before?: (m: RegExpMatchArray) => Q<unknown>;
  describe: (c: Ctx) => Q<ActivityEntry | null>;
}

const ID = '([0-9a-f-]{36})';
const R = (s: string) => new RegExp(`^${s.replace(/:id/g, ID)}/?$`, 'i');

const RULES: Rule[] = [
  {
    method: 'POST',
    re: R('/workspaces/:id/notebooks'),
    describe: function* ({ userId, res }) {
      const nb = yield* nbInfo(res?.id);
      const c = nb && (yield* nbCtx(nb.id));
      return c && { ...c, actorId: userId, verb: 'created', targetType: 'notebook', targetId: nb.id, summary: `created notebook ${q(nb.name)}` };
    },
  },
  {
    method: 'PATCH',
    re: R('/notebooks/:id'),
    before: (m) => nbInfo(m[1]),
    describe: function* ({ userId, m, before }) {
      const b = before as NotebookInfo | null;
      const a = yield* nbInfo(m[1]);
      if (!a || !b) return null;
      const c = (yield* nbCtx(a.id))!;
      if (a.name !== b.name) return { ...c, actorId: userId, verb: 'renamed', targetType: 'notebook', targetId: a.id, summary: `renamed notebook ${q(b.name)} to ${q(a.name)}` };
      if (a.visibility !== b.visibility)
        return {
          ...c,
          private: true, // the change itself only matters to people who could see it before or after
          actorId: userId,
          verb: a.visibility === 'private' ? 'made-private' : 'shared',
          targetType: 'notebook',
          targetId: a.id,
          summary: a.visibility === 'private' ? `made notebook ${q(a.name)} private` : `shared notebook ${q(a.name)} with the workspace`,
        };
      return null;
    },
  },
  {
    method: 'PUT',
    re: R('/notebooks/:id/shares'),
    describe: function* ({ userId, m, res }) {
      const nb = yield* nbInfo(m[1]);
      const n = Array.isArray(res?.userIds) ? res!.userIds.length : 0;
      return (
        nb && {
          ...(yield* nbCtx(nb.id))!,
          actorId: userId,
          verb: 'shared',
          targetType: 'notebook',
          targetId: nb.id,
          summary: n ? `shared notebook ${q(nb.name)} with ${n} ${n === 1 ? 'person' : 'people'}` : `made notebook ${q(nb.name)} private to them`,
        }
      );
    },
  },
  {
    method: 'DELETE',
    re: R('/notebooks/:id'),
    before: (m) => nbInfo(m[1]),
    describe: function* ({ userId, before }) {
      const b = before as NotebookInfo | null;
      return b && { workspaceId: b.workspaceId, notebookId: b.id, private: b.visibility === 'private', actorId: userId, verb: 'deleted', targetType: 'notebook', targetId: b.id, summary: `deleted notebook ${q(b.name)}` };
    },
  },
  {
    method: 'POST',
    re: R('/notebooks/:id/sections'),
    describe: function* ({ userId, m, res }) {
      const s = yield* secInfo(res?.id);
      const nb = yield* nbInfo(m[1]);
      return s && nb && { ...(yield* nbCtx(nb.id))!, actorId: userId, verb: 'created', targetType: 'section', targetId: s.id, summary: `added section ${q(s.name)} to ${q(nb.name)}` };
    },
  },
  {
    method: 'PATCH',
    re: R('/sections/:id'),
    before: (m) => secInfo(m[1]),
    describe: function* ({ userId, m, before }) {
      const b = before as SectionInfo | null;
      const a = yield* secInfo(m[1]);
      if (!a || !b) return null;
      if (a.name !== b.name) return { ...(yield* nbCtx(a.notebookId))!, actorId: userId, verb: 'renamed', targetType: 'section', targetId: a.id, summary: `renamed section ${q(b.name)} to ${q(a.name)}` };
      if (a.notebookId !== b.notebookId)
        return { ...(yield* nbCtx(a.notebookId))!, actorId: userId, verb: 'moved', targetType: 'section', targetId: a.id, summary: `moved section ${q(a.name)} to ${q((yield* nbInfo(a.notebookId))?.name)}` };
      return null;
    },
  },
  {
    method: 'POST',
    re: R('/sections/:id/move'),
    before: (m) => secInfo(m[1]),
    describe: function* ({ userId, m, before }) {
      const b = before as SectionInfo | null;
      const a = yield* secInfo(m[1]);
      if (!a || !b || a.notebookId === b.notebookId) return null; // reorder only
      return { ...(yield* nbCtx(a.notebookId))!, actorId: userId, verb: 'moved', targetType: 'section', targetId: a.id, summary: `moved section ${q(a.name)} to ${q((yield* nbInfo(a.notebookId))?.name)}` };
    },
  },
  {
    method: 'POST',
    re: R('/sections/:id/copy'),
    describe: function* ({ userId, res }) {
      const s = yield* secInfo(res?.id);
      return s && { ...(yield* nbCtx(s.notebookId))!, actorId: userId, verb: 'copied', targetType: 'section', targetId: s.id, summary: `copied a section to ${q(s.name)}` };
    },
  },
  {
    method: 'DELETE',
    re: R('/sections/:id'),
    before: function* (m) {
      const s = yield* secInfo(m[1]);
      return s && { s, c: yield* nbCtx(s.notebookId) };
    },
    describe: function* ({ userId, before }) {
      const b = before as { s: SectionInfo; c: core.NbCtx | null } | null;
      return b?.c ? { ...b.c, actorId: userId, verb: 'deleted', targetType: 'section', targetId: b.s.id, summary: `deleted section ${q(b.s.name)}` } : null;
    },
  },
  {
    method: 'POST',
    re: R('/sections/:id/pages'),
    describe: function* ({ userId, res }) {
      const p = yield* pageInfo(res?.id);
      return p && { ...(yield* nbCtx(p.notebookId))!, actorId: userId, verb: 'created', targetType: 'page', targetId: p.id, summary: `created page ${q(p.title)}` };
    },
  },
  {
    method: 'PATCH',
    re: R('/pages/:id'),
    before: (m) => pageInfo(m[1]),
    describe: function* ({ userId, m, before }) {
      const b = before as PageInfo | null;
      const a = yield* pageInfo(m[1]);
      if (!a || !b) return null;
      if (a.title !== b.title && b.title) return { ...(yield* nbCtx(a.notebookId))!, actorId: userId, verb: 'renamed', targetType: 'page', targetId: a.id, summary: `renamed page ${q(b.title)} to ${q(a.title)}` };
      if (a.sectionId !== b.sectionId)
        return { ...(yield* nbCtx(a.notebookId))!, actorId: userId, verb: 'moved', targetType: 'page', targetId: a.id, summary: `moved page ${q(a.title)} to ${q((yield* secInfo(a.sectionId))?.name)}` };
      return null;
    },
  },
  {
    method: 'POST',
    re: R('/pages/:id/move'),
    before: (m) => pageInfo(m[1]),
    describe: function* ({ userId, m, before }) {
      const b = before as PageInfo | null;
      const a = yield* pageInfo(m[1]);
      if (!a || !b || a.sectionId === b.sectionId) return null;
      return { ...(yield* nbCtx(a.notebookId))!, actorId: userId, verb: 'moved', targetType: 'page', targetId: a.id, summary: `moved page ${q(a.title)} to ${q((yield* secInfo(a.sectionId))?.name)}` };
    },
  },
  {
    method: 'POST',
    re: R('/pages/:id/copy'),
    describe: function* ({ userId, res }) {
      const p = yield* pageInfo(res?.id);
      return p && { ...(yield* nbCtx(p.notebookId))!, actorId: userId, verb: 'copied', targetType: 'page', targetId: p.id, summary: `duplicated a page as ${q(p.title)}` };
    },
  },
  {
    method: 'DELETE',
    re: R('/pages/:id'),
    before: function* (m) {
      const p = yield* pageInfo(m[1]);
      return p && { p, c: yield* nbCtx(p.notebookId) };
    },
    describe: function* ({ userId, before }) {
      const b = before as { p: PageInfo; c: core.NbCtx | null } | null;
      return b?.c ? { ...b.c, actorId: userId, verb: 'deleted', targetType: 'page', targetId: b.p.id, summary: `deleted page ${q(b.p.title)}` } : null;
    },
  },
  {
    method: 'POST',
    re: R('/workspaces/:id/tasks'),
    describe: function* ({ userId, res }) {
      const t = yield* taskInfo(res?.id);
      if (!t || !t.title.trim()) return null; // inline "[] " tasks are titled a moment later (see PATCH)
      const who = t.assigneeId && t.assigneeId !== userId ? ` for ${yield* userName(t.assigneeId)}` : '';
      return { ...(yield* taskCtx(t)), actorId: userId, verb: 'created', targetType: 'task', targetId: t.id, summary: `added task ${q(t.title)}${who}` };
    },
  },
  {
    method: 'PATCH',
    re: R('/tasks/:id'),
    before: function* (m) {
      return { t: yield* taskInfo(m[1]), at: now() };
    },
    describe: function* ({ userId, m, before }) {
      const { t: b, at } = before as { t: TaskInfo | null; at: string };
      const a = (yield* taskInfo(m[1])) ?? null;
      if (!a || !b) return null;
      const base = { ...(yield* taskCtx(a)), actorId: userId, targetType: 'task' as const, targetId: a.id };
      // Completing a recurring task leaves it open (rolled forward) and inserts a done occurrence.
      const rolled = yield* core.rolledSince(a.id, at);
      if (b.status !== 'done' && (a.status === 'done' || rolled)) return { ...base, verb: 'completed', summary: `completed ${q(a.title)}` };
      if (b.status === 'done' && a.status === 'open') return { ...base, verb: 'reopened', summary: `reopened ${q(a.title)}` };
      if (a.assigneeId !== b.assigneeId)
        return a.assigneeId
          ? { ...base, verb: 'assigned', summary: `assigned ${q(a.title)} to ${a.assigneeId === userId ? 'themselves' : yield* userName(a.assigneeId)}` }
          : { ...base, verb: 'unassigned', summary: `unassigned ${q(a.title)}` };
      if (!b.title.trim() && a.title.trim()) return { ...base, verb: 'created', summary: `added task ${q(a.title)}` };
      return null;
    },
  },
  {
    method: 'DELETE',
    re: R('/tasks/:id'),
    before: function* (m) {
      const t = yield* taskInfo(m[1]);
      return t && { t, c: yield* taskCtx(t) };
    },
    describe: function* ({ userId, before }) {
      const b = before as { t: TaskInfo; c: { workspaceId: string; taskId: string; private: boolean } } | null;
      return b && b.t.title.trim() ? { ...b.c, actorId: userId, verb: 'deleted', targetType: 'task', targetId: b.t.id, summary: `deleted task ${q(b.t.title)}` } : null;
    },
  },
  {
    method: 'PATCH',
    re: R('/workspaces/:id'),
    before: (m) => wsName(m[1]),
    describe: function* ({ userId, m, before }) {
      const a = yield* wsName(m[1]);
      return a !== before ? { workspaceId: m[1], actorId: userId, verb: 'renamed', targetType: 'workspace', targetId: m[1], summary: `renamed the workspace to ${q(a)}` } : null;
    },
  },
  {
    method: 'POST',
    re: R('/workspaces/:id/members'),
    describe: function* ({ userId, m, body, res }) {
      const email = String(body.email ?? '').toLowerCase();
      const role = String(body.role ?? 'member');
      if (res?.status === 'added') {
        const u = yield* core.userByEmail(email);
        return { workspaceId: m[1], actorId: userId, verb: 'added', targetType: 'member', targetId: u?.id ?? email, summary: `added ${u?.name ?? email} as ${role}` };
      }
      return { workspaceId: m[1], actorId: userId, verb: 'invited', targetType: 'member', targetId: email, summary: `invited ${email} as ${role}` };
    },
  },
  {
    method: 'PATCH',
    re: R('/workspaces/:id/members/:id'),
    describe: function* ({ userId, m, body }) {
      return {
        workspaceId: m[1],
        actorId: userId,
        verb: 'role',
        targetType: 'member',
        targetId: m[2],
        summary: `made ${yield* userName(m[2])} ${body.role === 'admin' || body.role === 'owner' ? 'an' : 'a'} ${String(body.role)}`,
      };
    },
  },
  {
    method: 'DELETE',
    re: R('/workspaces/:id/members/:id'),
    before: (m) => userName(m[2]),
    describe: function* ({ userId, m, before }) {
      return m[2] === userId
        ? { workspaceId: m[1], actorId: userId, verb: 'left', targetType: 'member', targetId: m[2], summary: 'left the workspace' }
        : { workspaceId: m[1], actorId: userId, verb: 'removed', targetType: 'member', targetId: m[2], summary: `removed ${String(before)} from the workspace` };
    },
  },
  {
    method: 'POST',
    re: R('/pages/:id/comments'),
    describe: function* ({ userId, m, res }) {
      const p = yield* pageInfo(m[1]);
      return p && res?.id ? { ...(yield* nbCtx(p.notebookId))!, actorId: userId, verb: 'commented', targetType: 'comment', targetId: String(res.id), summary: `commented on ${q(p.title)}` } : null;
    },
  },
];

// ───────────── Writing ─────────────

export const activityRecorder: RequestHandler = async (req, res, next) => {
  if (req.method === 'GET' || !req.user) return next();
  let rule: Rule | undefined;
  let m: RegExpMatchArray | null = null;
  for (const r of RULES) {
    if (r.method !== req.method) continue;
    m = req.path.match(r.re);
    if (m) {
      rule = r;
      break;
    }
  }
  if (!rule || !m) return next();
  const userId = req.user.id;
  let before: unknown = null;
  try {
    before = rule.before ? ((await withAccountScope(userId, (db) => runAsync(db, rule.before!(m!)))) ?? null) : null;
  } catch (e) {
    console.error('[activity] snapshot failed', e);
  }
  let captured: Record<string, unknown> | null = null;
  const json = res.json.bind(res);
  res.json = (b: unknown) => {
    captured = b && typeof b === 'object' ? (b as Record<string, unknown>) : null;
    return json(b);
  };
  const body = (req.body ?? {}) as Record<string, unknown>;
  res.on('finish', () => {
    if (res.statusCode >= 300) return;
    void (async () => {
      const e = await withAccountScope(userId, (db) => runAsync(db, rule.describe({ userId, m: m!, body, res: captured, before })));
      if (e) await withOrgScope(e.workspaceId, (db) => repo.recordActivity(db, e));
    })().catch((err) => console.error('[activity] record failed', err));
  });
  next();
};

// Page content edits (collab saves), coalesced: one "edited" entry per person and page per 15 minutes.
onPageSaved((pageId, actorId) => {
  if (!actorId) return;
  void (async () => {
    const at = await withSystemScope('page saved', (db) => repo.pageEditCtx(db, pageId));
    if (!at) return;
    await withOrgScope(at.c.workspaceId, (db) => repo.recordPageEdit(db, at.p, at.c, actorId));
  })().catch((err) => log.error('activity: page edit entry failed', { err, pageId }));
});

// ───────────── Reading ─────────────

activityRoutes.get(
  '/workspaces/:id/activity',
  h((req: Request) => {
    const workspaceId = param(req, 'id');
    return withOrgScope(workspaceId, async (db) => {
      await requireRole(db, workspaceId, req.user.id, 'viewer');
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const before = Number(req.query.before) || null;
      const rows = await repo.listActivity(db, { workspaceId, userId: req.user.id, before, limit });
      // Entries about tasks on the caller's own locked page name the task: shown only while this sign-in has it unlocked.
      const out: ActivityItem[] = [];
      for (const { taskPage, ...r } of rows) if (!taskPage || (await lockOpen(db, await pageLockedBy(db, taskPage), req.user.id))) out.push(r as ActivityItem);
      return out;
    });
  }),
);
