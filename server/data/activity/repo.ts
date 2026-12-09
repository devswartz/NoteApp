// The activity feed for repository code: the dual-mode lookups and writers in core.ts run through Kysely (scoped
// handle first), and the feed's read query.
import { runAsync } from '../../platform/db/dual.ts';
import { all } from '../../platform/db/raw.ts';
import { NOTEBOOK_VISIBLE, TASK_VISIBLE_ANY, pageSharedSql } from '../access/repo.ts';
import * as core from './core.ts';
import type { ActivityItem } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

export const recordActivity = (exec: Db, e: core.ActivityEntry): Promise<void> => runAsync(exec, core.recordActivity(e));
export const pageActivityCtx = (exec: Db, pageId: string): Promise<core.NbCtx | null> => runAsync(exec, core.pageActivityCtx(pageId));
export const taskActivityCtx = (exec: Db, taskId: string): Promise<{ workspaceId: string; taskId: string; pageId: string | null; private: boolean } | null> =>
  runAsync(exec, core.taskActivityCtx(taskId));
export const pageEditCtx = (exec: Db, pageId: string): Promise<{ p: core.PageInfo; c: core.NbCtx } | null> => runAsync(exec, core.pageEditCtx(pageId));
export const recordPageEdit = (exec: Db, p: core.PageInfo, c: core.NbCtx, actorId: string): Promise<boolean> => runAsync(exec, core.recordPageEdit(p, c, actorId));

/**
 * The workspace's feed as `userId` may see it, newest first: entries about notebooks and tasks they can't see are
 * hidden, and nothing about a page someone else locked. `taskPage` is the page of the entry's task (the caller
 * filters entries about tasks on its own locked pages).
 */
export const listActivity = (exec: Db, p: { workspaceId: string; userId: string; before: number | null; limit: number }): Promise<(ActivityItem & { taskPage: string | null })[]> =>
  all<ActivityItem & { taskPage: string | null }>(
    exec,
    `SELECT a.id, a.workspace_id AS workspaceId, a.actor_id AS actorId, a.verb, a.target_type AS targetType, a.target_id AS targetId,
                a.summary, a.created_at AS createdAt, (SELECT tk.page_id FROM tasks tk WHERE tk.id = a.task_id) AS taskPage
         FROM activity a
         WHERE a.workspace_id = @workspaceId AND (@before IS NULL OR a.id < @before)
           AND (a.actor_id = @userId OR (
             (a.notebook_id IS NULL
               OR EXISTS (SELECT 1 FROM notebooks n WHERE n.id = a.notebook_id AND ${NOTEBOOK_VISIBLE})
               -- a page shared with them (#98): its edits and renames, not moves (those name its sections)
               OR (a.target_type = 'page' AND a.verb IN ('edited', 'renamed') AND ${pageSharedSql('a.target_id')})
               OR (a.private = 0 AND NOT EXISTS (SELECT 1 FROM notebooks n2 WHERE n2.id = a.notebook_id)))
             AND (a.task_id IS NULL
               OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = a.task_id AND ${TASK_VISIBLE_ANY}) -- in Trash too: what happened to it stays in the feed
               OR (a.private = 0 AND NOT EXISTS (SELECT 1 FROM tasks t2 WHERE t2.id = a.task_id)))
           ))
           -- Nothing about a page someone else locked (server/locks.ts): not its edits, renames or comments.
           AND NOT EXISTS (SELECT 1 FROM pages lkp WHERE lkp.locked_by IS NOT NULL AND lkp.locked_by != @userId AND (
             (a.target_type = 'page' AND lkp.id = a.target_id)
             OR (a.target_type = 'comment' AND (lkp.id = (SELECT th.page_id FROM comment_threads th WHERE th.id = a.target_id)
               OR lkp.id = (SELECT th.page_id FROM comments c JOIN comment_threads th ON th.id = c.thread_id WHERE c.id = a.target_id)))
             OR (a.task_id IS NOT NULL AND lkp.id = (SELECT tk.page_id FROM tasks tk WHERE tk.id = a.task_id))))
         ORDER BY a.id DESC LIMIT @limit`,
    p,
  );
