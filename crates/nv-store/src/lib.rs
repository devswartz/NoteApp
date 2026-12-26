//! The on-device store for one signed-in account (docs/ARCHITECTURE.md 3.3): the last copy of the
//! workspace list, each workspace's tree and tasks, and page documents (Yjs updates), in SQLite.
//!
//! It is a cache of what the server sent, as the web app's `src/lib/offlineCache.ts` and
//! `src/lib/pageCache.ts` are today, and follows their rules:
//!
//! - **Locked pages are never stored.** `put_tree` deletes the stored document (and queued edits)
//!   of every page the tree marks locked (in any workspace), and the document of every page stored
//!   for that workspace that the tree no longer shows. `put_page_doc` and `queue_updates` store
//!   only pages a stored tree shows unlocked: a page no tree has shown yet might be locked, so it
//!   is refused too (the apps always load the tree before opening a page). **Pages in the Trash**
//!   (the tree's `trashed_pages`) keep their stored documents, since the page may be restored; a
//!   page gone from both lists (deleted for good, or access ended) loses its document.
//! - **The outbox** (`queue_updates`, `queued_updates`, `unqueue`) keeps a live page's local edits
//!   (Yjs updates) until the server is known to have them, so edits made offline survive an app
//!   restart. `nv-sync` decides when they are confirmed.
//! - **Task changes waiting for the server** (`queue_task_op`, `task_ops`, `unqueue_task_op`):
//!   creates, edits and deletes made while the server couldn't be reached, in order, replayed by
//!   the Core. A change to a task on a page is kept only when a stored tree shows the page
//!   unlocked (its title is the user's text); `put_tree` drops those of pages now locked.
//! - **Changes the server refused** stay queued, parked, until they are retried or given up; what
//!   they made on this device stays too, over any refetch (`refused.rs`).
//! - Tasks are stored as the server sent them, except **tasks on a page a stored tree shows
//!   locked**: those are redacted before they are written (`redact_locked_task`: title "Locked
//!   task", no text, no tags, `locked: true`, as the server's `redactTask` does). The server
//!   sends such tasks in full while the sign-in has the locked pages unlocked, so this rule is
//!   what keeps a locked page's task titles off the disk. `put_tree` and `mark_page_locked`
//!   redact the already stored tasks of a page that has become locked.
//! - `clear()` on sign-out drops everything; `set_account` clears too when another user signs in.
//! - **Local-first sync state** (M7, `feed.rs`): each workspace's change-feed cursor, stored
//!   together with the rows a feed page changes (`apply_changes`, `resync_workspace`), and tree
//!   changes made offline (`queue_tree_op`, `tree_ops`, `unqueue_tree_op`, `remap_id`). The sync
//!   itself is `nv_sync::FeedSync`.
//!
//! Records are JSON columns (the `nv-api` types) keyed by id and workspace. The schema has a
//! version (`SCHEMA_VERSION`) and explicit upgrade steps (`UPGRADES`): a database from an older
//! app is upgraded in place on open; one from a newer app is refused (`StoreError::TooNew`) and
//! never written to. The store is *not* only a cache: `outbox`, `task_ops` and `tree_ops` hold
//! the only copy of changes the server has not seen. So a file that can't be used is never
//! deleted (`open_safely`, `files.rs`; read the rule at `SCHEMA_VERSION` before changing it).
//!
//! Every write is one transaction. Deleted rows are overwritten on disk (`secure_delete`). The
//! last write that failed is kept (`last_error`) and printed to stderr, for diagnostics: callers
//! treat the store as a cache and carry on.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use nv_api::{
    BatchAction, NewTask, Notebook, PageMeta, PlaceTo, Section, Task, TrashedPage, Tree, Workspace,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// The schema version this build writes. Add an upgrade step to `UPGRADES` with every bump.
///
/// # Rule: a new format gets a new file name
///
/// Every app released with schema 5 or lower and without `open_safely` **deletes** a database
/// whose version it doesn't know, with the edits waiting in it. Those apps can't be changed, and
/// an older one can meet a newer one's file: the Microsoft Store and direct-download Windows apps
/// can share a data folder, and any app can be downgraded. So no version above
/// `LAST_SHARED_FORMAT` may ever be written to the file name the apps pass in
/// (`notivelo-<host>.sqlite`, `notivelo.db`). To make schema N (6 or higher):
///
/// 1. Open `files::format_path(path, N)` (`notivelo-<host>.vN.sqlite`) as the main file, never
///    `path` itself. Older apps don't look for that name.
/// 2. When it doesn't exist yet, move once: copy the newest older file with SQLite (`VACUUM INTO`
///    a temporary name in the same folder; a plain file copy misses the write-ahead log), upgrade
///    the copy, then rename it to the vN name. A crash before the rename just starts over. The
///    copy has the queued changes, so record them as taken over (step 3's marker) in the copy
///    before the rename.
/// 3. Leave the old file in its own format: never upgrade it in place. An older app may still use
///    it, and queue new changes in it, so take those over at every open
///    (`Store::adopt_queued`: each change exactly once), but don't delete that file while an app
///    that uses it may be installed.
///
/// `a_new_format_needs_a_new_file_name` fails when the version is raised without this.
pub const SCHEMA_VERSION: u32 = 5;

/// The last format kept under the file name the apps pass in (see `SCHEMA_VERSION`). Never raise it.
pub const LAST_SHARED_FORMAT: u32 = 5;

/// One step per version: `UPGRADES[n]` takes a database from version `n` to `n + 1`.
const UPGRADES: &[fn(&Transaction) -> rusqlite::Result<()>] = &[
    upgrade_to_1,
    upgrade_to_2,
    upgrade_to_3,
    upgrade_to_4,
    upgrade_to_5,
];

/// Version 1: workspaces, tree nodes, tasks, page documents, and when each list was stored.
fn upgrade_to_1(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE workspaces (
             id TEXT PRIMARY KEY,
             ord INTEGER NOT NULL,
             json TEXT NOT NULL
         );
         -- Notebooks, sections and pages; `locked` is only ever 1 for a page.
         CREATE TABLE nodes (
             kind TEXT NOT NULL,
             id TEXT NOT NULL,
             workspace_id TEXT NOT NULL,
             ord INTEGER NOT NULL,
             locked INTEGER NOT NULL DEFAULT 0,
             json TEXT NOT NULL,
             PRIMARY KEY (kind, id)
         );
         CREATE INDEX nodes_workspace ON nodes (workspace_id, kind, ord);
         CREATE TABLE tasks (
             workspace_id TEXT NOT NULL,
             id TEXT NOT NULL,
             ord INTEGER NOT NULL,
             json TEXT NOT NULL,
             PRIMARY KEY (workspace_id, id)
         );
         -- workspace_id is NULL until a stored tree shows the page.
         CREATE TABLE page_docs (
             page_id TEXT PRIMARY KEY,
             workspace_id TEXT,
             doc BLOB NOT NULL,
             stored_at INTEGER NOT NULL
         );
         -- Which lists have been stored, and when: scope is workspaces, tree or tasks
         -- (workspace_id '' for the workspace list).
         CREATE TABLE stored (
             scope TEXT NOT NULL,
             workspace_id TEXT NOT NULL,
             stored_at INTEGER NOT NULL,
             PRIMARY KEY (scope, workspace_id)
         );",
    )
}

/// Version 2: the outbox, local edits of live pages not yet confirmed by the server.
fn upgrade_to_2(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE outbox (
             seq INTEGER PRIMARY KEY AUTOINCREMENT,
             page_id TEXT NOT NULL,
             update_v1 BLOB NOT NULL,
             queued_at INTEGER NOT NULL
         );
         CREATE INDEX outbox_page ON outbox (page_id, seq);",
    )
}

/// Version 3: task changes made offline, waiting to be sent (`op` is a `TaskOp` as JSON).
fn upgrade_to_3(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE task_ops (
             seq INTEGER PRIMARY KEY AUTOINCREMENT,
             workspace_id TEXT NOT NULL,
             task_id TEXT NOT NULL,
             page_id TEXT,
             op TEXT NOT NULL,
             queued_at INTEGER NOT NULL
         );
         -- The editor looks tasks up by id alone (`task`).
         CREATE INDEX tasks_id ON tasks (id);",
    )
}

/// Version 5 (unified workspaces): what `GET /tree` says about each workspace beyond its tree
/// (the caller's role on each notebook, "only me", the default workspace, admins' other
/// notebooks), as a `nv_api::WorkspaceExtras` JSON.
fn upgrade_to_5(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE ws_extras (
             workspace_id TEXT PRIMARY KEY,
             json TEXT NOT NULL
         );",
    )
}

/// Version 4 (M7 local-first): each workspace's change-feed cursor, and tree changes (notebooks,
/// sections, pages) made offline, waiting to be sent (`op` is a `TreeOp` as JSON).
fn upgrade_to_4(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "CREATE TABLE feed (
             workspace_id TEXT PRIMARY KEY,
             cursor TEXT NOT NULL,
             synced_at INTEGER NOT NULL
         );
         CREATE TABLE tree_ops (
             seq INTEGER PRIMARY KEY AUTOINCREMENT,
             workspace_id TEXT NOT NULL,
             kind TEXT NOT NULL,
             node_id TEXT NOT NULL,
             op TEXT NOT NULL,
             queued_at INTEGER NOT NULL
         );",
    )
}

/// A task change waiting for the server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum TaskOp {
    /// POST /workspaces/:id/tasks (with the client's id, so a retry can't duplicate it).
    Create { task: Box<NewTask> },
    /// PATCH /tasks/:id with these fields.
    Update { patch: serde_json::Value },
    /// DELETE /tasks/:id (to Trash on servers with task Trash).
    Delete,
    /// POST /tasks/move (or /tasks/attach for tasks without a line, `attach`): paste after a cut,
    /// drag, the bulk bar's "Move to page". The queue key is the first id.
    Move {
        ids: Vec<String>,
        to: PlaceTo,
        #[serde(default)]
        attach: bool,
    },
    /// POST /tasks/detach ("Break free from page").
    Detach { ids: Vec<String> },
    /// POST /tasks/duplicate. The copies exist on this device under local ids (`copies`:
    /// original → local id) until the server answers with its own; then `remap_id` renames them
    /// in the store and in later queued changes.
    Duplicate {
        ids: Vec<String>,
        #[serde(default)]
        subtasks: bool,
        #[serde(default)]
        to: Option<PlaceTo>,
        #[serde(default)]
        copies: Vec<(String, String)>,
    },
    /// POST /tasks/batch with `complete`, `reopen`, `set` (`patch`) or `delete`. A queued bulk
    /// delete has a local Trash id (`trash_ref`) that a queued restore may name; it is remapped
    /// to the server's Trash id once sent.
    Batch {
        ids: Vec<String>,
        action: BatchAction,
        #[serde(default)]
        patch: Option<serde_json::Value>,
        #[serde(default)]
        trash_ref: Option<String>,
    },
    /// POST /trash/task/:id/restore (Undo of a delete). `tasks` are the rows as they were, put
    /// back on this device until the server's list has them again.
    Restore {
        trash_id: String,
        #[serde(default = "yes")]
        place_line: bool,
        #[serde(default)]
        tasks: Vec<Task>,
    },
    /// PUT /tasks/:id/notes (a task without a line).
    Notes { notes: Vec<serde_json::Value> },
}

fn yes() -> bool {
    true
}

impl TaskOp {
    /// Every task id the change is about (the queue key first).
    pub fn ids(&self) -> Vec<String> {
        match self {
            TaskOp::Move { ids, .. }
            | TaskOp::Detach { ids }
            | TaskOp::Duplicate { ids, .. }
            | TaskOp::Batch { ids, .. } => ids.clone(),
            TaskOp::Restore { tasks, .. } => tasks.iter().map(|t| t.id.clone()).collect(),
            _ => Vec::new(),
        }
    }
}

/// A queued task change, as `task_ops` lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct QueuedTaskOp {
    /// Its key, for `unqueue_task_op`; also the order the changes were made in.
    pub seq: i64,
    pub workspace_id: String,
    pub task_id: String,
    pub op: TaskOp,
    /// Why the server refused it; such a change is kept but not sent (`refused.rs`).
    pub refused: Option<String>,
}

#[derive(Debug)]
pub enum StoreError {
    Sqlite(rusqlite::Error),
    Json(serde_json::Error),
    /// The database was written by a newer app (schema `found`; this build knows up to `supported`).
    TooNew {
        found: u32,
        supported: u32,
    },
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StoreError::Sqlite(e) => write!(f, "database error: {e}"),
            StoreError::Json(e) => write!(f, "stored record unreadable: {e}"),
            StoreError::TooNew { found, supported } => write!(
                f,
                "the database has schema version {found}; this app knows up to {supported}"
            ),
        }
    }
}
impl std::error::Error for StoreError {}

impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> Self {
        StoreError::Sqlite(e)
    }
}
impl From<serde_json::Error> for StoreError {
    fn from(e: serde_json::Error) -> Self {
        StoreError::Json(e)
    }
}

pub type Result<T> = std::result::Result<T, StoreError>;

/// A stored page document.
#[derive(Debug, Clone, PartialEq)]
pub struct PageDoc {
    /// The whole document as a Yjs update.
    pub doc: Vec<u8>,
    /// When it was stored, in milliseconds since the Unix epoch.
    pub stored_at: i64,
}

/// The local database for one account. Safe to share between threads (calls are serialised).
pub struct Store {
    conn: Mutex<Connection>,
    last_error: Mutex<Option<String>>,
    /// The database file; None in memory.
    path: Option<PathBuf>,
    /// The file the app named (`open_safely`); `path` is another one when that can't be used.
    main: Option<PathBuf>,
}

/// How long to wait for another process that has the file locked.
const BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

#[cfg(not(test))]
fn busy_timeout() -> std::time::Duration {
    BUSY_TIMEOUT
}
/// Short in this crate's tests, except where one asks for the real time.
#[cfg(test)]
fn busy_timeout() -> std::time::Duration {
    tests::BUSY.get()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn to_json<T: Serialize>(v: &T) -> Result<String> {
    Ok(serde_json::to_string(v)?)
}

fn from_json<T: DeserializeOwned>(s: &str) -> Result<T> {
    Ok(serde_json::from_str(s)?)
}

fn mark_stored(tx: &Transaction, scope: &str, workspace_id: &str) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT OR REPLACE INTO stored (scope, workspace_id, stored_at) VALUES (?1, ?2, ?3)",
        params![scope, workspace_id, now_ms()],
    )?;
    Ok(())
}

/// The workspace of a page a stored tree shows unlocked; None when it is locked or unknown.
fn unlocked_page(tx: &Transaction, page_id: &str) -> rusqlite::Result<Option<String>> {
    tx.query_row(
        "SELECT workspace_id FROM nodes WHERE kind = 'page' AND id = ?1 AND locked = 0",
        [page_id],
        |r| r.get(0),
    )
    .optional()
}

/// What the server's `redactTask` leaves of a task on a locked page nobody has unlocked.
pub const LOCKED_TASK_TITLE: &str = "Locked task";

/// Withhold a task's text as the server does for a locked page: the title, description and tags
/// go, everything else (status, dates, assignee, checklist counts) stays.
pub fn redact_locked_task(t: &mut Task) {
    t.title = LOCKED_TASK_TITLE.into();
    t.description = String::new();
    t.tag_ids = Vec::new();
    t.locked = true;
}

/// Whether a stored tree marks this page locked.
fn page_locked(tx: &Transaction, page_id: &str) -> rusqlite::Result<bool> {
    Ok(tx
        .query_row(
            "SELECT locked FROM nodes WHERE kind = 'page' AND id = ?1",
            [page_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        == Some(1))
}

/// Redact a task to be stored if its page is locked in a stored tree.
fn redacted_for_store(tx: &Transaction, t: &Task) -> rusqlite::Result<Option<Task>> {
    match &t.page_id {
        Some(p) if !(t.locked && t.title == LOCKED_TASK_TITLE) && page_locked(tx, p)? => {
            let mut r = t.clone();
            redact_locked_task(&mut r);
            Ok(Some(r))
        }
        _ => Ok(None),
    }
}

/// Redact the stored tasks (of one workspace, or all) that sit on a locked page.
fn redact_stored_tasks(tx: &Transaction, workspace_id: Option<&str>) -> Result<()> {
    let rows: Vec<(String, String, String)> = {
        let mut st = tx.prepare(
            "SELECT workspace_id, id, json FROM tasks WHERE (?1 IS NULL OR workspace_id = ?1)",
        )?;
        let rows = st.query_map([workspace_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (ws, id, json) in rows {
        let Ok(t) = from_json::<Task>(&json) else {
            continue;
        };
        if let Some(r) = redacted_for_store(tx, &t)? {
            tx.execute(
                "UPDATE tasks SET json = ?3 WHERE workspace_id = ?1 AND id = ?2",
                params![ws, id, to_json(&r)?],
            )?;
        }
    }
    Ok(())
}

fn put_tree_in(tx: &Transaction, workspace_id: &str, tree: &Tree) -> Result<()> {
    let kept = refused::kept_nodes(tx, workspace_id)?;
    tx.execute("DELETE FROM nodes WHERE workspace_id = ?1", [workspace_id])?;
    let mut insert = tx.prepare(
        "INSERT OR REPLACE INTO nodes (kind, id, workspace_id, ord, locked, json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    for (i, n) in tree.notebooks.iter().enumerate() {
        insert.execute(params![
            "notebook",
            n.id,
            workspace_id,
            i as i64,
            0,
            to_json(n)?
        ])?;
    }
    for (i, s) in tree.sections.iter().enumerate() {
        insert.execute(params![
            "section",
            s.id,
            workspace_id,
            i as i64,
            0,
            to_json(s)?
        ])?;
    }
    for (i, p) in tree.pages.iter().enumerate() {
        insert.execute(params![
            "page",
            p.id,
            workspace_id,
            i as i64,
            p.locked as i64,
            to_json(p)?
        ])?;
    }
    // Pages in the Trash keep their stored documents (the page may be restored; the
    // rows only say so, `unlocked_page` and the locked-page rules look at `page` rows).
    for (i, p) in tree.trashed_pages.iter().enumerate() {
        insert.execute(params![
            "trashed_page",
            p.id,
            workspace_id,
            i as i64,
            0,
            to_json(p)?
        ])?;
    }
    drop(insert);
    kept.put_back(tx, workspace_id)?;
    // Documents stored before their page was in a tree now belong to this workspace.
    tx.execute(
        "UPDATE page_docs SET workspace_id = ?1 WHERE page_id IN
                     (SELECT id FROM nodes WHERE kind = 'page' AND workspace_id = ?1)",
        [workspace_id],
    )?;
    tx.execute(
        "DELETE FROM page_docs WHERE page_id IN
                     (SELECT id FROM nodes WHERE kind = 'page' AND locked = 1)",
        [],
    )?;
    tx.execute(
        "DELETE FROM outbox WHERE page_id IN
                     (SELECT id FROM nodes WHERE kind = 'page' AND locked = 1)",
        [],
    )?;
    tx.execute(
        "DELETE FROM task_ops WHERE page_id IN
                     (SELECT id FROM nodes WHERE kind = 'page' AND locked = 1)",
        [],
    )?;
    tx.execute(
        "DELETE FROM page_docs WHERE workspace_id = ?1 AND page_id NOT IN
                     (SELECT id FROM nodes WHERE workspace_id = ?1
                        AND ((kind = 'page' AND locked = 0) OR kind = 'trashed_page'))",
        [workspace_id],
    )?;
    // A page that has become locked: its stored tasks hold full titles until now.
    if tree.pages.iter().any(|p| p.locked) {
        redact_stored_tasks(tx, Some(workspace_id))?;
    }
    mark_stored(tx, "tree", workspace_id)?;
    Ok(())
}

fn put_tasks_in(tx: &Transaction, workspace_id: &str, tasks: &[Task]) -> Result<()> {
    let kept = refused::kept_tasks(tx, workspace_id)?;
    tx.execute("DELETE FROM tasks WHERE workspace_id = ?1", [workspace_id])?;
    let mut insert = tx.prepare(
        "INSERT OR REPLACE INTO tasks (workspace_id, id, ord, json) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for (i, t) in tasks.iter().enumerate() {
        let json = match redacted_for_store(tx, t)? {
            Some(r) => to_json(&r)?,
            None => to_json(t)?,
        };
        insert.execute(params![workspace_id, t.id, i as i64, json])?;
    }
    drop(insert);
    refused::put_back_tasks(tx, workspace_id, &kept, tasks.len())?;
    mark_stored(tx, "tasks", workspace_id)?;
    Ok(())
}

fn put_task_in(tx: &Transaction, task: &Task) -> Result<()> {
    let ord: i64 = tx
        .query_row(
            "SELECT ord FROM tasks WHERE workspace_id = ?1 AND id = ?2",
            params![task.workspace_id, task.id],
            |r| r.get(0),
        )
        .optional()?
        .map_or_else(
            || {
                tx.query_row(
                    "SELECT COALESCE(MAX(ord) + 1, 0) FROM tasks WHERE workspace_id = ?1",
                    [&task.workspace_id],
                    |r| r.get(0),
                )
            },
            Ok,
        )?;
    let json = match redacted_for_store(tx, task)? {
        Some(r) => to_json(&r)?,
        None => to_json(task)?,
    };
    // A task moved to another workspace: its row in the old one goes (ids are the server's,
    // one task each).
    tx.execute(
        "DELETE FROM tasks WHERE id = ?1 AND workspace_id <> ?2",
        params![task.id, task.workspace_id],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO tasks (workspace_id, id, ord, json) VALUES (?1, ?2, ?3, ?4)",
        params![task.workspace_id, task.id, ord, json],
    )?;
    Ok(())
}

fn remove_task_in(tx: &Transaction, task_id: &str) -> Result<Vec<Task>> {
    let mut all: Vec<Task> = Vec::new();
    {
        let mut st = tx.prepare(
            "SELECT json FROM tasks WHERE workspace_id IN
                         (SELECT workspace_id FROM tasks WHERE id = ?1)",
        )?;
        for json in st.query_map([task_id], |r| r.get::<_, String>(0))? {
            all.push(from_json(&json?)?);
        }
    }
    let mut gone: Vec<Task> = all.iter().filter(|t| t.id == task_id).cloned().collect();
    let mut i = 0;
    while i < gone.len() {
        let parent = gone[i].id.clone();
        for t in &all {
            if t.parent_id.as_deref() == Some(parent.as_str()) && !gone.iter().any(|g| g.id == t.id)
            {
                gone.push(t.clone());
            }
        }
        i += 1;
    }
    let mut del = tx.prepare("DELETE FROM tasks WHERE workspace_id = ?1 AND id = ?2")?;
    for t in &gone {
        del.execute(params![t.workspace_id, t.id])?;
    }
    Ok(gone)
}

fn schema_version(conn: &Connection) -> rusqlite::Result<u32> {
    Ok(conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .and_then(|v| v.parse().ok())
        .unwrap_or(0))
}

/// Bring the database up to `SCHEMA_VERSION`, one upgrade step at a time, in one transaction.
fn migrate(conn: &mut Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )?;
    let found = schema_version(conn)?;
    if found > SCHEMA_VERSION {
        return Err(StoreError::TooNew {
            found,
            supported: SCHEMA_VERSION,
        });
    }
    if found == SCHEMA_VERSION {
        return Ok(());
    }
    // Another process may be creating or upgrading it too: wait for that, then look again.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let found = schema_version(&tx)?;
    if found >= SCHEMA_VERSION {
        drop(tx);
        return migrate(conn);
    }
    for step in &UPGRADES[found as usize..SCHEMA_VERSION as usize] {
        step(&tx)?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?1)",
        [SCHEMA_VERSION.to_string()],
    )?;
    tx.commit()?;
    Ok(())
}

impl Store {
    /// Open (or create) the database at `path` and upgrade it to this build's schema. A database
    /// from a newer app is refused without writing to it. The apps open with `open_safely`.
    pub fn open(path: impl AsRef<Path>) -> Result<Store> {
        let path = path.as_ref();
        // Read-only first: closing a writable connection would already fold the newer app's
        // write-ahead log into its file.
        if let Some(found) = files::peek_version(path)?.filter(|v| *v > SCHEMA_VERSION) {
            return Err(StoreError::TooNew {
                found,
                supported: SCHEMA_VERSION,
            });
        }
        let conn = Connection::open(path)?;
        // Before the first statement: another process may be using the file.
        conn.busy_timeout(busy_timeout())?;
        // WAL: readers don't wait for a writer. Returns the new mode as a row.
        // SQLite doesn't wait by itself here while another process creates the file.
        let end = Instant::now() + busy_timeout();
        while let Err(e) = conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(())) {
            let e = StoreError::from(e);
            if !files::is_busy(&e) || Instant::now() >= end {
                return Err(e);
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let mut store = Store::setup(conn)?;
        store.path = Some(path.to_path_buf());
        Ok(store)
    }

    /// A store that lives only as long as this value (tests, or no database path).
    pub fn open_in_memory() -> Result<Store> {
        Store::setup(Connection::open_in_memory()?)
    }

    fn setup(mut conn: Connection) -> Result<Store> {
        conn.pragma_update(None, "secure_delete", "ON")?;
        conn.busy_timeout(busy_timeout())?;
        migrate(&mut conn)?;
        Ok(Store {
            conn: Mutex::new(conn),
            last_error: Mutex::new(None),
            path: None,
            main: None,
        })
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn write<T>(&self, f: impl FnOnce(&Transaction) -> Result<T>) -> Result<T> {
        let out: Result<T> = (|| {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let out = f(&tx)?;
            tx.commit()?;
            Ok(out)
        })();
        if let Err(e) = &out {
            eprintln!("[nv-store] write failed: {e}");
            *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
        }
        out
    }

    /// The last write that failed (the store is a cache: callers carry on), for diagnostics.
    pub fn last_error(&self) -> Option<String> {
        self.last_error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// The database's schema version (`SCHEMA_VERSION` once open).
    pub fn schema_version(&self) -> Result<u32> {
        Ok(schema_version(&self.conn())?)
    }

    /// The user whose data this is, if one has been set.
    pub fn account(&self) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT value FROM meta WHERE key = 'account'", [], |r| {
                r.get(0)
            })
            .optional()?)
    }

    /// Record who is signed in. When the store held another user's data, it is cleared first
    /// (returns true then); what that user hadn't sent waits for their next sign-in, and what this
    /// one left unsent at a sign-out is queued again (`kept.rs`).
    pub fn set_account(&self, user_id: &str) -> Result<bool> {
        let current = self.account()?;
        if current.as_deref() == Some(user_id) {
            if self.account_in_doubt() {
                self.write(|tx| {
                    tx.execute("DELETE FROM meta WHERE key = ?1", [files::NEWER_SIGN_IN])?;
                    Ok(())
                })?;
            }
            self.take_kept_or_note(user_id);
            return Ok(false);
        }
        let cleared = current.is_some();
        if let Some(theirs) = &current {
            // Even if they can't be kept: this user must not see or send them. `last_error` says so.
            if let Err(e) = self.keep_queued(theirs) {
                self.note_problem(format!("unsent changes couldn't be kept: {e}"));
            }
            self.clear_rows(None)?;
            if let Some(path) = &self.path {
                files::remove_set_aside(path);
            }
        }
        self.write(|tx| {
            tx.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES ('account', ?1)",
                [user_id],
            )?;
            Ok(())
        })?;
        // This user's changes may wait in a file used while this one couldn't be opened.
        if let Some(main) = self
            .main
            .as_ref()
            .filter(|m| self.path.as_ref() == Some(*m))
        {
            self.adopt_all(main);
        }
        self.take_kept_or_note(user_id);
        Ok(cleared)
    }

    fn take_kept_or_note(&self, user_id: &str) {
        if let Err(e) = self.take_kept(user_id) {
            self.note_problem(format!("kept changes not queued again yet: {e}"));
        }
    }

    /// Someone else signed in after `account` did, while this file couldn't be used. Until
    /// `set_account` says who it is now, don't show what is stored.
    pub fn account_in_doubt(&self) -> bool {
        self.conn()
            .query_row(
                "SELECT 1 FROM meta WHERE key = ?1",
                [files::NEWER_SIGN_IN],
                |_| Ok(()),
            )
            .optional()
            .is_ok_and(|r| r.is_some())
    }

    /// A small value the core keeps for the account (`app:<name>`, e.g. the last Catch up
    /// list or its queued "seen" pages). Cleared with everything else on sign-out.
    pub fn app_value(&self, name: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                [format!("app:{name}")],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// Store (Some) or forget (None) an `app_value`.
    pub fn set_app_value(&self, name: &str, value: Option<&str>) -> Result<()> {
        let key = format!("app:{name}");
        self.write(|tx| {
            match value {
                Some(v) => tx.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                    [key.as_str(), v],
                )?,
                None => tx.execute("DELETE FROM meta WHERE key = ?1", [key.as_str()])?,
            };
            Ok(())
        })
    }

    /// When a list was last stored (ms since the epoch): `scope` is `workspaces` (with
    /// `workspace_id` ""), `tree` or `tasks`.
    pub fn stored_at(&self, scope: &str, workspace_id: &str) -> Result<Option<i64>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT stored_at FROM stored WHERE scope = ?1 AND workspace_id = ?2",
                params![scope, workspace_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// Replace the workspace list. Everything stored for a workspace that is no longer listed
    /// (its tree, tasks and page documents) is deleted.
    ///
    /// A workspace stored before and missing now (this account left it, was removed, or it was
    /// deleted; change spec §5) is purged first: its tree, tasks, page documents, feed cursor and
    /// every queued change (page edits included), with a notice for `take_removed_workspaces`.
    pub fn put_workspaces(&self, workspaces: &[Workspace]) -> Result<()> {
        self.write(|tx| {
            let keep: std::collections::HashSet<&str> =
                workspaces.iter().map(|w| w.id.as_str()).collect();
            let mut gone: Vec<String> = Vec::new();
            {
                let mut st = tx.prepare(
                    "SELECT id FROM workspaces
                     UNION SELECT workspace_id FROM nodes
                     UNION SELECT workspace_id FROM tasks
                     UNION SELECT workspace_id FROM task_ops
                     UNION SELECT workspace_id FROM tree_ops
                     UNION SELECT workspace_id FROM feed",
                )?;
                let ids = st.query_map([], |r| r.get::<_, String>(0))?;
                for id in ids {
                    let id = id?;
                    if !id.is_empty() && !keep.contains(id.as_str()) {
                        gone.push(id);
                    }
                }
            }
            for id in &gone {
                feed::forget_in(tx, id)?;
            }
            tx.execute("DELETE FROM workspaces", [])?;
            for (i, w) in workspaces.iter().enumerate() {
                tx.execute(
                    "INSERT OR REPLACE INTO workspaces (id, ord, json) VALUES (?1, ?2, ?3)",
                    params![w.id, i as i64, to_json(w)?],
                )?;
            }
            tx.execute_batch(
                "DELETE FROM nodes WHERE workspace_id NOT IN (SELECT id FROM workspaces);
                 DELETE FROM tasks WHERE workspace_id NOT IN (SELECT id FROM workspaces);
                 DELETE FROM task_ops WHERE workspace_id NOT IN (SELECT id FROM workspaces);
                 DELETE FROM tree_ops WHERE workspace_id NOT IN (SELECT id FROM workspaces);
                 DELETE FROM feed WHERE workspace_id NOT IN (SELECT id FROM workspaces);
                 DELETE FROM ws_extras WHERE workspace_id NOT IN (SELECT id FROM workspaces);
                 DELETE FROM page_docs WHERE workspace_id IS NOT NULL
                     AND workspace_id NOT IN (SELECT id FROM workspaces);
                 DELETE FROM stored WHERE workspace_id <> ''
                     AND workspace_id NOT IN (SELECT id FROM workspaces);",
            )?;
            mark_stored(tx, "workspaces", "")?;
            Ok(())
        })
    }

    /// The stored workspace list, in the server's order; None if it was never stored.
    pub fn workspaces(&self) -> Result<Option<Vec<Workspace>>> {
        if self.stored_at("workspaces", "")?.is_none() {
            return Ok(None);
        }
        let conn = self.conn();
        let mut st = conn.prepare("SELECT json FROM workspaces ORDER BY ord")?;
        let rows = st.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for json in rows {
            out.push(from_json(&json?)?);
        }
        Ok(Some(out))
    }

    /// Replace a workspace's tree. Drops the stored documents of every page it marks locked, and
    /// of pages stored for this workspace that it no longer shows (as `prunePageCaches` does).
    pub fn put_tree(&self, workspace_id: &str, tree: &Tree) -> Result<()> {
        self.write(|tx| put_tree_in(tx, workspace_id, tree))
    }

    /// A page was just locked (by this device, or the server said so): mark it locked in the
    /// stored tree at once, without waiting for the next tree load, and drop what was stored
    /// of it: its document, queued edits and queued task changes; its stored tasks are
    /// redacted. Returns false when no stored tree has the page.
    pub fn mark_page_locked(&self, page_id: &str) -> Result<bool> {
        let found = self.write(|tx| {
            let json: Option<String> = tx
                .query_row(
                    "SELECT json FROM nodes WHERE kind = 'page' AND id = ?1",
                    [page_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(json) = json else {
                // Not in a stored tree: nothing is stored for it either, by the other rules.
                tx.execute("DELETE FROM page_docs WHERE page_id = ?1", [page_id])?;
                tx.execute("DELETE FROM outbox WHERE page_id = ?1", [page_id])?;
                tx.execute("DELETE FROM task_ops WHERE page_id = ?1", [page_id])?;
                return Ok(false);
            };
            let mut meta: PageMeta = from_json(&json)?;
            meta.locked = true;
            tx.execute(
                "UPDATE nodes SET locked = 1, json = ?2 WHERE kind = 'page' AND id = ?1",
                params![page_id, to_json(&meta)?],
            )?;
            tx.execute("DELETE FROM page_docs WHERE page_id = ?1", [page_id])?;
            tx.execute("DELETE FROM outbox WHERE page_id = ?1", [page_id])?;
            tx.execute("DELETE FROM task_ops WHERE page_id = ?1", [page_id])?;
            redact_stored_tasks(tx, None)?;
            Ok(true)
        })?;
        // The old text must not linger in the write-ahead log: fold it into the database file.
        let _ = self
            .conn()
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
        Ok(found)
    }

    fn nodes<T: DeserializeOwned>(
        conn: &Connection,
        workspace_id: &str,
        kind: &str,
    ) -> Result<Vec<T>> {
        let mut st = conn
            .prepare("SELECT json FROM nodes WHERE workspace_id = ?1 AND kind = ?2 ORDER BY ord")?;
        let rows = st.query_map(params![workspace_id, kind], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for json in rows {
            out.push(from_json(&json?)?);
        }
        Ok(out)
    }

    /// The stored tree of a workspace; None if it was never stored.
    pub fn tree(&self, workspace_id: &str) -> Result<Option<Tree>> {
        if self.stored_at("tree", workspace_id)?.is_none() {
            return Ok(None);
        }
        let conn = self.conn();
        Ok(Some(Tree {
            notebooks: Self::nodes::<Notebook>(&conn, workspace_id, "notebook")?,
            sections: Self::nodes::<Section>(&conn, workspace_id, "section")?,
            pages: Self::nodes::<PageMeta>(&conn, workspace_id, "page")?,
            trashed_pages: Self::nodes::<TrashedPage>(&conn, workspace_id, "trashed_page")?,
        }))
    }

    /// The workspace a stored tree shows a notebook, section or page in (`kind`: "notebook",
    /// "section" or "page"); None when no stored tree has it.
    pub fn workspace_of(&self, kind: &str, id: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT workspace_id FROM nodes WHERE kind = ?1 AND id = ?2",
                params![kind, id],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
    }

    /// The workspaces that have a stored tree.
    pub fn tree_workspaces(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut st = conn.prepare(
            "SELECT workspace_id FROM stored WHERE scope = 'tree' ORDER BY workspace_id",
        )?;
        let rows = st.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Whether a stored tree marks the page locked.
    pub fn is_locked(&self, page_id: &str) -> Result<bool> {
        Ok(self
            .conn()
            .query_row(
                "SELECT locked FROM nodes WHERE kind = 'page' AND id = ?1",
                [page_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            == Some(1))
    }

    /// Keep what `GET /tree` said about a workspace beyond its tree (replaces what was kept).
    pub fn put_workspace_extras(
        &self,
        workspace_id: &str,
        extras: &nv_api::WorkspaceExtras,
    ) -> Result<()> {
        let json = to_json(extras)?;
        self.write(|tx| {
            tx.execute(
                "INSERT OR REPLACE INTO ws_extras (workspace_id, json) VALUES (?1, ?2)",
                params![workspace_id, json],
            )?;
            Ok(())
        })
    }

    /// What `GET /tree` last said about a workspace beyond its tree; None if never stored (a
    /// server without unified workspaces, or no account-wide read yet).
    pub fn workspace_extras(&self, workspace_id: &str) -> Result<Option<nv_api::WorkspaceExtras>> {
        let json: Option<String> = self
            .conn()
            .query_row(
                "SELECT json FROM ws_extras WHERE workspace_id = ?1",
                [workspace_id],
                |r| r.get(0),
            )
            .optional()?;
        json.map(|j| from_json(&j)).transpose()
    }

    /// Replace a workspace's tasks. Locked tasks are stored as sent (already redacted).
    pub fn put_tasks(&self, workspace_id: &str, tasks: &[Task]) -> Result<()> {
        self.write(|tx| put_tasks_in(tx, workspace_id, tasks))
    }

    /// Store one task the server returned (after a create or an edit): replaced in place, or
    /// added at the end of its workspace's list.
    pub fn put_task(&self, task: &Task) -> Result<()> {
        self.write(|tx| put_task_in(tx, task))
    }

    /// The stored tasks of a workspace, in the server's order; None if they were never stored.
    pub fn tasks(&self, workspace_id: &str) -> Result<Option<Vec<Task>>> {
        if self.stored_at("tasks", workspace_id)?.is_none() {
            return Ok(None);
        }
        let conn = self.conn();
        let mut st = conn.prepare("SELECT json FROM tasks WHERE workspace_id = ?1 ORDER BY ord")?;
        let rows = st.query_map([workspace_id], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for json in rows {
            out.push(from_json(&json?)?);
        }
        Ok(Some(out))
    }

    /// One stored task by id (in any workspace), if there is one.
    pub fn task(&self, task_id: &str) -> Result<Option<Task>> {
        let json: Option<String> = self
            .conn()
            .query_row("SELECT json FROM tasks WHERE id = ?1", [task_id], |r| {
                r.get(0)
            })
            .optional()?;
        json.map(|j| from_json(&j)).transpose()
    }

    /// Delete a stored task and its subtasks, all levels (the server deletes them together);
    /// returns what was removed, the task first.
    pub fn remove_task(&self, task_id: &str) -> Result<Vec<Task>> {
        self.write(|tx| remove_task_in(tx, task_id))
    }

    /// Keep a task change until the server has it; returns its key. A change to a task on a
    /// page (`page_id`) is refused (None, nothing kept) unless a stored tree shows that page
    /// unlocked. A new edit of a task whose create the server refused also corrects that create
    /// and lets it be sent again.
    pub fn queue_task_op(
        &self,
        workspace_id: &str,
        task_id: &str,
        page_id: Option<&str>,
        op: &TaskOp,
    ) -> Result<Option<i64>> {
        self.write(|tx| {
            if let Some(page) = page_id {
                if unlocked_page(tx, page)?.is_none() {
                    return Ok(None);
                }
            }
            if let TaskOp::Update { patch } = op {
                refused::correct_create(tx, None, task_id, patch)?;
            }
            tx.execute(
                "INSERT INTO task_ops (workspace_id, task_id, page_id, op, queued_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![workspace_id, task_id, page_id, to_json(op)?, now_ms()],
            )?;
            Ok(Some(tx.last_insert_rowid()))
        })
    }

    /// Every queued task change, oldest first, refused ones too (`refused`). One that can't be
    /// read is left out.
    pub fn task_ops(&self) -> Result<Vec<QueuedTaskOp>> {
        let conn = self.conn();
        let mut st = conn.prepare(
            "SELECT seq, workspace_id, task_id, op, json_extract(op, '$._refused')
             FROM task_ops ORDER BY seq",
        )?;
        let rows = st.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (seq, workspace_id, task_id, op, refused) = row?;
            if let Ok(op) = from_json(&op) {
                out.push(QueuedTaskOp {
                    seq,
                    workspace_id,
                    task_id,
                    op,
                    refused,
                });
            }
        }
        Ok(out)
    }

    /// Forget a queued change that hasn't been sent (an Undo that cancels it: a delete and its
    /// restore both still waiting). True when it was there.
    pub fn cancel_task_op(&self, seq: i64) -> Result<bool> {
        self.write(|tx| Ok(tx.execute("DELETE FROM task_ops WHERE seq = ?1", [seq])? > 0))
    }

    /// The server has this task change: forget it.
    pub fn unqueue_task_op(&self, seq: i64) -> Result<()> {
        self.write(|tx| {
            tx.execute("DELETE FROM task_ops WHERE seq = ?1", [seq])?;
            Ok(())
        })
    }

    /// Store a page's document. Only for a page a stored tree shows unlocked: otherwise (locked,
    /// or not in any stored tree, so possibly locked) returns false and stores nothing.
    pub fn put_page_doc(&self, page_id: &str, doc: &[u8]) -> Result<bool> {
        self.write(|tx| {
            let Some(workspace_id) = unlocked_page(tx, page_id)? else {
                return Ok(false);
            };
            tx.execute(
                "INSERT OR REPLACE INTO page_docs (page_id, workspace_id, doc, stored_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![page_id, workspace_id, doc, now_ms()],
            )?;
            Ok(true)
        })
    }

    /// Keep local edits (Yjs updates) of a page until the server has them; returns their keys
    /// in order. Refused (None, nothing kept) unless a stored tree shows the page unlocked.
    pub fn queue_updates(&self, page_id: &str, updates: &[Vec<u8>]) -> Result<Option<Vec<i64>>> {
        self.write(|tx| {
            if unlocked_page(tx, page_id)?.is_none() {
                return Ok(None);
            }
            let mut insert = tx.prepare(
                "INSERT INTO outbox (page_id, update_v1, queued_at) VALUES (?1, ?2, ?3)",
            )?;
            let now = now_ms();
            let mut keys = Vec::with_capacity(updates.len());
            for u in updates {
                insert.execute(params![page_id, u, now])?;
                keys.push(tx.last_insert_rowid());
            }
            Ok(Some(keys))
        })
    }

    /// A page's queued edits, oldest first, with their keys.
    pub fn queued_updates(&self, page_id: &str) -> Result<Vec<(i64, Vec<u8>)>> {
        let conn = self.conn();
        let mut st =
            conn.prepare("SELECT seq, update_v1 FROM outbox WHERE page_id = ?1 ORDER BY seq")?;
        let rows = st.query_map([page_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The server has these queued edits: forget them.
    pub fn unqueue(&self, page_id: &str, keys: &[i64]) -> Result<()> {
        self.write(|tx| {
            let mut del = tx.prepare("DELETE FROM outbox WHERE page_id = ?1 AND seq = ?2")?;
            for k in keys {
                del.execute(params![page_id, k])?;
            }
            // Everything arrived: a refusal remembered for this page (`parked.rs`) is over.
            parked::forget_if_sent(tx, page_id)?;
            Ok(())
        })
    }

    /// Pages with queued edits that can be sent (not yet confirmed by the server). Pages whose
    /// edits the server refused (`parked.rs`) are left out: see `unsent_pages`.
    pub fn queued_pages(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut st = conn.prepare(&format!(
            "SELECT DISTINCT page_id FROM outbox WHERE NOT {} ORDER BY page_id",
            parked::IS_PARKED
        ))?;
        let rows = st.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Every page with edits the server doesn't have: the queued ones and the parked ones.
    pub fn unsent_pages(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut st = conn.prepare("SELECT DISTINCT page_id FROM outbox ORDER BY page_id")?;
        let rows = st.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// A page's stored document, if there is one.
    pub fn page_doc(&self, page_id: &str) -> Result<Option<PageDoc>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT doc, stored_at FROM page_docs WHERE page_id = ?1",
                [page_id],
                |r| {
                    Ok(PageDoc {
                        doc: r.get(0)?,
                        stored_at: r.get(1)?,
                    })
                },
            )
            .optional()?)
    }

    /// Delete a page's stored document and queued edits (it was locked, deleted, or access ended).
    pub fn forget_page(&self, page_id: &str) -> Result<()> {
        self.write(|tx| {
            tx.execute("DELETE FROM page_docs WHERE page_id = ?1", [page_id])?;
            tx.execute("DELETE FROM outbox WHERE page_id = ?1", [page_id])?;
            parked::forget_if_sent(tx, page_id)?;
            Ok(())
        })
    }

    /// Sign-out: `clear`, but changes the server hasn't seen are kept for the account and queued
    /// again when it signs in (`kept.rs`). If they can't be kept, they stay in this database, still
    /// the account's, and everything else goes.
    pub fn sign_out(&self) -> Result<()> {
        let account = self.account()?;
        let kept = account.as_deref().map_or(Ok(()), |a| self.keep_queued(a));
        if let Err(e) = kept {
            self.note_problem(format!("unsent changes stay in the database: {e}"));
            return self.delete_rows(COPIES);
        }
        self.clear_files(account.as_deref(), true)
    }

    /// Delete everything, changes the server hasn't seen included (the account was deleted), and
    /// damaged files set aside earlier: they hold the account's text too. The schema stays; so does
    /// nothing else.
    pub fn clear(&self) -> Result<()> {
        let account = self.account()?;
        if let Some(account) = &account {
            self.drop_kept(account);
        }
        self.clear_files(account.as_deref(), false)
    }

    fn clear_files(&self, account: Option<&str>, keep_unsent: bool) -> Result<()> {
        // The app's other files first (files.rs). One that can't be opened now is cleared later.
        let all = match &self.main {
            Some(main) => self.clear_other_files(main, account, keep_unsent),
            None => true,
        };
        self.clear_rows(account.filter(|_| !all))?;
        if let Some(path) = &self.path {
            files::remove_set_aside(path);
        }
        Ok(())
    }

    /// Empty this database; `note_sign_out`: the account to clear from another file later.
    fn clear_rows(&self, note_sign_out: Option<&str>) -> Result<()> {
        self.write(|tx| {
            tx.execute_batch(COPIES)?;
            tx.execute_batch(
                "DELETE FROM outbox;
                 DELETE FROM task_ops;
                 DELETE FROM tree_ops;
                 DELETE FROM meta WHERE key IN ('account', 'newer_sign_in');",
            )?;
            if let Some(account) = note_sign_out {
                tx.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                    [format!("signed_out:{account}"), now_ms().to_string()],
                )?;
            }
            Ok(())
        })?;
        self.fold_log();
        Ok(())
    }

    fn delete_rows(&self, sql: &str) -> Result<()> {
        self.write(|tx| Ok(tx.execute_batch(sql)?))?;
        self.fold_log();
        Ok(())
    }

    /// Push deletions out of the write-ahead log too (no-op for an in-memory store).
    fn fold_log(&self) {
        let _ = self
            .conn()
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    }
}

/// Deletes the stored copies of the server's data and what the app noted; not the queues.
const COPIES: &str = "
    DELETE FROM workspaces;
    DELETE FROM nodes;
    DELETE FROM tasks;
    DELETE FROM page_docs;
    DELETE FROM feed;
    DELETE FROM stored;
    DELETE FROM ws_extras;
    DELETE FROM meta WHERE key IN ('account_feed_cursor', 'account_feed_synced_at', 'removed_workspaces')
        OR key LIKE 'app:%' OR substr(key, 1, 13) = 'parked_edits:';";

/// A workspace this device stopped storing because the server no longer lists it for this
/// account (left, removed, or deleted): for the notice the apps show (`take_removed_workspaces`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemovedWorkspace {
    pub id: String,
    /// Its name as last stored ("" when only its rows were stored).
    pub name: String,
    /// Changes made on this device that never reached the server and were discarded with it:
    /// page edits, task changes and notebook/section/page changes.
    pub dropped_changes: u32,
}

const REMOVED_KEY: &str = "removed_workspaces";

fn removed_list(tx: &Transaction) -> Result<Vec<RemovedWorkspace>> {
    let json: Option<String> = tx
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            [REMOVED_KEY],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default())
}

fn put_removed_list(tx: &Transaction, list: &[RemovedWorkspace]) -> Result<()> {
    if list.is_empty() {
        tx.execute("DELETE FROM meta WHERE key = ?1", [REMOVED_KEY])?;
    } else {
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
            params![REMOVED_KEY, to_json(&list)?],
        )?;
    }
    Ok(())
}

/// Before a workspace's rows are purged: note it (name, unsent changes) for the apps' notice.
pub(crate) fn note_removed_workspace(tx: &Transaction, workspace_id: &str) -> Result<()> {
    let name: Option<String> = tx
        .query_row(
            "SELECT json FROM workspaces WHERE id = ?1",
            [workspace_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .and_then(|j| serde_json::from_str::<Workspace>(&j).ok())
        .map(|w| w.name);
    let dropped: i64 = tx.query_row(
        "SELECT (SELECT COUNT(*) FROM outbox WHERE page_id IN
                    (SELECT page_id FROM page_docs WHERE workspace_id = ?1)
                 OR page_id IN (SELECT id FROM nodes WHERE kind = 'page' AND workspace_id = ?1))
              + (SELECT COUNT(*) FROM task_ops WHERE workspace_id = ?1)
              + (SELECT COUNT(*) FROM tree_ops WHERE workspace_id = ?1)",
        [workspace_id],
        |r| r.get(0),
    )?;
    if name.is_none() && dropped == 0 {
        return Ok(());
    }
    let mut list = removed_list(tx)?;
    list.retain(|r| r.id != workspace_id);
    list.push(RemovedWorkspace {
        id: workspace_id.to_string(),
        name: name.unwrap_or_default(),
        dropped_changes: dropped.clamp(0, u32::MAX as i64) as u32,
    });
    // A bounded list: the newest 50.
    let excess = list.len().saturating_sub(50);
    let list = list.split_off(excess);
    put_removed_list(tx, &list)
}

impl Store {
    /// The workspaces dropped from the store since the last call (oldest first), then forgets
    /// them: show "You no longer have access to …" (and how many unsent changes were discarded).
    pub fn take_removed_workspaces(&self) -> Result<Vec<RemovedWorkspace>> {
        self.write(|tx| {
            let list = removed_list(tx)?;
            put_removed_list(tx, &[])?;
            Ok(list)
        })
    }

    /// Drop the notice for a workspace this device itself left or deleted (nothing to tell).
    pub fn dismiss_removed_workspace(&self, workspace_id: &str) -> Result<()> {
        self.write(|tx| {
            let mut list = removed_list(tx)?;
            list.retain(|r| r.id != workspace_id);
            put_removed_list(tx, &list)
        })
    }
}

mod feed;
mod files;
mod kept;
mod parked;
mod refused;
pub use feed::{
    AccountApplied, Applied, ChangeEntry, ChangeKind, ChangeOp, ChangesPage, FeedEntry, FeedKind,
    FeedPage, NodeKind, QueuedTreeOp, TreeOp,
};

pub use parked::ParkedEdits;

#[cfg(test)]
mod tests;
