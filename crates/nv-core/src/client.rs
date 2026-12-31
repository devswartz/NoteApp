//! The Core API's online part (M3): a `Core` for one server. Sign-in and the session (the app
//! keeps the refresh token in the keychain: `refresh_token()` after every call that may rotate
//! it, `restore_session` at launch), the workspace list, tree and tasks, and live pages.
//!
//! Calls block until the server answers: apps call them off the main thread (Swift: from a
//! `Task`). Every call is safe from several threads at once: the session's tokens sit behind a
//! lock (one refresh at a time; the others wait and use its token), HTTP goes through one
//! thread-safe agent, and the store serialises its own reads and writes.
//!
//! **Live pages.** `open_live_page` returns at once and connects on the page's own thread,
//! reconnecting by itself after drops (with backoff), refreshing the session on 4401, keeping
//! local edits until the server has them (in the store, so they survive a restart), and reporting
//! all of it as `LiveStatus` to a `LivePageListener`. `open_page` is the older form (it blocks
//! for the first connect and reports `SyncStatus`); it reconnects the same way.
//!
//! **The on-device store** (`nv-store`, a Core made with `Core::with_store`). Reads come in pairs:
//!
//! - `cached_workspaces()`, `cached_tree(..)`, `cached_tasks(..)`, `cached_page_document(..)`
//!   are local and instant: the copy last stored, or none. Safe on the main thread.
//! - `workspaces()`, `tree(..)`, `tasks(..)`, `page_document(..)` ask the server and store what
//!   it sends. When the server can't be reached (`CoreError::Network`) they return the stored copy
//!   instead, if there is one.
//!
//! So an app shows the cached copy first, then calls the server one and shows its answer. Locked
//! pages are never stored (see `nv-store`); `sign_out` clears the store, and a sign-in as another
//! user clears it first. A Core from `Core::new` has no store: the cached reads return none.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use nv_api::ApiError;
use nv_model::yrs::{ReadTxn, StateVector, Transact};
use nv_model::Page;
use nv_store::Store;

use crate::sharing::InviteLink;
use nv_sync::{AuthError, Backoff, LiveDoc, Status};
use serde_json::json;

use crate::{page_info, CoreError, PageInfo};

impl From<ApiError> for CoreError {
    fn from(e: ApiError) -> Self {
        match e {
            ApiError::Network(message) => CoreError::Network { message },
            ApiError::Http {
                status,
                message,
                code,
                ..
            } => CoreError::Server {
                status,
                message,
                code,
            },
            ApiError::SignedOut => CoreError::SignedOut,
            ApiError::Decode(message) => CoreError::Network {
                message: format!("unexpected response: {message}"),
            },
        }
    }
}

impl From<nv_sync::ConnectError> for CoreError {
    fn from(e: nv_sync::ConnectError) -> Self {
        match e {
            nv_sync::ConnectError::Refused(status) => CoreError::Server {
                status,
                message: e.to_string(),
                code: None,
            },
            e => CoreError::Network {
                message: e.to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
    /// The user's colour (#rrggbb), for avatars and cursors.
    pub color: String,
    pub email_verified: bool,
}

/// A sign-in: who, and the refresh token to keep in the keychain.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct SignedIn {
    pub user: User,
    pub refresh_token: String,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    /// owner, admin, member or viewer.
    pub role: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Notebook {
    pub id: String,
    pub name: String,
    pub color: String,
    /// shared or private.
    pub visibility: String,
    pub position: f64,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Section {
    pub id: String,
    pub notebook_id: String,
    /// The section this one is nested in, or none at the top level.
    pub parent_id: Option<String>,
    pub name: String,
    pub color: String,
    pub position: f64,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PageMeta {
    pub id: String,
    pub section_id: String,
    pub title: String,
    pub icon: Option<String>,
    pub position: f64,
    pub updated_at: String,
    pub locked: bool,
}

/// What the sidebar shows: notebooks, sections and pages, each list in no particular order (sort by `position`).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Tree {
    pub notebooks: Vec<Notebook>,
    pub sections: Vec<Section>,
    pub pages: Vec<PageMeta>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Task {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub description: String,
    pub done: bool,
    /// 1 urgent … 4 none.
    pub priority: u8,
    /// Local date, YYYY-MM-DD.
    pub due_date: Option<String>,
    /// Local time, HH:mm.
    pub due_time: Option<String>,
    pub assignee_id: Option<String>,
    /// The page the task is written on, if any.
    pub page_id: Option<String>,
    /// The task this is a subtask of.
    pub parent_id: Option<String>,
    pub tag_ids: Vec<String>,
    /// Ticked and total items of the checklists under the task on its page.
    pub checklist_done: Option<u32>,
    pub checklist_total: Option<u32>,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// On a locked page this sign-in hasn't unlocked: title and text are withheld.
    pub locked: bool,
    /// Who last set the assignee (the server sets it); none while unassigned. The Assigned by filter.
    /// Last, with a default, so code that builds a `Task` by hand keeps compiling.
    #[uniffi(default = None)]
    pub assigned_by: Option<String>,
    /// The box its line is in on its page (task-model servers; none from older ones).
    #[uniffi(default = None)]
    pub box_id: Option<String>,
    /// It has notes (on its page, or on the task when it has no line).
    #[uniffi(default = false)]
    pub has_notes: bool,
}

pub(crate) fn user(u: nv_api::User) -> User {
    User {
        id: u.id,
        email: u.email,
        name: u.name,
        color: u.color,
        email_verified: u.email_verified,
    }
}

pub(crate) fn task(t: nv_api::Task) -> Task {
    Task {
        box_id: t.box_id.clone(),
        has_notes: t.has_notes,
        done: t.status == "done",
        checklist_done: t.checklist.as_ref().map(|c| c.done),
        checklist_total: t.checklist.as_ref().map(|c| c.total),
        id: t.id,
        workspace_id: t.workspace_id,
        title: t.title,
        description: t.description,
        priority: t.priority,
        due_date: t.due_date,
        due_time: t.due_time,
        assignee_id: t.assignee_id,
        assigned_by: t.assigned_by,
        page_id: t.page_id,
        parent_id: t.parent_id,
        tag_ids: t.tag_ids,
        completed_at: t.completed_at,
        created_at: t.created_at,
        updated_at: t.updated_at,
        locked: t.locked,
    }
}

pub(crate) fn workspace(w: nv_api::Workspace) -> Workspace {
    Workspace {
        id: w.id,
        name: w.name,
        role: w.role,
        created_at: w.created_at,
    }
}

pub(crate) fn tree(t: nv_api::Tree) -> Tree {
    Tree {
        notebooks: t
            .notebooks
            .into_iter()
            .map(|n| Notebook {
                id: n.id,
                name: n.name,
                color: n.color,
                visibility: n.visibility,
                position: n.position,
            })
            .collect(),
        sections: t
            .sections
            .into_iter()
            .map(|s| Section {
                id: s.id,
                notebook_id: s.notebook_id,
                parent_id: s.parent_id,
                name: s.name,
                color: s.color,
                position: s.position,
            })
            .collect(),
        pages: t
            .pages
            .into_iter()
            .map(|p| PageMeta {
                id: p.id,
                section_id: p.section_id,
                title: p.title,
                icon: p.icon,
                position: p.position,
                updated_at: p.updated_at,
                locked: p.locked,
            })
            .collect(),
    }
}

/// Open the database at `path`. One that can't be used is never deleted (it may hold edits the
/// server hasn't seen): `Store::open_safely` works in another file beside it. If even that fails,
/// an in-memory store, so the app still works (just without an offline copy).
fn open_store(path: &Path) -> Option<Arc<Store>> {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    Store::open_safely(path)
        .or_else(|e| Store::open_in_memory_instead(&e))
        .ok()
        .map(|s| {
            // Creates the server refused: once more each time the app starts (the reason may be
            // gone, and a create can't overwrite anything).
            let _ = s.retry_refused(true);
            Arc::new(s)
        })
}

/// The session as the live pages' threads see it.
struct CoreSession(Arc<nv_api::Client>);

fn auth_error(e: ApiError) -> AuthError {
    match e {
        ApiError::SignedOut => AuthError::SignedOut,
        e => AuthError::Unavailable(e.to_string()),
    }
}

impl Core {
    /// `tasks()` before it is turned into the Core API's `Task` (or `TaskDetail`).
    pub(crate) fn tasks_raw(&self, workspace_id: &str) -> Result<Vec<nv_api::Task>, CoreError> {
        self.send_queued_quietly();
        // Unlocked: tasks of locked pages arrive in full; know which pages are locked first.
        self.refresh_lock_knowledge(Some(workspace_id.to_string()));
        let mut ts = self.fetch(
            || self.api.tasks(workspace_id),
            |s, ts| {
                let _ = s.put_tasks(workspace_id, ts);
            },
            |s| s.tasks(workspace_id).ok().flatten(),
        )?;
        if self.overlay_queued(workspace_id) {
            if let Some(stored) = self
                .store
                .as_ref()
                .and_then(|s| s.tasks(workspace_id).ok().flatten())
            {
                ts = stored;
            }
        }
        Ok(ts)
    }
}

impl nv_sync::Session for CoreSession {
    fn token(&self) -> Result<String, AuthError> {
        self.0.access_token().map_err(auth_error)
    }
    fn refresh(&self, rejected: &str) -> Result<String, AuthError> {
        self.0.access_token_replacing(rejected).map_err(auth_error)
    }
}

/// A live page's queued edits, in the store (refused there unless the page is known unlocked:
/// then they stay in memory only).
struct StoreOutbox {
    store: Arc<Store>,
    page_id: String,
    /// Access ended (4403): keep nothing more.
    forbidden: Arc<AtomicBool>,
    /// The page's stored copy follows local edits too.
    saver: Arc<crate::offline::PageSaver>,
}

impl nv_sync::Outbox for StoreOutbox {
    fn keep(&self, updates: &[Vec<u8>]) -> Vec<Option<i64>> {
        if self.forbidden.load(Ordering::SeqCst) {
            return vec![None; updates.len()];
        }
        // Called on the page's thread (or at close), outside any transaction on the document.
        self.saver.touch();
        match self.store.queue_updates(&self.page_id, updates) {
            Ok(Some(keys)) => keys.into_iter().map(Some).collect(),
            _ => vec![None; updates.len()],
        }
    }
    fn confirmed(&self, keys: &[i64]) {
        let _ = self.store.unqueue(&self.page_id, keys);
    }
}

/// Put a page's stored copy (if any) into a new document.
pub(crate) fn seed_from_store(store: &Option<Arc<Store>>, page_id: &str, doc: &nv_model::yrs::Doc) {
    use nv_model::yrs::updates::decoder::Decode;
    let Some(stored) = store
        .as_ref()
        .and_then(|s| s.page_doc(page_id).ok().flatten())
    else {
        return;
    };
    if let Ok(u) = nv_model::yrs::Update::decode_v1(&stored.doc) {
        let _ = doc
            .transact_mut_with(nv_sync::REMOTE_ORIGIN)
            .apply_update(u);
    }
}

/// Save a page's document to the store (refused there for a locked page).
fn save_page(store: &Option<Arc<Store>>, page_id: &str, doc: &nv_model::yrs::Doc) {
    if let Some(s) = store {
        let update = doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        let _ = s.put_page_doc(page_id, &update);
    }
}

/// The core for one server.
#[derive(uniffi::Object)]
pub struct Core {
    pub(crate) api: Arc<nv_api::Client>,
    pub(crate) store: Option<Arc<Store>>,
    /// Reconnect delays of live pages (tests make them short).
    backoff: Mutex<Backoff>,
    /// Task writes: their order, deleted tasks for undo, the last refusal (`tasks.rs`).
    pub(crate) tasks: crate::tasks::TaskState,
    /// This sign-in may have its locked pages unlocked (set by the unlock calls and the status
    /// calls, cleared by locking and sign-out): see `locked.rs`.
    pub(crate) maybe_unlocked: AtomicBool,
    /// Local-first sync of tree and tasks (M7, `feed.rs`).
    pub(crate) feed: crate::feed::FeedState,
    /// The live pages the app has open (`prepare_sign_out` asks them what only memory holds).
    open_pages: Mutex<Vec<std::sync::Weak<LivePage>>>,
    /// Who tasks name: the member and page-people lists (`task_people.rs`).
    pub(crate) people: crate::task_people::PeopleState,
}

impl Core {
    /// A core over any transport (tests use a scripted one), with a store at `db_path` (or none).
    /// Not exported over uniffi.
    pub fn with_transport(
        server_url: &str,
        transport: Box<dyn nv_api::Transport>,
        db_path: Option<String>,
    ) -> Arc<Core> {
        Arc::new(Core {
            api: Arc::new(nv_api::Client::with_transport(server_url, transport)),
            store: db_path.and_then(|p| open_store(Path::new(&p))),
            backoff: Mutex::new(Backoff::default()),
            tasks: Default::default(),
            maybe_unlocked: AtomicBool::new(false),
            feed: Default::default(),
            open_pages: Default::default(),
            people: Default::default(),
        })
    }

    /// The reconnect delays live pages (and the events socket) use.
    pub(crate) fn backoff(&self) -> Backoff {
        self.backoff
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Reconnect delays for live pages opened from now on: `base` doubling to `max`, with
    /// jitter (default 1 s to 30 s). Not exported over uniffi; for tests.
    pub fn set_reconnect_delays(&self, base: Duration, max: Duration) {
        *self.backoff.lock().unwrap() = Backoff {
            base,
            max,
            jitter: true,
        };
    }

    /// What a live page needs: its relay to the app, and how it keeps edits.
    fn live_parts(
        &self,
        page_id: &str,
        sink: Sink,
    ) -> (
        nv_model::yrs::Doc,
        Arc<AtomicBool>,
        Arc<Relay>,
        nv_sync::Options,
    ) {
        let doc = nv_model::new_doc();
        // Start from the stored copy, so the page shows at once (also offline). Applied before
        // the live doc observes the document: it is not a local edit and is not queued or sent
        // as one (the first sync exchanges only what the server lacks).
        seed_from_store(&self.store, page_id, &doc);
        let forbidden = Arc::new(AtomicBool::new(false));
        let saver = self.store.clone().map(|store| {
            crate::offline::PageSaver::new(page_id, doc.clone(), store, forbidden.clone())
        });
        let relay = Arc::new(Relay {
            page_id: page_id.to_string(),
            doc: doc.clone(),
            store: self.store.clone(),
            forbidden: forbidden.clone(),
            sink,
            local: self
                .store
                .as_ref()
                .is_some_and(|s| crate::feed::is_local_in(s, page_id)),
            saver: saver.clone(),
        });
        let options = nv_sync::Options {
            backoff: self.backoff.lock().unwrap().clone(),
            outbox: self.store.clone().zip(saver).map(|(store, saver)| {
                Arc::new(StoreOutbox {
                    store,
                    page_id: page_id.to_string(),
                    forbidden: forbidden.clone(),
                    saver,
                }) as Arc<dyn nv_sync::Outbox>
            }),
            restored: self
                .store
                .as_ref()
                .and_then(|s| s.queued_updates(page_id).ok())
                .unwrap_or_default(),
            auth_retries: 3,
        };
        (doc, forbidden, relay, options)
    }

    /// What `flush_page_edits` needs: a live page with no app listener.
    pub(crate) fn flush_parts(
        &self,
        page_id: &str,
    ) -> (
        nv_model::yrs::Doc,
        Arc<AtomicBool>,
        Arc<dyn nv_sync::Listener>,
        nv_sync::Options,
    ) {
        let (doc, forbidden, relay, options) = self.live_parts(page_id, Sink::Quiet);
        (doc, forbidden, relay, options)
    }

    pub(crate) fn core_session(&self) -> Arc<dyn nv_sync::Session> {
        Arc::new(CoreSession(self.api.clone()))
    }

    fn live_page(
        &self,
        page_id: String,
        doc: nv_model::yrs::Doc,
        forbidden: Arc<AtomicBool>,
        live: LiveDoc,
    ) -> Arc<LivePage> {
        let page = Arc::new(LivePage {
            page_id,
            me: self.user(),
            doc,
            store: self.store.clone(),
            forbidden,
            hooks: live.remote_hooks(),
            closed: AtomicBool::new(false),
            live: Mutex::new(Some(live)),
            ink_undo: Mutex::new(None),
            ink_model: Mutex::new(None),
            page_undo: Default::default(),
            presence: Default::default(),
        });
        let mut open = self.open_pages.lock().unwrap_or_else(|e| e.into_inner());
        open.retain(|p| p.strong_count() > 0);
        open.push(Arc::downgrade(&page));
        page
    }

    /// Open pages with edits the server hasn't confirmed and this device can't keep (an
    /// unlocked locked page, or no store): signing out loses them.
    pub(crate) fn unkept_pages(&self) -> Vec<String> {
        let open: Vec<Arc<LivePage>> = {
            let mut open = self.open_pages.lock().unwrap_or_else(|e| e.into_inner());
            open.retain(|p| p.strong_count() > 0);
            open.iter().filter_map(|p| p.upgrade()).collect()
        };
        let mut pages = Vec::new();
        for p in open {
            if p.unkept_updates() > 0 && !pages.contains(&p.page_id) {
                pages.push(p.page_id.clone());
            }
        }
        pages
    }

    pub(crate) fn signed_in(&self, s: nv_api::AuthSession) -> SignedIn {
        // Another account may have signed in on this Core: the lists in memory were the last one's.
        self.people.clear();
        if let Some(store) = &self.store {
            let _ = store.set_account(&s.user.id);
        }
        SignedIn {
            user: user(s.user),
            refresh_token: s.refresh_token,
        }
    }

    /// A server read, stored when it arrives; the stored copy when the server can't be reached.
    fn fetch<T>(
        &self,
        fetch: impl FnOnce() -> Result<T, ApiError>,
        put: impl FnOnce(&Store, &T),
        cached: impl FnOnce(&Store) -> Option<T>,
    ) -> Result<T, CoreError> {
        match fetch() {
            Ok(v) => {
                if let Some(s) = &self.store {
                    put(s, &v);
                }
                Ok(v)
            }
            Err(e) => {
                let e = CoreError::from(e);
                if matches!(e, CoreError::Network { .. }) {
                    if let Some(v) = self.store.as_deref().and_then(cached) {
                        return Ok(v);
                    }
                }
                Err(e)
            }
        }
    }
}

impl Core {
    /// `sign_out`; `keep_unsent: false` drops what the server hasn't seen too (the account is gone).
    pub(crate) fn end_session(&self, keep_unsent: bool) {
        // A write on its way (from `prepare_sign_out`) leaves the queue when it is answered: keeping
        // it as well would send it twice. Not for long, though: signing out must not hang.
        let end = Instant::now() + Duration::from_secs(3);
        let _one = loop {
            match self.tasks.order.try_lock() {
                Ok(one) => break Some(one),
                Err(std::sync::TryLockError::Poisoned(e)) => break Some(e.into_inner()),
                Err(_) if Instant::now() >= end => break None,
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        };
        self.api.logout();
        self.tasks.clear();
        self.people.clear();
        self.feed.clear();
        self.set_maybe_unlocked(false);
        if let Some(s) = &self.store {
            let _ = if keep_unsent { s.sign_out() } else { s.clear() };
        }
    }

    /// Send queued tree and task changes, then page edits, until `end` or the server is unreachable.
    fn send_waiting(&self, end: Instant) {
        if self.push_changes().is_err() {
            return;
        }
        for page in self.unsent_pages() {
            let left = end.saturating_duration_since(Instant::now()).as_millis() as u32;
            if left == 0 || self.is_offline() {
                return;
            }
            let _ = self.flush_page_edits(page, left);
        }
    }
}

#[uniffi::export]
impl Core {
    /// A core talking to `server_url`, e.g. `https://app.notiveloapp.com`, with no on-device
    /// store: every read goes to the server and the `cached_*` reads return none.
    #[uniffi::constructor]
    pub fn new(server_url: String) -> Arc<Core> {
        Arc::new(Core {
            api: Arc::new(nv_api::Client::new(&server_url)),
            store: None,
            backoff: Mutex::new(Backoff::default()),
            tasks: Default::default(),
            maybe_unlocked: AtomicBool::new(false),
            feed: Default::default(),
            open_pages: Default::default(),
            people: Default::default(),
        })
    }

    /// A core talking to `server_url` that keeps an on-device copy of the account's data in the
    /// SQLite database at `db_path` (created if missing, with its folder). A file there that can't
    /// be used (from a newer app, damaged, busy) is kept, another beside it is used, and
    /// `store_error` says why. Use one file per app install, e.g. in Application Support, excluded from backups.
    #[uniffi::constructor]
    pub fn with_store(server_url: String, db_path: String) -> Arc<Core> {
        Arc::new(Core {
            api: Arc::new(nv_api::Client::new(&server_url)),
            store: open_store(Path::new(&db_path)),
            backoff: Mutex::new(Backoff::default()),
            tasks: Default::default(),
            maybe_unlocked: AtomicBool::new(false),
            feed: Default::default(),
            open_pages: Default::default(),
            people: Default::default(),
        })
    }

    /// Whether this core keeps an on-device store.
    pub fn has_store(&self) -> bool {
        self.store.is_some()
    }

    /// The last store write that failed, if any (the calls that wrote carried on), or why the
    /// usual database file isn't the one in use, for diagnostics.
    pub fn store_error(&self) -> Option<String> {
        self.store.as_ref()?.last_error()
    }

    /// Pages with local edits the server hasn't confirmed yet (kept in the store; they are sent
    /// the next time the page is open live). Empty without a store. Pages whose edits the server
    /// refused are not here: they are in `refused_changes` (and counted in `pending_changes`).
    pub fn unsent_pages(&self) -> Vec<String> {
        self.store
            .as_ref()
            .and_then(|s| s.queued_pages().ok())
            .unwrap_or_default()
    }

    pub fn sign_in(&self, email: String, password: String) -> Result<SignedIn, CoreError> {
        Ok(self.signed_in(self.api.login(&email, &password)?))
    }

    /// Create an account (when the server allows sign-ups) and sign in to it.
    pub fn register(
        &self,
        name: String,
        email: String,
        password: String,
    ) -> Result<SignedIn, CoreError> {
        Ok(self.signed_in(self.api.register(&name, &email, &password)?))
    }

    /// `register` from an emailed invite link (`parse_invite_link`): sends its `{ token, proof }`
    /// when the link had a proof. For the invited address the account starts confirmed and has
    /// joined the workspace (`user.email_verified`); any other address is confirmed by email.
    pub fn register_invited(
        &self,
        name: String,
        email: String,
        password: String,
        invite: Option<InviteLink>,
    ) -> Result<SignedIn, CoreError> {
        let pair = invite
            .as_ref()
            .and_then(|i| i.proof.as_deref().map(|p| (i.token.as_str(), p)));
        Ok(self.signed_in(self.api.register_invited(&name, &email, &password, pair)?))
    }

    /// Resume a sign-in kept from before (its refresh token). `SignedOut` when it no longer works.
    pub fn restore_session(&self, refresh_token: String) -> Result<SignedIn, CoreError> {
        Ok(self.signed_in(self.api.restore(&refresh_token)?))
    }

    /// Import the sign-in of the app this one replaces (Tauri, Capacitor; final-release-plan
    /// §5.4): the old app's refresh token is forked on the server (POST /auth/fork) into a new,
    /// independent sign-in for this app; the old app's sign-in keeps working, so both can run at
    /// once. The new refresh token reaches the `TokenListener` before it is used. Errors:
    /// `SignedOut` when the server rejects the old token (expired, revoked, rotated away): show
    /// the normal sign-in; `Network` when it can't be reached: try again next launch; `Server`
    /// with status 429 when rate-limited: also try again later. Never logs the token.
    pub fn import_session(&self, old_refresh_token: String) -> Result<SignedIn, CoreError> {
        Ok(self.signed_in(self.api.fork(&old_refresh_token)?))
    }

    /// The current refresh token. It rotates when the session refreshes: store it again after calls.
    pub fn refresh_token(&self) -> Option<String> {
        self.api.session_refresh_token()
    }

    pub fn user(&self) -> Option<User> {
        self.api.user().map(user)
    }

    /// Before `sign_out`: try to send what is waiting, for at most `max_ms`, and answer what still
    /// isn't sent. When `total` isn't 0, warn before signing out ("You have N unsynced changes");
    /// `sign_out` keeps them for this account, except those of `unkept_pages` (edits on an
    /// unlocked locked page are in memory only): for those, say that they will be lost. Call it
    /// with the pages still open: an open page sends its own edits, and this waits while it
    /// can. Returns at once when nothing is waiting. Blocks.
    pub fn prepare_sign_out(self: Arc<Self>, max_ms: u32) -> crate::feed::PendingChanges {
        let waiting = self.pending_changes();
        let unkept = self.unkept_pages();
        if waiting.total == 0 && unkept.is_empty() {
            return waiting;
        }
        let end = Instant::now() + Duration::from_millis(max_ms as u64);
        if waiting.total > 0 {
            // On its own thread: a request may take longer than this may wait.
            let (done, finished) = std::sync::mpsc::channel();
            let core = self.clone();
            std::thread::spawn(move || {
                core.send_waiting(end);
                let _ = done.send(());
            });
            let _ = finished.recv_timeout(end.saturating_duration_since(Instant::now()));
        }
        // Edits only memory holds go out on their page's own connection: wait for the server's
        // receipt while it can be reached.
        while Instant::now() < end && !self.is_offline() && !self.unkept_pages().is_empty() {
            std::thread::sleep(Duration::from_millis(50));
        }
        let mut left = self.pending_changes();
        left.unkept_pages = self.unkept_pages();
        left.total += left.unkept_pages.len() as u32;
        left
    }

    /// Sign out here, revoke the session on the server, and clear the on-device store. Changes the
    /// server hasn't seen are kept on this device for this account only, and are sent when it signs
    /// in again.
    pub fn sign_out(&self) {
        self.end_session(true);
    }

    /// The workspace list as last stored on this device, or none (local, instant). In the user's
    /// own order (`set_workspace_order`), as `workspaces` is.
    pub fn cached_workspaces(&self) -> Option<Vec<Workspace>> {
        let store = self.store.as_ref().filter(|s| !s.account_in_doubt())?;
        let ws = store.workspaces().ok()??;
        let ws = self.in_workspace_order(ws, |w| w.id.as_str());
        Some(ws.into_iter().map(workspace).collect())
    }

    /// The workspace list from the server, stored on this device. Offline (`Network`): the
    /// stored copy when there is one.
    pub fn workspaces(&self) -> Result<Vec<Workspace>, CoreError> {
        let ws = self.fetch(
            || self.api.workspaces(),
            |s, ws| {
                let _ = s.put_workspaces(ws);
            },
            |s| s.workspaces().ok().flatten(),
        )?;
        let ws = self.in_workspace_order(ws, |w| w.id.as_str());
        Ok(ws.into_iter().map(workspace).collect())
    }

    /// A workspace's tree as last stored on this device, or none (local, instant).
    pub fn cached_tree(&self, workspace_id: String) -> Option<Tree> {
        Some(tree(self.store.as_ref()?.tree(&workspace_id).ok()??))
    }

    /// A workspace's tree from the server, stored on this device (dropping the stored documents
    /// of pages that are now locked or gone). Offline (`Network`): the stored copy when there is one.
    pub fn tree(&self, workspace_id: String) -> Result<Tree, CoreError> {
        Ok(tree(self.fetch(
            || self.api.tree(&workspace_id),
            |s, t| {
                // Not over queued offline tree changes (`sync_workspace` merges those).
                if !self.tree_ops_queued(Some(&workspace_id)) {
                    let _ = s.put_tree(&workspace_id, t);
                }
            },
            |s| s.tree(&workspace_id).ok().flatten(),
        )?))
    }

    /// A workspace's tasks as last stored on this device, or none (local, instant).
    pub fn cached_tasks(&self, workspace_id: String) -> Option<Vec<Task>> {
        let ts = self.store.as_ref()?.tasks(&workspace_id).ok()??;
        Some(ts.into_iter().map(task).collect())
    }

    /// The workspace's tasks from the server, as the task views list them, stored on this
    /// device. Task changes queued offline are sent first, and those still waiting are laid
    /// over the list. Offline (`Network`): the stored copy when there is one.
    pub fn tasks(&self, workspace_id: String) -> Result<Vec<Task>, CoreError> {
        Ok(self
            .tasks_raw(&workspace_id)?
            .into_iter()
            .map(task)
            .collect())
    }

    /// A new task, standalone or on a page (`page_id`), with an id the core makes. Added to the
    /// stored tasks; offline it is queued (as `create_task_with`).
    pub fn create_task(
        &self,
        workspace_id: String,
        title: String,
        page_id: Option<String>,
    ) -> Result<Task, CoreError> {
        self.create_task_with(
            workspace_id,
            crate::NewTaskInput {
                id: None,
                title,
                page_id,
                parent_id: None,
                done: false,
                ..Default::default()
            },
        )
    }

    /// Tick or untick a task. The stored copy is updated; offline the change is queued when the
    /// store knows the task (sent in order with the other task changes).
    pub fn set_task_done(&self, task_id: String, done: bool) -> Result<Task, CoreError> {
        self.edit_task(
            &task_id,
            json!({ "status": if done { "done" } else { "open" } }),
        )
    }

    /// A page's document as last stored on this device, or none (local, instant). Never one
    /// of a locked page.
    pub fn cached_page_document(&self, page_id: String) -> Option<Vec<u8>> {
        Some(self.store.as_ref()?.page_doc(&page_id).ok()??.doc)
    }

    /// A page's document as the server last saved it (a Yjs update; `read_page` reads it),
    /// stored on this device unless the page is locked. Offline (`Network`): the stored copy
    /// when there is one.
    pub fn page_document(&self, page_id: String) -> Result<Vec<u8>, CoreError> {
        self.refresh_lock_knowledge(self.page_workspace(&page_id));
        self.fetch(
            || self.api.page_doc(&page_id),
            |s, d| {
                let _ = s.put_page_doc(&page_id, d);
            },
            |s| s.page_doc(&page_id).ok().flatten().map(|d| d.doc),
        )
    }

    /// Open a page live and return at once: the page connects on its own thread and stays in
    /// sync until closed, reconnecting by itself. The listener hears every `LiveStatus` and
    /// every change (anyone's). Local edits (`LivePage::apply_update`) are kept until the server
    /// has them: in the store (unless the page is locked or not in a stored tree), so ones made
    /// offline are sent the next time the page opens, even after a restart; opening a page with
    /// such edits applies them to the document first. Close it when the page leaves the screen.
    /// With a store, the document starts from the stored copy (shown at once, also offline; not
    /// queued or sent as an edit) and is saved on this device as it changes (at most once a
    /// second, and when it is in sync and when it closes), unless the page is locked.
    ///
    /// A page made offline (`is_local_node`) never connects under its local id: the server
    /// doesn't know it (it would answer 4403). It reports `Reconnecting` (code none, reason
    /// `nv_sync::HELD_REASON`) once and keeps its edits in the store; after
    /// `on_ids_remapped` close it and open it again under the server's id (the remap moves the
    /// stored copy and the edits kept until then to that id).
    pub fn open_live_page(
        &self,
        page_id: String,
        listener: Arc<dyn LivePageListener>,
    ) -> Result<Arc<LivePage>, CoreError> {
        self.refresh_lock_knowledge(self.page_workspace(&page_id));
        let (doc, forbidden, relay, options) = self.live_parts(&page_id, Sink::Live(listener));
        let url = self.api.collab_url(&page_id);
        let session = Arc::new(CoreSession(self.api.clone()));
        let live = if relay.local {
            // Held for good: once remapped this id is stale (and would still get 4403).
            let hold: Arc<dyn nv_sync::Hold> = Arc::new(|| true);
            LiveDoc::start_held(&url, doc.clone(), session, relay, options, hold)?
        } else {
            LiveDoc::start(&url, doc.clone(), session, relay, options)?
        };
        Ok(self.live_page(page_id, doc, forbidden, live))
    }

    /// Open a page live, the older way: blocks until the socket is open (errors as before),
    /// then works like `open_live_page` (reconnects by itself, keeps edits), reporting
    /// `SyncStatus`: a drop is `Failed` (or `Closed` with the server's code, e.g. 4401 while it
    /// refreshes the session) and needs no reopening; the end is `Closed` 1000 (closed),
    /// 4403 (no access) or 4401 (signed out).
    pub fn open_page(
        &self,
        page_id: String,
        listener: Arc<dyn PageListener>,
    ) -> Result<Arc<LivePage>, CoreError> {
        self.refresh_lock_knowledge(self.page_workspace(&page_id));
        let token = self.api.access_token()?;
        let url = self.api.collab_url(&page_id);
        let socket = nv_sync::open_socket(&url, &token)?;
        let (doc, forbidden, relay, options) = self.live_parts(&page_id, Sink::Sync(listener));
        let live = LiveDoc::start_connected(
            socket,
            token,
            &url,
            doc.clone(),
            Arc::new(CoreSession(self.api.clone())),
            relay,
            options,
        )?;
        Ok(self.live_page(page_id, doc, forbidden, live))
    }
}

/// A live page's connection, as `open_live_page` reports it.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum LiveStatus {
    /// Opening the connection: `attempt` 0 the first time, else how many tries in a row failed.
    Connecting { attempt: u32 },
    /// Connected, waiting for the server's copy.
    Connected,
    /// Up to date with the server; edits flow both ways (and queued ones have been sent).
    Synced,
    /// Not connected; the core tries again in `in_ms` milliseconds (0: at once, after
    /// refreshing the session). `attempt` counts from 1 and starts again after a sync. `code`
    /// is the server's close code when it closed the connection (none: network). Local edits
    /// are kept meanwhile. Nothing to do: show "offline" or "reconnecting".
    Reconnecting {
        attempt: u32,
        in_ms: u64,
        code: Option<u16>,
        reason: String,
    },
    /// Stopped for good: the last status. No more reconnecting.
    Ended { reason: LiveEnd, message: String },
}

/// Why a live page stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum LiveEnd {
    /// `close()` was called.
    Closed,
    /// The server says this user can't open the page (any more): it was locked, deleted, or
    /// shared away (close code 4403). Its stored copy and queued edits are deleted, except for a
    /// page made offline (`is_local_node`), whose edits are kept for when the server has it.
    NoAccess,
    /// The session couldn't be refreshed (the refresh token was rejected): sign in again.
    SignedOut,
}

/// Told about a page opened with `open_live_page`. Called on the page's own thread: hop to the
/// main thread to update UI.
#[uniffi::export(with_foreign)]
pub trait LivePageListener: Send + Sync {
    fn on_status(&self, status: LiveStatus);
    /// The page changed (the initial sync, or someone's edit): its new state.
    fn on_change(&self, page: PageInfo);
}

#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum SyncStatus {
    /// Connected, waiting for the server's copy.
    Connected,
    /// Up to date with the server; edits flow both ways.
    Synced,
    /// The connection closed: 1000 by us, 4401 token expired (reopen), 4403 no access.
    Closed {
        code: u16,
        reason: String,
    },
    Failed {
        message: String,
    },
}

/// Told about a page opened with `open_page`. Called on the core's sync thread: hop to the main thread to update UI.
#[uniffi::export(with_foreign)]
pub trait PageListener: Send + Sync {
    fn on_status(&self, status: SyncStatus);
    /// The page changed (the initial sync, or someone's edit): its new state.
    fn on_change(&self, page: PageInfo);
}

/// Who hears a live page.
enum Sink {
    Live(Arc<dyn LivePageListener>),
    Sync(Arc<dyn PageListener>),
    /// No app listener (`flush_page_edits`).
    Quiet,
}

struct Relay {
    page_id: String,
    doc: nv_model::yrs::Doc,
    store: Option<Arc<Store>>,
    forbidden: Arc<AtomicBool>,
    sink: Sink,
    /// The page was made offline (its id local) when it was opened: a 4403 keeps its edits.
    local: bool,
    /// Saves the document as it changes (none without a store).
    saver: Option<Arc<crate::offline::PageSaver>>,
}

fn live_status(s: Status) -> LiveStatus {
    match s {
        Status::Connecting { attempt } => LiveStatus::Connecting { attempt },
        Status::Connected => LiveStatus::Connected,
        Status::Synced => LiveStatus::Synced,
        Status::Reconnecting {
            attempt,
            in_ms,
            code,
            reason,
        } => LiveStatus::Reconnecting {
            attempt,
            in_ms,
            code,
            reason,
        },
        Status::Closed { code, reason } => LiveStatus::Ended {
            reason: match code {
                4403 => LiveEnd::NoAccess,
                4401 => LiveEnd::SignedOut,
                _ => LiveEnd::Closed,
            },
            message: reason,
        },
    }
}

/// The older statuses: a drop as `Failed` (or `Closed` with the server's code), as before.
fn sync_status(s: Status) -> Option<SyncStatus> {
    Some(match s {
        Status::Connecting { .. } => return None,
        Status::Connected => SyncStatus::Connected,
        Status::Synced => SyncStatus::Synced,
        Status::Reconnecting {
            code: Some(code),
            reason,
            ..
        } => SyncStatus::Closed { code, reason },
        Status::Reconnecting { reason, .. } => SyncStatus::Failed { message: reason },
        Status::Closed { code, reason } => SyncStatus::Closed { code, reason },
    })
}

impl Relay {
    fn is_local(&self) -> bool {
        self.local
            || self
                .store
                .as_ref()
                .is_some_and(|s| crate::feed::is_local_in(s, &self.page_id))
    }
}

impl nv_sync::Listener for Relay {
    fn on_status(&self, s: Status) {
        match &s {
            // In sync with the server: keep this copy (the store refuses a locked page).
            Status::Synced if !self.forbidden.load(Ordering::SeqCst) => {
                save_page(&self.store, &self.page_id, &self.doc)
            }
            // A page made offline: the server just doesn't know its id yet. Keep everything.
            Status::Closed { code: 4403, .. } if self.is_local() => {}
            // The server won't take this page (access ended, the page is gone or locked, the
            // e-mail isn't verified): drop the stored copy. Edits it never got are not deleted:
            // they are parked (`nv_store` `parked.rs`), listed in `refused_changes`, and tried
            // again when the app next starts.
            Status::Closed { code: 4403, reason } => {
                self.forbidden.store(true, Ordering::SeqCst);
                if let Some(store) = &self.store {
                    let why = match reason.trim() {
                        "" | "Forbidden" => "No access to this page",
                        r => r,
                    };
                    let _ = store.park_page_edits(&self.page_id, why);
                }
            }
            _ => {}
        }
        match &self.sink {
            Sink::Live(l) => l.on_status(live_status(s)),
            Sink::Sync(l) => {
                if let Some(s) = sync_status(s) {
                    l.on_status(s)
                }
            }
            Sink::Quiet => {}
        }
    }
    fn on_doc_changed(&self) {
        // Someone's edit (or the first sync): keep the stored copy current, so it is never
        // older than the screen if the app is killed. (A no-op once access ended.)
        if let Some(saver) = &self.saver {
            saver.touch();
        }
        let l: &dyn Fn(PageInfo) = match &self.sink {
            Sink::Live(l) => &|p| l.on_change(p),
            Sink::Sync(l) => &|p| l.on_change(p),
            Sink::Quiet => return,
        };
        l(page_info(&Page::read(&self.doc)));
    }
}

/// A page open live.
#[derive(uniffi::Object)]
pub struct LivePage {
    page_id: String,
    me: Option<User>,
    doc: nv_model::yrs::Doc,
    store: Option<Arc<Store>>,
    /// Set when the server closed with 4403: nothing is saved after that.
    forbidden: Arc<AtomicBool>,
    /// Run around every remote update of `doc`, on the connection's thread.
    hooks: nv_sync::RemoteHooks,
    /// `close()` was called: edits made on `doc` from now on aren't sent.
    closed: AtomicBool,
    live: Mutex<Option<LiveDoc>>,
    /// Ink undo (see `ink.rs`), made at the first ink edit.
    pub(crate) ink_undo: Mutex<Option<nv_model::yrs::undo::UndoManager<u64>>>,
    /// The ink model and its observer (`ink_model.rs`), made at the first `ink_model()`.
    pub(crate) ink_model: Mutex<Option<crate::ink_model::ModelHold>>,
    /// Page-level undo: the shared stamp counter and the live text sessions (`page_undo.rs`).
    pub(crate) page_undo: crate::page_undo::PageUndo,
    /// What this client shows the others (see `announce_presence`, `set_local_cursor`).
    presence: Mutex<PresenceState>,
}

/// This client's awareness state: the user's flags and the caret (a Yjs relative position pair).
#[derive(Default)]
struct PresenceState {
    /// Set by `announce_presence`; none until then.
    can_edit: Option<bool>,
    /// `{"anchor": <relative position>, "head": <relative position>}`, or none.
    cursor: Option<serde_json::Value>,
}

// Used by the editor stream's `EditorSession::open_live` (not written yet) and the tests.
#[cfg_attr(not(test), allow(dead_code))]
/// For code in this crate that binds to the live document itself (the editor session's
/// `open_live`). See docs/rewrite/status/core.md, "For editor: the live doc".
///
/// - **Local edits.** Any transaction on `doc()` whose origin isn't `nv_sync::REMOTE_ORIGIN`
///   is a local edit: LiveDoc's update observer takes it (on the editing thread, when the
///   transaction commits), keeps it in the outbox (the store) and sends it, exactly like
///   `apply_update`. It isn't reported back as a remote change (`on_change` and the remote hooks
///   fire only for updates that arrive from the server; the server's echo of it changes nothing,
///   so hooks are told `false`).
/// - **Remote edits.** Each update from the server is applied on the page's connection thread
///   inside every hook added with `add_remote_hook` (first added outermost). That thread holds
///   no lock of the core's or nv-sync's while it calls a hook, and no yrs transaction; `apply()`
///   opens a write transaction on `doc()` and commits it before it returns. So a hook may take
///   its own mutex, then call `apply()`; it must hold no yrs transaction on `doc()` while it does,
///   and must not wait for the connection's thread (`close()`).
/// - Edits queued while offline (from the store) are in `doc()` before `open_live_page`
///   returns; nothing is applied through the hooks for them.
impl LivePage {
    /// The page's live document (shared, not a copy: `Doc` is a handle).
    pub(crate) fn doc(&self) -> &nv_model::yrs::Doc {
        &self.doc
    }

    /// Run `hook` around every remote update from now on. Returns its id for
    /// `remove_remote_hook`. Hold the hooked state through a `Weak` if it holds this page.
    pub(crate) fn add_remote_hook(&self, hook: Arc<dyn nv_sync::RemoteHook>) -> u64 {
        self.hooks.add(hook)
    }

    pub(crate) fn remove_remote_hook(&self, id: u64) {
        self.hooks.remove(id);
    }

    /// `close()` was called (or the page was never connected): edits on `doc()` aren't sent.
    pub(crate) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

/// Someone else's caret in one box of the page, in view offsets.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct BoxCursor {
    /// The awareness client (one per window); stable while that window is on the page.
    pub client_id: u64,
    /// The person (empty when their client doesn't say).
    pub user_id: String,
    pub name: String,
    /// `#rrggbb`.
    pub color: String,
    pub box_id: String,
    /// Offsets in the box's `text_for_view()` (UTF-16 units); equal for a caret.
    pub anchor: u32,
    pub head: u32,
}

/// One awareness state's caret, resolved into the box it is in (none: no caret, or not in a box).
fn cursor_of(
    doc: &nv_model::yrs::Doc,
    boxes: &[String],
    client_id: u64,
    state: &str,
) -> Option<BoxCursor> {
    let v: serde_json::Value = serde_json::from_str(state).ok()?;
    let c = v.get("cursor").filter(|c| c.is_object())?;
    let anchor: nv_model::yrs::StickyIndex =
        serde_json::from_value(c.get("anchor")?.clone()).ok()?;
    let head: Option<nv_model::yrs::StickyIndex> = c
        .get("head")
        .and_then(|h| serde_json::from_value(h.clone()).ok());
    for id in boxes {
        let field = nv_model::page::box_field(id);
        let Some(a) = nv_editor::remote::relative_to_view_offset(doc, &field, &anchor) else {
            continue;
        };
        let h = head
            .as_ref()
            .and_then(|h| nv_editor::remote::relative_to_view_offset(doc, &field, h))
            .unwrap_or(a);
        let user = v.get("user");
        let text = |k: &str| {
            user.and_then(|u| u.get(k))
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string()
        };
        let color = Some(text("color"))
            .filter(|c| c.len() == 7 && c.starts_with('#'))
            .unwrap_or_else(|| "#6366f1".into());
        return Some(BoxCursor {
            client_id,
            user_id: text("id"),
            name: text("name"),
            color,
            box_id: id.clone(),
            anchor: a as u32,
            head: h as u32,
        });
    }
    None
}

impl LivePage {
    /// Send this client's awareness state: the user, and the caret if there is one. Nothing until
    /// `announce_presence` has run.
    fn publish_presence(&self) {
        let (can_edit, cursor) = {
            let p = self.presence.lock().unwrap();
            let Some(can_edit) = p.can_edit else { return };
            (can_edit, p.cursor.clone())
        };
        let live = self.live.lock().unwrap();
        let (Some(me), Some(l)) = (&self.me, live.as_ref()) else {
            return;
        };
        l.set_presence(
            &json!({
                "user": { "id": me.id, "name": me.name, "color": me.color, "canEdit": can_edit },
                "cursor": cursor,
            })
            .to_string(),
        );
    }
}

#[uniffi::export]
impl LivePage {
    pub fn page_id(&self) -> String {
        self.page_id.clone()
    }

    /// The page as it is now.
    pub fn info(&self) -> PageInfo {
        page_info(&Page::read(&self.doc))
    }

    /// The whole document as a Yjs update (to save, or to read with `read_page`).
    pub fn document(&self) -> Vec<u8> {
        self.doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default())
    }

    /// Apply a local edit (a Yjs update); it is sent to everyone on the page.
    pub fn apply_update(&self, update: Vec<u8>) -> Result<(), CoreError> {
        let live = self.live.lock().unwrap();
        let live = live.as_ref().ok_or(CoreError::Network {
            message: "the page is closed".into(),
        })?;
        live.apply_local_update(&update)
            .map_err(|e| CoreError::InvalidPage {
                message: e.to_string(),
            })
    }

    /// Show the signed-in user to the others on the page, as the web app does (src/editor/collab.ts).
    /// Keeps the caret set by `set_local_cursor`.
    pub fn announce_presence(&self, can_edit: bool) {
        self.presence.lock().unwrap().can_edit = Some(can_edit);
        self.publish_presence();
    }

    /// Show where this user's caret or selection is, as y-prosemirror's cursor plugin does
    /// (awareness field `cursor`: `{anchor, head}` as Yjs relative positions), so the web and the
    /// other apps draw it. `anchor` and `head` are offsets in the box's `text_for_view()` (the
    /// same space as `EditorSession.viewSelection()`, UTF-16 units). Sent when
    /// `announce_presence` has run (the user's name and colour go with it); a position that can't
    /// be tied to the box's text clears the caret. Cheap: call it on every selection change.
    pub fn set_local_cursor(&self, box_id: String, anchor: u32, head: u32) {
        let field = nv_model::page::box_field(&box_id);
        let rel =
            |o: u32| nv_editor::remote::view_offset_to_relative(&self.doc, &field, o as usize);
        let cursor = match (rel(anchor), rel(head)) {
            (Some(a), Some(h)) => Some(json!({ "anchor": a, "head": h })),
            _ => None,
        };
        {
            let mut p = self.presence.lock().unwrap();
            if p.cursor == cursor {
                return;
            }
            p.cursor = cursor;
        }
        self.publish_presence();
    }

    /// Take the caret off the others' screens (the editor lost focus, the page closed).
    pub fn clear_local_cursor(&self) {
        {
            let mut p = self.presence.lock().unwrap();
            if p.cursor.is_none() {
                return;
            }
            p.cursor = None;
        }
        self.publish_presence();
    }

    /// The other people's carets in this page's boxes, ready to draw: one per other client that
    /// has a caret in a box (a person with two windows open has two; this client's own is left
    /// out). `anchor` and `head` are offsets in the box's `text_for_view()` (UTF-16 units), as
    /// `EditorSession.setViewSelection` and `ViewRender.remoteCursors` use. Poll it when
    /// presence changes or on a timer; positions follow edits because they are Yjs relative
    /// positions.
    pub fn remote_cursors(&self) -> Vec<BoxCursor> {
        let states = match self.live.lock().unwrap().as_ref() {
            Some(l) => l.presence(),
            None => return Vec::new(),
        };
        let mine = self.doc.client_id().get();
        let boxes: Vec<String> = {
            let txn = self.doc.transact();
            nv_model::page::box_geoms(&txn)
                .into_iter()
                .map(|b| b.id)
                .collect()
        };
        let mut out = Vec::new();
        for (client_id, json) in states {
            if client_id == mine {
                continue;
            }
            if let Some(c) = cursor_of(&self.doc, &boxes, client_id, &json) {
                out.push(c);
            }
        }
        out
    }

    /// Everyone's presence on the page as JSON states (this user's included).
    pub fn presence(&self) -> Vec<String> {
        self.live
            .lock()
            .unwrap()
            .as_ref()
            .map(|l| l.presence().into_iter().map(|(_, s)| s).collect())
            .unwrap_or_default()
    }

    /// Local edits the server hasn't confirmed yet (0 when everything is on the server).
    /// `Core::prepare_sign_out` says which of them this device can't keep.
    pub fn unsent_updates(&self) -> u32 {
        self.live
            .lock()
            .unwrap()
            .as_ref()
            .map_or(0, |l| l.unconfirmed() as u32)
    }

    /// Close the connection, promptly (also while it waits to reconnect): the listener hears
    /// `Ended { Closed }` (`Closed { code: 1000 }` for `open_page`) last. Edits not yet
    /// confirmed stay in the store for next time. With a store, the document is saved on this
    /// device, unless the page is locked or access ended.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Some(mut l) = self.live.lock().unwrap().take() {
            l.close();
            if !self.forbidden.load(Ordering::SeqCst) {
                save_page(&self.store, &self.page_id, &self.doc);
            }
        }
    }
}

impl LivePage {
    /// Unconfirmed local edits that are in memory only, so closing the page (or signing out)
    /// loses them: the store refused them (the page is locked, or access ended), or there is
    /// no store.
    pub(crate) fn unkept_updates(&self) -> usize {
        let Some((refused, fresh)) = self.live.lock().unwrap().as_ref().map(|l| l.unkept()) else {
            return 0;
        };
        // Edits the page's thread hasn't taken yet: kept when it does, if the store keeps this page.
        let storable = || {
            !self.forbidden.load(Ordering::SeqCst)
                && self
                    .store
                    .as_ref()
                    .is_some_and(|s| matches!(s.is_locked(&self.page_id), Ok(false)))
        };
        if fresh > 0 && !storable() {
            refused + fresh
        } else {
            refused
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nv_model::yrs::{Text, WriteTxn};
    use nv_sync::Listener;

    struct Quiet;
    impl PageListener for Quiet {
        fn on_status(&self, _: SyncStatus) {}
        fn on_change(&self, _: PageInfo) {}
    }

    /// A live page and its relay with no connection, sharing one store.
    fn page(store: &Arc<Store>, page_id: &str) -> (Relay, LivePage) {
        let doc = nv_model::new_doc();
        {
            let mut txn = doc.transact_mut();
            let text = txn.get_or_insert_text("t");
            text.push(&mut txn, "hello");
        }
        let forbidden = Arc::new(AtomicBool::new(false));
        let relay = Relay {
            page_id: page_id.into(),
            doc: doc.clone(),
            store: Some(store.clone()),
            forbidden: forbidden.clone(),
            sink: Sink::Sync(Arc::new(Quiet)),
            local: false,
            saver: None,
        };
        let live = LivePage {
            page_id: page_id.into(),
            me: None,
            doc,
            store: Some(store.clone()),
            forbidden,
            hooks: Default::default(),
            closed: AtomicBool::new(true),
            live: Mutex::new(None),
            ink_undo: Mutex::new(None),
            ink_model: Mutex::new(None),
            page_undo: Default::default(),
            presence: Default::default(),
        };
        (relay, live)
    }

    fn tree_with(pages: &[(&str, bool)]) -> nv_api::Tree {
        nv_api::Tree {
            trashed_pages: vec![],
            notebooks: vec![],
            sections: vec![],
            pages: pages
                .iter()
                .map(|(id, locked)| nv_api::PageMeta {
                    id: (*id).into(),
                    section_id: "s1".into(),
                    title: String::new(),
                    icon: None,
                    kind: "canvas".into(),
                    position: 0.0,
                    updated_at: String::new(),
                    updated_by: None,
                    locked: *locked,
                })
                .collect(),
        }
    }

    #[test]
    fn a_live_page_is_saved_on_sync_unless_locked() {
        let store = Arc::new(Store::open_in_memory().unwrap());
        store
            .put_tree("w1", &tree_with(&[("open", false), ("locked", true)]))
            .unwrap();
        let (relay, live) = page(&store, "open");
        relay.on_status(Status::Synced);
        assert_eq!(
            store.page_doc("open").unwrap().unwrap().doc,
            live.document()
        );

        let (relay, _) = page(&store, "locked");
        relay.on_status(Status::Synced);
        assert_eq!(store.page_doc("locked").unwrap(), None);
    }

    #[test]
    fn a_page_whose_access_ended_is_forgotten_and_not_saved_again() {
        let store = Arc::new(Store::open_in_memory().unwrap());
        store.put_tree("w1", &tree_with(&[("p1", false)])).unwrap();
        let (relay, live) = page(&store, "p1");
        relay.on_status(Status::Synced);
        assert!(store.page_doc("p1").unwrap().is_some());
        relay.on_status(Status::Closed {
            code: 4403,
            reason: "no access".into(),
        });
        assert_eq!(store.page_doc("p1").unwrap(), None);
        live.close();
        relay.on_status(Status::Synced);
        assert_eq!(store.page_doc("p1").unwrap(), None);
    }

    #[test]
    fn a_4403_on_a_page_made_offline_keeps_its_copy_and_edits() {
        let store = Arc::new(Store::open_in_memory().unwrap());
        store
            .put_tree("w1", &tree_with(&[("local-1", false)]))
            .unwrap();
        // Made offline: its create is still queued, so the server doesn't know the id.
        store
            .queue_tree_op(
                "w1",
                nv_store::NodeKind::Page,
                "local-1",
                &nv_store::TreeOp::Create {
                    body: serde_json::json!({ "title": "Draft", "sectionId": "s1" }),
                },
            )
            .unwrap();
        let (relay, live) = page(&store, "local-1");
        relay.on_status(Status::Synced);
        store
            .queue_updates("local-1", &[live.document()])
            .unwrap()
            .unwrap();
        relay.on_status(Status::Closed {
            code: 4403,
            reason: "unknown page".into(),
        });
        assert!(store.page_doc("local-1").unwrap().is_some());
        assert_eq!(store.queued_updates("local-1").unwrap().len(), 1);
        assert!(!relay.forbidden.load(Ordering::SeqCst));
        // Still saved afterwards.
        relay.on_status(Status::Synced);
        assert!(store.page_doc("local-1").unwrap().is_some());
    }
}

#[cfg(test)]
#[path = "live_doc_tests.rs"]
mod live_doc_tests;
