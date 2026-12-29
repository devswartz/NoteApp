// The files of a workspace that is deleted as a whole (with its owner's account, by its owner, or 30 days after its
// org closed). A page that stays, in any other workspace, may still show one of them (a picture copied there): that
// file must stay. Same rule and same search as "Delete forever" (server/data/files/purge.ts,
// docs/design/delete-forever-files.md): wrongly keeping a file is fine, wrongly deleting one is not.
//
// Two steps around the workspace's DELETE, in the caller's transaction:
//   1. holdWorkspaceFiles BEFORE: takes the files out of the workspace (files.workspace_id is ON DELETE CASCADE), so
//      their rows outlive it. Also held:
//      - the files that came from the workspace and were left stored when their page was removed for good
//        (files.from_workspace_id, migration 049): they have no workspace any more, and without this no deletion of
//        the workspace would ever find them;
//      - files kept earlier (the `detached_at` mark, no workspace any more) that the workspace's pages, tasks,
//        templates or flow graphs name. Such a file may have been kept only for one of these; nothing else would
//        look at it again once they are gone.
//   2. settleHeldFiles AFTER (when everything else the deletion removes is gone): one search over what is left. A file
//      nothing names is deleted; one that is still named, and every file when the search can't be completed, stays
//      without a workspace and with the `detached_at` mark (it goes with the last page that uses it: purgeCandidates).
//      A file that stays is looked at once more by the hourly job (the `decide_after` mark, migration 050; decideAgain
//      in purge.ts): that retries a search that failed, and it settles the case of two deletions at the same moment
//      that each kept a file because the other's pages still named it.
import { all, column, run } from '../../platform/db/index.ts';
import { runAsync } from '../../platform/db/dual.ts';
import type { Db } from '../db.ts';
import { log } from '../../log.ts';
import { filesStillUsed, namedByWorkspaces, purgeCandidates } from './purge.ts';
import { isTimeout, newBudget, type Budget } from './scan.ts';

export type FileRef = { id: string; ext: string };

export interface HeldFiles {
  /**
   * Uploads of the workspaces (page attachments, pictures, page-less uploads), the files left stored from their
   * removed pages, and files kept earlier that their pages name: decided by settleHeldFiles.
   */
  files: FileRef[];
  /** Copies owned by the workspaces' templates: they go with their template (ON DELETE CASCADE), as before. */
  templateFiles: FileRef[];
  /** Every page of the workspaces: they go with it, so what they (or their open rooms) contain is no use of a file. */
  pageIds: string[];
  /** The time this deletion has for looking through documents: shared by step 1 and the search of step 2. */
  budget?: Budget;
}

const marks = (n: number) => Array(n).fill('?').join(',');
const NONE: HeldFiles = { files: [], templateFiles: [], pageIds: [] };

/** Step 1, before the workspaces are deleted. */
export async function holdWorkspaceFiles(tx: Db, workspaceIds: string[]): Promise<HeldFiles> {
  if (!workspaceIds.length) return NONE;
  const inWs = `workspace_id IN (${marks(workspaceIds.length)})`;
  const templateFiles = await all<FileRef>(tx, `SELECT id, ext FROM files WHERE ${inWs} AND template_id IS NOT NULL`, workspaceIds);
  // A left-over file counts only while it is still loose: with a page, a template or a workspace again it is that
  // one's file. from_workspace_id is ON DELETE SET NULL, so the workspace's deletion clears it on what is kept.
  const files = await all<FileRef>(
    tx,
    `SELECT id, ext FROM files WHERE template_id IS NULL
        AND (${inWs} OR (from_workspace_id IN (${marks(workspaceIds.length)}) AND workspace_id IS NULL AND page_id IS NULL))`,
    [...workspaceIds, ...workspaceIds],
  );
  const pageIds = await column<string>(
    tx,
    `SELECT p.id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE n.${inWs}`,
    workspaceIds,
  );
  if (files.length) await run(tx, `UPDATE files SET workspace_id = NULL WHERE ${inWs} AND template_id IS NULL`, workspaceIds);
  // Files kept earlier, whoever uploaded them, that these pages (their versions, comments, tasks) name: the same
  // candidates as when the pages are deleted from the Trash. Still shown elsewhere, they stay (settleHeldFiles).
  const have = new Set(files.map((f) => f.id));
  const budget = newBudget();
  // And those that only something else of the workspaces names: a task without a page, a template, a flow graph.
  const named = [...new Set([...(await runAsync(tx, purgeCandidates(pageIds, '', budget, 'deletion'))), ...(await runAsync(tx, namedByWorkspaces(workspaceIds, budget, 'deletion')))])].filter((id) => !have.has(id));
  for (let i = 0; i < named.length; i += 200) {
    const part = named.slice(i, i + 200);
    files.push(...(await all<FileRef>(tx, `SELECT id, ext FROM files WHERE id IN (${marks(part.length)}) AND detached_at IS NOT NULL AND workspace_id IS NULL AND page_id IS NULL`, part)));
  }
  return { files, templateFiles, pageIds, budget };
}

export interface SettledFiles {
  /** Rows deleted: nothing that is left names them. */
  removed: FileRef[];
  /** Files that stay (still named somewhere, or the search failed). */
  kept: number;
  searchFailed: boolean;
}

/**
 * Step 2, after the workspaces (and whatever else the caller deletes) are gone. `gonePages`: pages this deletion
 * removed, whose open rooms must not count as a use. `what` names the deletion in the log line.
 */
export async function settleHeldFiles(tx: Db, files: FileRef[], gonePages: string[], what: string, budget?: Budget): Promise<SettledFiles> {
  const out: SettledFiles = { removed: [], kept: 0, searchFailed: false };
  if (!files.length) return out;
  let used: Set<string> | null = null;
  try {
    used = await runAsync(tx, filesStillUsed(files.map((f) => f.id), new Set(gonePages), budget));
  } catch (e) {
    out.searchFailed = true;
    log.warn(`${what}: file search failed, files kept`, { candidates: files.length, error: isTimeout(e) ? 'timeout' : e instanceof Error ? e.name : 'unknown' });
  }
  const at = new Date().toISOString();
  // In id order, as everywhere file rows are written one after another (purge.ts markToDecide).
  for (const f of [...files].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (used && !used.has(f.id)) {
      // Only while it has no page: one attached to a page meanwhile is that page's now and stays.
      if (await run(tx, 'DELETE FROM files WHERE id = ? AND page_id IS NULL', [f.id])) out.removed.push(f);
    } else {
      await keepFileDetached(tx, f.id, at);
      out.kept++;
    }
  }
  if (out.kept) log.info(`${what}: files kept`, { candidates: files.length, kept: out.kept, searchFailed: out.searchFailed });
  return out;
}

/**
 * A file that stays after its uploader, its page or its workspace went: no workspace (so its details are not listed
 * to a whole workspace; its link keeps working where a page shows it) and the `detached_at` mark, which lets it go
 * with the last page that uses it (purgeCandidates). The mark also means "kept for the pages that show it": such a
 * file opens only through a page the person can open that shows it, never because they uploaded it (fileVisible), so
 * being left without a page and a workspace does not hand it back to an uploader who had lost access. (Somebody who
 * kept its link can still put it on a page of their own, as with every file.)
 * It also gets the `decide_after` mark: the hourly job looks at it once more (decideAgain), whether it was kept
 * because something names it or because the search could not be completed.
 */
export const keepFileDetached = (exec: Db, id: string, at: string) =>
  run(
    exec,
    `UPDATE files SET workspace_id = NULL, detached_at = COALESCE(detached_at, ?), decide_after = COALESCE(decide_after, ?),
        decide_why = CASE WHEN decide_after IS NULL OR decide_why = 'expiry' THEN 'deletion' ELSE decide_why END
      WHERE id = ? AND page_id IS NULL`,
    [at, at, id],
  );
