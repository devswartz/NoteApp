// Move a notebook to another workspace (POST /notebooks/:id/move-workspace; Devon 2026-12-15). One transaction moves
// the notebook with everything in it: sections, pages and their content (no workspace column of their own: they
// follow the notebook), attachments (files.workspace_id), comment threads, activity, access requests, and the tasks on
// its pages with their subtasks and recurring history. What can't come along is dropped and reported:
//
//   - Grants: a user grant stays when that person is a member of the target workspace, else it goes (with the legacy
//     notebook_shares row). Team grants go (teams belong to one workspace). The workspace grant ("everyone in the
//     workspace") is carried over to the target workspace, so the notebook stays as open as it was, now to the
//     target's members; the plan says so (sharedWithWorkspace). The mover keeps Manage.
//   - Tasks: an assignee who isn't a member of the target is cleared; the team is dropped (audience 'team' becomes
//     'private', as in a cross-workspace task move, server/data/tasks/placement.ts changeWorkspace); tags are kept
//     where the target has a tag of the same name (case-insensitive), else dropped.
//   - Access requests from people outside the target go; a section's default template from the old workspace is
//     cleared (templates belong to a workspace).
//   - A notebook holding a locked page may only move where it stays its locker's alone (server/locks.ts).
//
// Single-page shares (page_shares) don't depend on the workspace and stay. Search (pages_fts, tasks_fts) and page
// access join through the notebook, so they follow by themselves. Favourites and recents are account-wide page ids
// on the device and still resolve. The account feed (migration 034) gets a notebook scope row for everyone who could
// read it before or after, so every device adds or drops it.
//
// The dry run (plan) runs exactly the same writes and rolls them back, so what the confirm dialog lists is what the
// move does.
import { all, column, first, inTx, run, value } from '../../platform/db/index.ts';
import { HttpError } from '../../access.ts';
import { now } from '../../db.ts';
import type { Db } from '../db.ts';
import * as access from '../access/repo.ts';
import * as locks from '../locks/repo.ts';
import * as grants from '../grants/repo.ts';
import { nextPos } from './repo.ts';

export interface MoveWorkspaceResult {
  notebookId: string;
  fromWorkspaceId: string;
  workspaceId: string;
  /** People who could open the notebook before and can't after (not members of the target, or their grant went). */
  removedAccess: { id: string; name: string }[];
  /** Grants removed: people who aren't members of the target, and teams of the old workspace. */
  removedGrants: { kind: 'user' | 'team'; id: string; name: string }[];
  /** Tasks whose assignee isn't a member of the target and was cleared. */
  unassigned: { taskId: string; title: string; userId: string; name: string }[];
  /** Tag names with no tag of the same name in the target (removed from the tasks). */
  droppedTags: string[];
  /** Tasks whose team was removed. */
  teamsRemoved: number;
  /** The notebook is shared with everyone in the workspace: after the move, everyone in the target. */
  sharedWithWorkspace: boolean;
  /** Tasks that moved (with subtasks and history). */
  movedTasks: number;
}

/** What the route needs after the commit (events), besides the result. */
export interface MoveWorkspaceOutcome extends MoveWorkspaceResult {
  taskIds: string[];
  /** Users whose access to the notebook changed (either workspace): their tree and grants are told. */
  affected: string[];
}

class DryRun extends Error {
  constructor(readonly outcome: MoveWorkspaceOutcome) {
    super('dry run');
  }
}

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ');

async function isMember(db: Db, ws: string, user: string): Promise<boolean> {
  return !!(await first(db, 'SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [ws, user]));
}

async function userName(db: Db, id: string): Promise<string> {
  return (await value<string>(db, 'SELECT name FROM users WHERE id = ?', [id])) ?? 'Someone';
}

/** Each member of `ws` and their effective notebook role ('' = can't open it). */
async function readers(db: Db, ws: string, notebookId: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  for (const userId of await column<string>(db, 'SELECT user_id FROM workspace_members WHERE workspace_id = ?', [ws])) {
    const a = await access.notebookAccessAny(db, notebookId, userId);
    m.set(userId, a?.notebookRole ?? '');
  }
  return m;
}

/** The notebook's tasks: on its pages (Trash included), their subtasks and their recurring history. */
async function notebookTasks(db: Db, notebookId: string): Promise<string[]> {
  const ids = new Set(
    await column<string>(db, 'SELECT t.id FROM tasks t JOIN pages p ON p.id = t.page_id JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ?', [notebookId]),
  );
  // Subtasks kept in a parent's notes (no page of their own) and occurrences of recurring ones, to a fixed point
  // (subtasks are one level deep, history one more: three rounds always suffice; the loop stops when nothing new).
  for (let round = 0; round < 5 && ids.size; round++) {
    const list = [...ids];
    let added = 0;
    for (let i = 0; i < list.length; i += 400) {
      const chunk = list.slice(i, i + 400);
      const more = await column<string>(
        db,
        `SELECT id FROM tasks WHERE parent_id IN (${placeholders(chunk.length)}) OR occurrence_of IN (${placeholders(chunk.length)})`,
        [...chunk, ...chunk],
      );
      for (const id of more) {
        if (ids.has(id)) continue;
        ids.add(id);
        added++;
      }
    }
    if (!added) break;
  }
  return [...ids];
}

/**
 * Move notebook `notebookId` from `from` to `to` as `actorId` (who has Manage on it and is a member of `to`; the route
 * checks). `dryRun`: do it all, report, roll back.
 */
export async function moveNotebookToWorkspace(db: Db, notebookId: string, from: string, to: string, actorId: string, dryRun: boolean): Promise<MoveWorkspaceOutcome> {
  try {
    return await inTx(db, async (tx) => {
      const out = await moveIn(tx, notebookId, from, to, actorId);
      if (dryRun) throw new DryRun(out);
      return out;
    });
  } catch (e) {
    if (e instanceof DryRun) return e.outcome;
    throw e;
  }
}

async function moveIn(tx: Db, notebookId: string, from: string, to: string, actorId: string): Promise<MoveWorkspaceOutcome> {
  const before = await readers(tx, from, notebookId);
  const lockers = await locks.lockersIn(tx, notebookId);

  // ── Grants ──
  const removedGrants: MoveWorkspaceResult['removedGrants'] = [];
  let sharedWithWorkspace = false;
  for (const g of await grants.grantsOf(tx, notebookId)) {
    if (g.principalKind === 'workspace') {
      sharedWithWorkspace = true;
      await run(tx, "UPDATE notebook_grants SET principal_id = ? WHERE notebook_id = ? AND principal_kind = 'workspace' AND principal_id = ?", [to, notebookId, g.principalId]);
    } else if (g.principalKind === 'team') {
      removedGrants.push({ kind: 'team', id: g.principalId, name: (await value<string>(tx, 'SELECT name FROM teams WHERE id = ?', [g.principalId])) ?? 'Team' });
      await grants.dropGrant(tx, notebookId, 'team', g.principalId);
    } else if (!(await isMember(tx, to, g.principalId))) {
      removedGrants.push({ kind: 'user', id: g.principalId, name: await userName(tx, g.principalId) });
      await grants.dropGrant(tx, notebookId, 'user', g.principalId);
    }
  }
  // Legacy mirror (old clients' "shared with"): only for people who are still there.
  await run(tx, 'DELETE FROM notebook_shares WHERE notebook_id = ? AND user_id NOT IN (SELECT user_id FROM workspace_members WHERE workspace_id = ?)', [notebookId, to]);

  // ── The notebook (sections and pages follow it), at the end of the target's list ──
  const position = await nextPos(tx, 'notebooks', 'workspace_id', to);
  await run(tx, 'UPDATE notebooks SET workspace_id = ?, position = ? WHERE id = ?', [to, position, notebookId]);

  // The mover keeps Manage (an admin of the old workspace may have managed it through the workspace grant).
  const mine = await access.notebookAccessAny(tx, notebookId, actorId);
  if (!mine?.manage) await grants.putGrant(tx, notebookId, 'user', actorId, 'manage', actorId);
  await grants.syncVisibility(tx, notebookId);

  // A locked page is its locker's alone: the notebook must stay private to them, and they must be in the target.
  for (const u of lockers)
    if (!(await isMember(tx, to, u)))
      throw new HttpError(400, 'This notebook has a locked page whose owner isn’t in that workspace. Remove the lock first.', 'has_locked_page');
  if (lockers.length) await locks.assertLockedMayMoveTo(tx, lockers, notebookId);

  // ── Tasks ──
  const taskIds = await notebookTasks(tx, notebookId);
  const unassigned: MoveWorkspaceResult['unassigned'] = [];
  const dropped = new Set<string>();
  let teamsRemoved = 0;
  const memberCache = new Map<string, boolean>();
  const memberOfTarget = async (u: string) => {
    if (!memberCache.has(u)) memberCache.set(u, await isMember(tx, to, u));
    return memberCache.get(u)!;
  };
  for (const id of taskIds) {
    const t = (await first<{ title: string; a: string | null; team: string | null }>(tx, 'SELECT title, assignee_id AS a, team_id AS team FROM tasks WHERE id = ?', [id]))!;
    if (t.a && !(await memberOfTarget(t.a))) {
      unassigned.push({ taskId: id, title: t.title, userId: t.a, name: await userName(tx, t.a) });
      await run(tx, 'UPDATE tasks SET assignee_id = NULL, assigned_by = NULL WHERE id = ?', [id]);
    }
    if (t.team) teamsRemoved++;
    const tags = await all<{ id: string; name: string }>(tx, 'SELECT g.id, g.name FROM task_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.task_id = ?', [id]);
    if (tags.length) {
      await run(tx, 'DELETE FROM task_tags WHERE task_id = ?', [id]);
      for (const tag of tags) {
        const same = await value<string>(tx, 'SELECT id FROM tags WHERE workspace_id = ? AND lower(name) = lower(?) ORDER BY id LIMIT 1', [to, tag.name]);
        if (same) await run(tx, 'INSERT INTO task_tags (task_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [id, same]);
        else dropped.add(tag.name);
      }
    }
    await run(
      tx,
      `UPDATE tasks SET workspace_id = ?, team_id = NULL, audience = CASE WHEN audience = 'team' THEN 'private' ELSE audience END WHERE id = ?`,
      [to, id],
    );
  }

  // ── What else names the old workspace ──
  const pagesOf = 'SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ?';
  await run(tx, `UPDATE files SET workspace_id = ? WHERE page_id IN (${pagesOf})`, [to, notebookId]);
  await run(tx, `UPDATE comment_threads SET workspace_id = ? WHERE page_id IN (${pagesOf})`, [to, notebookId]);
  await run(tx, 'UPDATE activity SET workspace_id = ? WHERE notebook_id = ? AND workspace_id = ?', [to, notebookId, from]);
  for (let i = 0; i < taskIds.length; i += 400) {
    const chunk = taskIds.slice(i, i + 400);
    await run(tx, `UPDATE activity SET workspace_id = ? WHERE workspace_id = ? AND task_id IN (${placeholders(chunk.length)})`, [to, from, ...chunk]);
  }
  await run(tx, 'DELETE FROM access_requests WHERE notebook_id = ? AND requester_id NOT IN (SELECT user_id FROM workspace_members WHERE workspace_id = ?)', [notebookId, to]);
  await run(tx, 'UPDATE access_requests SET workspace_id = ? WHERE notebook_id = ?', [to, notebookId]);
  await run(
    tx,
    'UPDATE sections SET default_template_id = NULL WHERE notebook_id = ? AND default_template_id IN (SELECT id FROM templates WHERE workspace_id = ?)',
    [notebookId, from],
  );

  // ── Who can open it now ──
  const after = await readers(tx, to, notebookId);
  const affected = [...new Set([...before.keys(), ...after.keys()])].filter((u) => (before.get(u) ?? '') !== (after.get(u) ?? ''));
  const removedAccess: MoveWorkspaceResult['removedAccess'] = [];
  for (const [u, role] of before) if (role && !after.get(u)) removedAccess.push({ id: u, name: await userName(tx, u) });

  // Account feed (migration 034): everyone who could read it before or after gets the notebook scope again; the reader
  // adds it under the target, or drops it for people who can't see it any more.
  await run(tx, 'UPDATE feed_meta SET seq = seq + 1 WHERE id = 1');
  const seq = await value<number>(tx, 'SELECT seq FROM feed_meta WHERE id = 1');
  const at = now();
  for (const u of new Set([...[...before].filter(([, r]) => r).map(([u]) => u), ...[...after].filter(([, r]) => r).map(([u]) => u)])) {
    await run(
      tx,
      `INSERT INTO feed_access (user_id, scope_kind, scope_id, workspace_id, seq, changed_at) VALUES (?, 'notebook', ?, ?, ?, ?)
       ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE SET seq = excluded.seq, workspace_id = excluded.workspace_id, changed_at = excluded.changed_at`,
      [u, notebookId, after.has(u) ? to : from, seq, at],
    );
  }

  return {
    notebookId,
    fromWorkspaceId: from,
    workspaceId: to,
    removedAccess,
    removedGrants,
    unassigned,
    droppedTags: [...dropped].sort((a, b) => a.localeCompare(b)),
    teamsRemoved,
    sharedWithWorkspace,
    movedTasks: taskIds.length,
    taskIds,
    affected,
  };
}
