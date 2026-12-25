//! Local-first sync of a workspace's tree and tasks (M7) against the server's change feed
//! (`GET /api/workspaces/:id/changes`, docs/rewrite/status/notes/m7-server.md).
//!
//! Blocking and I/O-free: the HTTP calls go through `FeedServer`, which the Core implements on
//! `nv_api::Client` (and tests on a fake server). Everything is kept in `nv_store::Store`.
//!
//! One `sync` of a workspace:
//!
//! 1. **Push**: queued tree changes (`Store::tree_ops`), then queued task changes
//!    (`Store::task_ops`), oldest first. A change leaves the queue only when the server took it:
//!    - the server can't be reached: stop, the rest wait for the next sync;
//!    - refused: the change is **parked** (`Store::park_tree_op`): kept, but not sent again until
//!      something changes. What it made on this device stays. Its workspace is resynced;
//!    - an answer that can't be read: it stays queued and is sent again by the next sync, unless
//!      a second one could make a second record: then it is parked too.
//!
//!    Changes that need something still in the queue (a page in a section the server refused) are
//!    held behind it; everything else goes on.
//! 2. **Pull**: with no cursor, **bootstrap** (`since=head`, then the full tree and tasks, stored
//!    with that cursor in one transaction), then pull from it. Otherwise loop `changes(since)`
//!    while `hasMore`; each page and its cursor are stored in one transaction.
//! 3. **Resync** (full refetch, keeping a `head` cursor taken before it) on `reconcile: true`,
//!    410 (`cursor_too_old`, `epoch_changed`), 400 `cursor_invalid`, or a refused push.
//! 4. A 404 from the feed **forgets the workspace** locally.
//!
//! Against a server without the feed (`has_feed` false: no `"changes"` in `/api/health`
//! `features`), a sync is the push and a full refetch.
//!
//! Page documents are not part of this: they sync over `/collab` (`LiveDoc`). The report lists
//! pages with queued edits (`SyncReport::queued_pages`) so the Core can open them briefly to send.

use std::collections::{BTreeSet, HashSet};
use std::sync::{Arc, Mutex};

use nv_api::{Notebook, PageMeta, Section, Task, Tree};
use nv_store::{
    AccountApplied, Applied, ChangesPage, FeedPage, NodeKind, QueuedTaskOp, QueuedTreeOp, Store,
    TaskOp, TreeOp,
};
use serde_json::Value;

/// Why a feed call failed, as the sync needs to tell it.
#[derive(Debug, Clone, PartialEq)]
pub enum FeedError {
    /// The server couldn't be reached, or answered 5xx / 429: try again later.
    Offline(String),
    /// 410: the cursor is older than the server keeps (`cursor_too_old`) or from another
    /// database (`epoch_changed`). The code is kept for diagnostics.
    CursorGone(String),
    /// 400 `cursor_invalid`.
    CursorInvalid,
    /// 404: the workspace is gone or this account is no longer a member (or a write's target is
    /// gone).
    NotFound,
    /// The server refused a write (other 4xx): it is kept, and not sent again by itself.
    Refused { status: u16, message: String },
    /// No session: sign in again.
    SignedOut,
    /// Anything else (an answer this client can't read, a store failure). The server may or may
    /// not have done what was asked.
    Other(String),
}

impl std::fmt::Display for FeedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FeedError::Offline(e) => write!(f, "server unreachable: {e}"),
            FeedError::CursorGone(c) => write!(f, "change feed cursor no longer valid ({c})"),
            FeedError::CursorInvalid => write!(f, "change feed cursor invalid"),
            FeedError::NotFound => write!(f, "not found"),
            FeedError::Refused { status, message } => write!(f, "{message} ({status})"),
            FeedError::SignedOut => write!(f, "signed out"),
            FeedError::Other(e) => write!(f, "{e}"),
        }
    }
}
impl std::error::Error for FeedError {}

impl From<nv_store::StoreError> for FeedError {
    fn from(e: nv_store::StoreError) -> Self {
        FeedError::Other(e.to_string())
    }
}

/// The server's answer to a queued task change.
#[derive(Debug, Clone, PartialEq)]
pub enum SentTask {
    /// Created or updated: the task as the server has it now.
    Task(Box<Task>),
    /// Deleted (or already gone).
    Deleted,
    /// A placement change (move, detach, duplicate, bulk, restore): `tasks` as the server has
    /// them now, `gone` no longer in the list (deleted, or local copies the server renamed), and
    /// `remap` local ids → the server's, for the store and later queued changes.
    Placed {
        tasks: Vec<Task>,
        gone: Vec<String>,
        remap: Vec<(String, String)>,
    },
}

/// The server's answer to a queued tree change.
#[derive(Debug, Clone, PartialEq)]
pub enum SentNode {
    Notebook(Notebook),
    Section(Section),
    Page(PageMeta),
    /// Done, nothing to store (a delete, or a call that returns no record).
    Done,
}

/// The HTTP calls the sync makes; the Core implements them on `nv_api::Client`.
pub trait FeedServer: Send + Sync {
    /// Whether the server has the change feed (`GET /api/health` `features` has `"changes"`).
    fn has_feed(&self) -> Result<bool, FeedError>;
    /// `GET /api/workspaces/:id/changes?since=&limit=` (`since` is a cursor or `"head"`).
    fn changes(
        &self,
        workspace_id: &str,
        since: &str,
        limit: u32,
    ) -> Result<ChangesPage, FeedError>;
    /// `GET /api/workspaces/:id/tree`.
    fn tree(&self, workspace_id: &str) -> Result<Tree, FeedError>;
    /// `GET /api/workspaces/:id/tasks`.
    fn tasks(&self, workspace_id: &str) -> Result<Vec<Task>, FeedError>;
    /// Send one queued task change (POST / PATCH / DELETE). A delete of a task that is already
    /// gone (404) should answer `Ok(SentTask::Deleted)`.
    fn send_task_op(
        &self,
        workspace_id: &str,
        task_id: &str,
        op: &TaskOp,
    ) -> Result<SentTask, FeedError>;
    /// Send one queued tree change. A `Create` answers with the node as created (its id may
    /// differ from the local one); a delete of a node already gone should answer `Ok(Done)`.
    fn send_tree_op(&self, op: &QueuedTreeOp) -> Result<SentNode, FeedError>;
    /// Whether creating a node twice under the same local id gives one node (`"clientIds"` in
    /// `GET /api/health` `features`), so a create whose answer was lost can be sent again.
    fn creates_are_idempotent(&self) -> Result<bool, FeedError> {
        Ok(false)
    }
    /// Whether the server has the account-wide feed (`"feed"` in `GET /api/health`
    /// `features`). Servers (and fakes) without it answer false.
    fn has_account_feed(&self) -> Result<bool, FeedError> {
        Ok(false)
    }
    /// `GET /api/changes?since=&limit=` (`since` is a cursor or `"head"`).
    fn account_changes(&self, _since: &str, _limit: u32) -> Result<FeedPage, FeedError> {
        Err(FeedError::Other(
            "this server has no account-wide feed".into(),
        ))
    }
}

/// What `push` did.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PushReport {
    /// Changes the server took.
    pub sent: u32,
    /// Changes the server refused in this push (kept, parked), as "kind id: reason".
    pub refused: Vec<String>,
    /// Changes whose answer couldn't be read (still queued, sent again), as "kind id: reason".
    pub unclear: Vec<String>,
    /// Workspaces that had a change refused: their state is resynced.
    pub refused_workspaces: BTreeSet<String>,
    /// Changes still to be sent (the server couldn't be reached, the answer couldn't be read, or
    /// they are held behind one that isn't there yet). Parked ones don't count.
    pub waiting: u32,
    /// Whether it stopped because the server couldn't be reached.
    pub offline: bool,
    /// What the server answered to placement changes (move, bulk, …) that were queued.
    pub placed: Vec<(TaskOp, SentTask)>,
    /// Local ids that got a server id: (local, server).
    pub remapped: Vec<(String, String)>,
}

impl PushReport {
    fn not_taken(&mut self, what: &str, workspace_id: &str, e: &FeedError, parked: bool) {
        let line = format!("{what}: {e}");
        if parked {
            self.refused.push(line);
            self.refused_workspaces.insert(workspace_id.to_string());
        } else {
            self.unclear.push(line);
            self.waiting += 1;
        }
    }
}

/// What later queued changes have to wait for, during one push.
#[derive(Default)]
struct Line {
    /// Records the server doesn't have (their create isn't through): nothing that names one can
    /// be sent.
    missing: HashSet<String>,
    /// Records with a change that isn't through: later changes to them keep their order.
    behind: HashSet<String>,
}

impl Line {
    fn holds(&self, targets: &[String], op: &Value) -> bool {
        targets
            .iter()
            .any(|t| self.missing.contains(t) || self.behind.contains(t))
            || (!self.missing.is_empty() && names(op, &self.missing))
    }
    fn hold(&mut self, targets: &[String], makes: &[String]) {
        self.behind.extend(targets.iter().cloned());
        self.missing.extend(makes.iter().cloned());
    }
}

/// Whether any text in `v` is one of `ids`.
fn names(v: &Value, ids: &HashSet<String>) -> bool {
    match v {
        Value::String(s) => ids.contains(s),
        Value::Array(a) => a.iter().any(|v| names(v, ids)),
        Value::Object(o) => o.values().any(|v| names(v, ids)),
        _ => false,
    }
}

fn to_value(op: &impl serde::Serialize) -> Result<Value, FeedError> {
    serde_json::to_value(op).map_err(|e| FeedError::Other(e.to_string()))
}

/// Local ids of the tasks a queued change makes.
fn made_tasks(q: &QueuedTaskOp) -> Vec<String> {
    match &q.op {
        TaskOp::Create { .. } => vec![q.task_id.clone()],
        TaskOp::Duplicate { copies, .. } => copies.iter().map(|(_, c)| c.clone()).collect(),
        _ => Vec::new(),
    }
}

/// The tasks a queued change is about.
fn task_targets(q: &QueuedTaskOp, op: &Value) -> Vec<String> {
    let ids = op["ids"].as_array().into_iter().flatten();
    std::iter::once(q.task_id.clone())
        .chain(ids.filter_map(|i| i.as_str().map(str::to_string)))
        .collect()
}

/// What one `sync` of a workspace did.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SyncReport {
    pub push: PushReport,
    /// What the pulled pages changed (summed over the pages).
    pub applied: Applied,
    /// Feed pages pulled.
    pub pages_pulled: u32,
    /// The workspace's tree and tasks were refetched in full (bootstrap, reconcile, 410, a
    /// refused push, or a server without the feed).
    pub resynced: bool,
    /// The feed answered 404: everything stored for the workspace was deleted.
    pub forgotten: bool,
    /// The server has no change feed: this sync was a full refetch.
    pub legacy: bool,
    /// Pages (any workspace) whose local edits are still queued: open them over `/collab`
    /// (`LiveDoc` with `Options::restored`) to send them.
    pub queued_pages: Vec<String>,
}

impl SyncReport {
    /// Whether the screens showing this workspace's tree should reload from the store.
    pub fn tree_changed(&self) -> bool {
        self.resynced || self.forgotten || self.applied.tree_changed
    }
    /// Whether the task screens should reload from the store.
    pub fn tasks_changed(&self) -> bool {
        self.resynced || self.forgotten || self.applied.tasks_changed || self.push.sent > 0
    }
}

fn merge(into: &mut Applied, a: Applied) {
    into.applied += a.applied;
    into.pending += a.pending;
    into.ignored += a.ignored;
    into.tree_changed |= a.tree_changed;
    into.tasks_changed |= a.tasks_changed;
    for (to, from) in [
        (&mut into.pages, a.pages),
        (&mut into.locked_pages, a.locked_pages),
        (&mut into.removed_pages, a.removed_pages),
    ] {
        for p in from {
            if !to.contains(&p) {
                to.push(p);
            }
        }
    }
}

/// What one `pull_account` did.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AccountReport {
    /// What the pulled pages changed (summed over the pages).
    pub applied: AccountApplied,
    /// Feed pages pulled.
    pub pages_pulled: u32,
    /// The account was refetched in full (first sync, forced, or a cursor the server refused).
    pub resynced: bool,
    /// Pages whose local edits are still queued (see `SyncReport::queued_pages`).
    pub queued_pages: Vec<String>,
}

impl AccountReport {
    /// The same, shaped as a workspace sync's report (for summaries).
    pub fn as_sync_report(&self) -> SyncReport {
        SyncReport {
            applied: self.applied.applied.clone(),
            pages_pulled: self.pages_pulled,
            resynced: self.resynced,
            forgotten: !self.applied.forgotten.is_empty(),
            queued_pages: self.queued_pages.clone(),
            ..SyncReport::default()
        }
    }
}

fn merge_account(into: &mut AccountApplied, a: AccountApplied) {
    merge(&mut into.applied, a.applied);
    into.workspaces_changed |= a.workspaces_changed;
    into.needs_full_fetch |= a.needs_full_fetch;
    for w in a.forgotten {
        if !into.forgotten.contains(&w) {
            into.forgotten.push(w);
        }
    }
}

/// The client side of the change feed for one account. Calls are serialised (one sync at a time).
pub struct FeedSync<S: FeedServer> {
    store: Arc<Store>,
    server: S,
    /// Feed page size (`limit`), 1..=1000.
    limit: u32,
    /// Most feed pages one pull reads before it stops (the rest wait for the next pull).
    max_pages: u32,
    has_feed: Mutex<Option<bool>>,
    has_account_feed: Mutex<Option<bool>>,
    one: Mutex<()>,
}

impl<S: FeedServer> FeedSync<S> {
    pub fn new(store: Arc<Store>, server: S) -> FeedSync<S> {
        FeedSync {
            store,
            server,
            limit: 500,
            max_pages: 200,
            has_feed: Mutex::new(None),
            has_account_feed: Mutex::new(None),
            one: Mutex::new(()),
        }
    }

    /// Feed page size (clamped to 1..=1000, the server's range).
    pub fn with_limit(mut self, limit: u32) -> Self {
        self.limit = limit.clamp(1, 1000);
        self
    }

    /// Most pages per pull (at least 1).
    pub fn with_max_pages(mut self, max_pages: u32) -> Self {
        self.max_pages = max_pages.max(1);
        self
    }

    pub fn server(&self) -> &S {
        &self.server
    }

    pub fn store(&self) -> &Arc<Store> {
        &self.store
    }

    /// Ask the server again whether it has the feed on the next sync (after sign-in, a server
    /// change, or an update).
    pub fn recheck_features(&self) {
        *self.has_feed.lock().unwrap_or_else(|e| e.into_inner()) = None;
        *self
            .has_account_feed
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Whether the server has the account-wide feed (asked once, then remembered until
    /// `recheck_features`).
    pub fn uses_account_feed(&self) -> Result<bool, FeedError> {
        let mut known = self
            .has_account_feed
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(k) = *known {
            return Ok(k);
        }
        let k = self.server.has_account_feed()?;
        *known = Some(k);
        Ok(k)
    }

    /// Pull the account-wide feed (`GET /api/changes`) into the store: every workspace of the
    /// account under one cursor. With no cursor (or `force_resync`, or after a 410 / 400
    /// `cursor_invalid`), bootstrap: take `since=head`, call `full_fetch` (which stores the
    /// account's tree and tasks, e.g. `GET /tree` + `GET /tasks`), then keep that cursor. Each
    /// feed page and its cursor are stored in one transaction. Doesn't push.
    pub fn pull_account(
        &self,
        force_resync: bool,
        mut full_fetch: impl FnMut() -> Result<(), FeedError>,
    ) -> Result<AccountReport, FeedError> {
        let _one = self.one.lock().unwrap_or_else(|e| e.into_inner());
        let mut report = AccountReport::default();
        let mut bootstrap = |report: &mut AccountReport| -> Result<String, FeedError> {
            let head = self.server.account_changes("head", 1)?.cursor;
            full_fetch()?;
            self.store.set_account_cursor(&head)?;
            report.resynced = true;
            Ok(head)
        };
        let mut cursor = match self.store.account_cursor()? {
            Some(c) if !force_resync => c,
            _ => bootstrap(&mut report)?,
        };
        let mut resyncs = 0;
        for _ in 0..self.max_pages {
            match self.server.account_changes(&cursor, self.limit) {
                Ok(page) => {
                    report.pages_pulled += 1;
                    let a = self.store.apply_account_changes(&page)?;
                    merge_account(&mut report.applied, a);
                    cursor = page.cursor;
                    if !page.has_more {
                        break;
                    }
                }
                Err(FeedError::CursorGone(_)) | Err(FeedError::CursorInvalid) => {
                    resyncs += 1;
                    if resyncs > 2 {
                        return Err(FeedError::Other(
                            "the feed keeps refusing fresh cursors".into(),
                        ));
                    }
                    cursor = bootstrap(&mut report)?;
                }
                Err(e) => return Err(e),
            }
        }
        if report.applied.needs_full_fetch {
            // A workspace came (back) without a stored tree: fetch everything once. The cursor
            // goes first, so a fetch that fails here is done again by the next pull.
            self.store.reset_account_feed()?;
            bootstrap(&mut report)?;
            report.applied.needs_full_fetch = false;
        }
        // Left and joined again (a membership rewritten on the server): the workspace is still
        // here, so it isn't forgotten and there is nothing to tell.
        if !report.applied.forgotten.is_empty() {
            let present: BTreeSet<String> = self
                .store
                .workspaces()?
                .unwrap_or_default()
                .into_iter()
                .map(|w| w.id)
                .collect();
            let mut kept = Vec::new();
            for w in std::mem::take(&mut report.applied.forgotten) {
                if present.contains(&w) {
                    self.store.dismiss_removed_workspace(&w)?;
                } else {
                    kept.push(w);
                }
            }
            report.applied.forgotten = kept;
        }
        report.queued_pages = self.store.queued_pages()?;
        Ok(report)
    }

    /// Whether the server has the change feed (asked once, then remembered until
    /// `recheck_features`).
    pub fn uses_feed(&self) -> Result<bool, FeedError> {
        self.feed_available()
    }

    fn feed_available(&self) -> Result<bool, FeedError> {
        let mut known = self.has_feed.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(k) = *known {
            return Ok(k);
        }
        let k = self.server.has_feed()?;
        *known = Some(k);
        Ok(k)
    }

    /// Send every queued tree and task change (all workspaces), oldest first, tree changes
    /// before task changes (a task may sit on a page created offline).
    pub fn push(&self) -> Result<PushReport, FeedError> {
        let _one = self.one.lock().unwrap_or_else(|e| e.into_inner());
        self.push_locked()
    }

    fn push_locked(&self) -> Result<PushReport, FeedError> {
        let mut out = PushReport::default();
        let mut line = Line::default();
        // Tree changes. Read again after each: a remap rewrites the ones after it.
        let mut after = 0;
        while let Some(q) = self.store.tree_ops()?.into_iter().find(|q| q.seq > after) {
            after = q.seq;
            let made = matches!(q.op, TreeOp::Create { .. });
            let targets = [q.node_id.clone()];
            let makes = if made { &targets[..] } else { &[] };
            if q.refused.is_some() {
                line.missing.extend(makes.iter().cloned());
                continue;
            }
            let op = to_value(&q.op)?;
            if line.holds(&targets, &op) {
                line.hold(&targets, makes);
                out.waiting += 1;
                continue;
            }
            let what = format!("{} {}", q.kind.as_str(), q.node_id);
            let (e, park) = match self.server.send_tree_op(&q) {
                Ok(sent) => {
                    self.tree_sent(&q, sent, &mut out)?;
                    self.store.supersede_tree(&q.node_id, q.seq, &q.op)?;
                    self.store.unqueue_tree_op(q.seq)?;
                    out.sent += 1;
                    continue;
                }
                Err(FeedError::Offline(_)) => return self.stopped(out),
                Err(FeedError::SignedOut) => return Err(FeedError::SignedOut),
                // The session, not the change: sent again later.
                Err(e @ FeedError::Refused { status: 401, .. }) => (e, false),
                Err(e @ FeedError::Other(_)) => {
                    let park = made && !self.server.creates_are_idempotent().unwrap_or(false);
                    (e, park)
                }
                Err(e) => (e, true),
            };
            line.hold(&targets, makes);
            if park {
                self.store.park_tree_op(q.seq, &e.to_string())?;
            }
            out.not_taken(&what, &q.workspace_id, &e, park);
        }
        // Task changes, read again likewise: a sent duplicate renames local ids.
        let mut after = 0;
        while let Some(q) = self.store.task_ops()?.into_iter().find(|q| q.seq > after) {
            after = q.seq;
            let makes = made_tasks(&q);
            let op = to_value(&q.op)?;
            let targets = task_targets(&q, &op);
            if q.refused.is_some() {
                line.missing.extend(makes);
                continue;
            }
            if line.holds(&targets, &op) {
                line.hold(&targets, &makes);
                out.waiting += 1;
                continue;
            }
            let what = format!("task {}", q.task_id);
            let (e, park) = match self.server.send_task_op(&q.workspace_id, &q.task_id, &q.op) {
                Ok(sent) => {
                    if matches!(sent, SentTask::Placed { .. }) {
                        out.placed.push((q.op.clone(), sent.clone()));
                    }
                    match sent {
                        SentTask::Task(t) => self.store.put_task(&t)?,
                        SentTask::Deleted => {
                            self.store.remove_task(&q.task_id)?;
                        }
                        SentTask::Placed { tasks, gone, remap } => {
                            apply_placed(&self.store, &tasks, &gone, &remap)?
                        }
                    }
                    self.store.supersede_task(&q.task_id, Some(q.seq), &q.op)?;
                    self.store.unqueue_task_op(q.seq)?;
                    out.sent += 1;
                    continue;
                }
                Err(FeedError::Offline(_)) => return self.stopped(out),
                Err(FeedError::SignedOut) => return Err(FeedError::SignedOut),
                Err(e @ FeedError::Refused { status: 401, .. }) => (e, false),
                // A second duplicate would make second copies; anything else can be repeated.
                Err(e @ FeedError::Other(_)) => (e, matches!(q.op, TaskOp::Duplicate { .. })),
                Err(e) => (e, true),
            };
            line.hold(&targets, &makes);
            if park {
                self.store.park_task_op(q.seq, &e.to_string())?;
            }
            out.not_taken(&what, &q.workspace_id, &e, park);
        }
        Ok(out)
    }

    /// The server can't be reached: everything not parked waits.
    fn stopped(&self, mut out: PushReport) -> Result<PushReport, FeedError> {
        out.offline = true;
        let tree = self.store.tree_ops()?;
        let tasks = self.store.task_ops()?;
        out.waiting = (tree.iter().filter(|q| q.refused.is_none()).count()
            + tasks.iter().filter(|q| q.refused.is_none()).count()) as u32;
        Ok(out)
    }

    fn tree_sent(
        &self,
        q: &QueuedTreeOp,
        sent: SentNode,
        out: &mut PushReport,
    ) -> Result<(), FeedError> {
        let ws = &q.workspace_id;
        let id = match &sent {
            SentNode::Notebook(n) => Some(n.id.clone()),
            SentNode::Section(s) => Some(s.id.clone()),
            SentNode::Page(p) => Some(p.id.clone()),
            SentNode::Done => None,
        };
        if let (TreeOp::Create { .. }, Some(id)) = (&q.op, &id) {
            if *id != q.node_id {
                self.store.remap_id(&q.node_id, id)?;
                out.remapped.push((q.node_id.clone(), id.clone()));
            }
        }
        match sent {
            SentNode::Notebook(n) => self.store.put_notebook(&n)?,
            SentNode::Section(s) => self.store.put_section(ws, &s)?,
            SentNode::Page(p) => self.store.put_page_meta(ws, &p)?,
            SentNode::Done => {
                if matches!(q.op, TreeOp::Delete { .. }) {
                    self.store.remove_node(q.kind, &q.node_id)?;
                }
            }
        }
        Ok(())
    }

    /// Push, then pull one workspace (see the module docs). Errors: `Offline` (try later; what
    /// was done is kept), `SignedOut`, `Other`.
    pub fn sync(&self, workspace_id: &str) -> Result<SyncReport, FeedError> {
        let _one = self.one.lock().unwrap_or_else(|e| e.into_inner());
        let mut report = SyncReport {
            push: self.push_locked()?,
            ..SyncReport::default()
        };
        if report.push.offline {
            report.queued_pages = self.store.queued_pages()?;
            return Err(FeedError::Offline(
                "queued changes could not be sent".to_string(),
            ));
        }
        let refused = report.push.refused_workspaces.contains(workspace_id);
        self.pull_locked(workspace_id, refused, &mut report)?;
        report.queued_pages = self.store.queued_pages()?;
        Ok(report)
    }

    /// Pull one workspace without pushing (e.g. while queued changes are known to wait).
    pub fn pull(&self, workspace_id: &str) -> Result<SyncReport, FeedError> {
        let _one = self.one.lock().unwrap_or_else(|e| e.into_inner());
        let mut report = SyncReport::default();
        self.pull_locked(workspace_id, false, &mut report)?;
        report.queued_pages = self.store.queued_pages()?;
        Ok(report)
    }

    /// Refetch the workspace in full (the user asked, or the Core knows the stored copy is
    /// stale, e.g. after unlocking locked pages).
    pub fn resync(&self, workspace_id: &str) -> Result<SyncReport, FeedError> {
        let _one = self.one.lock().unwrap_or_else(|e| e.into_inner());
        let mut report = SyncReport::default();
        self.pull_locked(workspace_id, true, &mut report)?;
        report.queued_pages = self.store.queued_pages()?;
        Ok(report)
    }

    fn pull_locked(
        &self,
        workspace_id: &str,
        force_resync: bool,
        report: &mut SyncReport,
    ) -> Result<(), FeedError> {
        if !self.feed_available()? {
            report.legacy = true;
            let tree = self.server.tree(workspace_id)?;
            let tasks = self.server.tasks(workspace_id)?;
            self.store.put_tree(workspace_id, &tree)?;
            self.store.put_tasks(workspace_id, &tasks)?;
            report.resynced = true;
            return Ok(());
        }
        let mut cursor = match self.store.feed_cursor(workspace_id)? {
            Some(c) if !force_resync => c,
            _ => match self.bootstrap(workspace_id, report)? {
                Some(c) => c,
                None => return Ok(()),
            },
        };
        let mut resyncs = 0;
        for _ in 0..self.max_pages {
            match self.server.changes(workspace_id, &cursor, self.limit) {
                Ok(page) => {
                    report.pages_pulled += 1;
                    if page.reconcile {
                        // Who sees what changed in this range: the entries can't be trusted to
                        // be complete. Start again from a fresh head and a full fetch.
                        resyncs += 1;
                        if resyncs > 2 {
                            return Err(FeedError::Other(
                                "the feed keeps asking for a resync".into(),
                            ));
                        }
                        match self.bootstrap(workspace_id, report)? {
                            Some(c) => cursor = c,
                            None => return Ok(()),
                        }
                        continue;
                    }
                    let applied = self.store.apply_changes(workspace_id, &page)?;
                    merge(&mut report.applied, applied);
                    cursor = page.cursor;
                    if !page.has_more {
                        return Ok(());
                    }
                }
                Err(FeedError::CursorGone(_)) | Err(FeedError::CursorInvalid) => {
                    resyncs += 1;
                    if resyncs > 2 {
                        return Err(FeedError::Other(
                            "the feed keeps refusing fresh cursors".into(),
                        ));
                    }
                    match self.bootstrap(workspace_id, report)? {
                        Some(c) => cursor = c,
                        None => return Ok(()),
                    }
                }
                Err(FeedError::NotFound) => {
                    self.store.forget_workspace(workspace_id)?;
                    report.forgotten = true;
                    return Ok(());
                }
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    /// `since=head`, then the full tree and tasks, stored with that cursor. None when the
    /// workspace is gone (forgotten).
    fn bootstrap(
        &self,
        workspace_id: &str,
        report: &mut SyncReport,
    ) -> Result<Option<String>, FeedError> {
        let head = match self.server.changes(workspace_id, "head", 1) {
            Ok(p) => p.cursor,
            Err(FeedError::NotFound) => {
                self.store.forget_workspace(workspace_id)?;
                report.forgotten = true;
                return Ok(None);
            }
            Err(e) => return Err(e),
        };
        let tree = self.server.tree(workspace_id)?;
        let tasks = self.server.tasks(workspace_id)?;
        self.store
            .resync_workspace(workspace_id, &tree, &tasks, &head)?;
        report.resynced = true;
        Ok(Some(head))
    }

    /// Queue a tree change for the next push (`Store::queue_tree_op`); the caller applies it to
    /// the store itself (`put_notebook`, `put_section`, `put_page_meta`, `remove_node`) so the
    /// screens show it at once. None when refused (a change to a locked page).
    pub fn queue_tree_op(
        &self,
        workspace_id: &str,
        kind: NodeKind,
        node_id: &str,
        op: &TreeOp,
    ) -> Result<Option<i64>, FeedError> {
        Ok(self.store.queue_tree_op(workspace_id, kind, node_id, op)?)
    }
}

/// Store a placement change's answer (`SentTask::Placed`): the gone rows out, the tasks in, then
/// local ids renamed in the store and in later queued changes.
pub fn apply_placed(
    store: &nv_store::Store,
    tasks: &[Task],
    gone: &[String],
    remap: &[(String, String)],
) -> nv_store::Result<()> {
    for id in gone {
        store.remove_task(id)?;
    }
    for t in tasks {
        store.put_task(t)?;
    }
    for (local, server) in remap {
        store.remap_id(local, server)?;
    }
    Ok(())
}
