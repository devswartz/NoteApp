// "Delete forever" also removes the deleted pages' files, unless something else still uses them
// (docs/design/delete-forever-files.md). Dual-mode (server/platform/db/dual.ts), called from the Trash purge
// (server/data/trash/core.ts) inside its transaction.
//
// The rule: wrongly keeping a file is fine, wrongly deleting one is not. A file is referenced by its id (32 hex, in
// /uploads/<id><ext>), so "used" means: the id's characters appear in any content column of any table in any
// workspace, or in the document of an open page. Only `files` rows are deleted here; the stored object goes later,
// through the refcount triggers and the storage sweep (server/storage/files.ts), after the transaction has committed.
//
// ROW-LEVEL SECURITY: the search must see every workspace. Today no scope filters rows; when Postgres RLS is
// switched on (server/platform/db/scope.ts), run this part in a system scope, or it will delete files other
// workspaces still use.
import { gunzipSync } from 'node:zlib';
import { all, column, first, run, tx, type Q } from '../../platform/db/dual.ts';
import { liveDocStates } from '../../collab.ts';
import { log } from '../../log.ts';

// ── Settings (docs/DEPLOY_CONTRACT.md), read at each deletion ──

const ON = new Set(['1', 'true', 'on', 'yes']);
const OFF = new Set(['0', 'false', 'off', 'no']);
const warnedSettings = new Set<string>();
/** A setting's value without spaces around it, without one pair of surrounding quotes, in lower case. */
const settingValue = (name: string) =>
  (process.env[name] ?? '')
    .trim()
    .replace(/^(["'])([\s\S]*)\1$/, '$2')
    .trim()
    .toLowerCase();
/**
 * Unset or empty: the documented default. `1`, `true`, `on`, `yes`: on. EVERYTHING else is off, so a value nobody
 * planned for (`disabled`, `never`, `none`, a typo) never switches file deletion on; such a value is logged as a
 * warning, once per value.
 */
const flag = (name: string, dflt: boolean) => {
  const v = settingValue(name);
  if (!v) return dflt;
  if (ON.has(v)) return true;
  if (!OFF.has(v) && !warnedSettings.has(`${name}=${v}`)) {
    warnedSettings.add(`${name}=${v}`);
    log.warn('trash: setting not understood, treated as off', { setting: name, value: v.slice(0, 20) });
  }
  return false;
};
/** Kill switch: `PURGE_DELETES_FILES=0` keeps every file row and object, as before this feature. Default on. */
export const purgeDeletesFiles = () => flag('PURGE_DELETES_FILES', true);
/** `TRASH_EXPIRY_DELETES_FILES=1`: the daily 60-day Trash purge removes files too. Default off. */
export const expiryDeletesFiles = () => purgeDeletesFiles() && flag('TRASH_EXPIRY_DELETES_FILES', false);
/** `PURGE_FILES_WARN`: from this many files removed by one deletion, the log line is a warning. Default 20. */
export const purgeFilesWarnAt = () => {
  const n = Number.parseInt(process.env.PURGE_FILES_WARN ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 20;
};

// ── Where a file id can appear ──

/**
 * Every content column that is searched for a file's id. tests/delete-forever-files.test.ts fails when the schema has
 * a text or binary column that is neither here nor in REFERENCE_SKIP, so a new column forces a decision. When unsure,
 * add it here: searching too much only keeps files.
 */
export const REFERENCE_COLUMNS: Record<string, { text?: string[]; blob?: string[] }> = {
  pages: { text: ['title', 'text', 'icon'], blob: ['ydoc'] },
  page_versions: { text: ['title'], blob: ['ydoc'] },
  tasks: { text: ['title', 'description', 'notes', 'trash_anchor', 'recurrence'] },
  templates: { text: ['name', 'icon', 'content', 'tasks'] },
  comments: { text: ['body'] },
  comment_threads: { text: ['quote'] },
  notifications: { text: ['title', 'body', 'link', 'data'] },
  activity: { text: ['summary'] },
  flow_graphs: { text: ['name', 'description'] },
  flow_groups: { text: ['name', 'description'] },
  flow_nodes: { text: ['name', 'description', 'metadata', 'links'] },
  flow_edges: { text: ['label', 'description', 'metadata'] },
  flow_layout: { text: ['style'] },
  flow_revisions: { text: ['summary', 'client_name'] }, // + snapshot (gzipped JSON), unpacked in searchReferences
  webhook_deliveries: { text: ['payload'] },
  webhook_subscriptions: { text: ['description', 'url'] },
  core_webhook_events: { text: ['payload'] },
  saved_task_views: { text: ['name', 'query'] },
  access_requests: { text: ['message'] },
  page_seen: { blob: ['marker'] },
  workspaces: { text: ['name', 'icon'] },
  notebooks: { text: ['name'] },
  sections: { text: ['name'] },
  tags: { text: ['name'] },
  teams: { text: ['name'] },
  users: { text: ['name'] },
};

/**
 * Text and binary columns that are NOT searched, and why. A whole table (`'*'`) or single columns. Besides these, a
 * column is skipped by its name alone when it is an id, a timestamp, a hash or an encrypted value (SKIP_BY_NAME).
 */
export const REFERENCE_SKIP: Record<string, '*' | string[]> = {
  // The files themselves.
  files: '*',
  file_blobs: '*',
  file_usage: '*',
  // Search index: a copy of pages.text / tasks.title+description, which are searched.
  pages_fts: '*',
  pages_fts_config: '*',
  pages_fts_content: '*',
  pages_fts_data: '*',
  pages_fts_docsize: '*',
  pages_fts_idx: '*',
  tasks_fts: '*',
  tasks_fts_config: '*',
  tasks_fts_content: '*',
  tasks_fts_data: '*',
  tasks_fts_docsize: '*',
  tasks_fts_idx: '*',
  // Sign-in, tokens, devices, OAuth: no user content.
  action_tokens: '*',
  bff_sessions: '*',
  calendar_feeds: '*',
  device_tokens: '*',
  email_verifications: '*',
  lock_devices: '*',
  lock_resets: '*',
  lock_unlocks: '*',
  mcp_gateway_grants: '*',
  oauth_clients: '*',
  oauth_grants: '*',
  oauth_requests: '*',
  oauth_tokens: '*',
  oidc_login_states: '*',
  push_subscriptions: '*',
  refresh_tokens: '*',
  // Core identity sync, membership and bookkeeping: ids, roles, states.
  core_account_deletions: '*',
  core_entitlements: '*',
  core_ignored_orgs: '*',
  core_invite_grants: '*',
  core_membership_syncs: '*',
  core_memberships: '*',
  core_revocations: '*',
  core_sync_state: '*',
  core_write_log: '*',
  org_workspaces: '*',
  workspace_authority_mismatches: '*',
  workspace_invites: '*',
  workspace_members: '*',
  workspace_members_pre_core: '*',
  // Change feed, cursors, settings, counters: ids, enums, numbers.
  catchup_cursors: '*',
  data_migrations: '*',
  feed_access: '*',
  feed_changes: '*',
  feed_marks: '*',
  feed_meta: '*',
  feed_notebook_readers: '*',
  feed_team_users: '*',
  follow_levels: '*',
  notebook_grants: '*',
  notebook_shares: '*',
  notification_log: '*',
  notification_settings: '*',
  page_clients: '*',
  page_invites: '*',
  page_links: '*',
  page_shares: '*',
  quiet_hours: '*',
  saved_task_view_workspaces: '*',
  schema_migrations: '*',
  task_reminders: '*',
  task_tags: '*',
  team_members: '*',
  template_sections: '*',
  user_activity_days: '*',
  // Enums, colours, dates and the like in searched tables.
  access_requests: ['role', 'status', 'decided_by'],
  comment_threads: ['created_by', 'resolved_by'],
  activity: ['verb', 'target_type'],
  flow_edges: ['type', 'custom_type', 'status', 'updated_by'],
  flow_graphs: ['created_by', 'group_direction'],
  flow_nodes: ['type', 'custom_type', 'status', 'updated_by'],
  flow_revisions: ['actor_kind', 'kind', 'snapshot'], // snapshot: searched unpacked (searchReferences)
  notebooks: ['color', 'visibility', 'created_by', 'deleted_by'],
  notifications: ['kind'],
  page_versions: ['reason'],
  pages: ['kind', 'created_by', 'updated_by', 'deleted_by', 'locked_by'],
  saved_task_views: ['workspace_scope', 'presentation', 'calendar_mode'],
  sections: ['color', 'deleted_by'],
  tags: ['color', 'created_by'],
  tasks: ['status', 'due_date', 'due_time', 'created_by', 'completed_by', 'assigned_by', 'audience', 'deleted_by', 'occurrence_of', 'copied_from'],
  teams: ['color'],
  templates: ['visibility', 'created_by', 'kind'],
  users: ['email', 'password_hash', 'color', 'lock_password_hash', 'lock_blocked_until', 'workspace_order', 'external_sub', 'locale', 'time_format'],
  webhook_deliveries: ['event_type', 'status', 'last_error'],
  webhook_subscriptions: ['secret_enc', 'events', 'created_by', 'disabled_reason'],
  workspaces: ['created_by', 'icon_color'],
  core_webhook_events: ['type', 'subject', 'status', 'error'],
};

/** Columns skipped by name in any table: ids, timestamps, hashes, encrypted values. */
export const SKIP_BY_NAME = /^(id|.*_id|.*_at|.*_hash|.*_enc)$/;

// ── Candidates ──

const HEX_RUN = /[0-9a-f]{32,}/g;
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
const chunks = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

/**
 * Calls `found` with every 32-hex string in `v` (text, or bytes read as Latin-1: ids are ASCII). In a longer run of
 * hex (a hash next to an id, say) every window of 32 could be the id.
 */
export function eachFileId(v: string | Uint8Array | null | undefined, found: (id: string) => void): void {
  if (v == null || v.length < 32) return;
  const s = typeof v === 'string' ? v : Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('latin1');
  for (const m of s.matchAll(HEX_RUN)) {
    const hex = m[0];
    for (let i = 0; i + 32 <= hex.length; i++) found(hex.slice(i, i + 32));
  }
}

/** A file a purge may remove at all: not a template's copy, and stored as an object (a pre-042 disk file stays). */
const OWN_FILE = 'template_id IS NULL AND sha256 IS NOT NULL';

/**
 * The files a purge of these pages may remove (if nothing else uses them: deleteUnreferenced). Read BEFORE the delete.
 *   (a) files attached to the pages;
 *   (b) files with the `detached_at` mark (migration 048) whose id appears in the content that goes with the pages
 *       (documents, text, versions, comments, tasks). The mark says: this file was attached to a page that was
 *       deleted forever under this rule, and it was kept only because something else used it. So a shared file goes
 *       when its last page goes.
 * Never: a file attached to a page that stays, a template's copy, a pre-042 disk file, and any page-less file
 * without the mark: files orphaned before this feature, and files uploaded without a page (whoever uploaded them).
 */
export function* purgeCandidates(pageIds: string[], trashId: string): Q<string[]> {
  if (!pageIds.length) return [];
  const out = new Set<string>();
  for (const part of chunks(pageIds, 200))
    for (const id of yield* column<string>(`SELECT id FROM files WHERE page_id IN (${marks(part.length)}) AND ${OWN_FILE}`, part)) out.add(id);
  const detached = new Set(yield* column<string>(`SELECT id FROM files WHERE detached_at IS NOT NULL AND page_id IS NULL AND ${OWN_FILE}`));
  if (!detached.size) return [...out];
  const see = (v: string | Uint8Array | null | undefined) =>
    eachFileId(v, (id) => {
      if (detached.has(id)) out.add(id);
    });
  for (const pageId of pageIds) {
    const pg = yield* first<{ title: string | null; text: string | null; ydoc: Uint8Array | null }>('SELECT title, text, ydoc FROM pages WHERE id = ?', [pageId]);
    if (!pg) continue;
    see(pg.title);
    see(pg.text);
    see(pg.ydoc);
    // One version at a time: a page can have many, each a full document.
    for (const vid of yield* column<string>('SELECT id FROM page_versions WHERE page_id = ?', [pageId])) {
      const v = yield* first<{ title: string | null; ydoc: Uint8Array | null }>('SELECT title, ydoc FROM page_versions WHERE id = ?', [vid]);
      see(v?.title);
      see(v?.ydoc);
    }
    for (const quote of yield* column<string | null>('SELECT quote FROM comment_threads WHERE page_id = ?', [pageId])) see(quote);
    for (const body of yield* column<string | null>('SELECT c.body FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.page_id = ?', [pageId])) see(body);
    for (const t of yield* all<Record<string, string | null>>('SELECT title, description, notes, trash_anchor FROM tasks WHERE page_id = ? OR trash_id = ?', [pageId, trashId]))
      for (const v of Object.values(t)) see(v);
  }
  return [...out];
}

// ── Is a file still used? One pass over everything, for all candidates at once ──

/** For tests: called at fixed points of the search, to force an interleaving or a failure. */
export const searchHooks: { afterRooms: (() => void) | null; beforeTable: ((table: string) => void) | null } = { afterRooms: null, beforeTable: null };

/** `PURGE_FILES_SEARCH_MS`: the longest one search may take; past it the files are kept. Default 30 s. */
export const searchBudgetMs = () => {
  const n = Number.parseInt(process.env.PURGE_FILES_SEARCH_MS ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 30_000;
};

/** One line at server start with the values in force, so a mistyped setting shows up before anything is deleted. */
export const logFileDeletionSettings = () =>
  log.info('trash: file deletion settings', {
    deleteForeverRemovesFiles: purgeDeletesFiles(),
    trashExpiryRemovesFiles: expiryDeletesFiles(),
    warnAt: purgeFilesWarnAt(),
    searchMs: searchBudgetMs(),
  });

class SearchTimeout extends Error {}

/** Rows per read: few for tables with whole documents, more for short text. */
const batchOf = (table: string) => (REFERENCE_COLUMNS[table].blob?.length ? 20 : 500);

/**
 * Which of `ids` are used anywhere. Open pages FIRST, the database second: an edit that is in a room when the room
 * is read is seen there; if it is saved and its room closed afterwards, the save is committed before the database
 * read that follows starts, so it is seen there. (The other order could miss it in both.) Then the open
 * pages a second time, for what was pasted while the database was read. Throws when a place can't
 * be read or the time is up: the caller then keeps every file.
 */
function* searchReferences(ids: ReadonlySet<string>, purgedPages: ReadonlySet<string>): Q<Set<string>> {
  const used = new Set<string>();
  const deadline = Date.now() + searchBudgetMs();
  const see = (v: string | Uint8Array | null | undefined) =>
    eachFileId(v, (id) => {
      if (ids.has(id)) used.add(id);
    });
  for (const state of liveDocStates(purgedPages)) see(state);
  searchHooks.afterRooms?.();
  for (const [table, c] of Object.entries(REFERENCE_COLUMNS)) {
    if (used.size === ids.size) return used;
    searchHooks.beforeTable?.(table);
    const key = REFERENCE_KEYS[table] ?? ['id'];
    const cols = [...(c.text ?? []), ...(c.blob ?? [])];
    const gz = table === 'flow_revisions' ? ['snapshot'] : [];
    const select = `SELECT ${[...key, ...cols, ...gz].join(', ')} FROM ${table}`;
    const order = ` ORDER BY ${key.join(', ')} LIMIT ${batchOf(table)}`;
    // Keyset paging: `k1 > ?`, or for two key columns `k1 > ? OR (k1 = ? AND k2 > ?)`.
    const where = key.length === 1 ? ` WHERE ${key[0]} > ?` : ` WHERE ${key[0]} > ? OR (${key[0]} = ? AND ${key[1]} > ?)`;
    let after: unknown[] | null = null;
    for (;;) {
      if (Date.now() > deadline) throw new SearchTimeout('file search took too long');
      const rows: Record<string, unknown>[] = yield* all<Record<string, unknown>>(select + (after ? where : '') + order, after ? (key.length === 1 ? [after[0]] : [after[0], after[0], after[1]]) : []);
      for (const r of rows) {
        for (const col of cols) see(r[col] as string | Uint8Array | null);
        // Flow history is gzipped JSON. One that can't be unpacked throws: the files are kept.
        for (const col of gz) if (r[col]) see(gunzipSync(r[col] as Uint8Array));
      }
      if (rows.length < batchOf(table) || used.size === ids.size) break;
      after = key.map((k) => rows[rows.length - 1][k]);
    }
  }
  // Open pages once more: a link pasted into an open page while the tables were read, and saved after that page's
  // row had been read, is in neither read above. It is still in its room now (unless the room also closed meanwhile).
  for (const state of liveDocStates(purgedPages)) see(state);
  return used;
}

/**
 * For other deletions (account deletion, server/accounts.ts): which of these files anything still names, by the same
 * search. Call it after that deletion's own rows are gone. Throws when the search can't be completed (inside a
 * savepoint, so the caller's transaction goes on): the caller then keeps every file.
 */
export function* filesStillUsed(ids: string[], gonePages: ReadonlySet<string>): Q<Set<string>> {
  if (!ids.length) return new Set();
  return yield* tx(function* () {
    return yield* searchReferences(new Set(ids), gonePages);
  });
}

/** Tables whose paging key is not `id`. */
export const REFERENCE_KEYS: Record<string, string[]> = {
  flow_layout: ['graph_id', 'node_id'],
  page_seen: ['user_id', 'page_id'],
};

export interface FilePurge {
  /** Files this deletion looked at. */
  candidates: number;
  /** `files` rows deleted (their objects go with the storage sweep, unless other rows share the content). */
  removed: number;
  /** Candidates kept because something still uses them, or because the search failed. */
  kept: number;
  /** The search could not be completed (an unreadable place, or out of time): every candidate was kept. */
  searchFailed: boolean;
}
export const NO_FILES: FilePurge = { candidates: 0, removed: 0, kept: 0, searchFailed: false };
export const addFilePurge = (a: FilePurge, b: FilePurge): FilePurge => ({
  candidates: a.candidates + b.candidates,
  removed: a.removed + b.removed,
  kept: a.kept + b.kept,
  searchFailed: a.searchFailed || b.searchFailed,
});

/**
 * Deletes the candidates' `files` rows that nothing references any more, in one transaction (a savepoint inside the
 * caller's). Call AFTER the pages are deleted, so their own content, versions and comments no longer count.
 * `purgedPages` are the deleted pages: their rooms, if still open, are not a use. Never throws for a failed search:
 * the files are kept and the page deletion stands. Kept files get the `detached_at` mark.
 */
export function* deleteUnreferenced(candidates: string[], purgedPages: ReadonlySet<string>, at: string): Q<FilePurge> {
  if (!candidates.length) return NO_FILES;
  let removed = 0;
  let searchFailed = false;
  try {
    removed = yield* tx(function* () {
      // Still ours to decide? Its page is gone (ON DELETE SET NULL) and nothing attached it elsewhere meanwhile.
      const open = new Set<string>();
      for (const part of chunks(candidates, 200))
        for (const id of yield* column<string>(`SELECT id FROM files WHERE id IN (${marks(part.length)}) AND page_id IS NULL AND ${OWN_FILE}`, part)) open.add(id);
      if (!open.size) return 0;
      const used = yield* searchReferences(open, purgedPages);
      let n = 0;
      for (const id of open) if (!used.has(id)) n += yield* run(`DELETE FROM files WHERE id = ? AND page_id IS NULL AND ${OWN_FILE}`, [id]);
      return n;
    });
  } catch (e) {
    searchFailed = true;
    log.warn('trash: file search failed, files kept', { candidates: candidates.length, reason: e instanceof SearchTimeout ? 'timeout' : 'error', error: e instanceof Error ? e.name : 'unknown' });
  }
  // What stays is marked: only marked files can go later, with the last page that uses them.
  for (const part of chunks(candidates, 200))
    yield* run(`UPDATE files SET detached_at = ? WHERE id IN (${marks(part.length)}) AND page_id IS NULL AND detached_at IS NULL AND ${OWN_FILE}`, [at, ...part]);
  return { candidates: candidates.length, removed, kept: candidates.length - removed, searchFailed };
}

/** One log line per deletion that looked at files: counts only, never ids, names or user data. */
export function logFilePurge(trigger: 'delete-forever' | 'empty-trash' | 'trash-expiry', r: FilePurge, extra: { kind?: string; entries?: number; pages: number }): void {
  if (!r.candidates) return;
  const fields = { trigger, ...extra, candidates: r.candidates, removed: r.removed, kept: r.kept, searchFailed: r.searchFailed, warnAt: purgeFilesWarnAt() };
  if (r.removed >= purgeFilesWarnAt()) log.warn('trash: many files removed', fields);
  else log.info('trash: files removed', fields);
}
