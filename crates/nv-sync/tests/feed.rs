//! The change-feed client (`nv_sync::feed`) against a fake server that keeps records and a
//! "last modified" index the way server/changes.ts does (coalesced entries, global positions,
//! an epoch, a floor, `reconcile` on access changes).

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex};

use nv_api::{NewTask, Notebook, PageMeta, Section, Task, Tree};
use nv_store::{
    ChangeEntry, ChangeKind, ChangeOp, ChangesPage, NodeKind, QueuedTreeOp, Store, TaskOp, TreeOp,
};
use nv_sync::{FeedError, FeedServer, FeedSync, SentNode, SentTask};
use serde_json::{json, Value};

const WS: &str = "w1";

#[derive(Default)]
struct Db {
    epoch: String,
    seq: i64,
    floor: i64,
    next_id: u32,
    notebooks: BTreeMap<String, Notebook>,
    sections: BTreeMap<String, Section>,
    pages: BTreeMap<String, PageMeta>,
    tasks: BTreeMap<String, Task>,
    /// (kind, id) → (seq, gone). "access" entries make the range `reconcile`.
    log: BTreeMap<(String, String), (i64, bool)>,
    offline: bool,
    member: bool,
    no_feed: bool,
    refuse: HashSet<String>,
    /// Changes to these are done, but the answer can't be read.
    garble: HashSet<String>,
    /// Creates keep the client's id (`"clientIds"`).
    client_ids: bool,
    unauthorized: bool,
    calls: Vec<String>,
}

#[derive(Clone)]
struct Fake(Arc<Mutex<Db>>);

fn task(id: &str, title: &str, page: Option<&str>) -> Task {
    serde_json::from_value(json!({
        "id": id, "workspaceId": WS, "title": title, "pageId": page,
    }))
    .unwrap()
}

impl Fake {
    fn new() -> Fake {
        Fake(Arc::new(Mutex::new(Db {
            epoch: "e1".into(),
            member: true,
            ..Db::default()
        })))
    }
    fn db(&self) -> std::sync::MutexGuard<'_, Db> {
        self.0.lock().unwrap()
    }
    fn touch(db: &mut Db, kind: &str, id: &str, gone: bool) {
        db.seq += 1;
        let s = db.seq;
        db.log.insert((kind.into(), id.into()), (s, gone));
    }
    fn notebook(&self, id: &str, name: &str) {
        let mut db = self.db();
        db.notebooks.insert(
            id.into(),
            Notebook {
                id: id.into(),
                workspace_id: WS.into(),
                name: name.into(),
                color: "#000".into(),
                visibility: "shared".into(),
                created_by: "u1".into(),
                position: 1.0,
            },
        );
        Self::touch(&mut db, "notebook", id, false);
    }
    fn section(&self, id: &str, notebook: &str, parent: Option<&str>) {
        let mut db = self.db();
        db.sections.insert(
            id.into(),
            Section {
                id: id.into(),
                notebook_id: notebook.into(),
                parent_id: parent.map(Into::into),
                name: format!("Section {id}"),
                color: "#111".into(),
                position: 1.0,
                default_template_id: None,
                no_default_template: false,
            },
        );
        Self::touch(&mut db, "section", id, false);
    }
    fn page(&self, id: &str, section: &str, title: &str, locked: bool) {
        let mut db = self.db();
        db.pages.insert(
            id.into(),
            PageMeta {
                id: id.into(),
                section_id: section.into(),
                title: title.into(),
                icon: None,
                kind: "canvas".into(),
                position: 1.0,
                updated_at: "2026-12-01".into(),
                updated_by: None,
                locked,
            },
        );
        Self::touch(&mut db, "page", id, false);
    }
    fn task(&self, t: Task) {
        let mut db = self.db();
        let id = t.id.clone();
        db.tasks.insert(id.clone(), t);
        Self::touch(&mut db, "task", &id, false);
    }
    fn remove(&self, kind: &str, id: &str) {
        let mut db = self.db();
        match kind {
            "notebook" => {
                db.notebooks.remove(id);
            }
            "section" => {
                db.sections.remove(id);
            }
            "page" => {
                db.pages.remove(id);
            }
            _ => {
                db.tasks.remove(id);
            }
        }
        Self::touch(&mut db, kind, id, true);
    }
    fn access_changed(&self) {
        let mut db = self.db();
        Self::touch(&mut db, "access", "*", false);
    }
    fn set(&self, f: impl FnOnce(&mut Db)) {
        f(&mut self.db());
    }
    fn calls(&self) -> Vec<String> {
        std::mem::take(&mut self.db().calls)
    }
    fn data(db: &Db, kind: &str, id: &str) -> Option<Value> {
        match kind {
            "notebook" => db
                .notebooks
                .get(id)
                .map(|v| serde_json::to_value(v).unwrap()),
            "section" => db
                .sections
                .get(id)
                .map(|v| serde_json::to_value(v).unwrap()),
            "page" => db.pages.get(id).map(|v| serde_json::to_value(v).unwrap()),
            _ => db.tasks.get(id).map(|v| serde_json::to_value(v).unwrap()),
        }
    }
    fn up(db: &Db) -> Result<(), FeedError> {
        if db.offline {
            Err(FeedError::Offline("down".into()))
        } else {
            Ok(())
        }
    }
}

impl Fake {
    /// What the server does with a task change, before its answer travels back.
    fn do_task_op(&self, id: &str, op: &TaskOp) -> Result<SentTask, FeedError> {
        let mut db = self.db();
        db.calls.push(format!("send task {id}"));
        Self::up(&db)?;
        if db.refuse.contains(id) {
            return Err(FeedError::Refused {
                status: 403,
                message: "no".into(),
            });
        }
        drop(db);
        match op {
            TaskOp::Create { task: t } => {
                let made = task(id, &t.title, t.page_id.as_deref());
                self.task(made.clone());
                Ok(SentTask::Task(Box::new(made)))
            }
            TaskOp::Update { patch } => {
                let mut t = self
                    .db()
                    .tasks
                    .get(id)
                    .cloned()
                    .ok_or(FeedError::NotFound)?;
                if let Some(title) = patch.get("title").and_then(Value::as_str) {
                    t.title = title.into();
                }
                self.task(t.clone());
                Ok(SentTask::Task(Box::new(t)))
            }
            TaskOp::Delete => {
                self.remove("task", id);
                Ok(SentTask::Deleted)
            }
            // A duplicate: the server names the copies.
            TaskOp::Duplicate { copies, .. } => {
                let made: Vec<_> = copies
                    .iter()
                    .map(|(o, l)| (l.clone(), format!("s-{o}")))
                    .collect();
                let tasks = made
                    .iter()
                    .map(|(_, s)| task(s, "copy", None))
                    .collect::<Vec<_>>();
                for t in &tasks {
                    self.task(t.clone());
                }
                Ok(SentTask::Placed {
                    tasks,
                    gone: copies.iter().map(|(_, l)| l.clone()).collect(),
                    remap: made,
                })
            }
            _ => Ok(SentTask::Placed {
                tasks: vec![],
                gone: vec![],
                remap: vec![],
            }),
        }
    }
}

impl FeedServer for Fake {
    fn has_feed(&self) -> Result<bool, FeedError> {
        let db = self.db();
        Self::up(&db)?;
        Ok(!db.no_feed)
    }

    fn changes(&self, ws: &str, since: &str, limit: u32) -> Result<ChangesPage, FeedError> {
        let mut db = self.db();
        db.calls.push(format!("changes {since}"));
        Self::up(&db)?;
        if ws != WS || !db.member {
            return Err(FeedError::NotFound);
        }
        let head = format!("{}.{}", db.epoch, db.seq);
        if since == "head" {
            return Ok(ChangesPage {
                cursor: head,
                has_more: false,
                reconcile: false,
                changes: vec![],
            });
        }
        let (epoch, pos) = since.split_once('.').ok_or(FeedError::CursorInvalid)?;
        let pos: i64 = pos.parse().map_err(|_| FeedError::CursorInvalid)?;
        if epoch != db.epoch || pos > db.seq {
            return Err(FeedError::CursorGone("epoch_changed".into()));
        }
        if pos < db.floor {
            return Err(FeedError::CursorGone("cursor_too_old".into()));
        }
        let mut rows: Vec<(i64, String, String, bool)> = db
            .log
            .iter()
            .filter(|(_, (s, _))| *s > pos)
            .map(|((k, i), (s, g))| (*s, k.clone(), i.clone(), *g))
            .collect();
        rows.sort();
        let has_more = rows.len() > limit as usize;
        rows.truncate(limit as usize);
        let cursor_pos = if has_more {
            rows.last().map_or(pos, |r| r.0)
        } else {
            db.seq
        };
        let mut reconcile = false;
        let mut changes = Vec::new();
        for (seq, kind, id, gone) in rows {
            if kind == "access" {
                reconcile = true;
                continue;
            }
            let k: ChangeKind = serde_json::from_value(json!(kind)).unwrap();
            let data = if gone {
                None
            } else {
                Self::data(&db, &kind, &id)
            };
            changes.push(ChangeEntry {
                seq,
                kind: k,
                id,
                op: if data.is_some() {
                    ChangeOp::Upsert
                } else {
                    ChangeOp::Remove
                },
                data,
            });
        }
        Ok(ChangesPage {
            cursor: format!("{}.{cursor_pos}", db.epoch),
            has_more,
            reconcile,
            changes,
        })
    }

    fn tree(&self, _ws: &str) -> Result<Tree, FeedError> {
        let mut db = self.db();
        db.calls.push("tree".into());
        Self::up(&db)?;
        Ok(Tree {
            notebooks: db.notebooks.values().cloned().collect(),
            sections: db.sections.values().cloned().collect(),
            pages: db.pages.values().cloned().collect(),
            trashed_pages: vec![],
        })
    }

    fn tasks(&self, _ws: &str) -> Result<Vec<Task>, FeedError> {
        let mut db = self.db();
        db.calls.push("tasks".into());
        Self::up(&db)?;
        Ok(db.tasks.values().cloned().collect())
    }

    fn creates_are_idempotent(&self) -> Result<bool, FeedError> {
        Ok(self.db().client_ids)
    }

    fn send_task_op(&self, _ws: &str, id: &str, op: &TaskOp) -> Result<SentTask, FeedError> {
        let garbled = self.db().garble.remove(id);
        let answer = self.do_task_op(id, op)?;
        if garbled {
            return Err(FeedError::Other("unreadable".into()));
        }
        Ok(answer)
    }

    fn send_tree_op(&self, q: &QueuedTreeOp) -> Result<SentNode, FeedError> {
        if self.db().garble.remove(&q.node_id) {
            self.send_tree_op(q)?;
            return Err(FeedError::Other("unreadable".into()));
        }
        let mut db = self.db();
        db.calls
            .push(format!("send {} {}", q.kind.as_str(), q.node_id));
        Self::up(&db)?;
        if db.unauthorized {
            return Err(FeedError::Refused {
                status: 401,
                message: "session ended".into(),
            });
        }
        if db.refuse.contains(&q.node_id) {
            return Err(FeedError::Refused {
                status: 403,
                message: "no".into(),
            });
        }
        let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        match &q.op {
            TreeOp::Create { body } => {
                // The server picks the id, unless it takes the client's.
                db.next_id += 1;
                let id = if db.client_ids {
                    q.node_id.clone()
                } else {
                    format!("srv-{}", db.next_id)
                };
                drop(db);
                Ok(match q.kind {
                    NodeKind::Notebook => {
                        self.notebook(&id, &s(body, "name"));
                        SentNode::Notebook(self.db().notebooks[&id].clone())
                    }
                    NodeKind::Section => {
                        self.section(&id, &s(body, "notebookId"), None);
                        SentNode::Section(self.db().sections[&id].clone())
                    }
                    NodeKind::Page => {
                        self.page(&id, &s(body, "sectionId"), &s(body, "title"), false);
                        SentNode::Page(self.db().pages[&id].clone())
                    }
                })
            }
            TreeOp::Update { patch } | TreeOp::Move { body: patch } => {
                drop(db);
                if q.kind == NodeKind::Page {
                    let p = self.db().pages.get(&q.node_id).cloned();
                    let mut p = p.ok_or(FeedError::NotFound)?;
                    if let Some(t) = patch.get("title").and_then(Value::as_str) {
                        p.title = t.into();
                    }
                    if let Some(t) = patch.get("sectionId").and_then(Value::as_str) {
                        p.section_id = t.into();
                    }
                    self.page(&p.id, &p.section_id, &p.title, p.locked);
                    return Ok(SentNode::Page(p));
                }
                Ok(SentNode::Done)
            }
            TreeOp::Delete { .. } => {
                drop(db);
                self.remove(q.kind.as_str(), &q.node_id);
                Ok(SentNode::Done)
            }
        }
    }
}

fn seeded() -> (Fake, FeedSync<Fake>) {
    let fake = Fake::new();
    fake.notebook("nb1", "Work");
    fake.section("s1", "nb1", None);
    fake.section("s2", "nb1", Some("s1"));
    fake.page("p1", "s1", "Plan", false);
    fake.page("p2", "s2", "Notes", false);
    fake.task(task("t1", "Write report", Some("p1")));
    let store = Arc::new(Store::open_in_memory().unwrap());
    let sync = FeedSync::new(store, fake.clone());
    (fake, sync)
}

fn titles(store: &Store) -> Vec<String> {
    let mut t: Vec<String> = store
        .tasks(WS)
        .unwrap()
        .unwrap_or_default()
        .into_iter()
        .map(|t| t.title)
        .collect();
    t.sort();
    t
}

#[test]
fn bootstrap_then_incremental_pull() {
    let (fake, sync) = seeded();
    let r = sync.sync(WS).unwrap();
    assert!(r.resynced && !r.legacy);
    // head first, then the full fetch, then a pull from the kept cursor.
    assert_eq!(
        fake.calls(),
        ["changes head", "tree", "tasks", "changes e1.6"]
    );
    let store = sync.store();
    assert_eq!(store.tree(WS).unwrap().unwrap().pages.len(), 2);
    assert_eq!(titles(store), ["Write report"]);
    assert_eq!(store.feed_cursor(WS).unwrap().as_deref(), Some("e1.6"));

    fake.page("p1", "s1", "Plan v2", false);
    fake.task(task("t2", "Call Sam", None));
    let r = sync.sync(WS).unwrap();
    assert!(!r.resynced);
    assert_eq!(r.applied.applied, 2);
    assert!(r.tree_changed() && r.tasks_changed());
    assert_eq!(r.applied.pages, ["p1"]);
    assert_eq!(fake.calls(), ["changes e1.6"]);
    let tree = store.tree(WS).unwrap().unwrap();
    assert!(tree.pages.iter().any(|p| p.title == "Plan v2"));
    assert_eq!(titles(store), ["Call Sam", "Write report"]);
    assert_eq!(store.feed_cursor(WS).unwrap().as_deref(), Some("e1.8"));

    // Nothing new: one call, nothing changed.
    let r = sync.sync(WS).unwrap();
    assert!(!r.tree_changed() && !r.tasks_changed());
}

#[test]
fn pages_through_has_more() {
    let (fake, sync) = seeded();
    let sync = sync.with_limit(2);
    sync.sync(WS).unwrap();
    fake.calls();
    for i in 0..5 {
        fake.task(task(&format!("n{i}"), &format!("New {i}"), None));
    }
    let r = sync.sync(WS).unwrap();
    assert_eq!(r.pages_pulled, 3);
    assert_eq!(r.applied.applied, 5);
    assert_eq!(titles(sync.store()).len(), 6);
    assert_eq!(
        fake.calls(),
        ["changes e1.6", "changes e1.8", "changes e1.10"]
    );
}

#[test]
fn removes_cascade_and_drop_documents() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    assert!(store.put_page_doc("p2", b"doc").unwrap());
    // The section s1 goes (with its sub-section s2 and both pages), and the task.
    fake.remove("section", "s1");
    fake.remove("task", "t1");
    let r = sync.sync(WS).unwrap();
    let mut removed = r.applied.removed_pages.clone();
    removed.sort();
    assert_eq!(removed, ["p1", "p2"]);
    let tree = store.tree(WS).unwrap().unwrap();
    assert!(tree.sections.is_empty() && tree.pages.is_empty());
    assert_eq!(tree.notebooks.len(), 1);
    assert!(store.page_doc("p2").unwrap().is_none());
    assert!(titles(store).is_empty());

    fake.remove("notebook", "nb1");
    sync.sync(WS).unwrap();
    assert!(store.tree(WS).unwrap().unwrap().notebooks.is_empty());
}

#[test]
fn locked_page_entry_drops_document_and_redacts_tasks() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    assert!(store.put_page_doc("p1", b"secret").unwrap());
    fake.page("p1", "s1", "Plan", true);
    let r = sync.sync(WS).unwrap();
    assert_eq!(r.applied.locked_pages, ["p1"]);
    assert!(store.page_doc("p1").unwrap().is_none());
    assert!(store.is_locked("p1").unwrap());
    let t = store.task("t1").unwrap().unwrap();
    assert!(t.locked);
    assert_eq!(t.title, nv_store::LOCKED_TASK_TITLE);
}

#[test]
fn too_old_or_foreign_cursor_resyncs() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    fake.task(task("t2", "Later", None));
    fake.set(|db| db.floor = 100);
    fake.set(|db| db.seq = 100);
    fake.calls();
    let r = sync.sync(WS).unwrap();
    assert!(r.resynced);
    assert_eq!(
        fake.calls(),
        [
            "changes e1.6",
            "changes head",
            "tree",
            "tasks",
            "changes e1.100"
        ]
    );
    assert_eq!(titles(sync.store()), ["Later", "Write report"]);

    // The database was restored from a backup with a new epoch.
    fake.set(|db| db.epoch = "e2".into());
    let r = sync.sync(WS).unwrap();
    assert!(r.resynced);
    assert_eq!(
        sync.store().feed_cursor(WS).unwrap().as_deref(),
        Some("e2.100")
    );
}

#[test]
fn reconcile_refetches_in_full() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    // A private notebook became visible: no entry for its records, only an access change.
    fake.set(|db| {
        db.notebooks.insert(
            "nb2".into(),
            Notebook {
                id: "nb2".into(),
                workspace_id: WS.into(),
                name: "Was private".into(),
                color: "#000".into(),
                visibility: "shared".into(),
                created_by: "u2".into(),
                position: 2.0,
            },
        );
    });
    fake.access_changed();
    fake.calls();
    let r = sync.sync(WS).unwrap();
    assert!(r.resynced);
    assert_eq!(
        fake.calls(),
        [
            "changes e1.6",
            "changes head",
            "tree",
            "tasks",
            "changes e1.7"
        ]
    );
    assert_eq!(sync.store().tree(WS).unwrap().unwrap().notebooks.len(), 2);
}

#[test]
fn not_a_member_forgets_the_workspace() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    assert!(store.put_page_doc("p1", b"doc").unwrap());
    fake.set(|db| db.member = false);
    let r = sync.sync(WS).unwrap();
    assert!(r.forgotten);
    assert!(store.tree(WS).unwrap().is_none());
    assert!(store.tasks(WS).unwrap().is_none());
    assert!(store.feed_cursor(WS).unwrap().is_none());
    assert!(store.page_doc("p1").unwrap().is_none());
}

#[test]
fn offline_edits_are_pushed_on_reconnect_with_server_ids() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store().clone();
    fake.set(|db| db.offline = true);

    // Offline: a new notebook, a section in it, a page in that, a task on the page, an edit.
    let q = |kind, id: &str, op: TreeOp| sync.queue_tree_op(WS, kind, id, &op).unwrap().unwrap();
    q(
        NodeKind::Notebook,
        "local-nb",
        TreeOp::Create {
            body: json!({"name": "Trip"}),
        },
    );
    q(
        NodeKind::Section,
        "local-s",
        TreeOp::Create {
            body: json!({"notebookId": "local-nb", "name": "Days"}),
        },
    );
    q(
        NodeKind::Page,
        "local-p",
        TreeOp::Create {
            body: json!({"sectionId": "local-s", "title": "Day 1"}),
        },
    );
    q(
        NodeKind::Page,
        "p1",
        TreeOp::Update {
            patch: json!({"title": "Plan (offline)"}),
        },
    );
    let new = NewTask {
        id: Some("t9".into()),
        title: "Pack".into(),
        page_id: Some("local-p".into()),
        ..NewTask::default()
    };
    // The task's page isn't in a stored tree yet: queue without the page rule's page id, as the
    // Core would after applying the page locally.
    store
        .queue_task_op(
            WS,
            "t9",
            None,
            &TaskOp::Create {
                task: Box::new(new),
            },
        )
        .unwrap()
        .unwrap();
    store
        .queue_task_op(
            WS,
            "t1",
            Some("p1"),
            &TaskOp::Update {
                patch: json!({"title": "Write report (offline)"}),
            },
        )
        .unwrap()
        .unwrap();

    assert!(matches!(sync.sync(WS), Err(FeedError::Offline(_))));
    assert_eq!(store.tree_ops().unwrap().len(), 4);
    assert_eq!(store.task_ops().unwrap().len(), 2);

    fake.set(|db| db.offline = false);
    let r = sync.sync(WS).unwrap();
    assert_eq!(r.push.sent, 6);
    assert!(r.push.refused.is_empty());
    assert_eq!(
        r.push.remapped,
        [
            ("local-nb".to_string(), "srv-1".to_string()),
            ("local-s".into(), "srv-2".into()),
            ("local-p".into(), "srv-3".into()),
        ]
    );
    assert!(store.tree_ops().unwrap().is_empty() && store.task_ops().unwrap().is_empty());
    let db = fake.db();
    assert_eq!(db.sections["srv-2"].notebook_id, "srv-1");
    assert_eq!(db.pages["srv-3"].section_id, "srv-2");
    assert_eq!(db.pages["p1"].title, "Plan (offline)");
    assert_eq!(db.tasks["t9"].page_id.as_deref(), Some("srv-3"));
    assert_eq!(db.tasks["t1"].title, "Write report (offline)");
    drop(db);
    let tree = store.tree(WS).unwrap().unwrap();
    assert!(tree.notebooks.iter().any(|n| n.id == "srv-1"));
    assert!(tree
        .pages
        .iter()
        .any(|p| p.id == "srv-3" && p.title == "Day 1"));
    assert_eq!(titles(&store), ["Pack", "Write report (offline)"]);
}

#[test]
fn queued_change_wins_over_feed_until_sent() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    // A local edit waits (applied locally); meanwhile the server has another title.
    store
        .queue_task_op(
            WS,
            "t1",
            Some("p1"),
            &TaskOp::Update {
                patch: json!({"title": "Mine"}),
            },
        )
        .unwrap();
    let mut mine = store.task("t1").unwrap().unwrap();
    mine.title = "Mine".into();
    store.put_task(&mine).unwrap();
    fake.task(task("t1", "Theirs", Some("p1")));
    let r = sync.pull(WS).unwrap();
    assert_eq!(r.applied.pending, 1);
    assert_eq!(titles(store), ["Mine"]);
    // Sent: the server takes it (last writer wins there), the next pull agrees.
    let r = sync.sync(WS).unwrap();
    assert_eq!(r.push.sent, 1);
    assert_eq!(titles(store), ["Mine"]);
    assert_eq!(fake.db().tasks["t1"].title, "Mine");
}

#[test]
fn refused_change_is_kept_and_the_servers_record_shown() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    store
        .queue_task_op(
            WS,
            "t1",
            Some("p1"),
            &TaskOp::Update {
                patch: json!({"title": "Not allowed"}),
            },
        )
        .unwrap();
    let mut mine = store.task("t1").unwrap().unwrap();
    mine.title = "Not allowed".into();
    store.put_task(&mine).unwrap();
    fake.set(|db| {
        db.refuse.insert("t1".into());
    });
    fake.calls();
    let r = sync.sync(WS).unwrap();
    assert_eq!(r.push.refused.len(), 1);
    assert!(r.resynced);
    assert_eq!(titles(store), ["Write report"]);
    // The user's change is still here, with the reason, and isn't sent again by itself.
    let ops = store.task_ops().unwrap();
    assert_eq!(ops.len(), 1);
    assert!(ops[0].refused.as_deref().unwrap().contains("no"));
    assert!(matches!(&ops[0].op, TaskOp::Update { patch } if patch["title"] == "Not allowed"));
    fake.calls();
    let r = sync.sync(WS).unwrap();
    assert!(r.push.refused.is_empty() && r.push.waiting == 0);
    assert!(!fake.calls().iter().any(|c| c.starts_with("send")));

    // Allowed now, and asked for: it goes through.
    fake.set(|db| db.refuse.clear());
    assert_eq!(store.retry_refused(false).unwrap(), 1);
    assert_eq!(sync.sync(WS).unwrap().push.sent, 1);
    assert_eq!(titles(store), ["Not allowed"]);
    assert!(store.task_ops().unwrap().is_empty());
}

/// A page made on this device (as the Core does it): in the stored tree, and queued.
fn make_page(store: &Store, id: &str, section: &str, title: &str) {
    store
        .put_page_meta(
            WS,
            &serde_json::from_value(json!({
                "id": id, "sectionId": section, "title": title, "icon": null, "kind": "canvas",
                "position": 9.0, "updatedAt": "2026-12-02", "updatedBy": null, "locked": false,
            }))
            .unwrap(),
        )
        .unwrap();
    store
        .queue_tree_op(
            WS,
            NodeKind::Page,
            id,
            &TreeOp::Create {
                body: json!({"sectionId": section, "title": title}),
            },
        )
        .unwrap();
}

fn page_ids(store: &Store) -> Vec<String> {
    let mut v: Vec<String> = store
        .tree(WS)
        .unwrap()
        .unwrap()
        .pages
        .into_iter()
        .map(|p| p.id)
        .collect();
    v.sort();
    v
}

#[test]
fn a_refused_create_keeps_the_local_page_and_holds_what_is_on_it() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    make_page(store, "local-p", "s1", "Mine");
    store
        .queue_updates("local-p", &[b"typed".to_vec()])
        .unwrap()
        .unwrap();
    let on_it = task("t9", "On it", Some("local-p"));
    store.put_task(&on_it).unwrap();
    let create = TaskOp::Create {
        task: Box::new(NewTask {
            title: "On it".into(),
            page_id: Some("local-p".into()),
            ..NewTask::default()
        }),
    };
    store
        .queue_task_op(WS, "t9", Some("local-p"), &create)
        .unwrap();
    fake.set(|db| {
        db.refuse.insert("local-p".into());
    });
    fake.calls();
    let r = sync.sync(WS).unwrap();
    assert_eq!((r.push.refused.len(), r.push.waiting), (1, 1));
    assert!(!fake.calls().contains(&"send task t9".to_string()));
    // Also after a full refetch: the page, its text and its task are still here.
    sync.resync(WS).unwrap();
    assert_eq!(page_ids(store), ["local-p", "p1", "p2"]);
    assert_eq!(titles(store), ["On it", "Write report"]);
    assert_eq!(store.queued_pages().unwrap(), ["local-p"]);

    // Taken on a retry: the page, then its task, under the server's id.
    fake.set(|db| db.refuse.clear());
    store.retry_refused(true).unwrap();
    let r = sync.sync(WS).unwrap();
    assert_eq!((r.push.sent, r.push.waiting), (2, 0));
    let id = &r.push.remapped[0].1;
    assert!(page_ids(store).contains(id) && page_ids(store).len() == 3);
    assert_eq!(&store.queued_pages().unwrap(), std::slice::from_ref(id));
    assert_eq!(fake.db().tasks["t9"].page_id.as_ref(), Some(id));
}

#[test]
fn an_answer_that_cannot_be_read_keeps_the_change_and_does_not_block_the_rest() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    for (id, title) in [("t1", "New title"), ("t1", "Newer title")] {
        let op = TaskOp::Update {
            patch: json!({ "title": title }),
        };
        store.queue_task_op(WS, id, None, &op).unwrap();
    }
    store
        .queue_tree_op(
            WS,
            NodeKind::Page,
            "p1",
            &TreeOp::Update {
                patch: json!({"title": "Renamed"}),
            },
        )
        .unwrap();
    fake.set(|db| {
        db.garble.insert("t1".into());
    });
    let r = sync.push().unwrap();
    // The page went; both task changes wait, in their order.
    assert_eq!((r.sent, r.waiting, r.unclear.len()), (1, 2, 1));
    assert!(r.refused.is_empty() && !r.offline);
    assert!(store
        .task_ops()
        .unwrap()
        .iter()
        .all(|q| q.refused.is_none()));
    assert_eq!(sync.push().unwrap().sent, 2);
    assert_eq!(fake.db().tasks["t1"].title, "Newer title");
}

#[test]
fn a_create_whose_answer_was_lost_gives_one_page() {
    let (fake, sync) = seeded();
    fake.set(|db| db.client_ids = true);
    sync.sync(WS).unwrap();
    let store = sync.store();
    make_page(store, "local-p", "s1", "Mine");
    fake.set(|db| {
        db.garble.insert("local-p".into());
    });
    let r = sync.push().unwrap();
    assert_eq!((r.sent, r.waiting), (0, 1));
    assert!(fake.db().pages.contains_key("local-p"));
    let r = sync.sync(WS).unwrap();
    assert_eq!((r.push.sent, r.push.waiting), (1, 0));
    assert_eq!(fake.db().pages.len(), 3);
    assert_eq!(page_ids(store), ["local-p", "p1", "p2"]);
}

#[test]
fn an_unclear_create_is_not_repeated_by_itself_where_that_makes_a_second_one() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    make_page(store, "local-p", "s1", "Mine");
    fake.set(|db| {
        db.garble.insert("local-p".into());
    });
    assert_eq!(sync.push().unwrap().refused.len(), 1);
    assert_eq!(sync.push().unwrap(), Default::default());
    assert_eq!(fake.db().pages.len(), 3, "made once");
    assert!(page_ids(store).contains(&"local-p".to_string()));
}

#[test]
fn an_unclear_duplicate_is_not_sent_twice_and_its_copy_stays() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    store.put_task(&task("local-c", "Copy", None)).unwrap();
    let op = TaskOp::Duplicate {
        ids: vec!["t1".into()],
        subtasks: true,
        to: None,
        copies: vec![("t1".into(), "local-c".into())],
    };
    store.queue_task_op(WS, "t1", None, &op).unwrap();
    fake.set(|db| {
        db.refuse.insert("t1".into());
    });
    sync.sync(WS).unwrap();
    fake.calls();
    sync.sync(WS).unwrap();
    assert!(!fake.calls().iter().any(|c| c.starts_with("send")));
    assert_eq!(titles(store), ["Copy", "Write report"]);
}

#[test]
fn an_ended_session_keeps_every_change_waiting() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    make_page(sync.store(), "local-p", "s1", "Mine");
    fake.set(|db| db.unauthorized = true);
    let r = sync.push().unwrap();
    assert!(r.refused.is_empty());
    assert_eq!(r.waiting, 1);
    fake.set(|db| db.unauthorized = false);
    assert_eq!(sync.push().unwrap().sent, 1);
}

#[test]
fn server_without_feed_refetches_in_full() {
    let (fake, sync) = seeded();
    fake.set(|db| db.no_feed = true);
    let r = sync.sync(WS).unwrap();
    assert!(r.legacy && r.resynced);
    assert_eq!(fake.calls(), ["tree", "tasks"]);
    assert!(sync.store().feed_cursor(WS).unwrap().is_none());
    assert_eq!(titles(sync.store()), ["Write report"]);
}

#[test]
fn queued_page_edits_are_reported() {
    let (_fake, sync) = seeded();
    sync.sync(WS).unwrap();
    sync.store()
        .queue_updates("p2", &[b"u1".to_vec()])
        .unwrap()
        .unwrap();
    let r = sync.sync(WS).unwrap();
    assert_eq!(r.queued_pages, ["p2"]);
}

#[test]
fn queued_duplicate_is_renamed_to_the_servers_ids() {
    let (fake, sync) = seeded();
    sync.sync(WS).unwrap();
    let store = sync.store();
    // Copied offline: the copy exists under a local id, and a later change names it.
    let mut copy = store.task("t1").unwrap().unwrap();
    copy.id = "local-c".into();
    store.put_task(&copy).unwrap();
    store
        .queue_task_op(
            WS,
            "t1",
            None,
            &TaskOp::Duplicate {
                ids: vec!["t1".into()],
                subtasks: true,
                to: None,
                copies: vec![("t1".into(), "local-c".into())],
            },
        )
        .unwrap();
    store
        .queue_task_op(
            WS,
            "local-c",
            None,
            &TaskOp::Update {
                patch: json!({"title": "Renamed copy"}),
            },
        )
        .unwrap();
    let r = sync.push().unwrap();
    assert!(r.refused.is_empty(), "{:?}", r.refused);
    assert!(store.task("local-c").unwrap().is_none());
    assert!(store.task("s-t1").unwrap().is_some());
    assert!(store.task_ops().unwrap().is_empty());
    assert_eq!(fake.db().tasks["s-t1"].title, "Renamed copy");
}
