// Share links: "Anyone with the link can view" for one page.
//   GET    /api/pages/:id/link → { url }  (null when there's no link)
//   PUT    /api/pages/:id/link → { url }  (makes one if there isn't one yet)
//   DELETE /api/pages/:id/link → { url: null }  (the link stops working at once; turning it on again gives a new one)
// Only people who may share the page (canSharePage: Manage on its notebook, migration 029) manage links. Locked pages can't have one. The public page itself is server/publicPage.ts (GET /s/<token>).
import crypto from 'node:crypto';
import { Router } from 'express';
import { now } from '../db.ts';
import { canSharePage, mustManage, pageAccess } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import * as pages from '../data/pages/repo.ts';
import { HttpError, h, param } from '../http.ts';
import { inTx } from '../platform/db/index.ts';
import { PUBLIC_URL } from '../config.ts';

export const pageLinkRoutes = Router();

async function mustShareByLink(pageId: string, userId: string) {
  const a = mustManage(await withAccountScope(userId, (db) => pageAccess(db, pageId, userId)));
  if (a.locked) throw new HttpError(409, 'Locked pages can’t be shared by link');
  if (!canSharePage(a)) throw new HttpError(403, 'Only people who can manage this notebook can share its pages');
  return a;
}

/** The link's address. PUBLIC_URL is the app's origin in production; in development it falls back to the request's. */
function linkUrl(token: string, origin: string): string {
  return `${PUBLIC_URL || origin}/s/${token}`;
}
const originOf = (req: { protocol: string; get(h: string): string | undefined }) => `${req.protocol}://${req.get('host') ?? 'localhost'}`;

const current = (db: Db, pageId: string) => pages.linkToken(db, pageId);

pageLinkRoutes.get(
  '/pages/:id/link',
  h(async (req) => {
    const id = param(req, 'id');
    const a = await mustShareByLink(id, req.user.id);
    const token = await withOrgScope(a.workspaceId, (db) => current(db, id));
    return { url: token ? linkUrl(token, originOf(req)) : null };
  }),
);

pageLinkRoutes.put(
  '/pages/:id/link',
  h(async (req) => {
    const id = param(req, 'id');
    const a = await mustShareByLink(id, req.user.id);
    // Look-up-then-insert was one synchronous run: one transaction.
    const token = await withOrgScope(a.workspaceId, (db) =>
      inTx(db, async (tx) => {
        let token = await current(tx, id);
        if (!token) {
          token = crypto.randomBytes(24).toString('base64url'); // 32 characters, 192 bits
          await pages.insertLink(tx, token, id, req.user.id, now());
        }
        return token;
      }),
    );
    return { url: linkUrl(token, originOf(req)) };
  }),
);

pageLinkRoutes.delete(
  '/pages/:id/link',
  h(async (req) => {
    const id = param(req, 'id');
    const a = await mustShareByLink(id, req.user.id);
    await withOrgScope(a.workspaceId, (db) => pages.deleteLinks(db, id));
    return { url: null };
  }),
);
