// Shared by the account-wide tree reads (server/data/tree/repo.ts: GET /tree and the change feed, server/feed.ts), so
// a client applying the feed ends up with exactly the records a full GET /tree gives it.
import type { Workspace } from '../shared/types.ts';

export type MyWorkspace = Workspace & { isDefault: boolean };

/** SQL: nobody in notebook `n`'s workspace but @userId can open it (the "only you" icon). */
export const ONLY_ME = `NOT EXISTS (SELECT 1 FROM notebook_grants og WHERE og.notebook_id = n.id AND NOT (og.principal_kind = 'user' AND og.principal_id = @userId) AND (
    (og.principal_kind = 'user' AND EXISTS (SELECT 1 FROM workspace_members om WHERE om.workspace_id = n.workspace_id AND om.user_id = og.principal_id))
    OR (og.principal_kind = 'workspace' AND EXISTS (SELECT 1 FROM workspace_members om WHERE om.workspace_id = n.workspace_id AND om.user_id != @userId))
    OR (og.principal_kind = 'team' AND EXISTS (SELECT 1 FROM team_members otm JOIN teams ot ON ot.id = otm.team_id
          WHERE (ot.id = og.principal_id OR ot.parent_id = og.principal_id) AND otm.user_id != @userId))))`;
