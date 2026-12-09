// The live event hub's lookups (Postgres migration domain 13e; rules in server/events.ts) as dual-mode computations
// (server/platform/db/dual.ts). events.ts runs them synchronously: publish() is called from synchronous code and inside
// synchronous transactions, and numbers and delivers each event in the same run, so it stays synchronous until
// those callers are ported (see "For the Postgres phase" in docs/design/postgres-migration-progress.md).
import { column, first, type Q } from '../../platform/db/dual.ts';

export function* isMember(workspaceId: string, userId: string): Q<boolean> {
  return !!(yield* first('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, userId]));
}

/** People holding a page share on `pageId` (they may be outside the workspace). */
export const pageShareHolders = (pageId: string): Q<string[]> => column<string>('SELECT user_id FROM page_shares WHERE page_id = ?', [pageId]);

export const membersOf = (workspaceId: string): Q<string[]> => column<string>('SELECT user_id FROM workspace_members WHERE workspace_id = ?', [workspaceId]);
