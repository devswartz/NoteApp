// Comment threads (server/routes/comments.ts), Postgres migration domain 13c. Scoped handle first.
import { all, first, run } from '../../platform/db/raw.ts';
import type { Comment, CommentThread } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

export interface ThreadRow {
  id: string;
  page_id: string;
  workspace_id: string;
  quote: string;
  created_by: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
}

const COMMENT_COLS = 'id, thread_id AS threadId, author_id AS authorId, body, created_at AS createdAt, edited_at AS editedAt';

export function toThread(r: ThreadRow, comments: Comment[]): CommentThread {
  return {
    id: r.id,
    pageId: r.page_id,
    workspaceId: r.workspace_id,
    quote: r.quote,
    createdBy: r.created_by,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by,
    comments,
  };
}

/** A thread with its comments, oldest first (ties: insertion order). */
export async function getThread(exec: Db, id: string): Promise<CommentThread | null> {
  const r = await first<ThreadRow>(exec, 'SELECT * FROM comment_threads WHERE id = ?', [id]);
  if (!r) return null;
  return toThread(r, await all<Comment>(exec, `SELECT ${COMMENT_COLS} FROM comments WHERE thread_id = ? ORDER BY created_at, rowid`, [id]));
}

/** A page's threads (oldest first) and all their comments (oldest first, ties: insertion order). */
export async function pageThreads(exec: Db, pageId: string): Promise<{ threads: ThreadRow[]; comments: Comment[] }> {
  const threads = await all<ThreadRow>(exec, 'SELECT * FROM comment_threads WHERE page_id = ? ORDER BY created_at', [pageId]);
  const comments = await all<Comment>(
    exec,
    `SELECT ${COMMENT_COLS} FROM comments WHERE thread_id IN (SELECT id FROM comment_threads WHERE page_id = ?) ORDER BY created_at, rowid`,
    [pageId],
  );
  return { threads, comments };
}

export const insertThread = (exec: Db, t: { id: string; workspaceId: string; pageId: string; quote: string; createdBy: string; createdAt: string }): Promise<number> =>
  run(exec, 'INSERT INTO comment_threads (id, workspace_id, page_id, quote, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    t.id,
    t.workspaceId,
    t.pageId,
    t.quote,
    t.createdBy,
    t.createdAt,
  ]);

export const insertComment = (exec: Db, c: { id: string; threadId: string; authorId: string; body: string; createdAt: string }): Promise<number> =>
  run(exec, 'INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)', [c.id, c.threadId, c.authorId, c.body, c.createdAt]);

export const resolveThread = (exec: Db, id: string, at: string, by: string): Promise<number> =>
  run(exec, 'UPDATE comment_threads SET resolved_at = ?, resolved_by = ? WHERE id = ?', [at, by, id]);

export const reopenThread = (exec: Db, id: string): Promise<number> => run(exec, 'UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE id = ?', [id]);

/** Delete a thread. */
export const deleteThread = (exec: Db, id: string): Promise<number> => run(exec, 'DELETE FROM comment_threads WHERE id = ?', [id]);

export const getComment = (exec: Db, id: string): Promise<Comment | undefined> => first<Comment>(exec, `SELECT ${COMMENT_COLS} FROM comments WHERE id = ?`, [id]);

export const editComment = (exec: Db, id: string, body: string, at: string): Promise<number> => run(exec, 'UPDATE comments SET body = ?, edited_at = ? WHERE id = ?', [body, at, id]);

export const deleteComment = (exec: Db, id: string): Promise<number> => run(exec, 'DELETE FROM comments WHERE id = ?', [id]);

export const threadHasComments = async (exec: Db, threadId: string): Promise<boolean> => !!(await first(exec, 'SELECT 1 FROM comments WHERE thread_id = ?', [threadId]));
