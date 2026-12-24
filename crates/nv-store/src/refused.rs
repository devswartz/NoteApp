//! Queued changes the server refused. They are the only copy of what the user did, so they stay in
//! the queue, **parked**: the push passes them by, and they are sent again only when something
//! has changed (`retry_refused`, or a new edit of the same record) or given up by the user
//! (`discard_*`).
//!
//! The mark is a key inside the queued change's JSON (`_refused`: why), not a column: the schema
//! version can't be raised (see `SCHEMA_VERSION`), apps that don't know the key ignore it, and it
//! travels with the change when another file's queue is taken over (`files.rs`).
//!
//! What a parked change looks like on this device:
//!
//! - a **create** (or the copies of a duplicate) stays in the stored tree or tasks, with the
//!   sections and notebook it is in: nobody else has it (`kept_nodes`, `kept_tasks`);
//! - anything else gives way to the server's record, and waits in the queue.

use std::collections::{HashMap, HashSet};

use nv_api::Task;
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::Value;

use crate::feed::{remove_subtree, ACCOUNT_CURSOR};
use crate::{from_json, redacted_for_store, to_json, NodeKind, Result, Store, TaskOp, TreeOp};

/// Fields of a create that a later edit of the same record may correct.
fn create_fields(kind: Option<NodeKind>) -> &'static [&'static str] {
    match kind {
        Some(NodeKind::Notebook) => &["name", "color"],
        Some(NodeKind::Section) => &["name", "color", "notebookId", "parentId"],
        Some(NodeKind::Page) => &["title", "sectionId"],
        None => &[
            "title",
            "description",
            "dueDate",
            "priority",
            "pageId",
            "parentId",
            "dueTime",
            "recurrence",
            "reminderAt",
            "assigneeId",
            "teamId",
            "tagIds",
            "audience",
        ],
    }
}

fn strings(tx: &Transaction, sql: &str, p: impl rusqlite::Params) -> Result<Vec<String>> {
    let mut st = tx.prepare(sql)?;
    let rows = st.query_map(p, |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Records with queued changes, as the change feed needs to tell them.
pub(crate) struct Pending {
    /// Changes other than a create still to be sent: the local state is newer than the feed's.
    waiting: HashSet<String>,
    /// Made here, and the server hasn't said it has them.
    created: HashSet<String>,
}

impl Pending {
    fn of(tx: &Transaction, table: &str, id: &str) -> Result<Pending> {
        Ok(Pending {
            waiting: strings(
                tx,
                &format!(
                    "SELECT DISTINCT {id} FROM {table}
                     WHERE json_extract(op, '$.op') <> 'create'
                       AND json_extract(op, '$._refused') IS NULL"
                ),
                [],
            )?
            .into_iter()
            .collect(),
            created: strings(
                tx,
                &format!(
                    "SELECT DISTINCT {id} FROM {table} WHERE json_extract(op, '$.op') = 'create'"
                ),
                [],
            )?
            .into_iter()
            .collect(),
        })
    }
    pub(crate) fn tasks(tx: &Transaction) -> Result<Pending> {
        Pending::of(tx, "task_ops", "task_id")
    }
    pub(crate) fn nodes(tx: &Transaction) -> Result<Pending> {
        Pending::of(tx, "tree_ops", "node_id")
    }
    /// Whether a feed entry must leave the local record alone. A page that has become locked
    /// never waits: its text has to leave the device.
    pub(crate) fn skips(&self, id: &str, remove: bool, data: Option<&Value>) -> bool {
        if !remove && data.is_some_and(|d| d["locked"] == true && d.get("sectionId").is_some()) {
            return false;
        }
        self.waiting.contains(id) || (remove && self.created.contains(id))
    }
}

/// A stored node row, kept over a full replace of its workspace's tree.
pub(crate) struct KeptNode {
    kind: String,
    id: String,
    ord: i64,
    locked: i64,
    json: String,
}

/// What a full replace of a workspace's tree must not lose.
#[derive(Default)]
pub(crate) struct KeptNodes {
    /// Made here and still queued, and everything they are in.
    made: Vec<KeptNode>,
    /// Changed here, the change still to be sent.
    changed: Vec<KeptNode>,
    /// Deleted here, the delete still to be sent.
    deleted: Vec<(String, String)>,
}

/// Ids of the nodes made here and still queued, with the sections and notebook they are in.
pub(crate) fn made_here(tx: &Transaction, workspace_id: &str) -> Result<HashSet<String>> {
    let mut keep: Vec<String> = strings(
        tx,
        "SELECT DISTINCT node_id FROM tree_ops
         WHERE workspace_id = ?1 AND json_extract(op, '$.op') = 'create'",
        [workspace_id],
    )?;
    let mut seen: HashSet<String> = keep.iter().cloned().collect();
    let mut parents = tx.prepare(
        "SELECT json_extract(json, '$.sectionId'), json_extract(json, '$.parentId'),
                json_extract(json, '$.notebookId')
         FROM nodes WHERE workspace_id = ?1 AND id = ?2 AND kind IN ('page', 'section')",
    )?;
    while let Some(id) = keep.pop() {
        let up: Option<[Option<String>; 3]> = parents
            .query_row(params![workspace_id, id], |r| {
                Ok([r.get(0)?, r.get(1)?, r.get(2)?])
            })
            .optional()?;
        for p in up.into_iter().flatten().flatten() {
            if seen.insert(p.clone()) {
                keep.push(p);
            }
        }
    }
    Ok(seen)
}

/// Read what `KeptNodes` names, before the workspace's nodes are deleted.
pub(crate) fn kept_nodes(tx: &Transaction, workspace_id: &str) -> Result<KeptNodes> {
    let mut out = KeptNodes::default();
    let mut waiting: HashMap<(String, String), bool> = HashMap::new();
    {
        let mut st = tx.prepare(
            "SELECT kind, node_id, json_extract(op, '$.op') FROM tree_ops
             WHERE workspace_id = ?1 AND json_extract(op, '$._refused') IS NULL ORDER BY seq",
        )?;
        let rows = st.query_map([workspace_id], |r| {
            Ok(((r.get(0)?, r.get(1)?), r.get::<_, String>(2)?))
        })?;
        for row in rows {
            let (key, op) = row?;
            waiting.insert(key, op == "delete");
        }
    }
    let made = made_here(tx, workspace_id)?;
    if made.is_empty() && waiting.is_empty() {
        return Ok(out);
    }
    let mut st = tx.prepare(
        "SELECT kind, id, ord, locked, json FROM nodes
         WHERE workspace_id = ?1 AND kind IN ('notebook', 'section', 'page')",
    )?;
    let rows = st.query_map([workspace_id], |r| {
        Ok(KeptNode {
            kind: r.get(0)?,
            id: r.get(1)?,
            ord: r.get(2)?,
            locked: r.get(3)?,
            json: r.get(4)?,
        })
    })?;
    for n in rows {
        let n = n?;
        if made.contains(&n.id) {
            out.made.push(n);
        } else if waiting.contains_key(&(n.kind.clone(), n.id.clone())) {
            out.changed.push(n);
        }
    }
    out.deleted = waiting
        .into_iter()
        .filter_map(|(key, deleted)| deleted.then_some(key))
        .collect();
    Ok(out)
}

impl KeptNodes {
    /// Put them back over the server's tree (call before documents of missing pages are pruned).
    /// The server's word stands for a page it shows locked.
    pub(crate) fn put_back(&self, tx: &Transaction, workspace_id: &str) -> Result<()> {
        for n in &self.made {
            tx.execute(
                "INSERT OR IGNORE INTO nodes (kind, id, workspace_id, ord, locked, json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![n.kind, n.id, workspace_id, n.ord, n.locked, n.json],
            )?;
        }
        for n in &self.changed {
            tx.execute(
                "UPDATE nodes SET json = ?4
                 WHERE kind = ?1 AND id = ?2 AND workspace_id = ?3 AND locked = 0",
                params![n.kind, n.id, workspace_id, n.json],
            )?;
        }
        for (kind, id) in &self.deleted {
            match kind.as_str() {
                "page" => {
                    tx.execute("DELETE FROM nodes WHERE kind = 'page' AND id = ?1", [id])?;
                }
                k => {
                    remove_subtree(tx, workspace_id, k, id, &made_here(tx, workspace_id)?)?;
                }
            }
        }
        Ok(())
    }
}

/// Tasks made here and still queued (creates, and the local copies of a duplicate), read before
/// the workspace's tasks are replaced.
pub(crate) fn kept_tasks(tx: &Transaction, workspace_id: &str) -> Result<Vec<Task>> {
    strings(
        tx,
        "SELECT json FROM tasks WHERE workspace_id = ?1 AND id IN (
             SELECT task_id FROM task_ops
                 WHERE workspace_id = ?1 AND json_extract(op, '$.op') = 'create'
             UNION
             SELECT json_extract(c.value, '$[1]') FROM task_ops, json_each(op, '$.copies') c
                 WHERE workspace_id = ?1 AND json_extract(op, '$.op') = 'duplicate')
         ORDER BY ord",
        [workspace_id],
    )?
    .iter()
    .map(|j| from_json(j))
    .collect()
}

/// Put `kept_tasks` back after the server's list (`from`: the first free place in it).
pub(crate) fn put_back_tasks(
    tx: &Transaction,
    workspace_id: &str,
    kept: &[Task],
    from: usize,
) -> Result<()> {
    for (i, t) in kept.iter().enumerate() {
        let json = match redacted_for_store(tx, t)? {
            Some(r) => to_json(&r)?,
            None => to_json(t)?,
        };
        tx.execute(
            "INSERT OR IGNORE INTO tasks (workspace_id, id, ord, json) VALUES (?1, ?2, ?3, ?4)",
            params![workspace_id, t.id, (from + i) as i64, json],
        )?;
    }
    Ok(())
}

/// The user edited a record whose create is parked: put the new values in the create (they may
/// be what the server wants) and let it be sent again.
pub(crate) fn correct_create(
    tx: &Transaction,
    kind: Option<NodeKind>,
    id: &str,
    patch: &Value,
) -> Result<()> {
    let (table, col, body) = match kind {
        Some(_) => ("tree_ops", "node_id", "body"),
        None => ("task_ops", "task_id", "task"),
    };
    let found: Option<(i64, String)> = tx
        .query_row(
            &format!(
                "SELECT seq, op FROM {table} WHERE {col} = ?1
                   AND json_extract(op, '$.op') = 'create'
                   AND json_extract(op, '$._refused') IS NOT NULL"
            ),
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((seq, op)) = found else {
        return Ok(());
    };
    let mut op: Value = from_json(&op)?;
    if let Some(o) = op.as_object_mut() {
        o.remove("_refused");
    }
    let mut corrected = op.clone();
    if let (Some(to), Some(from)) = (corrected[body].as_object_mut(), patch.as_object()) {
        for k in create_fields(kind) {
            match from.get(*k) {
                Some(Value::Null) => {
                    to.remove(*k);
                }
                Some(v) => {
                    to.insert((*k).to_string(), v.clone());
                }
                None => {}
            }
        }
    }
    // Never write a change this app couldn't read back.
    let readable = match kind {
        Some(_) => serde_json::from_value::<TreeOp>(corrected.clone()).is_ok(),
        None => serde_json::from_value::<TaskOp>(corrected.clone()).is_ok(),
    };
    let op = if readable { corrected } else { op };
    tx.execute(
        &format!("UPDATE {table} SET op = ?2 WHERE seq = ?1"),
        params![seq, to_json(&op)?],
    )?;
    if kind.is_none() {
        tx.execute(
            "UPDATE task_ops SET page_id = json_extract(op, '$.task.pageId') WHERE seq = ?1",
            [seq],
        )?;
    }
    Ok(())
}

/// The server took a change of a record: older parked ones of the same kind must not be sent
/// again over it. `before`: only changes queued before this one (none: all).
fn supersede(
    tx: &Transaction,
    table: &str,
    col: &str,
    id: &str,
    before: Option<i64>,
    op: &Value,
) -> Result<()> {
    let parked: Vec<(i64, String)> = {
        let mut st = tx.prepare(&format!(
            "SELECT seq, op FROM {table} WHERE {col} = ?1 AND (?2 IS NULL OR seq < ?2)
               AND json_extract(op, '$._refused') IS NOT NULL
               AND json_extract(op, '$.op') <> 'create'"
        ))?;
        let rows = st.query_map(params![id, before], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let name = op["op"].as_str().unwrap_or_default();
    for (seq, json) in parked {
        let mut old: Value = from_json(&json)?;
        let same = old["op"] == op["op"];
        let gone = match name {
            "delete" => true,
            "update" if same => {
                if let (Some(o), Some(n)) = (old["patch"].as_object_mut(), op["patch"].as_object())
                {
                    o.retain(|k, _| !n.contains_key(k));
                }
                let empty = old["patch"].as_object().is_none_or(|o| o.is_empty());
                if !empty {
                    tx.execute(
                        &format!("UPDATE {table} SET op = ?2 WHERE seq = ?1"),
                        params![seq, to_json(&old)?],
                    )?;
                }
                empty
            }
            "notes" => same,
            "move" => same && old["ids"] == op["ids"],
            _ => false,
        };
        if gone {
            tx.execute(&format!("DELETE FROM {table} WHERE seq = ?1"), [seq])?;
        }
    }
    Ok(())
}

/// Forget a node made here that the server never took, with everything made in it.
fn discard_made_node(tx: &Transaction, id: &str) -> Result<()> {
    let mut todo = vec![id.to_string()];
    let mut all: Vec<String> = Vec::new();
    while let Some(id) = todo.pop() {
        todo.extend(strings(
            tx,
            "SELECT node_id FROM tree_ops WHERE node_id <> ?1
               AND json_extract(op, '$.op') = 'create' AND instr(op, ?1) > 0",
            [&id],
        )?);
        if !all.contains(&id) {
            all.push(id);
        }
        todo.retain(|t| !all.contains(t));
    }
    for id in &all {
        tx.execute(
            "DELETE FROM tree_ops WHERE node_id = ?1 OR instr(op, ?1) > 0",
            [id],
        )?;
        tx.execute("DELETE FROM nodes WHERE id = ?1", [id])?;
        tx.execute("DELETE FROM page_docs WHERE page_id = ?1", [id])?;
        tx.execute("DELETE FROM outbox WHERE page_id = ?1", [id])?;
        // Tasks outlive their page, as when the server deletes one: new ones are made without it.
        tx.execute(
            "UPDATE task_ops SET page_id = NULL,
                 op = json_remove(op, '$.task.pageId', '$._refused')
             WHERE json_extract(op, '$.op') = 'create' AND json_extract(op, '$.task.pageId') = ?1",
            [id],
        )?;
        tx.execute(
            "UPDATE task_ops SET page_id = NULL WHERE page_id = ?1 AND instr(op, ?1) = 0",
            [id],
        )?;
        tx.execute("DELETE FROM task_ops WHERE instr(op, ?1) > 0", [id])?;
        tx.execute(
            "UPDATE tasks SET json = json_set(json, '$.pageId', NULL)
             WHERE json_extract(json, '$.pageId') = ?1",
            [id],
        )?;
    }
    Ok(())
}

/// Forget a task made here that the server never took, with the subtasks made under it.
fn discard_made_task(tx: &Transaction, id: &str) -> Result<()> {
    let mut todo = vec![id.to_string()];
    let mut all: Vec<String> = Vec::new();
    while let Some(id) = todo.pop() {
        if all.contains(&id) {
            continue;
        }
        todo.extend(strings(
            tx,
            "SELECT task_id FROM task_ops WHERE json_extract(op, '$.op') = 'create'
               AND json_extract(op, '$.task.parentId') = ?1",
            [&id],
        )?);
        all.push(id);
    }
    for id in &all {
        tx.execute("DELETE FROM task_ops WHERE task_id = ?1", [id])?;
        tx.execute("DELETE FROM tasks WHERE id = ?1", [id])?;
    }
    Ok(())
}

/// Give up the parked creates among `ids` (the user deleted what they are in).
pub(crate) fn discard_parked_nodes(tx: &Transaction, ids: &[String]) -> Result<()> {
    for id in ids {
        if parked_create(tx, "tree_ops", "node_id", id)? {
            discard_made_node(tx, id)?;
        }
    }
    Ok(())
}

fn parked_create(tx: &Transaction, table: &str, col: &str, id: &str) -> Result<bool> {
    Ok(tx
        .query_row(
            &format!(
                "SELECT 1 FROM {table} WHERE {col} = ?1 AND json_extract(op, '$.op') = 'create'
                   AND json_extract(op, '$._refused') IS NOT NULL"
            ),
            [id],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

impl Store {
    /// The server refused this tree change (`reason`, for the user): keep it, but don't send it
    /// again until `retry_refused` or a new edit of the node.
    pub fn park_tree_op(&self, seq: i64, reason: &str) -> Result<()> {
        self.park("tree_ops", seq, reason)
    }

    /// The server refused this task change: as `park_tree_op`.
    pub fn park_task_op(&self, seq: i64, reason: &str) -> Result<()> {
        self.park("task_ops", seq, reason)
    }

    fn park(&self, table: &str, seq: i64, reason: &str) -> Result<()> {
        self.write(|tx| {
            tx.execute(
                &format!("UPDATE {table} SET op = json_set(op, '$._refused', ?2) WHERE seq = ?1"),
                params![seq, reason],
            )?;
            // The feed skipped this record while its change waited: what the server has comes
            // back with a full fetch. A create skipped nothing.
            let ws: Option<String> = tx
                .query_row(
                    &format!(
                        "SELECT workspace_id FROM {table}
                         WHERE seq = ?1 AND json_extract(op, '$.op') <> 'create'"
                    ),
                    [seq],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(ws) = ws {
                tx.execute("DELETE FROM feed WHERE workspace_id = ?1", [ws])?;
                tx.execute("DELETE FROM meta WHERE key = ?1", [ACCOUNT_CURSOR])?;
            }
            Ok(())
        })
    }

    /// Let parked changes be sent again: all of them (the user asked), or only the creates, which
    /// can't overwrite anything. Page edits the server refused (`parked.rs`) are tried again either
    /// way: they are merged in (Yjs), not written over anything. Returns how many.
    pub fn retry_refused(&self, creates_only: bool) -> Result<u32> {
        self.write(|tx| {
            let mut n = crate::parked::unpark(tx)? as usize;
            for table in ["tree_ops", "task_ops"] {
                n += tx.execute(
                    &format!(
                        "UPDATE {table} SET op = json_remove(op, '$._refused')
                         WHERE json_extract(op, '$._refused') IS NOT NULL
                           AND (?1 = 0 OR json_extract(op, '$.op') = 'create')"
                    ),
                    [creates_only as i64],
                )?;
            }
            Ok(n as u32)
        })
    }

    /// Give up a queued tree change for good. A create goes with the node and everything made in
    /// it. False when it isn't queued.
    pub fn discard_tree_op(&self, seq: i64) -> Result<bool> {
        self.write(|tx| {
            let found: Option<(String, String)> = tx
                .query_row(
                    "SELECT node_id, json_extract(op, '$.op') FROM tree_ops WHERE seq = ?1",
                    [seq],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((id, op)) = found else {
                return Ok(false);
            };
            if op == "create" {
                discard_made_node(tx, &id)?;
            }
            tx.execute("DELETE FROM tree_ops WHERE seq = ?1", [seq])?;
            Ok(true)
        })
    }

    /// Give up a queued task change for good: a create with its task, a duplicate with its
    /// copies. False when it isn't queued.
    pub fn discard_task_op(&self, seq: i64) -> Result<bool> {
        self.write(|tx| {
            let found: Option<(String, String)> = tx
                .query_row(
                    "SELECT task_id, op FROM task_ops WHERE seq = ?1",
                    [seq],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((id, op)) = found else {
                return Ok(false);
            };
            match from_json::<TaskOp>(&op) {
                Ok(TaskOp::Create { .. }) => discard_made_task(tx, &id)?,
                Ok(TaskOp::Duplicate { copies, .. }) => {
                    for (_, copy) in &copies {
                        discard_made_task(tx, copy)?;
                    }
                }
                _ => {}
            }
            tx.execute("DELETE FROM task_ops WHERE seq = ?1", [seq])?;
            Ok(true)
        })
    }

    /// The user deleted a node: when the server refused its create there is nothing to delete
    /// there, so forget it here. False (and nothing done) for any other node.
    pub fn discard_refused_node(&self, id: &str) -> Result<bool> {
        self.write(|tx| {
            let parked = parked_create(tx, "tree_ops", "node_id", id)?;
            if parked {
                discard_made_node(tx, id)?;
            }
            Ok(parked)
        })
    }

    /// As `discard_refused_node`, for a task.
    pub fn discard_refused_task(&self, id: &str) -> Result<bool> {
        self.write(|tx| {
            let parked = parked_create(tx, "task_ops", "task_id", id)?;
            if parked {
                discard_made_task(tx, id)?;
            }
            Ok(parked)
        })
    }

    /// The server took this tree change: parked older ones it replaces are dropped, so a retry
    /// can't undo it.
    pub fn supersede_tree(&self, node_id: &str, seq: i64, op: &TreeOp) -> Result<()> {
        let op = serde_json::to_value(op)?;
        self.write(|tx| supersede(tx, "tree_ops", "node_id", node_id, Some(seq), &op))
    }

    /// As `supersede_tree`, for a task change (`seq` none: it was sent without being queued).
    pub fn supersede_task(&self, task_id: &str, seq: Option<i64>, op: &TaskOp) -> Result<()> {
        let op = serde_json::to_value(op)?;
        self.write(|tx| supersede(tx, "task_ops", "task_id", task_id, seq, &op))
    }
}
