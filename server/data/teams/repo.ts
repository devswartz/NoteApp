// Tags and teams (migration 014). Rules live in server/routes/teams.ts. Saved task views: server/data/savedViews/repo.ts.
import { all, column, first, run, value } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

export interface TagRow {
  id: string;
  workspace_id: string;
  name: string;
  color: string;
  created_by: string;
  created_at: string;
}

export interface TeamRow {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  name: string;
  color: string;
  position: number;
}

/** How many tags or teams a workspace has (picks the next default colour, enforces caps). */
export async function countIn(exec: Db, table: 'tags' | 'teams', wsId: string): Promise<number> {
  return (await value<number>(exec, `SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ?`, [wsId]))!;
}

/** Bump tasks' updated_at (their tags or team changed underneath them). */
export async function touchTasks(exec: Db, ids: string[], ts: string): Promise<void> {
  for (const id of ids) await run(exec, 'UPDATE tasks SET updated_at = ? WHERE id = ?', [ts, id]);
}

// ── Tags ──

export const listTags = (exec: Db, wsId: string) => all<TagRow>(exec, 'SELECT * FROM tags WHERE workspace_id = ? ORDER BY name COLLATE NOCASE, id', [wsId]);
/** How many live tasks (done ones too, not the Trash, not recurring copies) carry each tag of the workspace. */
export async function tagTaskCounts(exec: Db, wsId: string): Promise<Map<string, number>> {
  const rows = await all<{ tag_id: string; n: number | string }>(
    exec,
    'SELECT tt.tag_id AS tag_id, COUNT(*) AS n FROM task_tags tt JOIN tasks t ON t.id = tt.task_id WHERE t.workspace_id = ? AND t.deleted_at IS NULL AND t.occurrence_of IS NULL GROUP BY tt.tag_id',
    [wsId],
  );
  return new Map(rows.map((r) => [r.tag_id, Number(r.n)]));
}
export const getTag = (exec: Db, id: string) => first<TagRow>(exec, 'SELECT * FROM tags WHERE id = ?', [id]);
/** `name` compares as the column does (tags.name is NOCASE). */
export const tagByName = (exec: Db, wsId: string, name: string) => first<TagRow>(exec, 'SELECT * FROM tags WHERE workspace_id = ? AND name = ?', [wsId, name]);

export async function tagNameTaken(exec: Db, wsId: string, name: string, exceptId: string): Promise<boolean> {
  return !!(await first(exec, 'SELECT 1 AS x FROM tags WHERE workspace_id = ? AND name = ? AND id <> ?', [wsId, name, exceptId]));
}

export async function insertTag(exec: Db, t: TagRow): Promise<void> {
  await run(exec, 'INSERT INTO tags (id, workspace_id, name, color, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    t.id, t.workspace_id, t.name, t.color, t.created_by, t.created_at,
  ]);
}

export async function updateTag(exec: Db, id: string, name: string, color: string): Promise<void> {
  await run(exec, 'UPDATE tags SET name = ?, color = ? WHERE id = ?', [name, color, id]);
}

export const taggedTaskIds = (exec: Db, tagId: string) => column<string>(exec, 'SELECT task_id FROM task_tags WHERE tag_id = ?', [tagId]);

/** task_tags rows cascade. */
export async function deleteTag(exec: Db, id: string): Promise<void> {
  await run(exec, 'DELETE FROM tags WHERE id = ?', [id]);
}

// ── Teams ──

export const listTeamRows = (exec: Db, wsId: string) => all<TeamRow>(exec, 'SELECT * FROM teams WHERE workspace_id = ? ORDER BY position, created_at, id', [wsId]);

export const teamMembersIn = (exec: Db, wsId: string) =>
  all<{ team_id: string; user_id: string }>(exec, 'SELECT tm.team_id, tm.user_id FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE t.workspace_id = ? ORDER BY tm.team_id, tm.user_id', [wsId]);

export const getTeam = (exec: Db, id: string) => first<TeamRow>(exec, 'SELECT * FROM teams WHERE id = ?', [id]);
export const teamIn = (exec: Db, id: string, wsId: string) => first<TeamRow>(exec, 'SELECT * FROM teams WHERE id = ? AND workspace_id = ?', [id, wsId]);

export async function hasSubteams(exec: Db, id: string): Promise<boolean> {
  return !!(await first(exec, 'SELECT 1 AS x FROM teams WHERE parent_id = ?', [id]));
}

export const teamStats = (exec: Db, wsId: string) =>
  first<{ n: number; maxPos: number | null }>(exec, 'SELECT COUNT(*) AS n, MAX(position) AS maxPos FROM teams WHERE workspace_id = ?', [wsId]) as Promise<{
    n: number;
    maxPos: number | null;
  }>;

export async function insertTeam(exec: Db, t: TeamRow & { created_at: string }): Promise<void> {
  await run(exec, 'INSERT INTO teams (id, workspace_id, parent_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    t.id, t.workspace_id, t.parent_id, t.name, t.color, t.position, t.created_at,
  ]);
}

export async function updateTeam(exec: Db, id: string, f: { name: string; color: string; parentId: string | null; position: number }): Promise<void> {
  await run(exec, 'UPDATE teams SET name = ?, color = ?, parent_id = ?, position = ? WHERE id = ?', [f.name, f.color, f.parentId, f.position, id]);
}

/** Tasks of a team and its subteams. */
export const teamTaskIds = (exec: Db, teamId: string) =>
  column<string>(exec, 'SELECT id FROM tasks WHERE team_id IN (SELECT id FROM teams WHERE id = ? OR parent_id = ?)', [teamId, teamId]);

/** Its subteams go with it (cascade). */
export async function deleteTeam(exec: Db, id: string): Promise<void> {
  await run(exec, 'DELETE FROM teams WHERE id = ?', [id]);
}

/** Make the team's members exactly `userIds`. Call in a transaction. */
export async function replaceTeamMembers(exec: Db, teamId: string, userIds: string[]): Promise<void> {
  await run(exec, 'DELETE FROM team_members WHERE team_id = ?', [teamId]);
  for (const u of userIds) await run(exec, 'INSERT INTO team_members (team_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [teamId, u]);
}
