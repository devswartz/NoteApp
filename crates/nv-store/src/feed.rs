//! Local-first sync state (M7, docs/rewrite/status/notes/m7-server.md): each workspace's
//! change-feed cursor, applying a page of the feed (`GET /workspaces/:id/changes`) to the stored
//! tree and tasks together with the new cursor in one transaction, a full resync, and the queue of
//! tree changes (notebooks, sections, pages) made offline.
//!
//! Rules, on top of the store's (see the crate docs):
//!
//! - **The cursor never runs ahead of the data**: `apply_changes` and `resync_workspace` write the
//!   rows and the cursor in the same transaction.
//! - **Queued local changes win until they are sent**: a feed entry for a task with a queued
//!   `TaskOp`, or a node with a queued `TreeOp`, is skipped (counted in `Applied::pending`). The
//!   send itself makes a newer entry, which the next pull brings. A change the server refused
//!   (`refused.rs`) waits without holding the feed back, except that what it made here is never
//!   removed by an entry.
//! - **Locked pages**: a page entry with `locked: true` drops the page's stored document, queued
//!   edits and queued task changes and redacts its stored tasks, as `mark_page_locked` does.
//! - **Removes**: a notebook or section removes everything stored under it (sub-sections, pages,
//!   their documents). A removed page loses its stored document; its queued edits stay for the
//!   live sync to settle (as `put_tree` does for pages gone from the tree).

use std::collections::HashSet;

use nv_api::{Notebook, PageMeta, Section, Task, Tree};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use crate::refused::{
    correct_create, discard_parked_nodes, kept_tasks, made_here, put_back_tasks, Pending,
};
use crate::{
    from_json, now_ms, put_task_in, put_tasks_in, put_tree_in, redact_stored_tasks, remove_task_in,
    to_json, Result, Store,
};

/// One page of `GET /workspaces/:id/changes` (shared/types.ts `ChangesPage`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangesPage {
    /// Opaque; pass as `since` next time.
    pub cursor: String,
    /// More entries wait: ask again at once with `cursor`.
    #[serde(default)]
    pub has_more: bool,
    /// Who sees what changed in this range: refetch tree and tasks in full.
    #[serde(default)]
    pub reconcile: bool,
    #[serde(default)]
    pub changes: Vec<ChangeEntry>,
}

/// One record that changed, as it is now (shared/types.ts `ChangeEntry`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChangeEntry {
    #[serde(default)]
    pub seq: i64,
    pub kind: ChangeKind,
    pub id: String,
    pub op: ChangeOp,
    /// For `upsert`: the record as `GET /tree` (notebook, section, page) or `GET /tasks` shows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Notebook,
    Section,
    Page,
    Task,
    /// A kind this build doesn't know (a newer server): ignored.
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeOp {
    Upsert,
    Remove,
    #[serde(other)]
    Other,
}

/// What `apply_changes` did, for the caller to refresh its screens.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Applied {
    /// Entries written to the store.
    pub applied: u32,
    /// Entries skipped because a queued local change of the same record waits to be sent.
    pub pending: u32,
    /// Entries of unknown kinds or ops, or whose data couldn't be read.
    pub ignored: u32,
    /// Notebooks, sections or pages changed.
    pub tree_changed: bool,
    /// Tasks changed.
    pub tasks_changed: bool,
    /// Pages upserted or removed (an open page may need its title or state refreshed).
    pub pages: Vec<String>,
    /// Pages that arrived locked: their stored documents were dropped (close them if open).
    pub locked_pages: Vec<String>,
    /// Pages removed (deleted, in the Trash, or under a removed notebook or section).
    pub removed_pages: Vec<String>,
}

/// A tree node kind, for queued tree changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Notebook,
    Section,
    Page,
}

impl NodeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            NodeKind::Notebook => "notebook",
            NodeKind::Section => "section",
            NodeKind::Page => "page",
        }
    }
    fn parse(s: &str) -> Option<NodeKind> {
        match s {
            "notebook" => Some(NodeKind::Notebook),
            "section" => Some(NodeKind::Section),
            "page" => Some(NodeKind::Page),
            _ => None,
        }
    }
}

/// A tree change waiting for the server. The bodies are the REST request bodies (camelCase JSON),
/// so the Core maps each to one `nv-api` call without knowing more.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum TreeOp {
    /// POST (a notebook, a section in a notebook, a page in a section). The node's id is a local
    /// one until the server answers with its own: then `remap_id` rewrites every later reference.
    Create { body: serde_json::Value },
    /// PATCH: rename, colour, icon, template settings.
    Update { patch: serde_json::Value },
    /// Moves (a page to another section, a section to another parent or notebook, a reorder).
    Move { body: serde_json::Value },
    /// DELETE (to the Trash). `keep_open_tasks`: a page's open tasks stay in the task list
    /// (`?keepOpenTasks=1`); absent in changes queued by older builds.
    Delete {
        #[serde(
            default,
            rename = "keepOpenTasks",
            skip_serializing_if = "std::ops::Not::not"
        )]
        keep_open_tasks: bool,
    },
}

/// A queued tree change, as `tree_ops` lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct QueuedTreeOp {
    /// Its key, for `unqueue_tree_op`; also the order the changes were made in.
    pub seq: i64,
    pub workspace_id: String,
    pub kind: NodeKind,
    pub node_id: String,
    pub op: TreeOp,
    /// Why the server refused it; such a change is kept but not sent (`refused.rs`).
    pub refused: Option<String>,
}

/// Write one node row, keeping its place in the list (a new one goes last).
fn upsert_node(
    tx: &Transaction,
    workspace_id: &str,
    kind: &str,
    id: &str,
    locked: bool,
    json: &str,
) -> Result<()> {
    let ord: i64 = match tx
        .query_row(
            "SELECT ord FROM nodes WHERE kind = ?1 AND id = ?2",
            params![kind, id],
            |r| r.get(0),
        )
        .optional()?
    {
        Some(o) => o,
        None => tx.query_row(
            "SELECT COALESCE(MAX(ord) + 1, 0) FROM nodes WHERE workspace_id = ?1 AND kind = ?2",
            params![workspace_id, kind],
            |r| r.get(0),
        )?,
    };
    tx.execute(
        "INSERT OR REPLACE INTO nodes (kind, id, workspace_id, ord, locked, json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![kind, id, workspace_id, ord, locked as i64, json],
    )?;
    Ok(())
}

/// A page has become locked: drop what is stored of it and redact its tasks.
fn lock_page(tx: &Transaction, page_id: &str) -> Result<()> {
    tx.execute("DELETE FROM page_docs WHERE page_id = ?1", [page_id])?;
    tx.execute("DELETE FROM outbox WHERE page_id = ?1", [page_id])?;
    tx.execute("DELETE FROM task_ops WHERE page_id = ?1", [page_id])?;
    redact_stored_tasks(tx, None)?;
    Ok(())
}

/// Remove a notebook or section and everything stored under it, except the nodes in `keep`;
/// returns the pages removed.
pub(crate) fn remove_subtree(
    tx: &Transaction,
    workspace_id: &str,
    kind: &str,
    id: &str,
    keep: &HashSet<String>,
) -> Result<Vec<String>> {
    // Sections under the notebook (all levels), or the section and its sub-sections.
    let seed = match kind {
        "notebook" => {
            "SELECT id FROM nodes WHERE kind = 'section' AND workspace_id = ?1
                 AND json_extract(json, '$.notebookId') = ?2"
        }
        _ => "SELECT id FROM nodes WHERE kind = 'section' AND workspace_id = ?1 AND id = ?2",
    };
    let sql = format!(
        "WITH RECURSIVE secs(id) AS (
             {seed}
             UNION
             SELECT n.id FROM nodes n JOIN secs ON json_extract(n.json, '$.parentId') = secs.id
                 WHERE n.kind = 'section' AND n.workspace_id = ?1
         )
         SELECT id FROM secs"
    );
    let sections: Vec<String> = {
        let mut st = tx.prepare(&sql)?;
        let rows = st.query_map(params![workspace_id, id], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut pages = Vec::new();
    for s in &sections {
        let mut st = tx.prepare(
            "SELECT id FROM nodes WHERE kind = 'page' AND workspace_id = ?1
                 AND json_extract(json, '$.sectionId') = ?2",
        )?;
        let rows = st.query_map(params![workspace_id, s], |r| r.get::<_, String>(0))?;
        for p in rows {
            pages.push(p?);
        }
    }
    pages.retain(|p| !keep.contains(p));
    for p in &pages {
        remove_page(tx, p)?;
    }
    for s in sections.iter().filter(|s| !keep.contains(*s)) {
        tx.execute("DELETE FROM nodes WHERE kind = 'section' AND id = ?1", [s])?;
    }
    if kind == "notebook" && !keep.contains(id) {
        tx.execute(
            "DELETE FROM nodes WHERE kind = 'notebook' AND id = ?1",
            [id],
        )?;
    }
    Ok(pages)
}

fn remove_page(tx: &Transaction, page_id: &str) -> Result<()> {
    tx.execute(
        "DELETE FROM nodes WHERE kind = 'page' AND id = ?1",
        [page_id],
    )?;
    tx.execute("DELETE FROM page_docs WHERE page_id = ?1", [page_id])?;
    Ok(())
}

fn set_cursor(tx: &Transaction, workspace_id: &str, cursor: &str) -> Result<()> {
    tx.execute(
        "INSERT OR REPLACE INTO feed (workspace_id, cursor, synced_at) VALUES (?1, ?2, ?3)",
        params![workspace_id, cursor, now_ms()],
    )?;
    Ok(())
}

/// Apply one entry; false when it was ignored (unknown kind or op, unreadable data).
fn apply_entry(
    tx: &Transaction,
    workspace_id: &str,
    e: &ChangeEntry,
    out: &mut Applied,
) -> Result<bool> {
    let data = || e.data.clone().unwrap_or(serde_json::Value::Null);
    match (e.kind, e.op) {
        (ChangeKind::Notebook, ChangeOp::Upsert) => {
            let Ok(mut n) = serde_json::from_value::<Notebook>(data()) else {
                return Ok(false);
            };
            n.workspace_id = workspace_id.into();
            upsert_node(tx, workspace_id, "notebook", &e.id, false, &to_json(&n)?)?;
            out.tree_changed = true;
        }
        (ChangeKind::Section, ChangeOp::Upsert) => {
            let Ok(s) = serde_json::from_value::<Section>(data()) else {
                return Ok(false);
            };
            upsert_node(tx, workspace_id, "section", &e.id, false, &to_json(&s)?)?;
            out.tree_changed = true;
        }
        (ChangeKind::Page, ChangeOp::Upsert) => {
            let Ok(p) = serde_json::from_value::<PageMeta>(data()) else {
                return Ok(false);
            };
            let was_locked = tx
                .query_row(
                    "SELECT locked FROM nodes WHERE kind = 'page' AND id = ?1",
                    [&e.id],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?
                == Some(1);
            upsert_node(tx, workspace_id, "page", &e.id, p.locked, &to_json(&p)?)?;
            // Back from the Trash.
            tx.execute(
                "DELETE FROM nodes WHERE kind = 'trashed_page' AND id = ?1",
                [&e.id],
            )?;
            // Documents stored before the page was in a tree now belong to this workspace.
            tx.execute(
                "UPDATE page_docs SET workspace_id = ?2 WHERE page_id = ?1",
                params![e.id, workspace_id],
            )?;
            if p.locked {
                lock_page(tx, &e.id)?;
                if !was_locked {
                    out.locked_pages.push(e.id.clone());
                }
            }
            out.pages.push(e.id.clone());
            out.tree_changed = true;
        }
        (ChangeKind::Task, ChangeOp::Upsert) => {
            let Ok(mut t) = serde_json::from_value::<Task>(data()) else {
                return Ok(false);
            };
            if t.workspace_id.is_empty() {
                t.workspace_id = workspace_id.into();
            }
            put_task_in(tx, &t)?;
            out.tasks_changed = true;
        }
        (ChangeKind::Notebook | ChangeKind::Section, ChangeOp::Remove) => {
            let kind = if e.kind == ChangeKind::Notebook {
                "notebook"
            } else {
                "section"
            };
            // What was made here and not sent yet stays, with the sections it is in.
            let keep = made_here(tx, workspace_id)?;
            let pages = remove_subtree(tx, workspace_id, kind, &e.id, &keep)?;
            out.pages.extend(pages.iter().cloned());
            out.removed_pages.extend(pages);
            out.tree_changed = true;
        }
        (ChangeKind::Page, ChangeOp::Remove) => {
            remove_page(tx, &e.id)?;
            out.pages.push(e.id.clone());
            out.removed_pages.push(e.id.clone());
            out.tree_changed = true;
        }
        (ChangeKind::Task, ChangeOp::Remove) => {
            // Subtasks made here and not sent yet stay.
            let kept = kept_tasks(tx, workspace_id)?;
            remove_task_in(tx, &e.id)?;
            if !kept.is_empty() {
                let last: i64 =
                    tx.query_row("SELECT coalesce(max(ord), 0) FROM tasks", [], |r| r.get(0))?;
                put_back_tasks(tx, workspace_id, &kept, last as usize + 1)?;
            }
            out.tasks_changed = true;
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// Delete everything stored for a workspace, queued changes included.
/// Delete everything stored for a workspace, queued changes included, and keep a notice of it
/// (`Store::take_removed_workspaces`) when the store knew the workspace or held unsent changes there.
pub(crate) fn forget_in(tx: &Transaction, workspace_id: &str) -> Result<()> {
    crate::note_removed_workspace(tx, workspace_id)?;
    tx.execute(
        "DELETE FROM outbox WHERE page_id IN
             (SELECT page_id FROM page_docs WHERE workspace_id = ?1)
          OR page_id IN (SELECT id FROM nodes WHERE kind = 'page' AND workspace_id = ?1)",
        [workspace_id],
    )?;
    tx.execute(
        "DELETE FROM page_docs WHERE workspace_id = ?1
          OR page_id IN (SELECT id FROM nodes WHERE kind = 'page' AND workspace_id = ?1)",
        [workspace_id],
    )?;
    for table in [
        "nodes",
        "tasks",
        "task_ops",
        "tree_ops",
        "feed",
        "stored",
        "ws_extras",
    ] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE workspace_id = ?1"),
            [workspace_id],
        )?;
    }
    tx.execute("DELETE FROM workspaces WHERE id = ?1", [workspace_id])?;
    Ok(())
}

impl Store {
    /// The workspace's change-feed cursor; None before its first bootstrap (or after a reset).
    pub fn feed_cursor(&self, workspace_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT cursor FROM feed WHERE workspace_id = ?1",
                [workspace_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// When the workspace last pulled from the feed (ms since the epoch).
    pub fn feed_synced_at(&self, workspace_id: &str) -> Result<Option<i64>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT synced_at FROM feed WHERE workspace_id = ?1",
                [workspace_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// Forget the workspace's cursor: the next sync bootstraps it again (full fetch).
    pub fn reset_feed(&self, workspace_id: &str) -> Result<()> {
        self.write(|tx| {
            tx.execute("DELETE FROM feed WHERE workspace_id = ?1", [workspace_id])?;
            Ok(())
        })
    }

    /// Apply one page of the feed to the workspace's stored tree and tasks and store its cursor,
    /// in one transaction. Entries for records with queued local changes are skipped.
    pub fn apply_changes(&self, workspace_id: &str, page: &ChangesPage) -> Result<Applied> {
        self.write(|tx| {
            let (tasks, nodes) = (Pending::tasks(tx)?, Pending::nodes(tx)?);
            let mut out = Applied::default();
            for e in &page.changes {
                let remove = e.op == ChangeOp::Remove;
                let pending = match e.kind {
                    ChangeKind::Task => tasks.skips(&e.id, remove, None),
                    ChangeKind::Other => false,
                    _ => nodes.skips(&e.id, remove, e.data.as_ref()),
                };
                if pending {
                    out.pending += 1;
                } else if apply_entry(tx, workspace_id, e, &mut out)? {
                    out.applied += 1;
                } else {
                    out.ignored += 1;
                }
            }
            set_cursor(tx, workspace_id, &page.cursor)?;
            Ok(out)
        })
    }

    /// A full resync (bootstrap, `reconcile`, a cursor the server no longer knows): replace the
    /// workspace's tree and tasks and store `cursor` (taken with `since=head` *before* the
    /// fetches), in one transaction.
    pub fn resync_workspace(
        &self,
        workspace_id: &str,
        tree: &Tree,
        tasks: &[Task],
        cursor: &str,
    ) -> Result<()> {
        self.write(|tx| {
            put_tree_in(tx, workspace_id, tree)?;
            put_tasks_in(tx, workspace_id, tasks)?;
            set_cursor(tx, workspace_id, cursor)?;
            Ok(())
        })
    }

    /// The workspace is gone, or this account is no longer a member (the feed answered 404):
    /// delete everything stored for it, queued changes included.
    pub fn forget_workspace(&self, workspace_id: &str) -> Result<()> {
        self.write(|tx| forget_in(tx, workspace_id))
    }

    /// Store one notebook (a local change, or the server's answer to one).
    pub fn put_notebook(&self, notebook: &Notebook) -> Result<()> {
        self.write(|tx| {
            let ws = &notebook.workspace_id;
            upsert_node(tx, ws, "notebook", &notebook.id, false, &to_json(notebook)?)?;
            Ok(())
        })
    }

    /// Store one section of a workspace.
    pub fn put_section(&self, workspace_id: &str, section: &Section) -> Result<()> {
        self.write(|tx| {
            upsert_node(
                tx,
                workspace_id,
                "section",
                &section.id,
                false,
                &to_json(section)?,
            )?;
            Ok(())
        })
    }

    /// Store one page's metadata (a locked one drops what is stored of the page).
    pub fn put_page_meta(&self, workspace_id: &str, page: &PageMeta) -> Result<()> {
        self.write(|tx| {
            upsert_node(
                tx,
                workspace_id,
                "page",
                &page.id,
                page.locked,
                &to_json(page)?,
            )?;
            if page.locked {
                lock_page(tx, &page.id)?;
            }
            Ok(())
        })
    }

    /// Remove a stored node: a notebook or section with everything under it, or a page.
    /// Returns the pages removed. Nodes in it whose create the server refused are given up too.
    pub fn remove_node(&self, kind: NodeKind, id: &str) -> Result<Vec<String>> {
        self.write(|tx| {
            let ws: Option<String> = tx
                .query_row(
                    "SELECT workspace_id FROM nodes WHERE kind = ?1 AND id = ?2",
                    params![kind.as_str(), id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(ws) = ws else {
                return Ok(Vec::new());
            };
            match kind {
                NodeKind::Page => {
                    remove_page(tx, id)?;
                    Ok(vec![id.to_string()])
                }
                k => {
                    let made: Vec<String> = made_here(tx, &ws)?.into_iter().collect();
                    let pages = remove_subtree(tx, &ws, k.as_str(), id, &HashSet::new())?;
                    let mut gone = Vec::new();
                    for m in made {
                        let left = tx
                            .query_row("SELECT 1 FROM nodes WHERE id = ?1", [&m], |_| Ok(()))
                            .optional()?;
                        if left.is_none() {
                            gone.push(m);
                        }
                    }
                    discard_parked_nodes(tx, &gone)?;
                    Ok(pages)
                }
            }
        })
    }

    /// Keep a tree change until the server has it; returns its key. A change to a page a stored
    /// tree shows locked is refused (None, nothing kept). A new edit of a node whose create the
    /// server refused also corrects that create and lets it be sent again.
    pub fn queue_tree_op(
        &self,
        workspace_id: &str,
        kind: NodeKind,
        node_id: &str,
        op: &TreeOp,
    ) -> Result<Option<i64>> {
        self.write(|tx| {
            if kind == NodeKind::Page && crate::page_locked(tx, node_id)? {
                return Ok(None);
            }
            if let TreeOp::Update { patch } | TreeOp::Move { body: patch } = op {
                correct_create(tx, Some(kind), node_id, patch)?;
            }
            tx.execute(
                "INSERT INTO tree_ops (workspace_id, kind, node_id, op, queued_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![workspace_id, kind.as_str(), node_id, to_json(op)?, now_ms()],
            )?;
            Ok(Some(tx.last_insert_rowid()))
        })
    }

    /// Every queued tree change, oldest first, refused ones too (`refused`). One that can't be
    /// read is left out.
    pub fn tree_ops(&self) -> Result<Vec<QueuedTreeOp>> {
        let conn = self.conn();
        let mut st = conn.prepare(
            "SELECT seq, workspace_id, kind, node_id, op, json_extract(op, '$._refused')
             FROM tree_ops ORDER BY seq",
        )?;
        let rows = st.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (seq, workspace_id, kind, node_id, op, refused) = row?;
            if let (Some(kind), Ok(op)) = (NodeKind::parse(&kind), from_json(&op)) {
                out.push(QueuedTreeOp {
                    seq,
                    workspace_id,
                    kind,
                    node_id,
                    op,
                    refused,
                });
            }
        }
        Ok(out)
    }

    /// The server has this tree change: forget it.
    pub fn unqueue_tree_op(&self, seq: i64) -> Result<()> {
        self.write(|tx| {
            tx.execute("DELETE FROM tree_ops WHERE seq = ?1", [seq])?;
            Ok(())
        })
    }

    /// A node created offline got its server id: rewrite the local id everywhere it is stored
    /// (the node and its children, queued tree and task changes, tasks on the page, the page's
    /// document and queued edits). Local ids are UUIDs, so a plain text replace is exact.
    pub fn remap_id(&self, local_id: &str, server_id: &str) -> Result<()> {
        if local_id.is_empty() || local_id == server_id {
            return Ok(());
        }
        self.write(|tx| {
            let p = params![local_id, server_id];
            tx.execute(
                "UPDATE nodes SET id = ?2 WHERE id = ?1
                     AND NOT EXISTS (SELECT 1 FROM nodes n WHERE n.kind = nodes.kind AND n.id = ?2)",
                p,
            )?;
            tx.execute("DELETE FROM nodes WHERE id = ?1", [local_id])?;
            tx.execute(
                "UPDATE nodes SET json = replace(json, ?1, ?2) WHERE instr(json, ?1) > 0",
                p,
            )?;
            tx.execute(
                "UPDATE tree_ops SET node_id = CASE WHEN node_id = ?1 THEN ?2 ELSE node_id END,
                     op = replace(op, ?1, ?2)
                 WHERE node_id = ?1 OR instr(op, ?1) > 0",
                p,
            )?;
            tx.execute(
                "UPDATE task_ops SET page_id = CASE WHEN page_id = ?1 THEN ?2 ELSE page_id END,
                     task_id = CASE WHEN task_id = ?1 THEN ?2 ELSE task_id END,
                     op = replace(op, ?1, ?2)
                 WHERE page_id = ?1 OR task_id = ?1 OR instr(op, ?1) > 0",
                p,
            )?;
            tx.execute(
                "UPDATE tasks SET json = replace(json, ?1, ?2) WHERE instr(json, ?1) > 0",
                p,
            )?;
            tx.execute(
                "UPDATE OR REPLACE page_docs SET page_id = ?2 WHERE page_id = ?1",
                p,
            )?;
            tx.execute("UPDATE outbox SET page_id = ?2 WHERE page_id = ?1", p)?;
            Ok(())
        })
    }
}

// ───────── The account-wide feed (`GET /api/changes`, server docs/design/account-feed.md) ─────────
//
// One cursor for the account (kept in `meta`), entries for every workspace the account is in,
// each naming its workspace. Applied with the same rules as the per-workspace feed above, plus:
// a workspace `upsert` stores the workspace (and its `isDefault`); a workspace `remove` forgets
// everything stored for it; a notebook `upsert` also keeps its `myRole` / `onlyMe` in the
// workspace's extras.

pub(crate) const ACCOUNT_CURSOR: &str = "account_feed_cursor";
const ACCOUNT_SYNCED: &str = "account_feed_synced_at";

/// One page of `GET /api/changes` (shared/types.ts `FeedPage`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedPage {
    pub cursor: String,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub changes: Vec<FeedEntry>,
}

/// One record that changed (shared/types.ts `FeedEntry`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedEntry {
    #[serde(default)]
    pub seq: i64,
    pub kind: FeedKind,
    pub id: String,
    /// The workspace the record lives in (for a workspace entry, itself).
    #[serde(default)]
    pub workspace_id: String,
    pub op: ChangeOp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FeedKind {
    Workspace,
    Notebook,
    Section,
    Page,
    Task,
    /// A kind this build doesn't know (a newer server): ignored.
    #[serde(other)]
    Other,
}

/// What `apply_account_changes` did.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AccountApplied {
    /// Tree and task changes, summed over the workspaces.
    pub applied: Applied,
    /// Workspaces added, renamed, or whose role or default changed.
    pub workspaces_changed: bool,
    /// Workspaces the account left (or that were deleted): everything stored for them is gone.
    pub forgotten: Vec<String>,
    /// A workspace arrived that has no stored tree (joined, or left and joined again): the feed
    /// sends its content, but its tree only reads as stored (`Store::tree`) after a full fetch.
    pub needs_full_fetch: bool,
}

/// The workspace header an account-feed workspace entry carries.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeedWorkspace {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    role: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    is_default: bool,
}

fn extras_in(tx: &Transaction, workspace_id: &str) -> Result<nv_api::WorkspaceExtras> {
    let json: Option<String> = tx
        .query_row(
            "SELECT json FROM ws_extras WHERE workspace_id = ?1",
            [workspace_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match json {
        Some(j) => from_json(&j).unwrap_or_default(),
        None => nv_api::WorkspaceExtras::default(),
    })
}

fn put_extras_in(tx: &Transaction, workspace_id: &str, x: &nv_api::WorkspaceExtras) -> Result<()> {
    tx.execute(
        "INSERT OR REPLACE INTO ws_extras (workspace_id, json) VALUES (?1, ?2)",
        params![workspace_id, to_json(x)?],
    )?;
    Ok(())
}

fn set_meta(tx: &Transaction, key: &str, value: &str) -> Result<()> {
    tx.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
        params![key, value],
    )?;
    Ok(())
}

impl Store {
    /// The account's change-feed cursor; None before its first bootstrap (or after a reset).
    pub fn account_cursor(&self) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                [ACCOUNT_CURSOR],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// When the account last pulled from the feed (ms since the epoch).
    pub fn account_synced_at(&self) -> Result<Option<i64>> {
        let v: Option<String> = self
            .conn()
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                [ACCOUNT_SYNCED],
                |r| r.get(0),
            )
            .optional()?;
        Ok(v.and_then(|v| v.parse().ok()))
    }

    /// Keep the account's cursor after a full fetch (taken with `since=head` *before* it, so
    /// the cursor never runs ahead of the data; a crash before this only means another
    /// bootstrap).
    pub fn set_account_cursor(&self, cursor: &str) -> Result<()> {
        self.write(|tx| {
            set_meta(tx, ACCOUNT_CURSOR, cursor)?;
            set_meta(tx, ACCOUNT_SYNCED, &now_ms().to_string())
        })
    }

    /// Forget the account's cursor: the next sync bootstraps (full fetch).
    pub fn reset_account_feed(&self) -> Result<()> {
        self.write(|tx| {
            tx.execute(
                "DELETE FROM meta WHERE key IN (?1, ?2)",
                params![ACCOUNT_CURSOR, ACCOUNT_SYNCED],
            )?;
            Ok(())
        })
    }

    /// Apply one page of the account feed and store its cursor, in one transaction. Entries for
    /// records with queued local changes are skipped (as `apply_changes`).
    pub fn apply_account_changes(&self, page: &FeedPage) -> Result<AccountApplied> {
        self.write(|tx| {
            let (tasks, nodes) = (Pending::tasks(tx)?, Pending::nodes(tx)?);
            let mut out = AccountApplied::default();
            for e in &page.changes {
                let ws = e.workspace_id.as_str();
                match (e.kind, e.op) {
                    (FeedKind::Workspace, ChangeOp::Upsert) => {
                        let Some(w) = e
                            .data
                            .clone()
                            .and_then(|d| serde_json::from_value::<FeedWorkspace>(d).ok())
                        else {
                            out.applied.ignored += 1;
                            continue;
                        };
                        let ord: i64 = match tx
                            .query_row("SELECT ord FROM workspaces WHERE id = ?1", [&w.id], |r| {
                                r.get(0)
                            })
                            .optional()?
                        {
                            Some(o) => o,
                            None => tx.query_row(
                                "SELECT COALESCE(MAX(ord) + 1, 0) FROM workspaces",
                                [],
                                |r| r.get(0),
                            )?,
                        };
                        let has_tree = tx
                            .query_row(
                                "SELECT 1 FROM stored WHERE scope = 'tree' AND workspace_id = ?1",
                                [&w.id],
                                |_| Ok(()),
                            )
                            .optional()?
                            .is_some();
                        out.needs_full_fetch |= !has_tree;
                        let plain = nv_api::Workspace {
                            id: w.id.clone(),
                            name: w.name,
                            role: w.role,
                            created_at: w.created_at,
                        };
                        tx.execute(
                            "INSERT OR REPLACE INTO workspaces (id, ord, json) VALUES (?1, ?2, ?3)",
                            params![w.id, ord, to_json(&plain)?],
                        )?;
                        let mut x = extras_in(tx, &w.id)?;
                        x.is_default = w.is_default;
                        put_extras_in(tx, &w.id, &x)?;
                        out.workspaces_changed = true;
                        out.applied.applied += 1;
                    }
                    (FeedKind::Workspace, ChangeOp::Remove) => {
                        forget_in(tx, &e.id)?;
                        if !out.forgotten.contains(&e.id) {
                            out.forgotten.push(e.id.clone());
                        }
                        out.workspaces_changed = true;
                        out.applied.tree_changed = true;
                        out.applied.tasks_changed = true;
                        out.applied.applied += 1;
                    }
                    (FeedKind::Other, _) | (_, ChangeOp::Other) => out.applied.ignored += 1,
                    (kind, op) => {
                        let remove = op == ChangeOp::Remove;
                        let pending = if kind == FeedKind::Task {
                            tasks.skips(&e.id, remove, None)
                        } else {
                            nodes.skips(&e.id, remove, e.data.as_ref())
                        };
                        if pending {
                            out.applied.pending += 1;
                            continue;
                        }
                        // Keep the notebook's role and "only me" with the workspace's extras.
                        if kind == FeedKind::Notebook && !ws.is_empty() {
                            let mut x = extras_in(tx, ws)?;
                            let access = e.data.as_ref().map(|d| nv_api::NotebookAccess {
                                my_role: d["myRole"].as_str().unwrap_or("view").to_string(),
                                only_me: d["onlyMe"].as_bool().unwrap_or(false),
                            });
                            match (op, access) {
                                (ChangeOp::Upsert, Some(a)) => {
                                    x.notebooks.insert(e.id.clone(), a);
                                }
                                _ => {
                                    x.notebooks.remove(&e.id);
                                }
                            }
                            put_extras_in(tx, ws, &x)?;
                        }
                        let entry = ChangeEntry {
                            seq: e.seq,
                            kind: match kind {
                                FeedKind::Notebook => ChangeKind::Notebook,
                                FeedKind::Section => ChangeKind::Section,
                                FeedKind::Page => ChangeKind::Page,
                                _ => ChangeKind::Task,
                            },
                            id: e.id.clone(),
                            op,
                            data: e.data.clone(),
                        };
                        if apply_entry(tx, ws, &entry, &mut out.applied)? {
                            out.applied.applied += 1;
                        } else {
                            out.applied.ignored += 1;
                        }
                    }
                }
            }
            set_meta(tx, ACCOUNT_CURSOR, &page.cursor)?;
            set_meta(tx, ACCOUNT_SYNCED, &now_ms().to_string())?;
            Ok(out)
        })
    }
}
