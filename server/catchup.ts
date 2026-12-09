// Catch up: what changed in the notebooks you follow since you last caught up (docs/design/catch-up-plan.md; the API
// is docs/design/catch-up-api.md). SQL in server/data/catchup/repo.ts; routes in server/routes/catchup.ts.
//
// Rules:
// - A scope is a notebook you can see that someone else can see too, or a page shared with you on its own. Levels:
//   'all' | 'catchup' (default, no row) | 'muted' (left out). Personal items (@mentions, replies to you, assignments)
//   are the bell's "For you" and never depend on this.
// - Each scope has a cursor: the later of its stored "caught up to", the release moment (migration 036's applied_at,
//   or CATCHUP_EPOCH), when you joined the workspace or got the grant/share, and now − 30 days.
// - A page counts what others did after max(its scope's cursor, when you last saw it). Opening a page (the client
//   posts /catchup/seen) or editing it (collab saves, comments: here, on the server) marks it seen.
// - Off (Settings: catchUp = false): nothing is listed or counted, and no seen state or client ids are written.
// - Catch up never counts toward the bell's unread number or the app icon badge.
import * as Y from 'yjs';
import { newId, now } from './db.ts';
import { HttpError } from './access.ts';
import { extractPage, liveDocState, onPageClient, onPageSaved, storedDocState } from './collab.ts';
import { lockOpen, pageAccess } from './data/access/repo.ts';
import { withAccountScope, withOrgScope, withSystemScope, type Db } from './data/db.ts';
import * as repo from './data/catchup/repo.ts';
import { getSettings } from './data/reminders/repo.ts';
import { plainMentions } from './data/notifications/core.ts';
import { first } from './platform/db/raw.ts';
import { log } from './log.ts';

export const WINDOW_DAYS = 30;
export const PAGE_LIMIT = 20;
export const SEEN_BATCH_MAX = 50;
export const MARKER_MAX_BYTES = 32 * 1024;
export const MARKERS_PER_USER = 500;
export const CLIENTS_PER_PAGE_USER = 200;
const SNIPPET_CHARS = 60;

const DAY_MS = 86_400_000;
const later = (...ts: (string | null | undefined)[]) => ts.filter((t): t is string => !!t).reduce((a, b) => (b > a ? b : a), '');
const clip = (s: string, n = SNIPPET_CHARS) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
/** A client-sent time: ISO UTC, never later than now (a fast clock can't skip what comes next). */
export function clampTime(v: unknown, field: string): string {
  if (typeof v !== 'string' || !ISO.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, `${field} must be an ISO time (UTC)`);
  const t = new Date(Date.parse(v)).toISOString();
  const n = now();
  return t > n ? n : t;
}

// ───────────── The release moment ─────────────

let epochCache: string | null = null;
async function epoch(db: Db): Promise<string> {
  if (process.env.CATCHUP_EPOCH) return new Date(Date.parse(process.env.CATCHUP_EPOCH)).toISOString();
  epochCache ??= (await repo.migrationTime(db)) ?? now();
  return epochCache;
}

export async function enabled(db: Db, userId: string): Promise<boolean> {
  return (await getSettings(db, userId)).catchUp;
}

// ───────────── Scopes ─────────────

export interface Scope {
  kind: 'notebook' | 'page';
  id: string;
  name: string;
  workspaceId: string;
  level: repo.Level;
  /** The effective cursor. */
  since: string;
}

export async function scopes(db: Db, userId: string): Promise<Scope[]> {
  const floor = new Date(Date.now() - WINDOW_DAYS * DAY_MS).toISOString();
  const start = await epoch(db);
  const out: Scope[] = [];
  for (const n of await repo.notebookScopes(db, userId))
    out.push({
      kind: 'notebook',
      id: n.id,
      name: n.name,
      workspaceId: n.workspace_id,
      level: n.level ?? 'catchup',
      since: later(floor, start, n.joined_at, n.granted_at, n.caught_up_at),
    });
  for (const p of await repo.pageScopes(db, userId))
    out.push({
      kind: 'page',
      id: p.id,
      name: p.title,
      workspaceId: p.workspace_id,
      level: p.level ?? 'catchup',
      since: later(floor, start, p.granted_at, p.caught_up_at),
    });
  return out;
}

/** The scope a page belongs to for `userId`: its notebook, or the page itself when shared on its own. */
const scopeOf = (all: Scope[], page: { page_id: string; notebook_id: string }) =>
  all.find((s) => s.kind === 'notebook' && s.id === page.notebook_id) ?? all.find((s) => s.kind === 'page' && s.id === page.page_id);

// ───────────── The list ─────────────

export interface Counts {
  comments: number;
  replies: number;
  resolved: number;
  edits: number;
  renames: number;
  tasks_added: number;
  tasks_done: number;
}
export interface CatchUpPage {
  id: string;
  title: string;
  actors: { id: string; name: string }[];
  latest_at: string;
  counts: Counts;
  snippet: string | null;
  locked: boolean;
}
export interface CatchUpGroup {
  notebook: { id: string; name: string; workspace_id: string } | null;
  pages: CatchUpPage[];
}
export interface CatchUpList {
  enabled: boolean;
  generated_at: string;
  items: CatchUpGroup[];
  total_pages: number;
  next_cursor: string | null;
}

interface PageAgg {
  page: CatchUpPage;
  scope: Scope;
  actorIds: Set<string>;
  snippetAt: string;
}

const emptyCounts = (): Counts => ({
  comments: 0,
  replies: 0,
  resolved: 0,
  edits: 0,
  renames: 0,
  tasks_added: 0,
  tasks_done: 0,
});
const COUNT_OF: Record<repo.EventKind, keyof Counts> = {
  edit: 'edits',
  rename: 'renames',
  comment: 'comments',
  reply: 'replies',
  resolved: 'resolved',
  task_added: 'tasks_added',
  task_done: 'tasks_done',
};

/** Every page with news for `userId`, newest first (`only`: one notebook or shared page). */
async function collect(db: Db, userId: string, only?: string): Promise<PageAgg[]> {
  const all = (await scopes(db, userId)).filter((s) => s.level !== 'muted' && (!only || s.id === only));
  if (!all.length) return [];
  const oldest = all.reduce((a, s) => (s.since < a ? s.since : a), all[0].since);
  // In a fixed order (UNION ALL has none, and SQLite and Postgres differ): actors and the snippet come out the same.
  const key = (r: repo.EventRow) => `${r.at}|${r.kind}|${r.actor_id}|${r.text ?? ''}`;
  const rows = (await repo.events(db, userId, oldest)).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const seen = await repo.seenAt(db, userId, [...new Set(rows.map((r) => r.page_id))]);
  const pages = new Map<string, PageAgg>();
  for (const r of rows) {
    const scope = scopeOf(all, r);
    if (!scope) continue;
    if (r.at <= later(scope.since, seen.get(r.page_id))) continue;
    let p = pages.get(r.page_id);
    if (!p) {
      p = {
        page: {
          id: r.page_id,
          title: r.page_title,
          actors: [],
          latest_at: r.at,
          counts: emptyCounts(),
          snippet: null,
          locked: r.locked_by === userId,
        },
        scope,
        actorIds: new Set(),
        snippetAt: '',
      };
      pages.set(r.page_id, p);
    }
    p.page.counts[COUNT_OF[r.kind]]++;
    p.actorIds.add(r.actor_id);
    if (r.at > p.page.latest_at) p.page.latest_at = r.at;
    if (r.text && r.at > p.snippetAt) {
      p.snippetAt = r.at;
      p.page.snippet = clip(r.kind === 'comment' || r.kind === 'reply' ? plainMentions(r.text) : r.text);
    }
  }
  return [...pages.values()].sort((a, b) =>
    a.page.latest_at === b.page.latest_at ? (a.page.id < b.page.id ? 1 : -1) : a.page.latest_at < b.page.latest_at ? 1 : -1,
  );
}

const cursorOf = (p: CatchUpPage) => Buffer.from(`${p.latest_at}|${p.id}`).toString('base64url');
function afterCursor(cursor: string | undefined) {
  if (!cursor) return () => true;
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!at || !id) throw new HttpError(400, 'Invalid cursor');
  return (p: CatchUpPage) => p.latest_at < at || (p.latest_at === at && p.id < id);
}

export async function list(db: Db, userId: string, opts: { cursor?: string; limit?: number; scope?: string } = {}): Promise<CatchUpList> {
  const generated_at = now();
  if (!(await enabled(db, userId)))
    return {
      enabled: false,
      generated_at,
      items: [],
      total_pages: 0,
      next_cursor: null,
    };
  const limit = Math.min(PAGE_LIMIT, Math.max(1, opts.limit ?? PAGE_LIMIT));
  const aggs = await collect(db, userId, opts.scope);
  const after = afterCursor(opts.cursor);
  const rest = aggs.filter((a) => after(a.page));
  const pageOf = rest.slice(0, limit);
  const names = await repo.userNames(db, [...new Set(pageOf.flatMap((a) => [...a.actorIds]))]);
  let unlocked: boolean | undefined;
  const groups = new Map<string, CatchUpGroup>();
  for (const a of pageOf) {
    a.page.actors = [...a.actorIds].map((id) => ({
      id,
      name: names.get(id) ?? 'Someone',
    }));
    if (a.page.locked) {
      unlocked ??= await lockOpen(db, userId, userId);
      if (!unlocked) a.page.snippet = null;
    }
    const key = a.scope.kind === 'notebook' ? a.scope.id : '';
    let g = groups.get(key);
    if (!g) {
      // A page shared on its own: title only, under "Shared with me" (no notebook name, nothing around it).
      g = {
        notebook:
          a.scope.kind === 'notebook'
            ? {
                id: a.scope.id,
                name: a.scope.name,
                workspace_id: a.scope.workspaceId,
              }
            : null,
        pages: [],
      };
      groups.set(key, g);
    }
    g.pages.push(a.page);
  }
  return {
    enabled: true,
    generated_at,
    items: [...groups.values()],
    total_pages: aggs.length,
    next_cursor: rest.length > limit ? cursorOf(pageOf[pageOf.length - 1].page) : null,
  };
}

export interface CatchUpCount {
  enabled: boolean;
  toast: boolean;
  generated_at: string;
  pages: number;
  changes: number;
  notebooks: number;
}

/** The quiet tab count and the return toast's numbers. Never part of the bell's unread count. */
export async function count(db: Db, userId: string): Promise<CatchUpCount> {
  const generated_at = now();
  const s = await getSettings(db, userId);
  if (!s.catchUp)
    return {
      enabled: false,
      toast: false,
      generated_at,
      pages: 0,
      changes: 0,
      notebooks: 0,
    };
  const aggs = await collect(db, userId);
  const changes = aggs.reduce((n, a) => n + Object.values(a.page.counts).reduce((x, y) => x + y, 0), 0);
  return {
    enabled: true,
    toast: s.catchUpToast,
    generated_at,
    pages: aggs.length,
    changes,
    notebooks: new Set(aggs.map((a) => a.scope.id)).size,
  };
}

// ───────────── Mark read ─────────────

/**
 * "Mark all read": `scope` 'all', a notebook id or a shared page's id moves those cursors to `upTo` (the list's
 * generated_at, so nothing that arrived since is skipped) and forgets the seen rows behind them. A page id inside a
 * followed notebook marks just that page read (a seen row at `upTo`).
 */
export async function markRead(db: Db, userId: string, scope: string, upTo: string): Promise<{ ok: true; scopes: number }> {
  const all = await scopes(db, userId);
  const at = now();
  const targets = scope === 'all' ? all : all.filter((s) => s.id === scope);
  if (scope === 'all' && !targets.length) return { ok: true, scopes: 0 };
  if (!targets.length) {
    // A single page in a notebook you follow.
    const a = await pageAccess(db, scope, userId, { ignoreLock: true });
    if (!a || a.trashed) throw new HttpError(404, 'Not found');
    if (await enabled(db, userId))
      await repo.putSeen(db, {
        userId,
        workspaceId: a.workspaceId,
        pageId: scope,
        at: upTo,
      });
    return { ok: true, scopes: 1 };
  }
  for (const s of targets)
    await repo.advanceCursor(db, {
      userId,
      workspaceId: s.workspaceId,
      scopeId: s.id,
      at: upTo,
      now: at,
    });
  await repo.dropSeenBehind(
    db,
    userId,
    targets.filter((s) => s.kind === 'notebook').map((s) => s.id),
    targets.filter((s) => s.kind === 'page').map((s) => s.id),
    upTo,
  );
  return { ok: true, scopes: targets.length };
}

// ───────────── Seen ─────────────

/** Whether others changed the page after `userId`'s cursor for it (so a seen row is worth keeping). */
async function hasNews(db: Db, userId: string, pageId: string, all?: Scope[]): Promise<{ workspaceId: string } | null> {
  const page = await first<{ notebook_id: string; workspace_id: string }>(
    db,
    'SELECT s.notebook_id, n.workspace_id FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.id = ?',
    [pageId],
  );
  if (!page) return null;
  const scope = scopeOf(all ?? (await scopes(db, userId)), {
    page_id: pageId,
    notebook_id: page.notebook_id,
  });
  if (!scope || scope.level === 'muted') return null;
  const rows = await repo.events(db, userId, scope.since, pageId);
  return rows.length ? { workspaceId: page.workspace_id } : null;
}

export interface SeenItem {
  pageId: string;
  seenAt: string;
  marker?: Buffer | null;
}

/**
 * Pages the user opened (the client posts after 3 s in the foreground; offline queues replay here). Latest wins; a
 * page with nothing new since the cursor is accepted and dropped; a page the user can't open is skipped. Markers over
 * 32 KB are stored as NULL (seen, no highlight).
 */
export async function markSeen(db: Db, userId: string, items: SeenItem[]): Promise<{ accepted: number; stored: number }> {
  if (!(await enabled(db, userId))) return { accepted: items.length, stored: 0 };
  const all = await scopes(db, userId);
  let stored = 0;
  for (const it of items) {
    const a = await pageAccess(db, it.pageId, userId, { ignoreLock: true });
    if (!a || a.trashed) continue;
    if (!(await hasNews(db, userId, it.pageId, all))) continue;
    let marker = it.marker;
    if (marker && marker.length > MARKER_MAX_BYTES) {
      log.info('catch up: seen marker over the size cap, stored without', {
        pageId: it.pageId,
        bytes: marker.length,
      });
      marker = null;
    }
    stored += await repo.putSeen(db, {
      userId,
      workspaceId: a.workspaceId,
      pageId: it.pageId,
      at: it.seenAt,
      marker: marker === undefined ? null : marker,
    });
  }
  return { accepted: items.length, stored };
}

/**
 * Editing (or commenting on) a page marks it seen for its editor, as opening it does (server-side, every client).
 * The stored highlight marker is cleared: the editor has seen the page as it is now.
 */
export async function seenByEdit(userId: string, pageId: string, at = now()) {
  await withAccountScope(userId, async (db) => {
    if (!(await enabled(db, userId))) return;
    const news = await hasNews(db, userId, pageId);
    if (news)
      await repo.putSeen(db, {
        userId,
        workspaceId: news.workspaceId,
        pageId,
        at,
        marker: null,
      });
  });
}

/** Your seen state for one page (highlights): when, the marker, and your own Yjs client ids. */
export async function pageSeen(db: Db, userId: string, pageId: string) {
  const a = await pageAccess(db, pageId, userId);
  if (!a) throw new HttpError(404, 'Not found');
  const row = await repo.seenRow(db, userId, pageId);
  return {
    page_id: pageId,
    seen_at: row?.seen_at ?? null,
    marker: row?.marker ? Buffer.from(row.marker).toString('base64') : null,
    own_clients: await repo.ownClients(db, userId, pageId),
  };
}

// ───────────── Follow levels ─────────────

export async function follows(db: Db, userId: string) {
  return (await scopes(db, userId)).map((s) => ({
    scope: s.kind,
    id: s.id,
    name: s.name,
    workspace_id: s.workspaceId,
    level: s.level,
  }));
}

export async function setFollow(db: Db, userId: string, scopeId: string, level: unknown) {
  if (level !== 'all' && level !== 'catchup' && level !== 'muted') throw new HttpError(400, "level must be 'all', 'catchup' or 'muted'");
  const s = (await scopes(db, userId)).find((x) => x.id === scopeId);
  if (!s) throw new HttpError(404, 'Not found');
  // The user's own row: written in their account scope.
  await repo.setLevel(db, {
    id: newId(),
    userId,
    workspaceId: s.workspaceId,
    notebookId: s.kind === 'notebook' ? s.id : null,
    pageId: s.kind === 'page' ? s.id : null,
    level,
    at: now(),
  });
  return {
    scope: s.kind,
    id: s.id,
    name: s.name,
    workspace_id: s.workspaceId,
    level,
  };
}

// ───────────── What changed on a page (lazy) ─────────────

const editsCache = new Map<string, { paragraphs: number | null; first_line: string | null; since: string | null }>();
const EDITS_CACHE_MAX = 500;

const lines = (t: string) =>
  t
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/**
 * "Edited 4 paragraphs: 'Budget moved to Q2…'": the page's text now against its newest stored version from before
 * the user's cursor (or last visit). No such version: paragraphs null ("edited", no count).
 */
export async function pageEdits(db: Db, userId: string, pageId: string) {
  const a = await pageAccess(db, pageId, userId);
  if (!a || a.trashed) throw new HttpError(404, 'Not found');
  const all = await scopes(db, userId);
  const page = await first<{
    notebook_id: string;
    updated_at: string;
    ydoc: Buffer | Uint8Array | null;
  }>(db, 'SELECT s.notebook_id, p.updated_at, p.ydoc FROM pages p JOIN sections s ON s.id = p.section_id WHERE p.id = ?', [pageId]);
  if (!page) throw new HttpError(404, 'Not found');
  // A page outside any scope (a notebook nobody else sees): the default cursor.
  const scope = scopeOf(all, { page_id: pageId, notebook_id: page.notebook_id });
  const since = later(scope?.since ?? later(new Date(Date.now() - WINDOW_DAYS * DAY_MS).toISOString(), await epoch(db)), (await repo.seenAt(db, userId, [pageId])).get(pageId));
  const live = liveDocState(pageId);
  const key = `${pageId}|${since}|${live ? `live:${Y.encodeStateVector(docOf(live)).join(',')}` : page.updated_at}`;
  const hit = editsCache.get(key);
  if (hit) return { page_id: pageId, ...hit };
  const base = await repo.versionBefore(db, pageId, since);
  let out: {
    paragraphs: number | null;
    first_line: string | null;
    since: string | null;
  };
  if (!base) out = { paragraphs: null, first_line: null, since: null };
  else {
    const now_ = lines(
      extractPage(
        docOf(
          live ??
            storedDocState({
              ydoc: page.ydoc ? Buffer.from(page.ydoc) : null,
            })!,
        ),
      ).text,
    );
    const was = lines(extractPage(docOf(new Uint8Array(base.ydoc))).text);
    const pool = new Map<string, number>();
    for (const l of was) pool.set(l, (pool.get(l) ?? 0) + 1);
    const added: string[] = [];
    for (const l of now_) {
      const n = pool.get(l) ?? 0;
      if (n) pool.set(l, n - 1);
      else added.push(l);
    }
    const removed = [...pool.values()].reduce((x, y) => x + y, 0);
    out = {
      paragraphs: Math.max(added.length, removed),
      first_line: added[0] ? clip(added[0], 80) : null,
      since: base.created_at,
    };
  }
  editsCache.set(key, out);
  while (editsCache.size > EDITS_CACHE_MAX) editsCache.delete(editsCache.keys().next().value!);
  return { page_id: pageId, ...out };
}

function docOf(state: Uint8Array) {
  const d = new Y.Doc();
  Y.applyUpdate(d, state);
  return d;
}

// ───────────── Hooks ─────────────

/** Fire-and-forget work must not turn into unhandled rejections. */
export const background = (what: string, fn: () => Promise<unknown>) =>
  void new Promise<void>((r) => setImmediate(r)).then(fn).catch((err) => log.warn(`catch up: ${what} failed`, { err: String(err) }));

let wired = false;
/** Register the collab hooks (once). */
export function wireCatchUp() {
  if (wired) return;
  wired = true;
  onPageSaved((pageId, _last, editors) => {
    for (const u of editors) background('seen on edit', () => seenByEdit(u, pageId));
  });
  onPageClient((pageId, workspaceId, clientId, userId) =>
    background('client id', async () => {
      const on = await withAccountScope(userId, (db) => enabled(db, userId));
      if (on)
        await withOrgScope(workspaceId, (db) =>
          repo.addPageClient(db, {
            pageId,
            clientId,
            userId,
            workspaceId,
            at: now(),
          }),
        );
    }),
  );
}

/** Housekeeping: the 30-day window, the marker cap, the client cap. */
export async function pruneCatchUp() {
  return withSystemScope('housekeeping', async (db) => {
    const seen = await repo.pruneSeen(db, new Date(Date.now() - WINDOW_DAYS * DAY_MS).toISOString());
    const markers = await repo.capMarkers(db, MARKERS_PER_USER);
    const clients = await repo.compactClients(db, CLIENTS_PER_PAGE_USER);
    return { seen, markers, clients };
  });
}
