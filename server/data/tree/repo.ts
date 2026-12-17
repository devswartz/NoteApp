// The tree: notebooks, sections and page metadata (positions, nesting, the account-wide tree reads). Rules live in
// server/routes/tree.ts and server/tree.ts; server/tree.ts keeps synchronous copies of the helpers that code not
// ported yet still calls (domains 5, 7, 13e). Same SQL and order as before.
import { all, column, first, run, value } from '../../platform/db/index.ts';
import { HttpError, NOTEBOOK_GRANT_RANK, NOTEBOOK_VISIBLE, NOTEBOOK_VISIBLE_ANY, capGrant, type GrantRole } from '../../access.ts';
import { publish } from '../../events.ts';
import { rowToTask, type TaskRow } from '../tasks/core.ts';
import { runAsync } from '../../platform/db/dual.ts';
import { MAX_SECTION_DEPTH } from '../../../shared/sections.ts';
import type { Notebook, PageMeta, Section, TreeNotebook, Workspace } from '../../../shared/types.ts';
import { ONLY_ME, type MyWorkspace } from '../../accountTree.ts';
import type { Db } from '../db.ts';

type Table = 'notebooks' | 'sections' | 'pages';
const RANK_GRANT: GrantRole[] = ['view', 'view', 'edit', 'manage'];

/** Next position at the end of a sibling list. */
export async function nextPos(exec: Db, table: Table, col: string, id: string): Promise<number> {
  return ((await value<number | null>(exec, `SELECT MAX(position) AS m FROM ${table} WHERE ${col} = ?`, [id])) ?? 0) + 1;
}

/** Re-broadcast tasks whose visibility may have changed. */
export async function refreshTasksForNotebook(exec: Db, notebookId: string) {
  const rows = await all<TaskRow>(exec, 'SELECT t.* FROM tasks t JOIN pages p ON p.id = t.page_id JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ?', [notebookId]);
  for (const r of rows) publish({ type: 'task', task: await runAsync(exec, rowToTask(r)) });
}

/** Position that puts an item at `index` among its siblings (see server/tree.ts positionAt). */
export async function positionAt(exec: Db, table: Table, col: string, parentId: string, index: number, selfId?: string): Promise<number> {
  const sibs = (
    await all<{ id: string; position: number }>(exec, `SELECT id, position FROM ${table} WHERE ${col} = ? AND deleted_at IS NULL ORDER BY position, id`, [parentId])
  ).filter((s) => s.id !== selfId);
  return between(sibs, index);
}

/**
 * Positions for `count` items inserted together at `index` among a section's pages, keeping their order. `exclude` are
 * the ids being moved (not counted as siblings).
 */
export async function pagePositionsAt(exec: Db, sectionId: string, index: number, count: number, exclude: string[]): Promise<number[]> {
  const skip = new Set(exclude);
  const sibs = (
    await all<{ id: string; position: number }>(exec, 'SELECT id, position FROM pages WHERE section_id = ? AND deleted_at IS NULL ORDER BY position, id', [sectionId])
  ).filter((s) => !skip.has(s.id));
  const i = !Number.isFinite(index) || index >= sibs.length ? sibs.length : Math.max(0, Math.floor(index));
  const lo = i > 0 ? sibs[i - 1].position : undefined;
  const hi = i < sibs.length ? sibs[i].position : undefined;
  return Array.from({ length: count }, (_, k) =>
    lo === undefined && hi === undefined ? 1 + k : hi === undefined ? lo! + 1 + k : lo === undefined ? hi - count + k : lo + ((hi - lo) * (k + 1)) / (count + 1),
  );
}

function between(sibs: { position: number }[], index: number): number {
  if (!sibs.length) return 1;
  if (!Number.isFinite(index) || index >= sibs.length) return sibs[sibs.length - 1].position + 1;
  if (index <= 0) return sibs[0].position - 1;
  return (sibs[index - 1].position + sibs[index].position) / 2;
}

// ── Subsections (see server/tree.ts) ──

type SectionLink = { id: string; name: string; notebook_id: string; parent_id: string | null };

/** Ids of `sectionId` and all sections nested under it (parents before children). */
export function sectionSubtree(exec: Db, sectionId: string): Promise<string[]> {
  return column<string>(
    exec,
    `WITH RECURSIVE sub(id, lvl) AS (SELECT ?, 0 UNION SELECT s.id, sub.lvl + 1 FROM sections s JOIN sub ON s.parent_id = sub.id WHERE sub.lvl < 20)
     SELECT id FROM sub ORDER BY lvl`,
    [sectionId],
  );
}

/** Section rows from the top-level ancestor down to `sectionId` (inclusive). */
export async function sectionChain(exec: Db, sectionId: string): Promise<SectionLink[]> {
  const out: SectionLink[] = [];
  for (let id: string | null = sectionId; id && out.length < 20; ) {
    const r: SectionLink | undefined = await first<SectionLink>(exec, 'SELECT id, name, notebook_id, parent_id FROM sections WHERE id = ?', [id]);
    if (!r || out.some((x) => x.id === r.id)) break;
    out.unshift(r);
    id = r.parent_id;
  }
  return out;
}

/** Levels in the subtree rooted at `sectionId` (1 when it has no subsections). */
export async function sectionHeight(exec: Db, sectionId: string): Promise<number> {
  return (await value<number>(
    exec,
    `WITH RECURSIVE sub(id, lvl) AS (SELECT ?, 1 UNION SELECT s.id, sub.lvl + 1 FROM sections s JOIN sub ON s.parent_id = sub.id WHERE sub.lvl < 20)
     SELECT MAX(lvl) AS h FROM sub`,
    [sectionId],
  ))!;
}

type Sib = { id: string; position: number };
const sectionSiblings = (exec: Db, notebookId: string, parentId: string | null): Promise<Sib[]> =>
  parentId
    ? all<Sib>(exec, 'SELECT id, position FROM sections WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position, id', [parentId])
    : all<Sib>(exec, 'SELECT id, position FROM sections WHERE notebook_id = ? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY position, id', [notebookId]);

/** Position at the end of a section's siblings. */
export const nextSectionPos = async (exec: Db, notebookId: string, parentId: string | null) =>
  ((await sectionSiblings(exec, notebookId, parentId)).at(-1)?.position ?? 0) + 1;

/** Like positionAt, among a section's siblings. */
export async function sectionPositionAt(exec: Db, notebookId: string, parentId: string | null, index: number, selfId?: string): Promise<number> {
  return between((await sectionSiblings(exec, notebookId, parentId)).filter((s) => s.id !== selfId), index);
}

/** Check that a section may live under `parentId` (see server/tree.ts checkSectionParent). Throws 400/404. */
export async function checkSectionParent(exec: Db, sectionId: string | null, notebookId: string, parentId: string | null) {
  if (!parentId) return;
  const parent = await first<{ notebook_id: string }>(exec, 'SELECT notebook_id FROM sections WHERE id = ? AND deleted_at IS NULL', [parentId]);
  if (!parent) throw new HttpError(404, 'That section no longer exists');
  if (parent.notebook_id !== notebookId) throw new HttpError(400, 'A subsection must be in the same notebook as its parent');
  if (sectionId && (await sectionSubtree(exec, sectionId)).includes(parentId))
    throw new HttpError(400, 'A section cannot be moved into itself or one of its subsections');
  if ((await sectionChain(exec, parentId)).length + (sectionId ? await sectionHeight(exec, sectionId) : 1) > MAX_SECTION_DEPTH)
    throw new HttpError(400, `Sections can be nested at most ${MAX_SECTION_DEPTH} levels deep`);
}

// ── Rows ──

export async function insertNotebook(
  exec: Db,
  n: { id: string; workspaceId: string; name: string; color: string; visibility: string; createdBy: string; position: number; createdAt: string },
) {
  await run(exec, 'INSERT INTO notebooks (id, workspace_id, name, color, visibility, created_by, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    n.id, n.workspaceId, n.name, n.color, n.visibility, n.createdBy, n.position, n.createdAt,
  ]);
}

export async function insertSection(exec: Db, s: { id: string; notebookId: string; parentId: string | null; name: string; color: string; position: number; createdAt: string }) {
  await run(exec, 'INSERT INTO sections (id, notebook_id, parent_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    s.id, s.notebookId, s.parentId, s.name, s.color, s.position, s.createdAt,
  ]);
}

/** Set one column of a notebook or section (name, color, position, parent_id, notebook_id). */
export async function setColumn(exec: Db, table: 'notebooks' | 'sections', col: 'name' | 'color' | 'position' | 'parent_id' | 'notebook_id', id: string, v: unknown) {
  await run(exec, `UPDATE ${table} SET ${col} = ? WHERE id = ?`, [v, id]);
}

export const notebookVisibility = (exec: Db, id: string) => value<string>(exec, 'SELECT visibility FROM notebooks WHERE id = ?', [id]);
export const sectionParent = async (exec: Db, id: string) => (await first<{ parent_id: string | null }>(exec, 'SELECT parent_id FROM sections WHERE id = ?', [id]))!.parent_id;
export const liveSectionNotebook = (exec: Db, id: string) => value<string>(exec, 'SELECT notebook_id FROM sections WHERE id = ? AND deleted_at IS NULL', [id]);
export const sectionCopySource = (exec: Db, id: string) =>
  first<{ name: string; color: string; parent_id: string | null }>(exec, 'SELECT name, color, parent_id FROM sections WHERE id = ?', [id]) as Promise<{
    name: string;
    color: string;
    parent_id: string | null;
  }>;
export const copyablePages = (exec: Db, sectionId: string) =>
  all<{ id: string; position: number }>(exec, 'SELECT id, position FROM pages WHERE section_id = ? AND deleted_at IS NULL AND locked_by IS NULL ORDER BY position, id', [sectionId]);
export const liveSubsections = (exec: Db, sectionId: string) =>
  all<{ id: string; name: string; color: string; position: number }>(
    exec,
    'SELECT id, name, color, position FROM sections WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position, id',
    [sectionId],
  );

// ── The per-workspace tree (GET /workspaces/:id/tree) ──

export async function workspaceTree(exec: Db, workspaceId: string, userId: string, withTrashed: boolean) {
  const p = { workspaceId, userId };
  const notebooks = await all<Notebook>(
    exec,
    `SELECT n.id, n.workspace_id AS workspaceId, n.name, n.color, n.visibility, n.created_by AS createdBy, n.position
     FROM notebooks n WHERE n.workspace_id = @workspaceId AND ${NOTEBOOK_VISIBLE} ORDER BY n.position, n.id`,
    p,
  );
  const sections = (
    await all<Section>(
      exec,
      `SELECT s.id, s.notebook_id AS notebookId, s.parent_id AS parentId, s.name, s.color, s.position,
         s.default_template_id AS defaultTemplateId, s.no_default_template AS noDefaultTemplate FROM sections s
       JOIN notebooks n ON n.id = s.notebook_id WHERE n.workspace_id = @workspaceId AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE} ORDER BY s.position, s.id`,
      p,
    )
  ).map((s) => ({ ...s, noDefaultTemplate: !!(s as { noDefaultTemplate: unknown }).noDefaultTemplate }));
  const pages = (
    await all<Omit<PageMeta, 'locked'> & { locked: number }>(
      exec,
      `SELECT pg.id, pg.section_id AS sectionId, pg.title, pg.icon, pg.kind, pg.position, pg.updated_at AS updatedAt,
         pg.updated_by AS updatedBy, pg.locked_by IS NOT NULL AS locked
       FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
       WHERE n.workspace_id = @workspaceId AND pg.deleted_at IS NULL AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE}
         AND (pg.locked_by IS NULL OR pg.locked_by = @userId) ORDER BY pg.position, pg.id`,
      p,
    )
  )
    // Someone else's locked page isn't listed at all; one's own is, with a lock (server/locks.ts).
    .map((r) => {
      const { locked, ...pg } = r;
      return locked ? { ...pg, locked: true } : pg;
    }) as PageMeta[];
  const trashedPages = withTrashed
    ? await all<{ id: string; title: string }>(
        exec,
        `SELECT pg.id, pg.title FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
         WHERE n.workspace_id = @workspaceId AND pg.deleted_at IS NOT NULL AND ${NOTEBOOK_VISIBLE_ANY}
           AND (pg.locked_by IS NULL OR pg.locked_by = @userId) ORDER BY pg.id`,
        p,
      )
    : [];
  return { notebooks, sections, pages, trashedPages };
}

// ── The account-wide tree (GET /tree and the change feed, server/feed.ts) ──

const IN_MINE = 'n.workspace_id IN (SELECT value FROM json_each(@ws))';
const ONLY_IDS = (col: string) => `(@ids IS NULL OR ${col} IN (SELECT value FROM json_each(@ids)))`;
const params = (userId: string, workspaces: Pick<Workspace, 'id'>[], ids?: string[]) => ({
  userId,
  ws: JSON.stringify(workspaces.map((w) => w.id)),
  ids: ids ? JSON.stringify(ids) : null,
});

/** The caller's workspaces, in GET /workspaces order, with their role. */
export async function myWorkspaces(exec: Db, userId: string): Promise<MyWorkspace[]> {
  const def = await value<string | null>(exec, 'SELECT default_workspace_id FROM users WHERE id = ?', [userId]);
  return (
    await all<Workspace>(
      exec,
      `SELECT w.id, w.name, m.role, w.created_at AS createdAt, w.icon, w.icon_color AS iconColor FROM workspaces w
       JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at, w.id`,
      [userId],
    )
  ).map((w) => ({ ...w, isDefault: w.id === def }));
}

export async function treeNotebooks(exec: Db, userId: string, workspaces: Workspace[], ids?: string[]): Promise<TreeNotebook[]> {
  return (
    await all<Omit<TreeNotebook, 'myRole' | 'onlyMe'> & { rank: number; onlyMe: number }>(
      exec,
      `SELECT n.id, n.workspace_id AS workspaceId, n.name, n.color, n.visibility, n.created_by AS createdBy, n.position,
         ${NOTEBOOK_GRANT_RANK} AS rank, ${ONLY_ME} AS onlyMe
       FROM notebooks n WHERE ${IN_MINE} AND ${ONLY_IDS('n.id')} AND ${NOTEBOOK_VISIBLE} ORDER BY n.position, n.id`,
      params(userId, workspaces, ids),
    )
  ).map(({ rank, onlyMe, ...n }) => {
    const role = workspaces.find((w) => w.id === n.workspaceId)!.role;
    return { ...n, myRole: capGrant(RANK_GRANT[rank] ?? 'view', role), onlyMe: !!onlyMe } satisfies TreeNotebook;
  });
}

export async function treeSections(exec: Db, userId: string, workspaces: Pick<Workspace, 'id'>[], ids?: string[]): Promise<Section[]> {
  return (
    await all<Section>(
      exec,
      `SELECT s.id, s.notebook_id AS notebookId, s.parent_id AS parentId, s.name, s.color, s.position,
         s.default_template_id AS defaultTemplateId, s.no_default_template AS noDefaultTemplate FROM sections s
       JOIN notebooks n ON n.id = s.notebook_id WHERE ${IN_MINE} AND ${ONLY_IDS('s.id')} AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE} ORDER BY s.position, s.id`,
      params(userId, workspaces, ids),
    )
  ).map((s) => ({ ...s, noDefaultTemplate: !!(s as { noDefaultTemplate: unknown }).noDefaultTemplate }));
}

export async function treePages(exec: Db, userId: string, workspaces: Pick<Workspace, 'id'>[], ids?: string[]): Promise<PageMeta[]> {
  return (
    await all<Omit<PageMeta, 'locked'> & { locked: number }>(
      exec,
      `SELECT pg.id, pg.section_id AS sectionId, pg.title, pg.icon, pg.kind, pg.position, pg.updated_at AS updatedAt,
         pg.updated_by AS updatedBy, pg.locked_by IS NOT NULL AS locked
       FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
       WHERE ${IN_MINE} AND ${ONLY_IDS('pg.id')} AND pg.deleted_at IS NULL AND s.deleted_at IS NULL AND ${NOTEBOOK_VISIBLE}
         AND (pg.locked_by IS NULL OR pg.locked_by = @userId) ORDER BY pg.position, pg.id`,
      params(userId, workspaces, ids),
    )
  ).map((r) => {
    const { locked, ...pg } = r;
    return locked ? { ...pg, locked: true } : pg;
  }) as PageMeta[];
}

/** Trashed pages in the given workspaces (GET /tree: for the tasks that stay on them). */
export const trashedPagesIn = (exec: Db, userId: string, editableIds: string[]) =>
  all<{ id: string; title: string }>(
    exec,
    `SELECT pg.id, pg.title FROM pages pg JOIN sections s ON s.id = pg.section_id JOIN notebooks n ON n.id = s.notebook_id
     WHERE n.workspace_id IN (SELECT value FROM json_each(@editable)) AND pg.deleted_at IS NOT NULL AND ${NOTEBOOK_VISIBLE_ANY}
       AND (pg.locked_by IS NULL OR pg.locked_by = @userId) ORDER BY pg.id`,
    { userId, editable: JSON.stringify(editableIds) },
  );

/** Owners and admins: the other notebooks of a workspace by name and owner, never their content (decision 3). */
export const otherNotebooks = <R>(exec: Db, wsId: string, userId: string) =>
  all<R>(
    exec,
    `SELECT n.id, n.name, n.color, n.created_by AS createdBy, u.name AS createdByName FROM notebooks n LEFT JOIN users u ON u.id = n.created_by
     WHERE n.workspace_id = @wsId AND n.deleted_at IS NULL AND NOT ${NOTEBOOK_VISIBLE_ANY} ORDER BY n.position, n.id`,
    { wsId, userId },
  );

export async function workspaceOrderOf(exec: Db, userId: string): Promise<string[] | null> {
  const raw = await value<string | null>(exec, 'SELECT workspace_order FROM users WHERE id = ?', [userId]);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}
