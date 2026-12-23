// Pages for repository code (Postgres migration domain 5): page rows and metadata for the page routes, share links
// (`page_links`), the public page's lookups, and async twins of collab's storage (core.ts, run through Kysely).
// Content is still edited in collab rooms (server/collab.ts), which run the same computations synchronously.
import type * as Y from 'yjs';
import { first, run, value } from '../../platform/db/raw.ts';
import { runAsync } from '../../platform/db/dual.ts';
import { buildSeedDoc, liveDocState, storedDocState } from '../../collab.ts';
import * as core from './core.ts';
import type { Db } from '../db.ts';

// ── Content (async twins of collab.ts) ──

/**
 * Seed an empty page with initial content (collab.ts seedPageDoc), inside the caller's transaction: onboarding and
 * demo pages. Same statements as the synchronous one.
 */
export async function seedPageDoc(exec: Db, pageId: string, build: (frag: Y.XmlFragment) => void): Promise<void> {
  const { state, text } = buildSeedDoc(build);
  await runAsync(exec, core.saveSeededDoc(pageId, state, text));
}

/** A page's current content as a Yjs update (collab.ts pageDocState): the live room's if open, else the stored doc. */
export async function pageDocState(exec: Db, pageId: string): Promise<Uint8Array | null> {
  return liveDocState(pageId) ?? storedDocState(await runAsync(exec, core.storedDoc(pageId)));
}

export const pageKind = (exec: Db, pageId: string) => runAsync(exec, core.pageKind(pageId));

// ── Page rows (routes/pages.ts) ──

export async function insertPage(
  exec: Db,
  p: { id: string; sectionId: string; title: string; kind: string; position: number; userId: string; ts: string; pendingTemplateId: string | null },
): Promise<void> {
  await run(
    exec,
    `INSERT INTO pages (id, section_id, title, kind, position, created_by, created_at, updated_at, updated_by, pending_template_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [p.id, p.sectionId, p.title, p.kind, p.position, p.userId, p.ts, p.ts, p.userId, p.pendingTemplateId],
  );
  // pg: FTS5 table (plan §10).
  await run(exec, 'INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [p.id, p.title, '']);
}

export const pageMeta = (exec: Db, id: string) =>
  first(
    exec,
    `SELECT p.id, p.section_id AS sectionId, p.title, p.icon, p.kind, p.position, p.updated_at AS updatedAt,
           p.updated_by AS updatedBy, p.created_by AS createdBy, p.created_at AS createdAt
         FROM pages p WHERE p.id = ?`,
    [id],
  );

export const hasPendingTemplate = async (exec: Db, id: string, userId: string) =>
  !!(await first(exec, 'SELECT 1 FROM pages WHERE id = ? AND created_by = ? AND pending_template_id IS NOT NULL', [id, userId]));

/** The template a page its creator just made still has to be filled from, if any. */
export const pendingTemplate = async (exec: Db, id: string, userId: string) =>
  (await first<{ id: string; name: string }>(
    exec,
    'SELECT t.id, t.name FROM pages p JOIN templates t ON t.id = p.pending_template_id WHERE p.id = ? AND p.created_by = ?',
    [id, userId],
  )) ?? null;

export const setKind = (exec: Db, id: string, kind: string, ts: string, userId: string) =>
  run(exec, 'UPDATE pages SET kind = ?, updated_at = ?, updated_by = ? WHERE id = ?', [kind, ts, userId, id]);

export const titleAndIcon = async (exec: Db, id: string) => (await first<{ title: string; icon: string | null }>(exec, 'SELECT title, icon FROM pages WHERE id = ?', [id]))!;

/** The title, on the page and in its search index. */
export async function setTitle(exec: Db, id: string, title: string, ts: string, userId: string): Promise<void> {
  await run(exec, 'UPDATE pages SET title = ?, updated_at = ?, updated_by = ? WHERE id = ?', [title, ts, userId, id]);
  // pg: FTS5 table (plan §10).
  await run(exec, 'UPDATE pages_fts SET title = ? WHERE page_id = ?', [title, id]);
}

export const setIcon = (exec: Db, id: string, icon: string | null) => run(exec, 'UPDATE pages SET icon = ? WHERE id = ?', [icon, id]);
export const setSection = (exec: Db, id: string, sectionId: string) => run(exec, 'UPDATE pages SET section_id = ? WHERE id = ?', [sectionId, id]);
export const setPosition = (exec: Db, id: string, position: number) => run(exec, 'UPDATE pages SET position = ? WHERE id = ?', [position, id]);
export const sectionOf = async (exec: Db, id: string) => (await value<string>(exec, 'SELECT section_id FROM pages WHERE id = ?', [id]))!;

export const copySource = async (exec: Db, id: string) =>
  (await first<{ section_id: string; title: string; position: number }>(exec, 'SELECT section_id, title, position FROM pages WHERE id = ?', [id]))!;

/** The position of the next page after `position` in a section (null: it is the last). */
export const nextPositionAfter = async (exec: Db, sectionId: string, position: number) =>
  (await first<{ p: number | null }>(exec, 'SELECT MIN(position) AS p FROM pages WHERE section_id = ? AND position > ?', [sectionId, position]))!.p;

// ── Share links (routes/pageLinks.ts, publicPage.ts) ──

export const linkToken = async (exec: Db, pageId: string) => (await value<string>(exec, 'SELECT token FROM page_links WHERE page_id = ?', [pageId])) ?? null;
export const insertLink = (exec: Db, token: string, pageId: string, userId: string, ts: string) =>
  run(exec, 'INSERT INTO page_links (token, page_id, created_by, created_at) VALUES (?, ?, ?, ?)', [token, pageId, userId, ts]);
export const deleteLinks = (exec: Db, pageId: string) => run(exec, 'DELETE FROM page_links WHERE page_id = ?', [pageId]);

export interface LinkRow {
  page_id: string;
  created_by: string;
  title: string;
  updated_at: string;
  deleted_at: string | null;
  locked_by: string | null;
}
export const linkRow = (exec: Db, token: string) =>
  first<LinkRow>(
    exec,
    'SELECT l.page_id, l.created_by, p.title, p.updated_at, p.deleted_at, p.locked_by FROM page_links l JOIN pages p ON p.id = l.page_id WHERE l.token = ?',
    [token],
  );
export const titleAndLock = (exec: Db, id: string) => first<{ title: string; locked_by: string | null }>(exec, 'SELECT title, locked_by FROM pages WHERE id = ?', [id]);
export const liveTaskBrief = (exec: Db, id: string) =>
  first<{ title: string; status: string; due_date: string | null; page_id: string | null }>(
    exec,
    'SELECT title, status, due_date, page_id FROM tasks WHERE id = ? AND deleted_at IS NULL',
    [id],
  );
export const userName = (exec: Db, id: string) => value<string>(exec, 'SELECT name FROM users WHERE id = ?', [id]);

