// The public task API v1 (server/taskApi.ts): its one query of its own, the paged task list. Everything else goes
// through server/data/tasks and server/data/access.
import type { Db } from '../db.ts';
import { all } from '../../platform/db/raw.ts';
import { TASK_VISIBLE_NO_LOCKED } from '../access/repo.ts';
import type { TaskRow } from '../tasks/core.ts';

/** Tasks of one workspace visible to `userId` (never on locked pages), oldest change first, keyset-paged on (updated_at, id). */
export async function visibleTaskPage(
  exec: Db,
  p: { ws: string; userId: string; status: 'open' | 'done' | 'all'; since: string | null; cts: string | null; cid: string | null; lim: number },
): Promise<TaskRow[]> {
  return all<TaskRow>(
    exec,
    `SELECT * FROM tasks t WHERE t.workspace_id = @ws AND ${TASK_VISIBLE_NO_LOCKED}
       AND (@status = 'all' OR t.status = @status)
       AND (@since IS NULL OR t.updated_at > @since)
       AND (@cts IS NULL OR t.updated_at > @cts OR (t.updated_at = @cts AND t.id > @cid))
     ORDER BY t.updated_at, t.id LIMIT @lim`,
    p,
  );
}
