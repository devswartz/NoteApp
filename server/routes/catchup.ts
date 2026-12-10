// Catch up routes (docs/design/catch-up-api.md). Logic in server/catchup.ts, SQL in server/data/catchup/repo.ts.
// Every route runs in the caller's account scope and is rate limited per user (server/ratelimit.ts, takeCatchup).
import { Router, type Request, type Response } from 'express';
import * as catchup from '../catchup.ts';
import { onComment } from './comments.ts';
import { withAccountScope } from '../data/db.ts';
import { HttpError, h, param } from '../http.ts';
import { refuse, takeCatchup } from '../ratelimit.ts';

export const catchupRoutes = Router();

catchup.wireCatchUp();
// Commenting on a page marks it seen, as editing it does.
onComment((e) => catchup.background('seen on comment', () => catchup.seenByEdit(e.actorId, e.thread.pageId)));

type Kind = Parameters<typeof takeCatchup>[1];
/** Rate limit, then run in the caller's account scope. */
const route = <T>(kind: Kind, fn: (req: Request, userId: string) => Promise<T>) =>
  h(async (req: Request, res: Response) => {
    const wait = takeCatchup(req.user.id, kind);
    if (wait) return void refuse(res, wait);
    return fn(req, req.user.id);
  });

const scope = <T>(userId: string, fn: (db: Parameters<Parameters<typeof withAccountScope>[1]>[0]) => Promise<T>) => withAccountScope(userId, fn);

catchupRoutes.get(
  '/catchup',
  route('List', (req, userId) =>
    scope(userId, (db) =>
      catchup.list(db, userId, {
        cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
        limit: Number(req.query.limit) || undefined,
        scope: typeof req.query.scope === 'string' ? req.query.scope : undefined,
      }),
    ),
  ),
);

catchupRoutes.get(
  '/catchup/count',
  route('Count', (_req, userId) => scope(userId, (db) => catchup.count(db, userId))),
);

catchupRoutes.get(
  '/catchup/pages/:id/edits',
  route('Edits', (req, userId) => scope(userId, (db) => catchup.pageEdits(db, userId, param(req, 'id')))),
);

catchupRoutes.post(
  '/catchup/read',
  route('Read', (req, userId) => {
    const s = req.body?.scope;
    if (typeof s !== 'string' || !s) throw new HttpError(400, "scope must be 'all', a notebook id or a page id");
    const upTo = catchup.clampTime(req.body?.upTo, 'upTo');
    return scope(userId, (db) => catchup.markRead(db, userId, s, upTo));
  }),
);

catchupRoutes.post(
  '/catchup/seen',
  route('Seen', (req, userId) => {
    const items = req.body?.items;
    if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'items must be a non-empty array');
    if (items.length > catchup.SEEN_BATCH_MAX) throw new HttpError(400, `At most ${catchup.SEEN_BATCH_MAX} items per call`);
    const parsed: catchup.SeenItem[] = items.map((it: unknown) => {
      const o = (it ?? {}) as Record<string, unknown>;
      if (typeof o.pageId !== 'string' || !o.pageId) throw new HttpError(400, 'pageId is required');
      let marker: Buffer | null | undefined;
      if (o.marker === undefined || o.marker === null) marker = null;
      else if (typeof o.marker === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(o.marker)) marker = Buffer.from(o.marker, 'base64');
      else throw new HttpError(400, 'marker must be base64');
      return {
        pageId: o.pageId,
        seenAt: catchup.clampTime(o.seenAt, 'seenAt'),
        marker,
      };
    });
    return scope(userId, (db) => catchup.markSeen(db, userId, parsed));
  }),
);

catchupRoutes.get(
  '/pages/:id/seen',
  route('Count', (req, userId) => scope(userId, (db) => catchup.pageSeen(db, userId, param(req, 'id')))),
);

catchupRoutes.get(
  '/follow',
  route('Count', (_req, userId) =>
    scope(userId, async (db) => ({
      items: await catchup.follows(db, userId),
      next_cursor: null,
    })),
  ),
);

catchupRoutes.put(
  '/follow/:id',
  route('Follow', (req, userId) => scope(userId, (db) => catchup.setFollow(db, userId, param(req, 'id'), req.body?.level))),
);
