// Page links ([[Page]]) and backlinks. Owner: Editor & Notes.
//
// The logic and SQL are in server/data/pages/links.ts (dual-mode, Postgres migration domain 5); the page routes run it
// through Kysely. These are the synchronous runners, same names and signatures as before.
import { db } from './db.ts';
import { runSync } from './platform/db/dual.ts';
import * as core from './data/pages/links.ts';

export { linksInDoc, type Backlink } from './data/pages/links.ts';

/** Pages in the workspace that link to `pageId` and that `userId` can see, most recently edited first. Never a locked page (server/locks.ts). */
export const backlinks = (pageId: string, workspaceId: string, userId: string): core.Backlink[] => runSync(db, core.backlinks(pageId, workspaceId, userId));
