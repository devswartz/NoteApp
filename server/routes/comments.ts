// Comment threads on text selections in pages. Owner: Collaboration & Access.
//
// A thread is anchored in the page's Yjs document by a `comment` mark whose
// `threadId` attribute is the thread id (src/editor/collabComments.ts). The
// client picks the id, creates the thread here, then adds the mark, so the
// mark never points at a missing thread; retrying the create is idempotent.
// Viewers can read comments; members and up can comment and resolve.
// SQL: server/data/comments/repo.ts (Postgres migration domain 13c).
import { Router } from 'express';
import { newId, now } from '../db.ts';
import { atLeast, mustAccess, pageAccess, roleIn } from '../data/access/repo.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import * as repo from '../data/comments/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { publish } from '../events.ts';
import { HttpError, h, param, str } from '../http.ts';
import type { Comment, CommentThread } from '../../shared/types.ts';

export const commentRoutes = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_MAX = 10_000;

/** The thread plus the caller's access to its page (404 if they can't see it). */
async function threadFor(db: Db, id: string, userId: string, edit: boolean) {
  const t = await repo.getThread(db, id);
  if (!t) throw new HttpError(404, 'Comment not found');
  const a = mustAccess(await pageAccess(db, t.pageId, userId), false);
  if (edit && !a.canEdit) throw new HttpError(403, 'You have view-only access');
  return { t, a };
}

function changed(t: { workspaceId: string; pageId: string }) {
  publish({ type: 'comments', workspaceId: t.workspaceId, pageId: t.pageId });
}

commentRoutes.get(
  '/pages/:id/comments',
  h(async (req) => {
    const pageId = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => pageAccess(db, pageId, req.user.id)));
    const { threads, comments } = await withOrgScope(a.workspaceId, (db) => repo.pageThreads(db, pageId));
    const by = new Map<string, Comment[]>();
    for (const c of comments) by.set(c.threadId, [...(by.get(c.threadId) ?? []), c]);
    return threads.map((t) => repo.toThread(t, by.get(t.id) ?? []));
  }),
);

// Start a thread: { threadId (client-chosen UUID), quote, body }.
commentRoutes.post(
  '/pages/:id/comments',
  h(async (req) => {
    const pageId = param(req, 'id');
    const a = mustAccess(await withAccountScope(req.user.id, (db) => pageAccess(db, pageId, req.user.id)), true);
    const threadId = req.body.threadId ?? newId();
    if (typeof threadId !== 'string' || !UUID_RE.test(threadId)) throw new HttpError(400, 'Invalid threadId');
    const body = str(req.body.body, 'Comment', BODY_MAX);
    const quote = typeof req.body.quote === 'string' ? req.body.quote.slice(0, 500) : '';
    return withOrgScope(a.workspaceId, async (db) => {
      // Check and create in one transaction (one uninterrupted run before): a retried create returns the thread.
      const existing = await inTx(db, async (tx) => {
        const existing = await repo.getThread(tx, threadId);
        if (existing) {
          if (existing.pageId !== pageId || existing.createdBy !== req.user.id) throw new HttpError(409, 'Thread id already used');
          return existing; // retried create
        }
        const ts = now();
        await repo.insertThread(tx, { id: threadId, workspaceId: a.workspaceId, pageId, quote, createdBy: req.user.id, createdAt: ts });
        await repo.insertComment(tx, { id: newId(), threadId, authorId: req.user.id, body, createdAt: ts });
        return null;
      });
      if (existing) return existing;
      const t = (await repo.getThread(db, threadId))!;
      changed(t);
      onCommentHooks.forEach((fn) => fn({ thread: t, comment: t.comments[0], actorId: req.user.id }));
      return t;
    });
  }),
);

// Reply: { body }. Replying to a resolved thread reopens it.
commentRoutes.post(
  '/comment-threads/:id/replies',
  h(async (req) => {
    const { t } = await withAccountScope(req.user.id, (db) => threadFor(db, param(req, 'id'), req.user.id, true));
    const body = str(req.body.body, 'Comment', BODY_MAX);
    const id = newId();
    return withOrgScope(t.workspaceId, async (db) => {
      await inTx(db, async (tx) => {
        await repo.insertComment(tx, { id, threadId: t.id, authorId: req.user.id, body, createdAt: now() });
        await repo.reopenThread(tx, t.id);
      });
      const out = (await repo.getThread(db, t.id))!;
      changed(out);
      onCommentHooks.forEach((fn) => fn({ thread: out, comment: out.comments.find((c) => c.id === id)!, actorId: req.user.id }));
      return out;
    });
  }),
);

// Resolve or reopen: { resolved: boolean }.
commentRoutes.patch(
  '/comment-threads/:id',
  h(async (req) => {
    const { t } = await withAccountScope(req.user.id, (db) => threadFor(db, param(req, 'id'), req.user.id, true));
    if (typeof req.body.resolved !== 'boolean') throw new HttpError(400, 'resolved must be true or false');
    return withOrgScope(t.workspaceId, async (db) => {
      if (req.body.resolved) await repo.resolveThread(db, t.id, now(), req.user.id);
      else await repo.reopenThread(db, t.id);
      const out = (await repo.getThread(db, t.id))!;
      changed(out);
      return out;
    });
  }),
);

// Delete a whole thread: its creator or a workspace admin.
commentRoutes.delete(
  '/comment-threads/:id',
  h(async (req) => {
    const { t, a } = await withAccountScope(req.user.id, (db) => threadFor(db, param(req, 'id'), req.user.id, true));
    if (t.createdBy !== req.user.id && !atLeast(a.role, 'admin')) throw new HttpError(403, 'Only its author or an admin can delete this thread');
    await withOrgScope(t.workspaceId, (db) => repo.deleteThread(db, t.id));
    changed(t);
    return { ok: true };
  }),
);

async function commentCtx(db: Db, id: string, userId: string) {
  const c = await repo.getComment(db, id);
  if (!c) throw new HttpError(404, 'Comment not found');
  return { c, ...(await threadFor(db, c.threadId, userId, true)) };
}

// Edit your own comment: { body }.
commentRoutes.patch(
  '/comments/:id',
  h(async (req) => {
    const { c, t } = await withAccountScope(req.user.id, (db) => commentCtx(db, param(req, 'id'), req.user.id));
    if (c.authorId !== req.user.id) throw new HttpError(403, 'You can only edit your own comments');
    return withOrgScope(t.workspaceId, async (db) => {
      await repo.editComment(db, c.id, str(req.body.body, 'Comment', BODY_MAX), now());
      const out = (await repo.getThread(db, t.id))!;
      changed(out);
      return out;
    });
  }),
);

// Delete one comment (author or admin). Deleting the last one deletes the thread.
commentRoutes.delete(
  '/comments/:id',
  h(async (req) => {
    const { c, t } = await withAccountScope(req.user.id, (db) => commentCtx(db, param(req, 'id'), req.user.id));
    return withOrgScope(t.workspaceId, async (db) => {
      if (c.authorId !== req.user.id && !atLeast(await roleIn(db, t.workspaceId, req.user.id), 'admin'))
        throw new HttpError(403, 'Only its author or an admin can delete this comment');
      await inTx(db, async (tx) => {
        await repo.deleteComment(tx, c.id);
        if (!(await repo.threadHasComments(tx, t.id))) await repo.deleteThread(tx, t.id);
      });
      changed(t);
      return { ok: true, threadDeleted: !(await repo.getThread(db, t.id)) };
    });
  }),
);

// ───────────── Hooks ─────────────
// Notifications (mentions, replies) subscribe here rather than this module importing them.
export interface CommentEvent {
  thread: CommentThread;
  comment: Comment;
  actorId: string;
}
const onCommentHooks = new Set<(e: CommentEvent) => void>();
export function onComment(fn: (e: CommentEvent) => void) {
  onCommentHooks.add(fn);
  return () => onCommentHooks.delete(fn);
}
