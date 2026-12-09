// The account-wide change feed (docs/design/account-feed.md, server/feed.ts).
//
//   GET /changes?since=<cursor|head>&limit=<n>   what changed for the caller, in every workspace they are in
import { Router } from 'express';
import { DEFAULT_LIMIT, feedEnabled, readFeed } from '../feed.ts';
import { withAccountScope } from '../data/db.ts';
import { HttpError, h } from '../http.ts';

export const feedRoutes = Router();

feedRoutes.get(
  '/changes',
  h((req) => {
    if (!feedEnabled()) throw new HttpError(404, 'Not found');
    const since = typeof req.query.since === 'string' ? req.query.since : '';
    const limit = Number(req.query.limit) || DEFAULT_LIMIT;
    return withAccountScope(req.user.id, (db) => readFeed(db, req.user.id, since, limit));
  }),
);
