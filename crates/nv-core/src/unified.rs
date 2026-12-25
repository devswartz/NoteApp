//! Unified workspaces in the Core API (phase 4; contract: docs/design/unified-workspaces-native-api.md).
//!
//! No more "current workspace": `sync_all` brings every workspace of the account into the store at
//! once, `cached_account_tree` / `account_tree` read one combined tree (notebooks grouped by
//! workspace, with the caller's role on each), `account_tasks` / `search_all` work across
//! workspaces with an optional filter, and the notebook grants calls back the Share dialog.
//!
//! Servers with `"unified"` in `GET /api/health` `features` answer the account-wide endpoints
//! (`GET /tree`, `/tasks`, `/search`, grants). Against older servers every call falls back to the
//! per-workspace endpoints, looped over the account's workspaces, and grants are mapped onto the
//! old visibility + shares model.
//!
//! The store keeps rows per workspace as before (so the offline queues work across workspaces
//! unchanged); what `GET /tree` adds per workspace (roles, "only me", default workspace, admins'
//! other notebooks) is kept next to each tree (`Store::put_workspace_extras`).

use std::collections::{BTreeMap, HashMap, HashSet};

use nv_api::{ApiError, NotebookAccess, WorkspaceExtras};
use nv_store::Store;
use nv_sync::{FeedError, PushReport};
use serde_json::json;

use crate::client::tree as tree_of;
use crate::feed::{core_error, feed_error};
use crate::search::parse_snippet;
use crate::task_detail::{detail, TaskDetail};
use crate::{
    Core, CoreError, NewTaskInput, PageMeta, PageSearchHit, Section, SyncSummary, Task,
    TaskSearchHit, TaskTeam, WorkspaceMember,
};

// ───────── Types the apps see ─────────

/// A notebook grant's role: View reads, Edit writes, Manage also shares and deletes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum GrantRole {
    View,
    Edit,
    Manage,
}

impl GrantRole {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            GrantRole::View => "view",
            GrantRole::Edit => "edit",
            GrantRole::Manage => "manage",
        }
    }
    pub(crate) fn parse(s: &str) -> GrantRole {
        match s {
            "manage" => GrantRole::Manage,
            "edit" => GrantRole::Edit,
            _ => GrantRole::View,
        }
    }
}

/// Who a notebook grant is for. `Workspace`: everyone in it (the principal id is the workspace id).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum GrantPrincipalKind {
    User,
    Team,
    Workspace,
}

impl GrantPrincipalKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            GrantPrincipalKind::User => "user",
            GrantPrincipalKind::Team => "team",
            GrantPrincipalKind::Workspace => "workspace",
        }
    }
    fn parse(s: &str) -> GrantPrincipalKind {
        match s {
            "team" => GrantPrincipalKind::Team,
            "workspace" => GrantPrincipalKind::Workspace,
            _ => GrantPrincipalKind::User,
        }
    }
}

/// Who sees a standalone task: everyone in its workspace, its Team (and subteams), or only its
/// creator and assignee. A task on a page follows the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TaskAudience {
    Workspace,
    Team,
    Private,
}

impl TaskAudience {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            TaskAudience::Workspace => "workspace",
            TaskAudience::Team => "team",
            TaskAudience::Private => "private",
        }
    }
    /// Missing (older servers) or unknown: workspace.
    pub(crate) fn parse(s: Option<&str>) -> TaskAudience {
        match s {
            Some("team") => TaskAudience::Team,
            Some("private") => TaskAudience::Private,
            _ => TaskAudience::Workspace,
        }
    }
}

/// A notebook in the combined tree.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TreeNotebook {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub color: String,
    /// The stored compatibility flag (shared / private), for old screens only.
    pub visibility: String,
    pub created_by: String,
    pub position: f64,
    /// The caller's effective role.
    pub my_role: GrantRole,
    /// Nobody else in the workspace can open it (the lock-style icon).
    pub only_me: bool,
}

/// Owners/admins: a notebook of the workspace they can't open. Name and owner, never content.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct OtherNotebook {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub color: String,
    pub created_by: String,
    pub created_by_name: Option<String>,
}

/// One workspace's header in the combined tree.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TreeWorkspace {
    pub id: String,
    pub name: String,
    /// owner, admin, member or viewer.
    pub role: String,
    pub created_at: String,
    pub is_default: bool,
    /// Sorted by position.
    pub notebooks: Vec<TreeNotebook>,
    /// Owners/admins only (else empty).
    pub other_notebooks: Vec<OtherNotebook>,
}

/// Every notebook the account can see, grouped by workspace, with all their sections and pages.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AccountTree {
    /// `my_role` / `only_me` came from the server (false: derived the old way).
    pub unified: bool,
    pub default_workspace_id: Option<String>,
    /// In the server's workspace order.
    pub workspaces: Vec<TreeWorkspace>,
    pub sections: Vec<Section>,
    pub pages: Vec<PageMeta>,
}

/// What `sync_all` did.
#[derive(Debug, Clone, Default, PartialEq, uniffi::Record)]
pub struct AccountSyncSummary {
    /// Merged over all workspaces.
    pub summary: SyncSummary,
    /// The server has unified workspaces (the account-wide calls were used).
    pub unified: bool,
    /// Workspaces brought up to date, in workspace order.
    pub workspace_ids: Vec<String>,
    /// Workspaces left or deleted: their stored data is gone.
    pub forgotten_workspace_ids: Vec<String>,
    /// Workspaces whose pull the server refused this time (kept as stored).
    pub failed_workspace_ids: Vec<String>,
}

/// A task in the cross-workspace list.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AccountTask {
    pub task: TaskDetail,
    pub workspace_name: String,
    pub audience: TaskAudience,
}

/// A page hit with its workspace.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AccountPageHit {
    pub hit: PageSearchHit,
    pub workspace_id: String,
    pub workspace_name: String,
}

/// What `search_all` finds.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AccountSearchResults {
    pub pages: Vec<AccountPageHit>,
    pub tasks: Vec<TaskSearchHit>,
}

/// One notebook grant. `name` is the person's, Team's or workspace's name (answers only).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct NotebookGrant {
    pub principal_kind: GrantPrincipalKind,
    pub principal_id: String,
    pub role: GrantRole,
    pub name: Option<String>,
}

/// Who has access to a notebook.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct NotebookGrants {
    pub notebook_id: String,
    pub workspace_id: String,
    pub created_by: String,
    pub visibility: String,
    pub grants: Vec<NotebookGrant>,
}

/// Owners/admins: a notebook of the workspace with its owner and grants, never its content.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AdminNotebook {
    pub id: String,
    pub name: String,
    pub color: String,
    pub created_by: String,
    /// The caller can open it.
    pub mine: bool,
    pub in_trash: bool,
    pub grants: Vec<NotebookGrant>,
}

/// Who can be picked in the Share dialog.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ShareCandidates {
    pub workspace_id: String,
    pub workspace_name: String,
    pub people: Vec<WorkspaceMember>,
    pub teams: Vec<TaskTeam>,
}

// ───────── Conversions and pure helpers ─────────

fn grant(g: nv_api::NotebookGrant) -> NotebookGrant {
    NotebookGrant {
        principal_kind: GrantPrincipalKind::parse(&g.principal_kind),
        principal_id: g.principal_id,
        role: GrantRole::parse(&g.role),
        name: g.name,
    }
}

fn grant_in(g: &NotebookGrant) -> nv_api::NotebookGrant {
    nv_api::NotebookGrant {
        principal_kind: g.principal_kind.as_str().into(),
        principal_id: g.principal_id.clone(),
        role: g.role.as_str().into(),
        name: None,
    }
}

fn grants_of(g: nv_api::NotebookGrants) -> NotebookGrants {
    NotebookGrants {
        notebook_id: g.notebook_id,
        workspace_id: g.workspace_id,
        created_by: g.created_by,
        visibility: g.visibility,
        grants: g.grants.into_iter().map(grant).collect(),
    }
}

/// The caller's role on a notebook the old way (servers without grants, or a notebook no
/// unified read has described yet, e.g. one made offline).
pub(crate) fn derived_role(ws_role: &str, nb: &nv_api::Notebook, me: &str) -> GrantRole {
    if ws_role == "viewer" {
        GrantRole::View
    } else if (!me.is_empty() && nb.created_by == me)
        || (nb.visibility == "shared" && matches!(ws_role, "owner" | "admin"))
    {
        GrantRole::Manage
    } else {
        GrantRole::Edit
    }
}

fn plain_workspace(w: &nv_api::TreeWorkspace) -> nv_api::Workspace {
    nv_api::Workspace {
        id: w.id.clone(),
        name: w.name.clone(),
        role: w.role.clone(),
        created_at: w.created_at.clone(),
    }
}

/// `GET /tree` cut into what the store keeps per workspace: its tree (as the per-workspace
/// `GET /workspaces/:id/tree` has it) and its extras. A trashed page goes to the workspace of a
/// task on it (trashed pages are only there for their tasks); `tasks` may be empty.
pub(crate) fn split_tree(
    t: &nv_api::UnifiedTree,
    tasks: &[nv_api::Task],
) -> Vec<(String, nv_api::Tree, WorkspaceExtras)> {
    let mut nb_ws: HashMap<&str, &str> = HashMap::new();
    for w in &t.workspaces {
        for n in &w.notebooks {
            nb_ws.insert(&n.notebook.id, &w.id);
        }
    }
    let mut sec_ws: HashMap<&str, &str> = HashMap::new();
    for s in &t.sections {
        if let Some(w) = nb_ws.get(s.notebook_id.as_str()) {
            sec_ws.insert(&s.id, w);
        }
    }
    let mut page_task_ws: HashMap<&str, &str> = HashMap::new();
    for task in tasks {
        if let Some(p) = &task.page_id {
            page_task_ws.insert(p, &task.workspace_id);
        }
    }
    t.workspaces
        .iter()
        .map(|w| {
            let tree = nv_api::Tree {
                notebooks: w
                    .notebooks
                    .iter()
                    .map(|n| {
                        let mut nb = n.notebook.clone();
                        if nb.workspace_id.is_empty() {
                            nb.workspace_id = w.id.clone();
                        }
                        nb
                    })
                    .collect(),
                sections: t
                    .sections
                    .iter()
                    .filter(|s| nb_ws.get(s.notebook_id.as_str()) == Some(&w.id.as_str()))
                    .cloned()
                    .collect(),
                pages: t
                    .pages
                    .iter()
                    .filter(|p| sec_ws.get(p.section_id.as_str()) == Some(&w.id.as_str()))
                    .cloned()
                    .collect(),
                trashed_pages: t
                    .trashed_pages
                    .iter()
                    .filter(|p| page_task_ws.get(p.id.as_str()) == Some(&w.id.as_str()))
                    .cloned()
                    .collect(),
            };
            let extras = WorkspaceExtras {
                is_default: w.is_default || t.default_workspace_id.as_deref() == Some(&w.id),
                notebooks: w
                    .notebooks
                    .iter()
                    .map(|n| {
                        (
                            n.notebook.id.clone(),
                            NotebookAccess {
                                my_role: n.my_role.clone(),
                                only_me: n.only_me,
                            },
                        )
                    })
                    .collect(),
                other_notebooks: w.other_notebooks.clone(),
            };
            (w.id.clone(), tree, extras)
        })
        .collect()
}

/// The combined tree from per-workspace parts. A workspace without a tree shows no notebooks;
/// a notebook its extras don't describe gets the old-style role.
pub(crate) fn assemble(
    me: &str,
    workspaces: &[nv_api::Workspace],
    trees: &HashMap<String, nv_api::Tree>,
    extras: &HashMap<String, WorkspaceExtras>,
) -> AccountTree {
    let mut out = AccountTree {
        unified: !extras.is_empty(),
        default_workspace_id: None,
        workspaces: Vec::new(),
        sections: Vec::new(),
        pages: Vec::new(),
    };
    for w in workspaces {
        let ex = extras.get(&w.id);
        let is_default = ex.is_some_and(|e| e.is_default);
        if is_default && out.default_workspace_id.is_none() {
            out.default_workspace_id = Some(w.id.clone());
        }
        let mut notebooks = Vec::new();
        if let Some(t) = trees.get(&w.id) {
            let converted = tree_of(t.clone());
            out.sections.extend(converted.sections);
            out.pages.extend(converted.pages);
            for n in &t.notebooks {
                let access = ex.and_then(|e| e.notebooks.get(&n.id));
                let my_role = access.map_or_else(
                    || derived_role(&w.role, n, me),
                    |a| GrantRole::parse(&a.my_role),
                );
                let only_me = access.map_or(n.visibility == "private" && n.created_by == me, |a| {
                    a.only_me
                });
                notebooks.push(TreeNotebook {
                    id: n.id.clone(),
                    workspace_id: w.id.clone(),
                    name: n.name.clone(),
                    color: n.color.clone(),
                    visibility: n.visibility.clone(),
                    created_by: n.created_by.clone(),
                    position: n.position,
                    my_role,
                    only_me,
                });
            }
        }
        notebooks.sort_by(|a, b| a.position.total_cmp(&b.position));
        out.workspaces.push(TreeWorkspace {
            id: w.id.clone(),
            name: w.name.clone(),
            role: w.role.clone(),
            created_at: w.created_at.clone(),
            is_default,
            notebooks,
            other_notebooks: ex
                .map(|e| {
                    e.other_notebooks
                        .iter()
                        .map(|o| OtherNotebook {
                            id: o.id.clone(),
                            workspace_id: w.id.clone(),
                            name: o.name.clone(),
                            color: o.color.clone(),
                            created_by: o.created_by.clone(),
                            created_by_name: o.created_by_name.clone(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
        });
    }
    out
}

/// One workspace's sync merged into the account's.
fn merge_summary(into: &mut SyncSummary, s: SyncSummary) {
    into.tree_changed |= s.tree_changed;
    into.tasks_changed |= s.tasks_changed;
    into.pages.extend(s.pages);
    into.locked_pages.extend(s.locked_pages);
    into.removed_pages.extend(s.removed_pages);
    into.resynced |= s.resynced;
    into.forgotten |= s.forgotten;
    into.legacy |= s.legacy;
}

/// The grants of an old-model notebook (visibility + share list), as grants.
pub(crate) fn legacy_grants(
    notebook_id: &str,
    workspace_id: &str,
    s: nv_api::NotebookShares,
) -> NotebookGrants {
    let mut out = vec![NotebookGrant {
        principal_kind: GrantPrincipalKind::User,
        principal_id: s.created_by.clone(),
        role: GrantRole::Manage,
        name: None,
    }];
    for u in s.user_ids.iter().filter(|u| **u != s.created_by) {
        out.push(NotebookGrant {
            principal_kind: GrantPrincipalKind::User,
            principal_id: u.clone(),
            role: GrantRole::Edit,
            name: None,
        });
    }
    if s.visibility == "shared" && !workspace_id.is_empty() {
        out.push(NotebookGrant {
            principal_kind: GrantPrincipalKind::Workspace,
            principal_id: workspace_id.to_string(),
            role: GrantRole::Edit,
            name: None,
        });
    }
    NotebookGrants {
        notebook_id: notebook_id.to_string(),
        workspace_id: workspace_id.to_string(),
        created_by: s.created_by,
        visibility: s.visibility,
        grants: out,
    }
}

/// What the old model can hold of `wanted`: (shared, the share list without the creator).
/// A Team grant can't be held.
pub(crate) fn legacy_plan(
    wanted: &[NotebookGrant],
    created_by: &str,
) -> Result<(bool, Vec<String>), CoreError> {
    if wanted
        .iter()
        .any(|g| g.principal_kind == GrantPrincipalKind::Team)
    {
        return Err(CoreError::Server {
            status: 400,
            message: "Sharing with a Team needs a newer server".into(),
            code: Some("unified_required".into()),
        });
    }
    let shared = wanted
        .iter()
        .any(|g| g.principal_kind == GrantPrincipalKind::Workspace);
    let mut users: Vec<String> = Vec::new();
    for g in wanted {
        if g.principal_kind == GrantPrincipalKind::User
            && g.principal_id != created_by
            && !users.contains(&g.principal_id)
        {
            users.push(g.principal_id.clone());
        }
    }
    Ok((shared, users))
}

fn not_found(message: &str) -> CoreError {
    CoreError::Server {
        status: 404,
        message: message.into(),
        code: None,
    }
}

// ───────── Core internals ─────────

impl Core {
    fn me_id(&self) -> String {
        self.api.user().map(|u| u.id).unwrap_or_default()
    }

    /// Whether the server has unified workspaces: asked once (`GET /api/health`), then
    /// remembered. Not knowing (offline, signed out) answers false without remembering.
    pub(crate) fn unified(&self) -> bool {
        let mut known = self.feed.unified.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(k) = *known {
            return k;
        }
        match self.api.health() {
            Ok(h) => {
                *known = Some(h.has("unified"));
                h.has("unified")
            }
            Err(ApiError::Network(_)) | Err(ApiError::SignedOut) => false,
            Err(ApiError::Http { status, .. }) if status >= 500 || status == 429 => false,
            // An older server without /health.
            Err(_) => {
                *known = Some(false);
                false
            }
        }
    }

    fn stored_workspaces(&self) -> Option<Vec<nv_api::Workspace>> {
        self.store.as_ref()?.workspaces().ok().flatten()
    }

    fn workspace_names(&self) -> HashMap<String, String> {
        self.stored_workspaces()
            .unwrap_or_default()
            .into_iter()
            .map(|w| (w.id, w.name))
            .collect()
    }

    /// `ids`, or every workspace of the account (stored list; fetched and stored if none).
    fn target_workspaces(&self, ids: &[String]) -> Result<Vec<String>, CoreError> {
        if !ids.is_empty() {
            return Ok(ids.to_vec());
        }
        if let Some(ws) = self.stored_workspaces().filter(|w| !w.is_empty()) {
            return Ok(ws.into_iter().map(|w| w.id).collect());
        }
        let ws = self.api.workspaces()?;
        if let Some(s) = &self.store {
            let _ = s.put_workspaces(&ws);
        }
        Ok(ws.into_iter().map(|w| w.id).collect())
    }

    /// Store `GET /tree` (workspace list, per-workspace trees unless tree changes wait for
    /// one, extras) and, when given, the account's tasks (per workspace, queued changes laid
    /// over). Returns the workspace ids.
    fn store_unified(
        &self,
        store: &Store,
        t: &nv_api::UnifiedTree,
        tasks: Option<&[nv_api::Task]>,
    ) -> Vec<String> {
        let list: Vec<nv_api::Workspace> = t.workspaces.iter().map(plain_workspace).collect();
        if let Err(e) = store.put_workspaces(&list) {
            self.set_sync_error(format!("storing the workspace list: {e}"));
        }
        let split = split_tree(t, tasks.unwrap_or_default());
        for (ws, tree, extras) in &split {
            if !self.tree_ops_queued(Some(ws)) {
                let _ = store.put_tree(ws, tree);
            }
            let _ = store.put_workspace_extras(ws, extras);
            if let Some(tasks) = tasks {
                let mine: Vec<nv_api::Task> = tasks
                    .iter()
                    .filter(|x| x.workspace_id == *ws)
                    .cloned()
                    .collect();
                let _ = store.put_tasks(ws, &mine);
                self.overlay_queued(ws);
            }
        }
        split.into_iter().map(|(ws, _, _)| ws).collect()
    }

    fn account_task(t: nv_api::Task, names: &HashMap<String, String>) -> AccountTask {
        AccountTask {
            workspace_name: names.get(&t.workspace_id).cloned().unwrap_or_default(),
            audience: TaskAudience::parse(t.audience.as_deref()),
            task: detail(t),
        }
    }

    /// The account's sync: push, then every workspace (`force`: refetched in full).
    fn run_sync_all(&self, force: bool) -> Result<AccountSyncSummary, CoreError> {
        let unified = self.unified();
        let mut out = AccountSyncSummary {
            unified,
            ..Default::default()
        };
        let (Some(store), Some(feed)) = (self.store.clone(), self.feed_sync()) else {
            return Ok(out);
        };
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        if force {
            let _ = store.retry_refused(false);
        }
        let p = self.push_locked()?;
        let offline = |p: PushReport, mut out: AccountSyncSummary| {
            out.summary = self.summary(p, None);
            out.summary.offline = true;
            Ok(out)
        };
        if p.offline {
            return offline(p, out);
        }
        let before: Vec<String> = self
            .stored_workspaces()
            .unwrap_or_default()
            .into_iter()
            .map(|w| w.id)
            .collect();
        let net = |e: ApiError| -> Result<(), CoreError> {
            match CoreError::from(e) {
                CoreError::Network { .. } => Ok(()),
                CoreError::Server { status, .. } if status >= 500 || status == 429 => Ok(()),
                e => Err(e),
            }
        };
        let mut merged = SyncSummary::default();
        // The account-wide change feed (server "feed", docs/design/account-feed.md): one cursor
        // for every workspace; a full GET /tree + GET /tasks only to bootstrap or resync.
        let account_feed = unified
            && match feed.uses_account_feed() {
                Ok(f) => f,
                Err(FeedError::Offline(_)) => {
                    self.set_offline(true);
                    return offline(p, out);
                }
                Err(e) => return Err(core_error(e)),
            };
        if account_feed {
            let force = force || !p.refused_workspaces.is_empty();
            let pulled = feed.pull_account(force, || {
                let t = self.api.unified_tree().map_err(feed_error)?;
                let tasks = self.api.tasks_in(&[]).map_err(feed_error)?;
                self.store_unified(&store, &t, Some(&tasks));
                Ok(())
            });
            match pulled {
                Ok(r) => {
                    merge_summary(
                        &mut merged,
                        self.summary_part(PushReport::default(), Some(r.as_sync_report())),
                    );
                    merged.tree_changed |= r.applied.workspaces_changed;
                    out.forgotten_workspace_ids = r.applied.forgotten.clone();
                    out.workspace_ids = self
                        .stored_workspaces()
                        .unwrap_or_default()
                        .into_iter()
                        .map(|w| w.id)
                        .collect();
                }
                Err(FeedError::Offline(_)) => {
                    self.set_offline(true);
                    return offline(p, out);
                }
                Err(FeedError::SignedOut) => return Err(CoreError::SignedOut),
                Err(e) => {
                    self.set_sync_error(format!("account sync: {e}"));
                    return Err(core_error(e));
                }
            }
        } else {
            let uses_feed = match feed.uses_feed() {
                Ok(f) => f,
                Err(FeedError::Offline(_)) => {
                    self.set_offline(true);
                    return offline(p, out);
                }
                Err(e) => return Err(core_error(e)),
            };
            // The account's workspace list (and, unified, everything GET /tree says).
            let unified_tree = if unified {
                match self.api.unified_tree() {
                    Ok(t) => Some(t),
                    Err(e) => {
                        net(e)?;
                        self.set_offline(true);
                        return offline(p, out);
                    }
                }
            } else {
                None
            };
            if let (Some(t), false) = (&unified_tree, uses_feed) {
                // One request for every workspace's tasks too; trees and tasks replace what is stored.
                let tasks = match self.api.tasks_in(&[]) {
                    Ok(ts) => ts,
                    Err(e) => {
                        net(e)?;
                        self.set_offline(true);
                        return offline(p, out);
                    }
                };
                out.workspace_ids = self.store_unified(&store, t, Some(&tasks));
                merged.tree_changed = true;
                merged.tasks_changed = true;
                merged.resynced = true;
                merged.legacy = true;
            } else {
                let ids: Vec<String> = match &unified_tree {
                    Some(t) => self.store_unified(&store, t, None),
                    None => match self.api.workspaces() {
                        Ok(ws) => {
                            let _ = store.put_workspaces(&ws);
                            ws.into_iter().map(|w| w.id).collect()
                        }
                        Err(e) => {
                            net(e)?;
                            self.set_offline(true);
                            return offline(p, out);
                        }
                    },
                };
                for ws in &ids {
                    let pulled = if force || p.refused_workspaces.contains(ws) {
                        feed.resync(ws)
                    } else {
                        feed.pull(ws)
                    };
                    match pulled {
                        Ok(r) => {
                            self.overlay_after(ws, &r);
                            if r.forgotten {
                                out.forgotten_workspace_ids.push(ws.clone());
                            } else {
                                out.workspace_ids.push(ws.clone());
                            }
                            merge_summary(
                                &mut merged,
                                self.summary_part(PushReport::default(), Some(r)),
                            );
                        }
                        Err(FeedError::Offline(_)) => {
                            self.set_offline(true);
                            return offline(p, out);
                        }
                        Err(FeedError::SignedOut) => return Err(CoreError::SignedOut),
                        Err(FeedError::NotFound) => {
                            let _ = store.forget_workspace(ws);
                            out.forgotten_workspace_ids.push(ws.clone());
                        }
                        Err(e) => {
                            self.set_sync_error(format!("sync of workspace {ws}: {e}"));
                            out.failed_workspace_ids.push(ws.clone());
                        }
                    }
                }
            }
        }
        self.set_offline(false);
        let after: HashSet<String> = self
            .stored_workspaces()
            .unwrap_or_default()
            .into_iter()
            .map(|w| w.id)
            .collect();
        for w in before {
            if !after.contains(&w) && !out.forgotten_workspace_ids.contains(&w) {
                out.forgotten_workspace_ids.push(w);
            }
        }
        if !out.forgotten_workspace_ids.is_empty() {
            merged.forgotten = true;
            merged.tree_changed = true;
            merged.tasks_changed = true;
        }
        let mut s = self.summary(p, None);
        let (sent, refused, remapped, waiting, queued) = (
            s.sent,
            std::mem::take(&mut s.refused),
            std::mem::take(&mut s.remapped),
            s.waiting,
            std::mem::take(&mut s.queued_pages),
        );
        merged.tree_changed |= s.tree_changed;
        merged.tasks_changed |= s.tasks_changed;
        merged.sent = sent;
        merged.refused = refused;
        merged.remapped = remapped;
        merged.waiting = waiting;
        merged.queued_pages = queued;
        out.summary = merged;
        Ok(out)
    }

    /// Fetch the combined tree's parts and store them (online part of `account_tree`). Without
    /// a store, the tree is assembled from what arrived.
    fn fetch_account_tree(&self) -> Result<Option<AccountTree>, ApiError> {
        let me = self.me_id();
        if self.unified() {
            let t = self.api.unified_tree()?;
            if let Some(store) = &self.store {
                self.store_unified(store, &t, None);
                return Ok(None);
            }
            let list: Vec<nv_api::Workspace> = t.workspaces.iter().map(plain_workspace).collect();
            let mut trees = HashMap::new();
            let mut extras = HashMap::new();
            for (ws, tree, ex) in split_tree(&t, &[]) {
                trees.insert(ws.clone(), tree);
                extras.insert(ws, ex);
            }
            return Ok(Some(assemble(&me, &list, &trees, &extras)));
        }
        let list = self.api.workspaces()?;
        let mut trees = HashMap::new();
        for w in &list {
            match self.api.tree(&w.id) {
                Ok(t) => {
                    trees.insert(w.id.clone(), t);
                }
                // Left meanwhile, or refused: shown without notebooks.
                Err(ApiError::Http { status, .. }) if status < 500 && status != 401 => {}
                Err(e) => return Err(e),
            }
        }
        if let Some(store) = &self.store {
            let _ = store.put_workspaces(&list);
            for (ws, t) in &trees {
                if !self.tree_ops_queued(Some(ws)) {
                    let _ = store.put_tree(ws, t);
                }
            }
            return Ok(None);
        }
        Ok(Some(assemble(&me, &list, &trees, &HashMap::new())))
    }

    /// After a grant change: the notebook's workspace tree and the extras, again (best effort).
    fn after_grants_changed(&self) {
        if self.store.is_some() {
            let _ = self.fetch_account_tree();
        }
    }

    fn legacy_notebook_grants(&self, notebook_id: &str) -> Result<NotebookGrants, CoreError> {
        let s = self.api.notebook_shares(notebook_id)?;
        let ws = self
            .workspace_of("notebook", notebook_id)
            .unwrap_or_default();
        Ok(legacy_grants(notebook_id, &ws, s))
    }

    /// Put `wanted` into the old model (visibility + share list).
    fn legacy_set_grants(
        &self,
        notebook_id: &str,
        wanted: &[NotebookGrant],
    ) -> Result<NotebookGrants, CoreError> {
        let current = self.legacy_notebook_grants(notebook_id)?;
        let (shared, users) = legacy_plan(wanted, &current.created_by)?;
        let was_shared = current.visibility == "shared";
        let mut had: Vec<String> = current
            .grants
            .iter()
            .filter(|g| {
                g.principal_kind == GrantPrincipalKind::User && g.principal_id != current.created_by
            })
            .map(|g| g.principal_id.clone())
            .collect();
        had.sort();
        let mut want_sorted = users.clone();
        want_sorted.sort();
        if !shared && was_shared {
            self.api
                .patch_notebook(notebook_id, &json!({ "visibility": "private" }))?;
        }
        if had != want_sorted {
            self.api.set_notebook_shares(notebook_id, &users)?;
        }
        if shared && !was_shared {
            self.api
                .patch_notebook(notebook_id, &json!({ "visibility": "shared" }))?;
        }
        let ws = self.workspace_of("notebook", notebook_id);
        self.refresh_tree(ws);
        self.legacy_notebook_grants(notebook_id)
    }
}

// ───────── The Core API ─────────

#[uniffi::export]
impl Core {
    /// Whether the server has unified workspaces (`"unified"` in `GET /api/health`
    /// `features`). Asked once, then remembered (`recheck_server_features` forgets it); offline
    /// before it is known: false, not remembered.
    pub fn unified_workspaces_supported(&self) -> bool {
        self.unified()
    }

    /// Send every queued change (all workspaces), then bring **every** workspace's tree and
    /// tasks up to date in the store: with unified workspaces and no change feed, one
    /// `GET /tree` and one `GET /tasks` for the whole account; with a change feed, each
    /// workspace's feed; otherwise each workspace refetched. Workspaces left are forgotten.
    /// Offline is not an error (`summary.offline`). Without a store: an empty summary.
    pub fn sync_all(&self) -> Result<AccountSyncSummary, CoreError> {
        self.run_sync_all(false)
    }

    /// `sync_all`, refetching every workspace in full (also after unlocking or relocking
    /// locked pages).
    pub fn resync_all(&self) -> Result<AccountSyncSummary, CoreError> {
        self.run_sync_all(true)
    }

    /// The combined tree as stored on this device (local, instant), changes made offline
    /// included; none until a workspace list was stored. The workspaces are in the user's own
    /// order (`set_workspace_order`), as in `account_tree`.
    pub fn cached_account_tree(&self) -> Option<AccountTree> {
        let store = self.store.as_ref()?;
        let list = store.workspaces().ok()??;
        let mut trees = HashMap::new();
        let mut extras = HashMap::new();
        for w in &list {
            if let Some(t) = store.tree(&w.id).ok().flatten() {
                trees.insert(w.id.clone(), t);
            }
            if let Some(e) = store.workspace_extras(&w.id).ok().flatten() {
                extras.insert(w.id.clone(), e);
            }
        }
        let mut t = assemble(&self.me_id(), &list, &trees, &extras);
        t.workspaces = self.in_workspace_order(t.workspaces, |w| w.id.as_str());
        Some(t)
    }

    /// The combined tree from the server (`GET /tree`, or every workspace's tree), stored.
    /// Offline (`Network`): the stored copy when there is one.
    pub fn account_tree(&self) -> Result<AccountTree, CoreError> {
        match self.fetch_account_tree() {
            Ok(Some(mut t)) => {
                t.workspaces = self.in_workspace_order(t.workspaces, |w| w.id.as_str());
                Ok(t)
            }
            Ok(None) => self
                .cached_account_tree()
                .ok_or_else(|| CoreError::Network {
                    message: "the tree could not be stored".into(),
                }),
            Err(e) => {
                let e = CoreError::from(e);
                if matches!(e, CoreError::Network { .. }) {
                    if let Some(t) = self.cached_account_tree() {
                        return Ok(t);
                    }
                }
                Err(e)
            }
        }
    }

    /// The account's tasks as stored on this device (local, instant), in workspace order;
    /// `workspace_ids` empty: every workspace. None when none of them has stored tasks.
    pub fn cached_account_tasks(&self, workspace_ids: Vec<String>) -> Option<Vec<AccountTask>> {
        let store = self.store.as_ref()?;
        let list = store.workspaces().ok().flatten().unwrap_or_default();
        let names: HashMap<String, String> = list
            .iter()
            .map(|w| (w.id.clone(), w.name.clone()))
            .collect();
        let ids: Vec<String> = if workspace_ids.is_empty() {
            list.into_iter().map(|w| w.id).collect()
        } else {
            workspace_ids
        };
        let mut any = false;
        let mut out = Vec::new();
        for ws in ids {
            if let Some(ts) = store.tasks(&ws).ok().flatten() {
                any = true;
                out.extend(ts.into_iter().map(|t| Self::account_task(t, &names)));
            }
        }
        any.then_some(out)
    }

    /// One task list across workspaces (open, and done in the last 30 days); `workspace_ids`
    /// empty: every workspace. Queued task changes are sent first and those still waiting are
    /// laid over the list. Stored per workspace. Offline (`Network`): the stored copy.
    pub fn account_tasks(&self, workspace_ids: Vec<String>) -> Result<Vec<AccountTask>, CoreError> {
        self.send_queued_quietly();
        self.refresh_lock_knowledge(None);
        let fetched = (|| -> Result<(Vec<String>, Vec<nv_api::Task>), CoreError> {
            let targets = self.target_workspaces(&workspace_ids)?;
            let tasks = if self.unified() {
                self.api.tasks_in(&workspace_ids)?
            } else {
                let mut all = Vec::new();
                for ws in &targets {
                    all.extend(self.api.tasks(ws)?);
                }
                all
            };
            Ok((targets, tasks))
        })();
        match fetched {
            Ok((targets, tasks)) => {
                let Some(store) = &self.store else {
                    let names = self.workspace_names();
                    return Ok(tasks
                        .into_iter()
                        .map(|t| Self::account_task(t, &names))
                        .collect());
                };
                let mut by_ws: BTreeMap<&str, Vec<nv_api::Task>> = BTreeMap::new();
                for t in &tasks {
                    by_ws
                        .entry(t.workspace_id.as_str())
                        .or_default()
                        .push(t.clone());
                }
                for ws in &targets {
                    let mine = by_ws.remove(ws.as_str()).unwrap_or_default();
                    let _ = store.put_tasks(ws, &mine);
                    self.overlay_queued(ws);
                }
                Ok(self.cached_account_tasks(targets).unwrap_or_default())
            }
            Err(e) => {
                if matches!(e, CoreError::Network { .. }) {
                    if let Some(ts) = self.cached_account_tasks(workspace_ids) {
                        return Ok(ts);
                    }
                }
                Err(e)
            }
        }
    }

    /// Done tasks across workspaces, newest first: at most `limit` (1 to 200, default 100)
    /// completed before `before` (the last one's `completed_at`). Online only, not stored.
    #[uniffi::method(default(before = None, limit = None))]
    pub fn account_completed_tasks(
        &self,
        workspace_ids: Vec<String>,
        before: Option<String>,
        limit: Option<u32>,
    ) -> Result<Vec<AccountTask>, CoreError> {
        let names = self.workspace_names();
        if self.unified() {
            let ts = self
                .api
                .completed_tasks_in(&workspace_ids, before.as_deref(), limit)?;
            return Ok(ts
                .into_iter()
                .map(|t| Self::account_task(t, &names))
                .collect());
        }
        let limit = limit.unwrap_or(100).clamp(1, 200) as usize;
        let mut all = Vec::new();
        for ws in self.target_workspaces(&workspace_ids)? {
            all.extend(self.api.completed_tasks(&ws, before.as_deref())?);
        }
        all.sort_by(|a, b| b.completed_at.cmp(&a.completed_at));
        all.truncate(limit);
        Ok(all
            .into_iter()
            .map(|t| Self::account_task(t, &names))
            .collect())
    }

    /// Search pages and tasks across workspaces (`workspace_ids` empty: all). Online only; a
    /// blank query returns nothing without a request. `limit` per list, 1 to 50 (default 20).
    #[uniffi::method(default(limit = None))]
    pub fn search_all(
        &self,
        query: String,
        workspace_ids: Vec<String>,
        limit: Option<u32>,
    ) -> Result<AccountSearchResults, CoreError> {
        let q = query.trim();
        let mut out = AccountSearchResults {
            pages: vec![],
            tasks: vec![],
        };
        if q.is_empty() {
            return Ok(out);
        }
        let mut names = self.workspace_names();
        let mut pages: Vec<(String, nv_api::SearchPage)> = Vec::new();
        let mut tasks: Vec<nv_api::SearchTask> = Vec::new();
        if self.unified() {
            let r = self.api.search_in(&workspace_ids, q, limit)?;
            pages.extend(r.pages.into_iter().map(|p| (p.workspace_id, p.page)));
            tasks = r.tasks;
        } else {
            let targets = self.target_workspaces(&workspace_ids)?;
            if names.is_empty() {
                names = self.workspace_names();
            }
            let cap = limit.unwrap_or(20).clamp(1, 50) as usize;
            for ws in &targets {
                let r = self.api.search(ws, q, limit)?;
                pages.extend(r.pages.into_iter().map(|p| (ws.clone(), p)));
                tasks.extend(r.tasks);
            }
            pages.truncate(cap);
            tasks.truncate(cap);
        }
        out.pages = pages
            .into_iter()
            .map(|(ws, p)| AccountPageHit {
                workspace_name: names.get(&ws).cloned().unwrap_or_default(),
                workspace_id: ws,
                hit: PageSearchHit {
                    page_id: p.id,
                    title: p.title,
                    icon: p.icon,
                    snippet: parse_snippet(p.snippet),
                    notebook_name: p.notebook_name,
                    section_name: p.section_name,
                    path: p.path,
                },
            })
            .collect();
        out.tasks = tasks
            .into_iter()
            .map(|t| TaskSearchHit {
                task: detail(t.task),
                snippet: t.snippet.map(parse_snippet),
            })
            .collect();
        Ok(out)
    }

    /// `create_task_with`, saying who sees the task while it is standalone: `Private` (creator
    /// and assignee; the new UI's default), `Team` (needs `task.team_id`), `Workspace`. The
    /// server ignores it for a task on a page (it follows the page). Queued offline.
    pub fn create_task_with_audience(
        &self,
        workspace_id: String,
        task: NewTaskInput,
        audience: TaskAudience,
    ) -> Result<Task, CoreError> {
        let done = task.done;
        let new = crate::tasks::new_task(task, Some(audience.as_str().to_string()));
        crate::task_detail::validate_new(&new)?;
        self.create(&workspace_id, new, done)
            .map(crate::client::task)
    }

    /// Change who sees a standalone task (`team_id` is sent with it when given; with `Team`
    /// the task needs a team). Queued offline like other task edits.
    pub fn set_task_audience(
        &self,
        task_id: String,
        audience: TaskAudience,
        team_id: Option<String>,
    ) -> Result<TaskDetail, CoreError> {
        let mut patch = json!({ "audience": audience.as_str() });
        if let Some(t) = team_id {
            patch["teamId"] = json!(t);
        }
        self.edit_task_raw(&task_id, patch).map(detail)
    }

    /// A stored task's audience (Workspace when the server didn't say); none when not stored.
    pub fn cached_task_audience(&self, task_id: String) -> Option<TaskAudience> {
        let t = self.store.as_ref()?.task(&task_id).ok()??;
        Some(TaskAudience::parse(t.audience.as_deref()))
    }

    /// Who has access to a notebook (Manage holders only: 403 `not_manager`; 404 without access).
    pub fn notebook_grants(&self, notebook_id: String) -> Result<NotebookGrants, CoreError> {
        if !self.unified() {
            return self.legacy_notebook_grants(&notebook_id);
        }
        Ok(grants_of(self.api.notebook_grants(&notebook_id)?))
    }

    /// Replace a notebook's grants (`name` is ignored). Errors: 400 `last_manager`,
    /// `has_locked_page`; 403 `not_manager`.
    pub fn set_notebook_grants(
        &self,
        notebook_id: String,
        grants: Vec<NotebookGrant>,
    ) -> Result<NotebookGrants, CoreError> {
        if !self.unified() {
            return self.legacy_set_grants(&notebook_id, &grants);
        }
        let list: Vec<nv_api::NotebookGrant> = grants.iter().map(grant_in).collect();
        let g = grants_of(self.api.set_notebook_grants(&notebook_id, &list)?);
        self.after_grants_changed();
        Ok(g)
    }

    /// Add a grant, or change its role when that person / Team / workspace has one.
    pub fn add_notebook_grant(
        &self,
        notebook_id: String,
        principal_kind: GrantPrincipalKind,
        principal_id: String,
        role: GrantRole,
    ) -> Result<NotebookGrants, CoreError> {
        if !self.unified() {
            let mut list = self.legacy_notebook_grants(&notebook_id)?.grants;
            list.retain(|g| {
                !(g.principal_kind == principal_kind && g.principal_id == principal_id)
            });
            list.push(NotebookGrant {
                principal_kind,
                principal_id,
                role,
                name: None,
            });
            return self.legacy_set_grants(&notebook_id, &list);
        }
        let g = grants_of(self.api.add_notebook_grant(
            &notebook_id,
            principal_kind.as_str(),
            &principal_id,
            role.as_str(),
        )?);
        self.after_grants_changed();
        Ok(g)
    }

    /// Remove a grant (404 when there is none).
    pub fn remove_notebook_grant(
        &self,
        notebook_id: String,
        principal_kind: GrantPrincipalKind,
        principal_id: String,
    ) -> Result<NotebookGrants, CoreError> {
        if !self.unified() {
            let mut list = self.legacy_notebook_grants(&notebook_id)?.grants;
            let n = list.len();
            list.retain(|g| {
                !(g.principal_kind == principal_kind && g.principal_id == principal_id)
            });
            if list.len() == n {
                return Err(not_found("No such grant"));
            }
            return self.legacy_set_grants(&notebook_id, &list);
        }
        let g = grants_of(self.api.remove_notebook_grant(
            &notebook_id,
            principal_kind.as_str(),
            &principal_id,
        )?);
        self.after_grants_changed();
        Ok(g)
    }

    /// An owner/admin takes Manage on a notebook nobody can manage any more (409 `has_manager`
    /// while someone can). Unified servers only.
    pub fn take_over_notebook(&self, notebook_id: String) -> Result<NotebookGrants, CoreError> {
        let g = grants_of(self.api.take_over_notebook(&notebook_id)?);
        self.after_grants_changed();
        Ok(g)
    }

    /// Owners/admins: every notebook of the workspace with its owner and grants (never content).
    pub fn admin_notebooks(&self, workspace_id: String) -> Result<Vec<AdminNotebook>, CoreError> {
        Ok(self
            .api
            .admin_notebooks(&workspace_id)?
            .into_iter()
            .map(|n| AdminNotebook {
                id: n.id,
                name: n.name,
                color: n.color,
                created_by: n.created_by,
                mine: n.mine,
                in_trash: n.in_trash,
                grants: n.grants.into_iter().map(grant).collect(),
            })
            .collect())
    }

    /// Who can be picked in the Share dialog: the workspace's people and Teams.
    pub fn share_candidates(&self, workspace_id: String) -> Result<ShareCandidates, CoreError> {
        let people = self.members(workspace_id.clone())?;
        let teams = self.teams(workspace_id.clone())?;
        let mut name = self.workspace_names().get(&workspace_id).cloned();
        if name.is_none() {
            name = self
                .api
                .workspaces()?
                .into_iter()
                .find(|w| w.id == workspace_id)
                .map(|w| w.name);
        }
        Ok(ShareCandidates {
            workspace_name: name.unwrap_or_default(),
            workspace_id,
            people,
            teams,
        })
    }

    /// Where new standalone tasks and notebooks land when nothing else decides (`PATCH /me`).
    /// The stored tree follows. Unified servers only.
    pub fn set_default_workspace(&self, workspace_id: String) -> Result<(), CoreError> {
        self.api.set_default_workspace(&workspace_id)?;
        if let Some(store) = &self.store {
            for w in store.workspaces().ok().flatten().unwrap_or_default() {
                let mut ex = store
                    .workspace_extras(&w.id)
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                ex.is_default = w.id == workspace_id;
                let _ = store.put_workspace_extras(&w.id, &ex);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nb(id: &str, ws: &str, vis: &str, by: &str, pos: f64) -> nv_api::Notebook {
        nv_api::Notebook {
            id: id.into(),
            workspace_id: ws.into(),
            name: id.to_uppercase(),
            color: "#fff".into(),
            visibility: vis.into(),
            created_by: by.into(),
            position: pos,
        }
    }

    fn ws(id: &str, role: &str) -> nv_api::Workspace {
        nv_api::Workspace {
            id: id.into(),
            name: format!("WS {id}"),
            role: role.into(),
            created_at: "2026-01-01".into(),
        }
    }

    fn unified() -> nv_api::UnifiedTree {
        serde_json::from_value(json!({
            "defaultWorkspaceId": "w2",
            "workspaces": [
                { "id": "w1", "name": "Personal", "role": "owner", "createdAt": "a", "isDefault": false,
                  "notebooks": [{ "id": "n1", "workspaceId": "w1", "name": "A", "color": "#fff", "visibility": "private",
                                  "createdBy": "me", "position": 2, "myRole": "manage", "onlyMe": true }],
                  "otherNotebooks": [{ "id": "n9", "name": "Theirs", "color": "#000", "createdBy": "u2", "createdByName": "Bo" }] },
                { "id": "w2", "name": "Work", "role": "member", "createdAt": "b", "isDefault": true,
                  "notebooks": [{ "id": "n2", "workspaceId": "w2", "name": "B", "color": "#fff", "visibility": "shared",
                                  "createdBy": "u2", "position": 1, "myRole": "view", "onlyMe": false }] }
            ],
            "sections": [
                { "id": "s1", "notebookId": "n1", "parentId": null, "name": "S1", "color": "", "position": 1 },
                { "id": "s2", "notebookId": "n2", "parentId": null, "name": "S2", "color": "", "position": 1 }
            ],
            "pages": [
                { "id": "p1", "sectionId": "s1", "title": "P1", "icon": null, "kind": "canvas", "position": 1, "updatedAt": "x", "updatedBy": null },
                { "id": "p2", "sectionId": "s2", "title": "P2", "icon": null, "kind": "canvas", "position": 1, "updatedAt": "x", "updatedBy": null }
            ],
            "trashedPages": [{ "id": "p9", "title": "Old" }, { "id": "p8", "title": "Older" }]
        }))
        .unwrap()
    }

    #[test]
    fn the_unified_tree_splits_per_workspace_and_assembles_back() {
        let t = unified();
        let task: nv_api::Task = serde_json::from_value(
            json!({ "id": "t1", "workspaceId": "w2", "title": "x", "pageId": "p9" }),
        )
        .unwrap();
        let split = split_tree(&t, &[task]);
        assert_eq!(split.len(), 2);
        let (w1, t1, e1) = &split[0];
        assert_eq!(w1, "w1");
        assert_eq!(t1.notebooks.len(), 1);
        assert_eq!(t1.sections[0].id, "s1");
        assert_eq!(t1.pages[0].id, "p1");
        assert!(t1.trashed_pages.is_empty());
        assert!(!e1.is_default);
        assert_eq!(e1.other_notebooks[0].name, "Theirs");
        let (_, t2, e2) = &split[1];
        assert_eq!(t2.pages[0].id, "p2");
        // The trashed page goes where a task on it is; one without tasks nowhere.
        assert_eq!(t2.trashed_pages.len(), 1);
        assert_eq!(t2.trashed_pages[0].id, "p9");
        assert!(e2.is_default);

        let list: Vec<nv_api::Workspace> = t.workspaces.iter().map(plain_workspace).collect();
        let trees: HashMap<_, _> = split
            .iter()
            .map(|(w, t, _)| (w.clone(), t.clone()))
            .collect();
        let extras: HashMap<_, _> = split
            .iter()
            .map(|(w, _, e)| (w.clone(), e.clone()))
            .collect();
        let a = assemble("me", &list, &trees, &extras);
        assert!(a.unified);
        assert_eq!(a.default_workspace_id.as_deref(), Some("w2"));
        assert_eq!(a.workspaces[0].notebooks[0].my_role, GrantRole::Manage);
        assert!(a.workspaces[0].notebooks[0].only_me);
        assert_eq!(a.workspaces[0].other_notebooks[0].workspace_id, "w1");
        assert_eq!(a.workspaces[1].notebooks[0].my_role, GrantRole::View);
        assert_eq!(a.sections.len(), 2);
        assert_eq!(a.pages.len(), 2);
    }

    #[test]
    fn roles_are_derived_the_old_way_without_extras() {
        let list = vec![ws("w1", "admin"), ws("w2", "viewer"), ws("w3", "member")];
        let mut trees = HashMap::new();
        trees.insert(
            "w1".to_string(),
            nv_api::Tree {
                notebooks: vec![
                    nb("b", "w1", "shared", "u2", 2.0),
                    nb("a", "w1", "private", "me", 1.0),
                ],
                sections: vec![],
                pages: vec![],
                trashed_pages: vec![],
            },
        );
        trees.insert(
            "w2".to_string(),
            nv_api::Tree {
                notebooks: vec![nb("c", "w2", "shared", "me", 1.0)],
                sections: vec![],
                pages: vec![],
                trashed_pages: vec![],
            },
        );
        trees.insert(
            "w3".to_string(),
            nv_api::Tree {
                notebooks: vec![
                    nb("d", "w3", "shared", "u2", 1.0),
                    nb("e", "w3", "private", "u2", 2.0),
                ],
                sections: vec![],
                pages: vec![],
                trashed_pages: vec![],
            },
        );
        let a = assemble("me", &list, &trees, &HashMap::new());
        assert!(!a.unified);
        assert_eq!(a.default_workspace_id, None);
        let w1 = &a.workspaces[0].notebooks;
        // Sorted by position.
        assert_eq!(
            (w1[0].id.as_str(), w1[0].my_role, w1[0].only_me),
            ("a", GrantRole::Manage, true)
        );
        assert_eq!(
            (w1[1].id.as_str(), w1[1].my_role, w1[1].only_me),
            ("b", GrantRole::Manage, false)
        );
        assert_eq!(a.workspaces[1].notebooks[0].my_role, GrantRole::View);
        let w3 = &a.workspaces[2].notebooks;
        assert_eq!(w3[0].my_role, GrantRole::Edit);
        assert_eq!(w3[1].my_role, GrantRole::Edit);
    }

    #[test]
    fn old_shares_read_as_grants_and_grants_map_back() {
        let g = legacy_grants(
            "n1",
            "w1",
            nv_api::NotebookShares {
                visibility: "shared".into(),
                created_by: "me".into(),
                user_ids: vec!["me".into(), "u2".into()],
            },
        );
        let kinds: Vec<_> = g
            .grants
            .iter()
            .map(|g| (g.principal_kind, g.principal_id.as_str(), g.role))
            .collect();
        assert_eq!(
            kinds,
            [
                (GrantPrincipalKind::User, "me", GrantRole::Manage),
                (GrantPrincipalKind::User, "u2", GrantRole::Edit),
                (GrantPrincipalKind::Workspace, "w1", GrantRole::Edit),
            ]
        );
        let (shared, users) = legacy_plan(&g.grants, "me").unwrap();
        assert!(shared);
        assert_eq!(users, ["u2"]);
        let team = NotebookGrant {
            principal_kind: GrantPrincipalKind::Team,
            principal_id: "t1".into(),
            role: GrantRole::View,
            name: None,
        };
        assert!(matches!(
            legacy_plan(&[team], "me"),
            Err(CoreError::Server { code: Some(c), .. }) if c == "unified_required"
        ));
    }

    #[test]
    fn audiences_and_roles_read_leniently() {
        assert_eq!(TaskAudience::parse(None), TaskAudience::Workspace);
        assert_eq!(TaskAudience::parse(Some("private")), TaskAudience::Private);
        assert_eq!(TaskAudience::parse(Some("team")), TaskAudience::Team);
        assert_eq!(GrantRole::parse("nonsense"), GrantRole::View);
        for r in [GrantRole::View, GrantRole::Edit, GrantRole::Manage] {
            assert_eq!(GrantRole::parse(r.as_str()), r);
        }
    }
}
