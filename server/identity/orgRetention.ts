// The org.closed retention clock (owner decision Q10; docs/design/core-org-authority.md "Closed orgs"). When the core
// closes an org, the workspace is read-only at once (orgSync.ts markOrgClosed caps every role at viewer; the core has
// ended the memberships anyway). 30 days after the org's closed_at (org_workspaces.closed_at, migration 040) this job
// deletes the workspace through the same code as DELETE /workspaces/:id did (rows cascade; uploads and template files
// removed from disk, except an upload that a page in another workspace still shows), and records the org in core_ignored_orgs so it is never mapped or auto-created again.
// Off unless WORKSPACE_AUTHORITY=core. Runs hourly (and 1 minute after start).
import path from 'node:path';
import { FILES_DIR } from '../config.ts';
import { now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withOrgScope, withSystemScope } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import * as wsRepo from '../data/workspaces/repo.ts';
import { templateFilePaths } from '../data/templates/repo.ts';
import { holdWorkspaceFiles, settleHeldFiles } from '../data/files/workspaceFiles.ts';
import { removeFiles } from '../templates.ts';
import { accessChanged } from '../access.ts';
import { publish } from '../events.ts';
import { log } from '../log.ts';
import { coreAuthority } from './authority.ts';
import { sweepSoon } from '../storage/files.ts';

export const CLOSED_RETENTION_DAYS = 30;

/** Delete the content of workspaces whose org closed more than 30 days ago. Returns the workspace ids deleted. */
export async function runClosedOrgRetention(at = Date.now()): Promise<string[]> {
  if (!coreAuthority()) return [];
  const cutoff = new Date(at - CLOSED_RETENTION_DAYS * 86_400_000).toISOString();
  const due = await withSystemScope('core retention', (db) => repo.closedDue(db, cutoff, 50));
  const done: string[] = [];
  for (const d of due) {
    try {
      const { members, files } = await withOrgScope(d.workspace_id, (db) =>
        inTx(db, async (tx) => {
          const members = await wsRepo.memberIds(tx, d.workspace_id);
          const templateFiles = await templateFilePaths(tx, await wsRepo.templateIdsIn(tx, d.workspace_id));
          // A file that a page outside this workspace still shows stays; all stay when that can't be found out
          // (server/data/files/workspaceFiles.ts).
          const held = await holdWorkspaceFiles(tx, [d.workspace_id]);
          await wsRepo.deleteWorkspace(tx, d.workspace_id);
          const gone = [...held.templateFiles, ...(await settleHeldFiles(tx, held.files, held.pageIds, 'closed org', held.budget)).removed];
          return { members, files: [...templateFiles, ...gone.map((f) => path.join(FILES_DIR, f.id + f.ext))] };
        }),
      );
      await withSystemScope('core retention', (db) => repo.ignoreOrg(db, d.org_id, 'closed_content_deleted', now()));
      removeFiles(files);
      void sweepSoon();
      accessChanged();
      if (members.length) publish({ type: 'workspaces' }, { userIds: members });
      done.push(d.workspace_id);
      log.info('closed org: workspace content deleted', { workspaceId: d.workspace_id, closedAt: d.closed_at });
    } catch (err) {
      log.warn('closed org retention failed', { workspaceId: d.workspace_id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return done;
}

/** Hourly; each tick checks the flag. Returns a stop function. */
export function startClosedOrgRetention(everyMs = 3600_000): () => void {
  const tick = () => void runClosedOrgRetention().catch(() => undefined);
  const first = setTimeout(tick, 60_000);
  first.unref();
  const t = setInterval(tick, everyMs);
  t.unref();
  return () => {
    clearTimeout(first);
    clearInterval(t);
  };
}
