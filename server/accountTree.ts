// The account-wide tree reads, shared by GET /tree (server/routes/unified.ts) and the change feed (server/feed.ts),
// so a client applying the feed ends up with exactly the records a full GET /tree gives it. Each takes an optional
// list of ids: without it, everything the user can see in `workspaces`; with it, only those records (still only
// if visible).
import { db } from './db.ts';
import { NOTEBOOK_GRANT_RANK, NOTEBOOK_VISIBLE, capGrant, type GrantRole } from './access.ts';
import type { PageMeta, Section, TreeNotebook, Workspace } from '../shared/types.ts';

const RANK_GRANT: GrantRole[] = ['view', 'view', 'edit', 'manage'];

export type MyWorkspace = Workspace & { isDefault: boolean };

/** The caller's workspaces, in GET /workspaces order, with their role. */
export function myWorkspaces(userId: string): MyWorkspace[] {
  const def = db.prepare('SELECT default_workspace_id FROM users WHERE id = ?').pluck().get(userId) as string | null;
  return (
    db
      .prepare(
        `SELECT w.id, w.name, m.role, w.created_at AS createdAt, w.icon, w.icon_color AS iconColor FROM workspaces w
         JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at`,
      )
      .all(userId) as Workspace[]
  ).map((w) => ({ ...w, isDefault: w.id === def }));
}

/** SQL: nobody in notebook `n`'s workspace but @userId can open it (the "only you" icon). */
export const ONLY_ME = `NOT EXISTS (SELECT 1 FROM notebook_grants og WHERE og.notebook_id = n.id AND NOT (og.principal_kind = 'user' AND og.principal_id = @userId) AND (
    (og.principal_kind = 'user' AND EXISTS (SELECT 1 FROM workspace_members om WHERE om.workspace_id = n.workspace_id AND om.user_id = og.principal_id))
    OR (og.principal_kind = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members om WHERE om.workspace_id = n.workspace_id AND om.user_id != @userId))
    OR (og.principal_kind = 'team' AND EXISTS (SELECT 1 FROM team_members otm JOIN teams ot ON ot.id = otm.team_id
          WHERE (ot.id = og.principal_id OR ot.parent_id = og.principal_id) AND otm.user_id != @userId))))`;

const IN_MINE = 'n.workspace_id IN (SELECT value FROM json_each(@ws))';
const ONLY_IDS = (col: string) => `(@ids IS NULL OR ${col} IN (SELECT value FROM json_each(@ids)))`;
const params = (userId: string, workspaces: Pick<Workspace, 'id'>[], ids?: string[]) => ({
  userId,
  ws: JSON.stringify(workspaces.map((w) => w.id)),
  ids: ids ? JSON.stringify(ids) : null,
});

/** Notebooks the user can see (not in Trash), with their role and the "only me" flag, by position. */
export function treeNotebooks(userId: string, workspaces: Workspace[], ids?: string[]): TreeNotebook[] {
  return (
    db
      .prepare(
        `SELECT n.id, n.workspace_id AS workspaceId, n.name, n.color, n.visibility, n.created_by AS createdBy, n.position,
           ${NOTEBOOK_GRANT_RANK} AS rank, ${ONLY_ME} AS onlyMe
         FROM notebooks n WHERE ${IN_MINE} AND ${ONLY_IDS('n.id')} AND ${NOTEBOOK_VISIBLE} ORDER BY n.position, n.id`,
      )
      .all(params(userId, workspaces, ids)) as (Omit<TreeNotebook, 'myRole' | 'onlyMe'> & { rank: number; onlyMe: number })[]
  ).map(({ rank, onlyMe, ...n }) => {
    const role = workspaces.find((w) => w.id === n.workspaceId)!.role;
    return { ...n, myRole: capGrant(RANK_GRANT[rank] ?? 'view', role), onlyMe: !!onlyMe } satisfies TreeNotebook;
  });
}

/** Sections the user can see (neither they nor their notebook in Trash), by position. */
export function treeSections(userId: string, workspaces: Pick<Workspace, 'id'>[], ids?: string[]): Section[] {
  return db
    .prepare(
      `SELECT s.id, s.notebook_id AS notebookId, s.parent_id AS parentId, s.name, s.color, s.position,
         s.default_template_id AS defaultTemplateId, s.no_default_template AS noDefaultTemplate FROM sections s
       JOIN notebooks n ON n.id = s.notebook_id WHERE ${IN_MINE} AND ${ONLY_IDS('s.id')} AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE} ORDER BY s.position, s.id`,
    )
    .all(params(userId, workspaces, ids))
    .map((s) => ({ ...(s as Section), noDefaultTemplate: !!(s as { noDefaultTemplate: unknown }).noDefaultTemplate }));
}

/** Pages the user can see (meta only; someone else's locked pages left out, the user's own marked `locked`), by position. */
export function treePages(userId: string, workspaces: Pick<Workspace, 'id'>[], ids?: string[]): PageMeta[] {
  return db
    .prepare(
      `SELECT pg.id, pg.section_id AS sectionId, pg.title, pg.icon, pg.kind, pg.position, pg.updated_at AS updatedAt,
         pg.updated_by AS updatedBy, pg.locked_by IS NOT NULL AS locked
       FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
       WHERE ${IN_MINE} AND ${ONLY_IDS('pg.id')} AND pg.deleted_at IS NULL AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE}
         AND (pg.locked_by IS NULL OR pg.locked_by = @userId) ORDER BY pg.position, pg.id`,
    )
    .all(params(userId, workspaces, ids))
    .map((r) => {
      const { locked, ...pg } = r as Omit<PageMeta, 'locked'> & { locked: number };
      return locked ? { ...pg, locked: true } : pg;
    }) as PageMeta[];
}
