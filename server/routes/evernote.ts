// Import from Evernote (.enex). Owner: Import. The logic is in server/evernote.ts (jobs) and server/enex.ts (parsing).
// Always on (no external service). Signed-in routes only; every job is visible to the user who started it alone.
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { HttpError, h, param } from '../http.ts';
import { takeImport } from '../ratelimit.ts';
import { cancelEvernoteJob, checkEvernoteStart, evernoteJobFor, limits, receiveChunk, startEvernoteJob } from '../evernote.ts';

export const evernoteRoutes = Router();

/** POST /import/evernote {workspaceId, files:[{name, size}]} → the job (202). Then upload each file's chunks. */
evernoteRoutes.post(
  '/import/evernote',
  h(async (req, res) => {
    const ws = req.body?.workspaceId;
    if (typeof ws !== 'string' || !ws) throw new HttpError(400, 'workspaceId is required');
    const files = await checkEvernoteStart(req.user.id, ws, req.body?.files);
    const { wait, done } = takeImport(req.user.id, 'evernote');
    if (wait) {
      res.setHeader('Retry-After', String(wait));
      throw new HttpError(429, `Another import is running, or you have imported several times recently. Try again in ${wait < 60 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`);
    }
    try {
      const job = await startEvernoteJob(req.user.id, ws, files, done);
      res.status(202);
      return job;
    } catch (e) {
      done();
      throw e;
    }
  }),
);

const CHUNK_LIMIT = 8 * 1024 * 1024;
const raw = express.raw({ type: () => true, limit: CHUNK_LIMIT });

/** POST /import/evernote/jobs/:id/files/:n?offset=O[&last=1] (body: the bytes, in order) → the job. */
evernoteRoutes.post(
  '/import/evernote/jobs/:id/files/:n',
  (req: Request, res: Response, next: NextFunction) => {
    if (Number(req.get('content-length')) > Math.min(CHUNK_LIMIT, limits.chunkBytes)) {
      res.setHeader('Connection', 'close');
      return void res.status(413).json({ error: 'Chunk too large' });
    }
    next();
  },
  raw,
  h(async (req) => {
    const n = Number(param(req, 'n'));
    const offset = Number(req.query.offset);
    if (!Number.isSafeInteger(n) || n < 0 || !Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, 'Bad file number or offset');
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    return receiveChunk(param(req, 'id'), req.user.id, n, offset, req.query.last === '1', body);
  }),
);

/** GET /import/evernote/jobs/:id → progress (owner only). */
evernoteRoutes.get('/import/evernote/jobs/:id', h((req) => evernoteJobFor(param(req, 'id'), req.user.id)));

/** POST /import/evernote/jobs/:id/cancel → the job (owner only). What's imported so far stays, marked "(incomplete)". */
evernoteRoutes.post('/import/evernote/jobs/:id/cancel', h((req) => cancelEvernoteJob(param(req, 'id'), req.user.id)));

/** express.raw's "too large" → a clear 413. */
evernoteRoutes.use((err: { type?: string }, _req: Request, _res: Response, next: NextFunction) => {
  if (err?.type === 'entity.too.large') return next(new HttpError(413, 'Chunk too large'));
  next(err);
});
