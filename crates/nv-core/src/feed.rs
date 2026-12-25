//! Local-first sync of tree and tasks (M7) in the Core API: `nv_sync::FeedSync` over this Core's
//! `nv_api::Client`, with the store as the truth the screens read
//! (docs/rewrite/status/notes/m7-client-core.md, m7-uniffi.md).
//!
//! - `sync_workspace` pushes every queued tree and task change (tree first, oldest first, local
//!   ids remapped to the server's), then pulls the workspace's change feed (or refetches it in
//!   full when the server has no feed). Offline is an answer (`SyncSummary::offline`), not an
//!   error. Call it on launch, foreground, reconnect, pull-to-refresh and on a timer.
//! - The `queue_*` tree writes apply a change to the stored tree at once (a new node gets a local
//!   UUID), queue it, and try to send the queue straight away. Online they behave like the
//!   online-only calls in `tree_edit.rs` and answer the server's id; offline they answer the
//!   local id, which `SyncListener::on_ids_remapped` (and `SyncSummary::remapped`) later maps to
//!   the server's.
//! - One sender: everything that sends queued changes (`sync_workspace`, `push_changes`, the
//!   `queue_*` calls, and the task writes in `tasks.rs`) holds the task-write lock, so nothing is
//!   sent twice or out of order.
//!
//! Queued tree change bodies (`nv_store::TreeOp`) are the REST bodies, plus the parent the URL
//! needs: `Create` of a section carries `notebookId`, of a page `sectionId` (both taken out
//! before the POST). A create is sent with the local id as `id`: a server with `"clientIds"` in
//! its `/health` `features` makes the node under it and answers the same node to a repeat, so
//! a create whose answer was lost doesn't make a second one. Older servers ignore it.
//!
//! What the server refuses is kept (`refused_changes`), with what it made on this device, until
//! it is sent again (`retry_refused_changes`, a forced sync, a new edit of it; creates also when
//! the app starts) or given up (`discard_refused_change`).
//!
//! `Move` bodies are exactly the `/move` bodies (`index`, `notebookId`, `parentId`, `sectionId`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use nv_api::{encode_component as enc, ApiError};
use nv_store::{ChangesPage, FeedPage, NodeKind, QueuedTreeOp, Store, TaskOp, TreeOp};
use nv_sync::{FeedError, FeedServer, FeedSync, PushReport, SentNode, SentTask, SyncReport};
use serde_json::{json, Value};

use crate::{position_at, Core, CoreError};

// ───────── The FeedServer over nv_api::Client ─────────

/// The feed's HTTP calls over the Core's client.
pub(crate) struct ApiFeed {
    api: Arc<nv_api::Client>,
    store: Option<Arc<Store>>,
}

/// How the sync needs to tell an `ApiError`.
pub(crate) fn feed_error(e: ApiError) -> FeedError {
    match e {
        ApiError::Network(m) => FeedError::Offline(m),
        ApiError::SignedOut => FeedError::SignedOut,
        ApiError::Decode(m) => FeedError::Other(format!("unexpected response: {m}")),
        ApiError::Http {
            status,
            message,
            code,
            ..
        } => match status {
            // 408, 425: too slow or too early, not a no.
            s if s >= 500 || matches!(s, 408 | 425 | 429) => FeedError::Offline(message),
            // A 401 here came after a refresh that worked (or a device secret the server no
            // longer takes): not a sign-out. Only `ApiError::SignedOut` (401 on /auth/refresh) is.
            404 => FeedError::NotFound,
            410 => FeedError::CursorGone(code.unwrap_or_default()),
            400 if code.as_deref() == Some("cursor_invalid") => FeedError::CursorInvalid,
            _ => FeedError::Refused { status, message },
        },
    }
}

fn kind_path(k: NodeKind) -> &'static str {
    match k {
        NodeKind::Notebook => "notebooks",
        NodeKind::Section => "sections",
        NodeKind::Page => "pages",
    }
}

/// Take a string field out of a body (the parent id a create's URL needs).
fn take_str(body: &mut Value, key: &str) -> String {
    let v = body
        .as_object_mut()
        .and_then(|o| o.remove(key))
        .and_then(|v| v.as_str().map(String::from));
    v.unwrap_or_default()
}

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_string()
}

impl ApiFeed {
    fn has_feature(&self, name: &str) -> Result<bool, FeedError> {
        match self.api.call::<Value>("GET", "/health", None) {
            Ok(v) => Ok(v["features"]
                .as_array()
                .is_some_and(|f| f.iter().any(|x| x == name))),
            Err(e) => match feed_error(e) {
                e @ (FeedError::Offline(_) | FeedError::SignedOut) => Err(e),
                // An older server without /health or `features`.
                _ => Ok(false),
            },
        }
    }

    /// The node a create made, as the store has it locally, under the server's id (or, if the
    /// local copy is gone, as the create's body describes it).
    fn created(&self, q: &QueuedTreeOp, body: &Value, id: &str) -> SentNode {
        let tree = self
            .store
            .as_ref()
            .and_then(|s| s.tree(&q.workspace_id).ok().flatten());
        let local = &q.node_id;
        match q.kind {
            NodeKind::Notebook => {
                let mut n = tree
                    .and_then(|t| t.notebooks.into_iter().find(|n| n.id == *local))
                    .unwrap_or_else(|| nv_api::Notebook {
                        id: String::new(),
                        workspace_id: q.workspace_id.clone(),
                        name: s(body, "name"),
                        color: s(body, "color"),
                        visibility: "shared".into(),
                        created_by: self.api.user().map(|u| u.id).unwrap_or_default(),
                        position: 0.0,
                    });
                n.id = id.to_string();
                SentNode::Notebook(n)
            }
            NodeKind::Section => {
                let mut x = tree
                    .and_then(|t| t.sections.into_iter().find(|n| n.id == *local))
                    .unwrap_or_else(|| nv_api::Section {
                        id: String::new(),
                        notebook_id: s(body, "notebookId"),
                        parent_id: body["parentId"].as_str().map(String::from),
                        name: s(body, "name"),
                        color: s(body, "color"),
                        position: 0.0,
                        default_template_id: None,
                        no_default_template: false,
                    });
                x.id = id.to_string();
                SentNode::Section(x)
            }
            NodeKind::Page => {
                let mut p = tree
                    .and_then(|t| t.pages.into_iter().find(|n| n.id == *local))
                    .unwrap_or_else(|| nv_api::PageMeta {
                        id: String::new(),
                        section_id: s(body, "sectionId"),
                        title: s(body, "title"),
                        icon: None,
                        kind: "canvas".into(),
                        position: 0.0,
                        updated_at: crate::tasks::now_iso(),
                        updated_by: None,
                        locked: false,
                    });
                p.id = id.to_string();
                SentNode::Page(p)
            }
        }
    }
}

impl FeedServer for ApiFeed {
    fn has_feed(&self) -> Result<bool, FeedError> {
        self.has_feature("changes")
    }

    fn has_account_feed(&self) -> Result<bool, FeedError> {
        self.has_feature("feed")
    }

    fn creates_are_idempotent(&self) -> Result<bool, FeedError> {
        self.has_feature("clientIds")
    }

    fn account_changes(&self, since: &str, limit: u32) -> Result<FeedPage, FeedError> {
        self.api
            .call(
                "GET",
                &format!("/changes?since={}&limit={limit}", enc(since)),
                None,
            )
            .map_err(feed_error)
    }

    fn changes(
        &self,
        workspace_id: &str,
        since: &str,
        limit: u32,
    ) -> Result<ChangesPage, FeedError> {
        self.api
            .call(
                "GET",
                &format!(
                    "/workspaces/{}/changes?since={}&limit={limit}",
                    enc(workspace_id),
                    enc(since)
                ),
                None,
            )
            .map_err(feed_error)
    }

    fn tree(&self, workspace_id: &str) -> Result<nv_api::Tree, FeedError> {
        self.api.tree(workspace_id).map_err(feed_error)
    }

    fn tasks(&self, workspace_id: &str) -> Result<Vec<nv_api::Task>, FeedError> {
        self.api.tasks(workspace_id).map_err(feed_error)
    }

    fn send_task_op(
        &self,
        workspace_id: &str,
        task_id: &str,
        op: &TaskOp,
    ) -> Result<SentTask, FeedError> {
        crate::task_model::send_task_op(&self.api, workspace_id, task_id, op).map_err(feed_error)
    }

    fn send_tree_op(&self, q: &QueuedTreeOp) -> Result<SentNode, FeedError> {
        let node = format!("/{}/{}", kind_path(q.kind), enc(&q.node_id));
        match &q.op {
            TreeOp::Create { body } => {
                let mut sent = body.clone();
                sent["id"] = json!(q.node_id);
                let url = match q.kind {
                    NodeKind::Notebook => {
                        format!("/workspaces/{}/notebooks", enc(&q.workspace_id))
                    }
                    NodeKind::Section => format!(
                        "/notebooks/{}/sections",
                        enc(&take_str(&mut sent, "notebookId"))
                    ),
                    NodeKind::Page => {
                        format!("/sections/{}/pages", enc(&take_str(&mut sent, "sectionId")))
                    }
                };
                let v: Value = self
                    .api
                    .call("POST", &url, Some(&sent))
                    .map_err(feed_error)?;
                let id = v["id"]
                    .as_str()
                    .ok_or_else(|| FeedError::Other("unexpected response: no id".into()))?;
                Ok(self.created(q, body, id))
            }
            TreeOp::Update { patch } => {
                let _: Value = self
                    .api
                    .call("PATCH", &node, Some(patch))
                    .map_err(feed_error)?;
                Ok(SentNode::Done)
            }
            TreeOp::Move { body } => {
                let _: Value = self
                    .api
                    .call("POST", &format!("{node}/move"), Some(body))
                    .map_err(feed_error)?;
                Ok(SentNode::Done)
            }
            TreeOp::Delete { keep_open_tasks } => {
                // A page's open tasks stay in the task list (the web's "Keep the N open tasks").
                let url = if *keep_open_tasks && q.kind == NodeKind::Page {
                    format!("{node}?keepOpenTasks=1")
                } else {
                    node
                };
                match self.api.call::<Value>("DELETE", &url, None) {
                    Ok(_) | Err(ApiError::Http { status: 404, .. }) => Ok(SentNode::Done),
                    Err(e) => Err(feed_error(e)),
                }
            }
        }
    }
}

// ───────── Types the apps see ─────────

/// A node made offline got the server's id: switch anything holding `local_id` (an open page,
/// a selection, a navigation path) to `server_id`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct IdRemap {
    pub local_id: String,
    pub server_id: String,
}

/// What one sync (or push) did. Reload the screens from the store (`cached_tree`,
/// `cached_tasks`) when `tree_changed` / `tasks_changed`.
#[derive(Debug, Clone, Default, PartialEq, uniffi::Record)]
pub struct SyncSummary {
    /// Notebooks, sections or pages changed in the store.
    pub tree_changed: bool,
    /// Tasks changed in the store.
    pub tasks_changed: bool,
    /// Pages upserted or removed (an open page may need its title or state refreshed).
    pub pages: Vec<String>,
    /// Pages that arrived locked: their stored documents were dropped. Close them if open.
    pub locked_pages: Vec<String>,
    /// Pages removed (deleted, in the Trash, or under a removed notebook or section).
    pub removed_pages: Vec<String>,
    /// The workspace was refetched in full (first sync, server asked, too old a cursor, a
    /// refused change, or a server without the feed).
    pub resynced: bool,
    /// The workspace is gone, or this account is no longer a member: everything stored for it
    /// was deleted. Leave it (pick another workspace).
    pub forgotten: bool,
    /// The server has no change feed: this sync was a full refetch.
    pub legacy: bool,
    /// The server couldn't be reached (or answered 5xx/429): queued changes wait, the stored
    /// copy is what there is.
    pub offline: bool,
    /// Queued changes the server took.
    pub sent: u32,
    /// Queued tree and task changes still waiting to be sent (not those the server refused).
    pub waiting: u32,
    /// Queued changes the server refused (kept: see `Core::refused_changes`), as "kind id: reason".
    pub refused: Vec<String>,
    /// Local ids that got the server's id (also told to `SyncListener::on_ids_remapped`).
    pub remapped: Vec<IdRemap>,
    /// Pages (any workspace) whose offline edits are still queued: `flush_page_edits` sends
    /// those that are not open (an open page sends its own).
    pub queued_pages: Vec<String>,
}

/// What is on this device only: waiting to be sent, or refused by the server and kept.
#[derive(Debug, Clone, Default, PartialEq, uniffi::Record)]
pub struct PendingChanges {
    /// Queued notebook / section / page changes.
    pub tree_changes: u32,
    /// Queued task changes.
    pub task_changes: u32,
    /// Pages with queued text/ink edits.
    pub pages_with_edits: Vec<String>,
    /// Open pages with unsent edits this device can't keep (an unlocked locked page: its edits
    /// are in memory only), so signing out loses them. Only `prepare_sign_out` fills it.
    pub unkept_pages: Vec<String>,
    /// `tree_changes + task_changes + pages_with_edits.len() + unkept_pages.len()`: 0 means
    /// everything is sent.
    pub total: u32,
}

/// One queued tree change, for an outbox / "waiting to sync" view.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct QueuedTreeChange {
    /// Its place in the queue (oldest first).
    pub seq: i64,
    pub workspace_id: String,
    /// "notebook", "section" or "page".
    pub kind: String,
    pub node_id: String,
    /// "create", "update", "move" or "delete".
    pub op: String,
}

/// `RefusedChange::kind` of a page's unsent edits the server refused (the page's socket closed
/// with 4403: access ended, the page is gone, the e-mail isn't verified).
pub(crate) const PAGE_EDITS: &str = "edits";

/// A change the server refused, kept on this device: for a list where the user tries it again
/// (`retry_refused_changes`) or gives it up (`discard_refused_change`).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct RefusedChange {
    /// Its key, with `kind`, for `discard_refused_change`.
    pub seq: i64,
    pub workspace_id: String,
    /// "notebook", "section", "page" or "task"; or "edits": a page's unsent text edits
    /// (`record_id` is the page, `op` "update").
    pub kind: String,
    pub record_id: String,
    /// "create", "update", "move", "delete", or for tasks also "detach", "duplicate", "batch",
    /// "restore", "notes".
    pub op: String,
    /// The server's reason.
    pub reason: String,
    /// The name or title it is about, as this device has it ("" when unknown).
    pub title: String,
}

/// Hears sync events that can happen on any call that sends queued changes (sync, push, the
/// `queue_*` writes, task writes). Called on the calling thread; keep it short.
#[uniffi::export(with_foreign)]
pub trait SyncListener: Send + Sync {
    /// Nodes made offline got the server's ids.
    fn on_ids_remapped(&self, remaps: Vec<IdRemap>);
    /// The server became unreachable (`true`) or reachable again (`false`).
    fn on_offline_changed(&self, offline: bool);
}

/// The Core's M7 state.
#[derive(Default)]
pub(crate) struct FeedState {
    sync: OnceLock<Option<FeedSync<ApiFeed>>>,
    offline: AtomicBool,
    listener: Mutex<Option<Arc<dyn SyncListener>>>,
    error: Mutex<Option<String>>,
    /// Whether the server has unified workspaces (`unified.rs`); none until known.
    pub(crate) unified: Mutex<Option<bool>>,
    /// Whether the server has the account-wide saved views (`tasks_across.rs`); none until known.
    pub(crate) saved_views: Mutex<Option<bool>>,
    /// Told when saved views change (`events.rs`).
    pub(crate) views_listener: Mutex<Option<Arc<dyn crate::events::SavedViewsListener>>>,
    /// The events socket's stop flag while it runs (`events.rs`).
    pub(crate) events: Mutex<Option<Arc<AtomicBool>>>,
}

impl FeedState {
    pub(crate) fn clear(&self) {
        self.offline.store(false, Ordering::SeqCst);
        *self.error.lock().unwrap_or_else(|e| e.into_inner()) = None;
        // Signed out: the events socket closes (start it again after the next sign-in).
        if let Some(stop) = self.events.lock().unwrap_or_else(|e| e.into_inner()).take() {
            stop.store(true, Ordering::SeqCst);
        }
    }
}

pub(crate) fn core_error(e: FeedError) -> CoreError {
    match e {
        FeedError::Offline(message) | FeedError::Other(message) => CoreError::Network { message },
        FeedError::SignedOut => CoreError::SignedOut,
        FeedError::NotFound => CoreError::Server {
            status: 404,
            message: "not found".into(),
            code: None,
        },
        FeedError::Refused { status, message } => CoreError::Server {
            status,
            message,
            code: None,
        },
        FeedError::CursorGone(code) => CoreError::Server {
            status: 410,
            message: "change feed cursor no longer valid".into(),
            code: Some(code),
        },
        FeedError::CursorInvalid => CoreError::Server {
            status: 400,
            message: "change feed cursor invalid".into(),
            code: Some("cursor_invalid".into()),
        },
    }
}

fn remaps(p: &PushReport) -> Vec<IdRemap> {
    p.remapped
        .iter()
        .map(|(l, s)| IdRemap {
            local_id: l.clone(),
            server_id: s.clone(),
        })
        .collect()
}

fn op_name(op: &TreeOp) -> &'static str {
    match op {
        TreeOp::Create { .. } => "create",
        TreeOp::Update { .. } => "update",
        TreeOp::Move { .. } => "move",
        TreeOp::Delete { .. } => "delete",
    }
}

// ───────── Core internals ─────────

impl Core {
    /// The feed sync over the store (none without a store).
    pub(crate) fn feed_sync(&self) -> Option<&FeedSync<ApiFeed>> {
        self.feed
            .sync
            .get_or_init(|| {
                self.store.clone().map(|store| {
                    FeedSync::new(
                        store.clone(),
                        ApiFeed {
                            api: self.api.clone(),
                            store: Some(store),
                        },
                    )
                })
            })
            .as_ref()
    }

    fn listener(&self) -> Option<Arc<dyn SyncListener>> {
        self.feed
            .listener
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub(crate) fn set_offline(&self, offline: bool) {
        if self.feed.offline.swap(offline, Ordering::SeqCst) != offline {
            if let Some(l) = self.listener() {
                l.on_offline_changed(offline);
            }
        }
    }

    pub(crate) fn set_sync_error(&self, msg: String) {
        eprintln!("[nv-core] sync: {msg}");
        *self.feed.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(msg);
    }

    /// Tell what a push did: offline state, refusals, remapped ids.
    fn pushed(&self, p: &PushReport) {
        if p.offline || p.sent > 0 || !p.refused.is_empty() || !p.unclear.is_empty() {
            self.set_offline(p.offline);
        }
        for (op, sent) in &p.placed {
            self.tasks.model.record_sent(op, sent);
        }
        if !p.unclear.is_empty() {
            self.set_sync_error(format!("not confirmed: {}", p.unclear.join("; ")));
        }
        if !p.refused.is_empty() {
            self.set_sync_error(format!("refused: {}", p.refused.join("; ")));
        }
        for r in p.unclear.iter().chain(&p.refused) {
            if r.starts_with("task ") {
                self.task_failed_msg(format!("queued change to {r}"));
            }
        }
        if !p.remapped.is_empty() {
            if let Some(l) = self.listener() {
                l.on_ids_remapped(remaps(p));
            }
        }
    }

    /// Queued changes to send, those the server refused left out.
    fn waiting(&self) -> u32 {
        let Some(store) = &self.store else {
            return 0;
        };
        let tree = store.tree_ops().unwrap_or_default();
        let tasks = store.task_ops().unwrap_or_default();
        (tree.iter().filter(|q| q.refused.is_none()).count()
            + tasks.iter().filter(|q| q.refused.is_none()).count()) as u32
    }

    fn pending(&self) -> PendingChanges {
        let Some(store) = &self.store else {
            return PendingChanges::default();
        };
        let tree_changes = store.tree_ops().map_or(0, |o| o.len() as u32);
        let task_changes = store.task_ops().map_or(0, |o| o.len() as u32);
        // Parked page edits too: they are unsent, and signing out has to ask about them.
        let pages_with_edits = store.unsent_pages().unwrap_or_default();
        PendingChanges {
            tree_changes,
            task_changes,
            total: tree_changes + task_changes + pages_with_edits.len() as u32,
            pages_with_edits,
            unkept_pages: Vec::new(),
        }
    }

    /// Push with the task-write lock held (the caller holds it). Used by `tasks.rs` when tree
    /// changes are queued, so tree changes go before the task changes that may depend on them.
    pub(crate) fn push_locked(&self) -> Result<PushReport, CoreError> {
        let Some(feed) = self.feed_sync() else {
            return Ok(PushReport::default());
        };
        match feed.push() {
            Ok(p) => {
                self.pushed(&p);
                Ok(p)
            }
            Err(FeedError::Offline(_)) => {
                self.set_offline(true);
                Ok(PushReport {
                    offline: true,
                    waiting: self.waiting(),
                    ..Default::default()
                })
            }
            Err(e) => Err(core_error(e)),
        }
    }

    /// Whether tree changes wait to be sent (any workspace, or `workspace_id`). Refused ones don't
    /// count: they may stay for long, and the stored tree keeps what they made.
    pub(crate) fn tree_ops_queued(&self, workspace_id: Option<&str>) -> bool {
        self.store
            .as_ref()
            .and_then(|s| s.tree_ops().ok())
            .is_some_and(|ops| {
                ops.iter().any(|q| {
                    q.refused.is_none() && workspace_id.is_none_or(|w| q.workspace_id == w)
                })
            })
    }

    /// Page edits the server refused since the last summary (each reported once), in the same
    /// "kind id: reason" form as the push's refusals.
    fn parked_notices(&self) -> Vec<String> {
        let mut refused = Vec::new();
        let parked = self
            .store
            .as_ref()
            .and_then(|s| s.take_parked_notices().ok());
        for p in parked.unwrap_or_default() {
            let what = if p.title.is_empty() {
                "Your edits to a page are kept on this device".to_string()
            } else {
                format!(
                    "Your edits to \u{201c}{}\u{201d} are kept on this device",
                    p.title
                )
            };
            refused.push(format!("{PAGE_EDITS} {}: {}. {what}.", p.page_id, p.reason));
        }
        refused
    }

    /// What a call that syncs answers: `summary_part`, and the page edits the server refused
    /// since the last one in `refused`.
    pub(crate) fn summary(&self, push: PushReport, r: Option<SyncReport>) -> SyncSummary {
        let mut s = self.summary_part(push, r);
        s.refused.extend(self.parked_notices());
        s
    }

    /// One part of a sync as a summary (the caller merges several, or answers `summary` last).
    pub(crate) fn summary_part(&self, push: PushReport, r: Option<SyncReport>) -> SyncSummary {
        let r = r.unwrap_or_default();
        let tree_changed = r.tree_changed() || !push.remapped.is_empty() || push.sent > 0;
        let tasks_changed = r.tasks_changed() || push.sent > 0;
        SyncSummary {
            tree_changed,
            tasks_changed,
            pages: r.applied.pages,
            locked_pages: r.applied.locked_pages,
            removed_pages: r.applied.removed_pages,
            resynced: r.resynced,
            forgotten: r.forgotten,
            legacy: r.legacy,
            offline: push.offline,
            sent: push.sent,
            waiting: if push.offline {
                push.waiting
            } else {
                self.waiting()
            },
            refused: push.refused.clone(),
            remapped: remaps(&push),
            queued_pages: if r.queued_pages.is_empty() {
                self.store
                    .as_ref()
                    .and_then(|s| s.queued_pages().ok())
                    .unwrap_or_default()
            } else {
                r.queued_pages
            },
        }
    }

    /// After a full refetch while task changes still wait (push stopped offline), lay them over
    /// the stored tasks again.
    pub(crate) fn overlay_after(&self, workspace_id: &str, r: &SyncReport) {
        if r.resynced {
            self.overlay_queued(workspace_id);
        }
    }

    /// Push (optionally), then `pull` the workspace (or resync it in full).
    fn run_sync(
        &self,
        workspace_id: &str,
        push: bool,
        force_resync: bool,
    ) -> Result<SyncSummary, CoreError> {
        let Some(feed) = self.feed_sync() else {
            return Ok(SyncSummary::default());
        };
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        let p = if push {
            if force_resync {
                // The user asked for everything: also what the server refused before.
                let _ = feed.store().retry_refused(false);
            }
            let p = self.push_locked()?;
            if p.offline {
                return Ok(self.summary(p, None));
            }
            // Other workspaces with a refused change: put them right too (best effort).
            for w in p.refused_workspaces.iter().filter(|w| *w != workspace_id) {
                if let Ok(r) = feed.resync(w) {
                    self.overlay_after(w, &r);
                }
            }
            p
        } else {
            PushReport::default()
        };
        let resync = force_resync || p.refused_workspaces.contains(workspace_id);
        let pulled = if resync {
            feed.resync(workspace_id)
        } else {
            feed.pull(workspace_id)
        };
        match pulled {
            Ok(r) => {
                self.set_offline(false);
                self.overlay_after(workspace_id, &r);
                Ok(self.summary(p, Some(r)))
            }
            Err(FeedError::Offline(_)) => {
                self.set_offline(true);
                let mut s = self.summary(p, None);
                s.offline = true;
                Ok(s)
            }
            Err(e) => Err(core_error(e)),
        }
    }

    /// The stored tree of the workspace a node is in.
    fn stored_tree_of(&self, kind: NodeKind, id: &str) -> Option<(String, nv_api::Tree)> {
        let store = self.store.as_ref()?;
        let ws = store.workspace_of(kind.as_str(), id).ok()??;
        let tree = store.tree(&ws).ok()??;
        Some((ws, tree))
    }

    /// One tree change: applied to the store (`local`) and queued, then the queue is sent.
    /// Answers the node's id after the send (the server's, if a create got through). Without
    /// a store the change goes straight to the server.
    fn tree_write(
        &self,
        workspace_id: &str,
        kind: NodeKind,
        node_id: &str,
        op: TreeOp,
        local: impl FnOnce(&Store) -> Result<(), nv_store::StoreError>,
    ) -> Result<String, CoreError> {
        let q = QueuedTreeOp {
            seq: 0,
            workspace_id: workspace_id.to_string(),
            kind,
            node_id: node_id.to_string(),
            op,
            refused: None,
        };
        let (Some(store), Some(feed), false) =
            (&self.store, self.feed_sync(), workspace_id.is_empty())
        else {
            // No store, or a node no stored tree has: straight to the server (online only).
            let api = ApiFeed {
                api: self.api.clone(),
                store: None,
            };
            let id = match api.send_tree_op(&q).map_err(core_error)? {
                SentNode::Notebook(n) => n.id,
                SentNode::Section(s) => s.id,
                SentNode::Page(p) => p.id,
                SentNode::Done => q.node_id,
            };
            self.refresh_tree(Some(workspace_id.to_string()).filter(|w| !w.is_empty()));
            return Ok(id);
        };
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        // A node the server never took: nothing to delete there.
        if matches!(q.op, TreeOp::Delete { .. })
            && store.discard_refused_node(node_id).unwrap_or(false)
        {
            return Ok(node_id.to_string());
        }
        let queued = feed
            .queue_tree_op(workspace_id, kind, node_id, &q.op)
            .map_err(core_error)?;
        let Some(seq) = queued else {
            return Err(CoreError::Server {
                status: 403,
                message: "this page is locked".into(),
                code: Some("page_locked".into()),
            });
        };
        if let Err(e) = local(store) {
            self.set_sync_error(format!("local apply of {} {node_id}: {e}", kind.as_str()));
        }
        let p = self.push_locked()?;
        let refused = store
            .tree_ops()
            .unwrap_or_default()
            .into_iter()
            .find(|q| q.seq == seq)
            .and_then(|q| q.refused);
        if let Some(message) = refused {
            // The user is told at once and nothing was built on it yet: don't keep it.
            let _ = store.discard_tree_op(seq);
            // Put the stored copy right (its feed entries were skipped meanwhile).
            if let Ok(r) = feed.resync(workspace_id) {
                self.overlay_after(workspace_id, &r);
            }
            return Err(CoreError::Server {
                status: 400,
                message,
                code: None,
            });
        }
        Ok(p.remapped
            .iter()
            .find(|(l, _)| l == node_id)
            .map(|(_, s)| s.clone())
            .unwrap_or_else(|| node_id.to_string()))
    }

    /// Positions of `siblings` sorted, for a local position.
    fn last_plus_one(mut positions: Vec<f64>) -> f64 {
        positions.sort_by(f64::total_cmp);
        position_at(positions.clone(), positions.len() as u32)
    }
}

fn place(mut positions: Vec<f64>, index: Option<u32>) -> f64 {
    positions.sort_by(f64::total_cmp);
    let i = index.unwrap_or(positions.len() as u32);
    position_at(positions, i)
}

fn index_body(index: Option<u32>) -> Value {
    match index {
        Some(i) => json!({ "index": i }),
        None => json!({}),
    }
}

// ───────── The Core API ─────────

#[uniffi::export]
impl Core {
    /// Send every queued change, then bring the workspace's tree and tasks up to date from the
    /// server's change feed (a full refetch the first time, when the server asks, or when it
    /// has no feed). Offline is not an error: the summary says `offline` and the stored copy
    /// stays. Errors: `SignedOut`; `Network` for a store failure. Without a store: an empty
    /// summary (nothing is kept on the device).
    pub fn sync_workspace(&self, workspace_id: String) -> Result<SyncSummary, CoreError> {
        self.run_sync(&workspace_id, true, false)
    }

    /// Bring the workspace up to date from the feed without sending queued changes.
    pub fn pull_workspace(&self, workspace_id: String) -> Result<SyncSummary, CoreError> {
        self.run_sync(&workspace_id, false, false)
    }

    /// Send queued changes, those the server refused before too, then refetch the workspace in
    /// full ("refresh everything"; also after unlocking or relocking locked pages, which change
    /// what tasks show without a feed entry).
    pub fn resync_workspace(&self, workspace_id: String) -> Result<SyncSummary, CoreError> {
        self.run_sync(&workspace_id, true, true)
    }

    /// Send every queued tree and task change (all workspaces), tree changes first, oldest
    /// first. Offline: `offline` in the summary, the changes wait.
    pub fn push_changes(&self) -> Result<SyncSummary, CoreError> {
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        let p = self.push_locked()?;
        Ok(self.summary(p, None))
    }

    /// Whether the last call that talked to the server for a sync found it unreachable.
    pub fn is_offline(&self) -> bool {
        self.feed.offline.load(Ordering::SeqCst)
    }

    /// What only this device has: changes waiting to be sent, and those the server refused
    /// (`refused_changes`). All zero without a store.
    pub fn pending_changes(&self) -> PendingChanges {
        self.pending()
    }

    /// Queued tree changes, oldest first, for an outbox view (empty without a store).
    pub fn queued_tree_changes(&self) -> Vec<QueuedTreeChange> {
        let Some(store) = &self.store else {
            return Vec::new();
        };
        store
            .tree_ops()
            .unwrap_or_default()
            .into_iter()
            .map(|q| QueuedTreeChange {
                seq: q.seq,
                workspace_id: q.workspace_id,
                kind: q.kind.as_str().to_string(),
                node_id: q.node_id,
                op: op_name(&q.op).to_string(),
            })
            .collect()
    }

    /// The changes the server refused, oldest first, tree changes before task changes. They stay
    /// on this device (counted in `pending_changes`) until tried again or given up.
    pub fn refused_changes(&self) -> Vec<RefusedChange> {
        let Some(store) = &self.store else {
            return Vec::new();
        };
        let text =
            |v: &Value, path: &str| v.pointer(path).and_then(Value::as_str).map(str::to_string);
        let op_of = |v: &Value| text(v, "/op").unwrap_or_default();
        let mut out = Vec::new();
        for q in store.tree_ops().unwrap_or_default() {
            let Some(reason) = q.refused else { continue };
            let op = serde_json::to_value(&q.op).unwrap_or_default();
            let tree = store.tree(&q.workspace_id).ok().flatten();
            let id = &q.node_id;
            let title = tree.and_then(|t| match q.kind {
                NodeKind::Notebook => t
                    .notebooks
                    .into_iter()
                    .find(|n| n.id == *id)
                    .map(|n| n.name),
                NodeKind::Section => t.sections.into_iter().find(|n| n.id == *id).map(|n| n.name),
                NodeKind::Page => t.pages.into_iter().find(|n| n.id == *id).map(|n| n.title),
            });
            out.push(RefusedChange {
                seq: q.seq,
                workspace_id: q.workspace_id,
                kind: q.kind.as_str().to_string(),
                op: op_of(&op),
                reason,
                title: title
                    .or_else(|| text(&op, "/body/title"))
                    .or_else(|| text(&op, "/body/name"))
                    .unwrap_or_default(),
                record_id: q.node_id,
            });
        }
        for q in store.task_ops().unwrap_or_default() {
            let Some(reason) = q.refused else { continue };
            let op = serde_json::to_value(&q.op).unwrap_or_default();
            let stored = store.task(&q.task_id).ok().flatten().map(|t| t.title);
            out.push(RefusedChange {
                seq: q.seq,
                workspace_id: q.workspace_id,
                kind: "task".into(),
                op: op_of(&op),
                reason,
                title: stored
                    .or_else(|| text(&op, "/task/title"))
                    .or_else(|| text(&op, "/tasks/0/title"))
                    .unwrap_or_default(),
                record_id: q.task_id,
            });
        }
        for p in store.parked_page_edits().unwrap_or_default() {
            let seq = store
                .queued_updates(&p.page_id)
                .ok()
                .and_then(|q| q.first().map(|u| u.0))
                .unwrap_or_default();
            out.push(RefusedChange {
                seq,
                workspace_id: p.workspace_id,
                kind: PAGE_EDITS.into(),
                record_id: p.page_id,
                op: "update".into(),
                reason: p.reason,
                title: p.title,
            });
        }
        out
    }

    /// Send the changes the server refused once more (with everything else queued). Those it
    /// refuses again are in the summary's `refused` and stay. Sync afterwards to see the result.
    pub fn retry_refused_changes(&self) -> Result<SyncSummary, CoreError> {
        let Some(store) = &self.store else {
            return Ok(SyncSummary::default());
        };
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        store
            .retry_refused(false)
            .map_err(|e| core_error(e.into()))?;
        let p = self.push_locked()?;
        Ok(self.summary(p, None))
    }

    /// Give up a refused change (`RefusedChange::kind` and `seq`) for good. What only existed on
    /// this device goes with it: a refused new page with its text, a new section or notebook with
    /// everything made in it, a new task with its new subtasks. Ask the user first. False when it
    /// is no longer there (or no longer refused).
    pub fn discard_refused_change(&self, kind: String, seq: i64) -> Result<bool, CoreError> {
        let Some(store) = &self.store else {
            return Ok(false);
        };
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        let there = self
            .refused_changes()
            .iter()
            .any(|r| r.seq == seq && r.kind == kind);
        if !there {
            return Ok(false);
        }
        if kind == PAGE_EDITS {
            let page = self
                .refused_changes()
                .into_iter()
                .find(|r| r.seq == seq && r.kind == kind)
                .map(|r| r.record_id)
                .unwrap_or_default();
            store.discard_parked_edits(&page)
        } else if kind == "task" {
            store.discard_task_op(seq)
        } else {
            store.discard_tree_op(seq)
        }
        .map_err(|e| core_error(e.into()))
    }

    /// Whether `node_id` was made offline and the server doesn't have it yet (its id is still
    /// local). Don't open such a page live or share it; wait for `on_ids_remapped`.
    pub fn is_local_node(&self, node_id: String) -> bool {
        self.store
            .as_ref()
            .is_some_and(|s| is_local_in(s, &node_id))
    }

    /// When the workspace last pulled from the feed (Unix ms), or none.
    pub fn last_synced_at(&self, workspace_id: String) -> Option<i64> {
        let store = self.store.as_ref()?;
        let per_workspace = store.feed_synced_at(&workspace_id).ok().flatten();
        // With the account-wide feed, one pull brings every workspace the store holds.
        let account = store.account_synced_at().ok().flatten().filter(|_| {
            store
                .stored_at("tree", &workspace_id)
                .ok()
                .flatten()
                .is_some()
        });
        per_workspace.max(account)
    }

    /// The last sync problem (a refused change, a store failure), for diagnostics; none when
    /// there was none.
    pub fn sync_error(&self) -> Option<String> {
        self.feed
            .error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Hear id remaps and offline changes (replaces the previous listener).
    pub fn set_sync_listener(&self, listener: Arc<dyn SyncListener>) {
        *self.feed.listener.lock().unwrap_or_else(|e| e.into_inner()) = Some(listener);
    }

    pub fn clear_sync_listener(&self) {
        *self.feed.listener.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Ask the server again on the next sync whether it has the change feed (after an app
    /// update or a server change).
    pub fn recheck_server_features(&self) {
        if let Some(f) = self.feed_sync() {
            f.recheck_features();
        }
        *self.feed.unified.lock().unwrap_or_else(|e| e.into_inner()) = None;
        *self
            .feed
            .saved_views
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Send a page's queued offline edits when it is not open: opens it live in the
    /// background, waits until the server has every queued edit (or `timeout_ms`), closes it.
    /// True when nothing is left queued; false on timeout, no access (the edits are kept and
    /// listed in `refused_changes`, as for an open page; they are not tried again until
    /// `retry_refused_changes` or the next start), or a page made offline that the server
    /// doesn't have yet. Blocks:
    /// call off the main thread, for each of `SyncSummary::queued_pages` not open.
    pub fn flush_page_edits(&self, page_id: String, timeout_ms: u32) -> Result<bool, CoreError> {
        let Some(store) = &self.store else {
            return Ok(true);
        };
        let queued = |s: &Store| s.queued_updates(&page_id).map_or(0, |q| q.len());
        if queued(store) == 0 {
            return Ok(true);
        }
        if self.is_local_node(page_id.clone()) || store.has_parked_edits(&page_id).unwrap_or(false)
        {
            return Ok(false);
        }
        let (doc, forbidden, relay, options) = self.flush_parts(&page_id);
        let mut live = nv_sync::LiveDoc::start(
            &self.api.collab_url(&page_id),
            doc,
            self.core_session(),
            relay,
            options,
        )?;
        let end = Instant::now() + Duration::from_millis(timeout_ms as u64);
        let ok = loop {
            if forbidden.load(Ordering::SeqCst) {
                break false;
            }
            if queued(store) == 0 && live.unconfirmed() == 0 {
                break true;
            }
            if Instant::now() >= end {
                break false;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        live.close();
        Ok(ok)
    }

    // ───────── Tree writes that work offline ─────────

    /// A new notebook (as `create_notebook`), made locally at once and sent when the server
    /// can be reached. Answers its id: the server's if it got through, else a local one
    /// (remapped later). Its "General" section arrives with the next sync. `color` "" lets
    /// the server pick; `visibility` "" is shared.
    pub fn queue_create_notebook(
        &self,
        workspace_id: String,
        name: String,
        color: String,
        visibility: String,
    ) -> Result<String, CoreError> {
        let id = crate::new_task_id();
        let mut body = json!({ "name": name });
        if !color.is_empty() {
            body["color"] = json!(color);
        }
        if !visibility.is_empty() {
            body["visibility"] = json!(visibility);
        }
        let tree = self
            .store
            .as_ref()
            .and_then(|s| s.tree(&workspace_id).ok().flatten());
        let position = Self::last_plus_one(
            tree.map_or(vec![], |t| t.notebooks.iter().map(|n| n.position).collect()),
        );
        let nb = nv_api::Notebook {
            id: id.clone(),
            workspace_id: workspace_id.clone(),
            name,
            color,
            visibility: if visibility.is_empty() {
                "shared".into()
            } else {
                visibility
            },
            created_by: self.api.user().map(|u| u.id).unwrap_or_default(),
            position,
        };
        self.tree_write(
            &workspace_id,
            NodeKind::Notebook,
            &id,
            TreeOp::Create { body },
            |s| s.put_notebook(&nb),
        )
    }

    /// A new section in `notebook_id` (under `parent_id` when given), made locally at once and
    /// sent when the server can be reached. Answers its id (server's or local). `color` ""
    /// lets the server pick. Needs the notebook in a stored tree (else it goes straight to the
    /// server, online only).
    pub fn queue_create_section(
        &self,
        notebook_id: String,
        parent_id: Option<String>,
        name: String,
        color: String,
    ) -> Result<String, CoreError> {
        let id = crate::new_task_id();
        let mut body = json!({ "name": name, "notebookId": notebook_id });
        if let Some(p) = &parent_id {
            body["parentId"] = json!(p);
        }
        if !color.is_empty() {
            body["color"] = json!(color);
        }
        let found = self.stored_tree_of(NodeKind::Notebook, &notebook_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let position = Self::last_plus_one(found.map_or(vec![], |(_, t)| {
            t.sections
                .iter()
                .filter(|x| x.notebook_id == notebook_id && x.parent_id == parent_id)
                .map(|x| x.position)
                .collect()
        }));
        let sec = nv_api::Section {
            id: id.clone(),
            notebook_id,
            parent_id,
            name,
            color,
            position,
            default_template_id: None,
            no_default_template: false,
        };
        let w = ws.clone();
        self.tree_write(
            &ws,
            NodeKind::Section,
            &id,
            TreeOp::Create { body },
            move |s| s.put_section(&w, &sec),
        )
    }

    /// A new blank page at the end of `section_id`, made locally at once and sent when the
    /// server can be reached. Answers its id (server's or local: see `is_local_node`).
    pub fn queue_create_page(
        &self,
        section_id: String,
        title: String,
    ) -> Result<String, CoreError> {
        let id = crate::new_task_id();
        let body = json!({ "title": title, "sectionId": section_id });
        let found = self.stored_tree_of(NodeKind::Section, &section_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let position = Self::last_plus_one(found.map_or(vec![], |(_, t)| {
            t.pages
                .iter()
                .filter(|p| p.section_id == section_id)
                .map(|p| p.position)
                .collect()
        }));
        let page = nv_api::PageMeta {
            id: id.clone(),
            section_id,
            title,
            icon: None,
            kind: "canvas".into(),
            position,
            updated_at: crate::tasks::now_iso(),
            updated_by: self.api.user().map(|u| u.id),
            locked: false,
        };
        let w = ws.clone();
        self.tree_write(
            &ws,
            NodeKind::Page,
            &id,
            TreeOp::Create { body },
            move |s| s.put_page_meta(&w, &page),
        )
    }

    /// Rename a notebook, locally at once and on the server when it can be reached.
    pub fn queue_rename_notebook(
        &self,
        notebook_id: String,
        name: String,
    ) -> Result<(), CoreError> {
        let found = self.stored_tree_of(NodeKind::Notebook, &notebook_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let nb = found.and_then(|(_, t)| t.notebooks.into_iter().find(|n| n.id == notebook_id));
        let patch = json!({ "name": name });
        self.tree_write(
            &ws,
            NodeKind::Notebook,
            &notebook_id,
            TreeOp::Update { patch },
            |s| match nb {
                Some(mut n) => {
                    n.name = name;
                    s.put_notebook(&n)
                }
                None => Ok(()),
            },
        )
        .map(|_| ())
    }

    /// Rename a section, locally at once and on the server when it can be reached.
    pub fn queue_rename_section(&self, section_id: String, name: String) -> Result<(), CoreError> {
        let found = self.stored_tree_of(NodeKind::Section, &section_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let sec = found.and_then(|(_, t)| t.sections.into_iter().find(|n| n.id == section_id));
        let patch = json!({ "name": name });
        let w = ws.clone();
        self.tree_write(
            &ws,
            NodeKind::Section,
            &section_id,
            TreeOp::Update { patch },
            move |s| match sec {
                Some(mut x) => {
                    x.name = name;
                    s.put_section(&w, &x)
                }
                None => Ok(()),
            },
        )
        .map(|_| ())
    }

    /// Change a page's title, locally at once and on the server when it can be reached.
    /// Refused (`Server` 403 `page_locked`) for a page the stored tree shows locked.
    pub fn queue_rename_page(&self, page_id: String, title: String) -> Result<(), CoreError> {
        let found = self.stored_tree_of(NodeKind::Page, &page_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let page = found.and_then(|(_, t)| t.pages.into_iter().find(|n| n.id == page_id));
        let patch = json!({ "title": title });
        let w = ws.clone();
        self.tree_write(
            &ws,
            NodeKind::Page,
            &page_id,
            TreeOp::Update { patch },
            move |s| match page {
                Some(mut p) => {
                    p.title = title;
                    s.put_page_meta(&w, &p)
                }
                None => Ok(()),
            },
        )
        .map(|_| ())
    }

    /// Reorder a notebook to `index` among the others (none: last), locally and on the server.
    pub fn queue_move_notebook(
        &self,
        notebook_id: String,
        index: Option<u32>,
    ) -> Result<(), CoreError> {
        let found = self.stored_tree_of(NodeKind::Notebook, &notebook_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let local = found.and_then(|(_, t)| {
            let sibs = t
                .notebooks
                .iter()
                .filter(|n| n.id != notebook_id)
                .map(|n| n.position)
                .collect();
            let mut n = t.notebooks.into_iter().find(|n| n.id == notebook_id)?;
            n.position = place(sibs, index);
            Some(n)
        });
        self.tree_write(
            &ws,
            NodeKind::Notebook,
            &notebook_id,
            TreeOp::Move {
                body: index_body(index),
            },
            |s| local.map_or(Ok(()), |n| s.put_notebook(&n)),
        )
        .map(|_| ())
    }

    /// Move a section under `parent_id` (none: top level of `notebook_id`) at `index` among its
    /// new siblings (none: last), locally and on the server (which may still refuse it: the
    /// 3-level limit, into itself; then the stored tree is refetched and `Server` returned).
    pub fn queue_move_section(
        &self,
        section_id: String,
        notebook_id: String,
        parent_id: Option<String>,
        index: Option<u32>,
    ) -> Result<(), CoreError> {
        let found = self.stored_tree_of(NodeKind::Section, &section_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let local = found.and_then(|(_, t)| {
            let nb = parent_id
                .as_ref()
                .and_then(|p| t.sections.iter().find(|x| x.id == *p))
                .map_or(notebook_id.clone(), |p| p.notebook_id.clone());
            let sibs = t
                .sections
                .iter()
                .filter(|x| x.id != section_id && x.notebook_id == nb && x.parent_id == parent_id)
                .map(|x| x.position)
                .collect();
            let mut x = t.sections.into_iter().find(|x| x.id == section_id)?;
            x.position = place(sibs, index);
            x.notebook_id = nb;
            x.parent_id = parent_id.clone();
            Some(x)
        });
        let mut body = index_body(index);
        body["notebookId"] = json!(notebook_id);
        body["parentId"] = json!(parent_id);
        let w = ws.clone();
        self.tree_write(
            &ws,
            NodeKind::Section,
            &section_id,
            TreeOp::Move { body },
            move |s| local.map_or(Ok(()), |x| s.put_section(&w, &x)),
        )
        .map(|_| ())
    }

    /// Move a page to `section_id` (none: stay) at `index` among that section's other pages
    /// (none: last), locally and on the server.
    pub fn queue_move_page(
        &self,
        page_id: String,
        section_id: Option<String>,
        index: Option<u32>,
    ) -> Result<(), CoreError> {
        let found = self.stored_tree_of(NodeKind::Page, &page_id);
        let ws = found.as_ref().map(|(w, _)| w.clone()).unwrap_or_default();
        let local = found.and_then(|(_, t)| {
            let cur = t.pages.iter().find(|p| p.id == page_id)?.section_id.clone();
            let to = section_id.clone().unwrap_or(cur);
            let sibs = t
                .pages
                .iter()
                .filter(|p| p.id != page_id && p.section_id == to)
                .map(|p| p.position)
                .collect();
            let mut p = t.pages.into_iter().find(|p| p.id == page_id)?;
            p.position = place(sibs, index);
            p.section_id = to;
            Some(p)
        });
        let mut body = index_body(index);
        if let Some(sid) = &section_id {
            body["sectionId"] = json!(sid);
        }
        let w = ws.clone();
        self.tree_write(
            &ws,
            NodeKind::Page,
            &page_id,
            TreeOp::Move { body },
            move |s| local.map_or(Ok(()), |p| s.put_page_meta(&w, &p)),
        )
        .map(|_| ())
    }

    /// Delete a notebook (to the Trash, with its sections and pages): gone from the stored tree
    /// at once, sent when the server can be reached.
    pub fn queue_delete_notebook(&self, notebook_id: String) -> Result<(), CoreError> {
        self.queue_delete(NodeKind::Notebook, notebook_id, false)
    }

    /// Delete a section (to the Trash, with its subsections and pages), locally at once.
    pub fn queue_delete_section(&self, section_id: String) -> Result<(), CoreError> {
        self.queue_delete(NodeKind::Section, section_id, false)
    }

    /// Delete a page (to the Trash), locally at once. Its tasks go to the Trash with it; with
    /// `keep_open_tasks` the open ones stay in the task list without a page (ask first when
    /// `open_tasks_on_page` is not 0, as the web does).
    #[uniffi::method(default(keep_open_tasks = false))]
    pub fn queue_delete_page(
        &self,
        page_id: String,
        keep_open_tasks: bool,
    ) -> Result<(), CoreError> {
        self.queue_delete(NodeKind::Page, page_id, keep_open_tasks)
    }
}

impl Core {
    fn queue_delete(
        &self,
        kind: NodeKind,
        id: String,
        keep_open_tasks: bool,
    ) -> Result<(), CoreError> {
        let ws = self.workspace_of(kind.as_str(), &id).unwrap_or_default();
        self.tree_write(&ws, kind, &id, TreeOp::Delete { keep_open_tasks }, |s| {
            s.remove_node(kind, &id).map(|_| ())
        })
        .map(|_| ())
    }
}

/// Whether the store still queues the create of `node_id` (its id is local; see `is_local_node`).
pub(crate) fn is_local_in(store: &Store, node_id: &str) -> bool {
    store.tree_ops().is_ok_and(|ops| {
        ops.iter()
            .any(|q| q.node_id == node_id && matches!(q.op, TreeOp::Create { .. }))
    })
}
