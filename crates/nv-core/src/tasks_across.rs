//! Tasks across workspaces, saved views above workspaces, Calendar as a presentation of Tasks
//! (docs/rewrite/tasks-workspaces-calendar.md §2, §4 and §7 stream 3). All additive.
//!
//! - **Saved views** (`saved_views`, `create_saved_view`, `update_saved_view`,
//!   `delete_saved_view`): the account-wide `/saved-views` API when the server lists the
//!   `saved-views` feature, else the per-workspace `/workspaces/:id/task-views` calls merged by
//!   id (scope from `query.filters.workspaces`, presentation from `query.layout`; calendar
//!   modes are not kept there). The last list is stored for offline (`cached_saved_views`).
//!   Shared views are listed only when their workspace is in the filter (empty filter: all).
//!   A picked view whose workspaces were all deleted is kept with an empty scope
//!   (`SavedViewInfo.scope_gone`); its tasks are none until the user picks again.
//! - **Tasks of a view**: `account_tasks_for_view` (the same `account_tasks` list, scoped).
//!   Calendar is only another presentation of that list: no other data path.
//! - **Filter lists** (`task_facets`): members, tags and teams of the selected workspaces,
//!   tags and teams merged by name (case-insensitive, trimmed; the first workspace's colour),
//!   people by user id. `expand_facet_ids` turns stored tag/team ids into every id of the same
//!   name, for matching.
//! - **Quick add** (`quick_add_targets`, `quick_add_task`): a task in an explicit workspace,
//!   names (@person, #tag, +team, and the group's values) resolved in that workspace.
//! - **Bulk** (`bulk_tasks_across`, `bulk_set_tasks_across`, `bulk_tag_tasks_across`,
//!   `bulk_team_tasks_across`, `bulk_assign_candidates`): per task, returning what was skipped
//!   and why (POST /tasks/batch `{partial: true}` on servers with `saved-views`; older
//!   servers: the usual bulk call, then task by task if the server refuses it). Bulk tagging
//!   uses existing tags only.
//! - **Permission** (`task_permissions`): the role in the task's own workspace (and the
//!   notebook's role for a task on a page), from what this device has stored.

use std::collections::{BTreeMap, HashMap, HashSet};

use nv_api::{self as api, ApiError, BatchAction, SavedTaskView, SavedViewPatch, ViewScope};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::client::task;
use crate::{
    AccountTask, Core, CoreError, NewTaskInput, Task, TaskBulkAction, TaskChangeResult,
    TaskChanges, TaskUndo, TaskWas, Workspace, WorkspaceMember,
};

/// How a saved view shows its tasks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SavedViewPresentation {
    List,
    Calendar,
}

/// A calendar view's span.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SavedViewCalendarMode {
    Week,
    Month,
}

/// A saved task view above workspaces.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct SavedViewInfo {
    pub id: String,
    pub owner_id: String,
    /// None: personal. Some: shared with every member of that workspace ("Shared in
    /// <Workspace>"); its scope is that workspace alone. Opening it sets the workspace filter
    /// to it.
    pub shared_workspace_id: Option<String>,
    /// The scope is every workspace of the account (`workspace_ids` empty).
    pub all_workspaces: bool,
    /// The picked workspaces (only ones the user is in), or `[shared_workspace_id]`.
    pub workspace_ids: Vec<String>,
    /// Picked, but every pick is gone: show "This view's workspaces are gone. Pick
    /// workspaces." and let the user pick again (`update_saved_view`).
    pub scope_gone: bool,
    pub presentation: SavedViewPresentation,
    pub calendar_mode: Option<SavedViewCalendarMode>,
    pub name: String,
    /// `{"filters": {...}, "sort": "...", "group": "...", "base"?, "showCompleted"?,
    /// "order"?}` without `filters.workspaces` and `layout` (those are the fields above).
    pub query_json: String,
    pub position: f64,
    pub created_at: String,
    pub updated_at: String,
    /// The user may change or delete it (their own, or shared and they are an owner/admin there).
    pub can_edit: bool,
}

/// A change to a saved view (`update_saved_view`): what is none stays.
#[derive(Debug, Clone, PartialEq, Default, uniffi::Record)]
pub struct SavedViewChanges {
    /// 1 to 60 characters.
    #[uniffi(default = None)]
    pub name: Option<String>,
    #[uniffi(default = None)]
    pub query_json: Option<String>,
    /// The new scope: empty = all workspaces, else the picked ones. Not for shared views
    /// (their scope is their workspace).
    #[uniffi(default = None)]
    pub workspace_ids: Option<Vec<String>>,
    #[uniffi(default = None)]
    pub presentation: Option<SavedViewPresentation>,
    #[uniffi(default = None)]
    pub calendar_mode: Option<SavedViewCalendarMode>,
    #[uniffi(default = false)]
    pub clear_calendar_mode: bool,
    #[uniffi(default = None)]
    pub position: Option<f64>,
    /// Share it in this workspace (owner/admin there; its scope narrows to that workspace:
    /// confirm with "Sharing limits this view to <Workspace>" first).
    #[uniffi(default = None)]
    pub share_in_workspace: Option<String>,
    /// Stop sharing it (its owner only); it keeps that workspace as its scope.
    #[uniffi(default = false)]
    pub unshare: bool,
}

/// A tag name across the selected workspaces.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct MergedTag {
    /// As the first workspace (in the user's order) writes it.
    pub name: String,
    /// The first workspace's colour.
    pub color: String,
    /// Every tag of that name; `ids[i]` is in `workspace_ids[i]`.
    pub ids: Vec<String>,
    pub workspace_ids: Vec<String>,
}

/// A team name across the selected workspaces.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct MergedTeam {
    pub name: String,
    pub color: String,
    /// Every team of that name; `ids[i]` is in `workspace_ids[i]`.
    pub ids: Vec<String>,
    pub workspace_ids: Vec<String>,
    /// The parent team's name (first workspace), for a subteam.
    pub parent_name: Option<String>,
    /// Every subteam (at any depth) of any of `ids`, in their own workspaces: "include
    /// subteams" matches these too.
    pub subteam_ids: Vec<String>,
    /// Members of any of `ids`.
    pub member_ids: Vec<String>,
}

/// A person in any of the selected workspaces (user ids are global).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct MergedPerson {
    pub id: String,
    pub name: String,
    pub email: String,
    pub color: String,
    /// The selected workspaces they are a member of.
    pub workspace_ids: Vec<String>,
}

/// The filter pickers' lists for the selected workspaces.
#[derive(Debug, Clone, PartialEq, Default, uniffi::Record)]
pub struct TaskFacets {
    /// By name.
    pub members: Vec<MergedPerson>,
    /// By name, case-insensitive.
    pub tags: Vec<MergedTag>,
    pub teams: Vec<MergedTeam>,
    /// Some workspace's lists came from this device's copy (offline).
    pub offline: bool,
}

/// A person for bulk assign: who is not in every workspace of the selected tasks is shown
/// disabled with "Not in <Workspace>".
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AssignCandidate {
    pub id: String,
    pub name: String,
    pub email: String,
    pub color: String,
    /// Workspaces of the selected tasks they are not a member of (empty: assignable).
    pub missing_workspace_ids: Vec<String>,
}

/// Where quick add can put a task.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct QuickAddTargets {
    /// The workspaces to offer (never viewer-role ones): the selected ones the user can add
    /// to, or every such workspace when none is selected (or none of them allows it).
    pub workspaces: Vec<Workspace>,
    /// The one to preselect: the only one offered, else the last used, else the default
    /// workspace, else the first. None when nothing can be offered.
    pub default_workspace_id: Option<String>,
}

/// The values of the group a task is added in ("add task in this group"), carried over when
/// they exist in the target workspace.
#[derive(Debug, Clone, PartialEq, Default, uniffi::Record)]
pub struct QuickAddGroup {
    /// Kept when they are a member of the target workspace.
    #[uniffi(default = None)]
    pub assignee_id: Option<String>,
    /// The team of that name in the target workspace, if any.
    #[uniffi(default = None)]
    pub team_name: Option<String>,
    /// The tags of these names in the target workspace (existing ones only).
    #[uniffi(default = None)]
    pub tag_names: Option<Vec<String>>,
    /// YYYY-MM-DD, used when the text names no date.
    #[uniffi(default = None)]
    pub due_date: Option<String>,
    /// Used when the text names no priority.
    #[uniffi(default = None)]
    pub priority: Option<u8>,
}

/// What `quick_add_task` made.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct QuickAddOutcome {
    pub task: Task,
    pub workspace_id: String,
    /// Words of the text that named nobody/nothing in the workspace ("@sam", "+elders",
    /// "#waiting" when a tag couldn't be made offline): taken out of the title, not applied.
    pub unresolved: Vec<String>,
}

/// Why a bulk change left a task alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TaskBulkSkipReason {
    /// The user can't edit it (viewer in its workspace, or a view-only note): "{count} not
    /// changed: view only".
    ViewOnly,
    /// Gone, or not visible any more.
    NotFound,
    /// The change doesn't apply to it (a person not in its workspace, a completed occurrence, …).
    Invalid,
    /// Bulk tag: its workspace has no tag of that name.
    NoSuchTag,
    /// Bulk team: its workspace has no team of that name ("{count} skipped: no team named
    /// {name} in their workspace").
    NoSuchTeam,
}

/// A task a bulk change left alone.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TaskBulkSkip {
    pub task_id: String,
    pub reason: TaskBulkSkipReason,
    /// The server's words, or the core's.
    pub message: String,
}

/// What a bulk change across workspaces did.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TaskBulkOutcome {
    /// The tasks changed, their Undo (only the changed ones), and whether it was queued offline.
    pub result: TaskChangeResult,
    pub skipped: Vec<TaskBulkSkip>,
}

/// What the user may do with a task, from the role in the task's own workspace (never the
/// screen's) and the notebook's role for a task on a page. The server is the judge: a bulk
/// change still reports what it refused.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TaskPermission {
    pub task_id: String,
    pub workspace_id: String,
    /// owner, admin, member or viewer; "" when not a member (a task seen through a shared page).
    pub role: String,
    /// Change its fields, move or delete it.
    pub can_edit: bool,
    /// Tick it (also its assignee on a view-only note).
    pub can_complete: bool,
    /// Teams and tags are for workspace members.
    pub can_set_team_and_tags: bool,
}

// ───────── Helpers ─────────

const VIEWS_KEY: &str = "saved-views";
const LAST_QUICK_ADD_KEY: &str = "quick-add-workspace";

fn facets_key(ws: &str) -> String {
    format!("task-facets:{ws}")
}

/// One workspace's lists, as fetched (and stored for offline).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct WsFacets {
    pub members: Vec<api::Member>,
    pub tags: Vec<api::Tag>,
    pub teams: Vec<api::Team>,
}

fn name_key(s: &str) -> String {
    s.trim().to_lowercase()
}

fn presentation_str(p: SavedViewPresentation) -> &'static str {
    match p {
        SavedViewPresentation::List => "list",
        SavedViewPresentation::Calendar => "calendar",
    }
}

fn mode_str(m: SavedViewCalendarMode) -> &'static str {
    match m {
        SavedViewCalendarMode::Week => "week",
        SavedViewCalendarMode::Month => "month",
    }
}

fn scope_of(ids: &[String]) -> ViewScope {
    if ids.is_empty() {
        ViewScope::All
    } else {
        ViewScope::Picked(ids.to_vec())
    }
}

pub(crate) fn view_info(v: &SavedTaskView) -> SavedViewInfo {
    let (all, ids) = match &v.workspaces {
        ViewScope::All => (true, vec![]),
        ViewScope::Picked(ids) => (false, ids.clone()),
    };
    SavedViewInfo {
        id: v.id.clone(),
        owner_id: v.owner_id.clone(),
        shared_workspace_id: v.shared_workspace_id.clone(),
        all_workspaces: all,
        scope_gone: !all && ids.is_empty(),
        workspace_ids: ids,
        presentation: if v.presentation == "calendar" {
            SavedViewPresentation::Calendar
        } else {
            SavedViewPresentation::List
        },
        calendar_mode: match v.calendar_mode.as_deref() {
            Some("week") => Some(SavedViewCalendarMode::Week),
            Some("month") => Some(SavedViewCalendarMode::Month),
            _ => None,
        },
        name: v.name.clone(),
        query_json: v.query.to_string(),
        position: v.position,
        created_at: v.created_at.clone(),
        updated_at: v.updated_at.clone(),
        can_edit: v.can_edit,
    }
}

/// Listed under the workspace filter: personal views always, shared ones when their
/// workspace is selected (empty filter: all).
pub(crate) fn listed(v: &SavedTaskView, filter: &[String]) -> bool {
    match &v.shared_workspace_id {
        None => true,
        Some(ws) => filter.is_empty() || filter.contains(ws),
    }
}

/// Merge per-workspace lists (in the user's workspace order) into the pickers' lists.
pub(crate) fn merge_facets(per_ws: &[(String, WsFacets)]) -> TaskFacets {
    let mut people: Vec<MergedPerson> = Vec::new();
    let mut tags: Vec<MergedTag> = Vec::new();
    let mut teams: Vec<MergedTeam> = Vec::new();
    for (ws, f) in per_ws {
        for m in &f.members {
            match people.iter_mut().find(|p| p.id == m.id) {
                Some(p) => {
                    if !p.workspace_ids.contains(ws) {
                        p.workspace_ids.push(ws.clone());
                    }
                }
                None => people.push(MergedPerson {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    email: m.email.clone(),
                    color: m.color.clone(),
                    workspace_ids: vec![ws.clone()],
                }),
            }
        }
        for t in &f.tags {
            let key = name_key(&t.name);
            match tags.iter_mut().find(|x| name_key(&x.name) == key) {
                Some(x) => {
                    x.ids.push(t.id.clone());
                    x.workspace_ids.push(ws.clone());
                }
                None => tags.push(MergedTag {
                    name: t.name.trim().to_string(),
                    color: t.color.clone(),
                    ids: vec![t.id.clone()],
                    workspace_ids: vec![ws.clone()],
                }),
            }
        }
        for t in &f.teams {
            let key = name_key(&t.name);
            let below = descendants(&f.teams, &t.id);
            let parent_name = t
                .parent_id
                .as_ref()
                .and_then(|p| f.teams.iter().find(|x| &x.id == p))
                .map(|p| p.name.trim().to_string());
            match teams.iter_mut().find(|x| name_key(&x.name) == key) {
                Some(x) => {
                    x.ids.push(t.id.clone());
                    x.workspace_ids.push(ws.clone());
                    for s in below {
                        if !x.subteam_ids.contains(&s) {
                            x.subteam_ids.push(s);
                        }
                    }
                    for m in &t.member_ids {
                        if !x.member_ids.contains(m) {
                            x.member_ids.push(m.clone());
                        }
                    }
                    if x.parent_name.is_none() {
                        x.parent_name = parent_name;
                    }
                }
                None => teams.push(MergedTeam {
                    name: t.name.trim().to_string(),
                    color: t.color.clone(),
                    ids: vec![t.id.clone()],
                    workspace_ids: vec![ws.clone()],
                    parent_name,
                    subteam_ids: below,
                    member_ids: t.member_ids.clone(),
                }),
            }
        }
    }
    people.sort_by_key(|p| p.name.to_lowercase());
    tags.sort_by_key(|t| name_key(&t.name));
    TaskFacets {
        members: people,
        tags,
        teams,
        offline: false,
    }
}

/// Every subteam of `id` (any depth) in one workspace's team list.
fn descendants(teams: &[api::Team], id: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut todo = vec![id.to_string()];
    while let Some(p) = todo.pop() {
        for t in teams
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(p.as_str()))
        {
            if !out.contains(&t.id) && t.id != id {
                out.push(t.id.clone());
                todo.push(t.id.clone());
            }
        }
    }
    out
}

/// The ids to match for stored tag or team ids: every id of the same name across the
/// facets' workspaces (ids it doesn't know stay as they are). In order, each once.
#[uniffi::export]
pub fn expand_facet_ids(facets: TaskFacets, ids: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |id: &String| {
        if !out.contains(id) {
            out.push(id.clone());
        }
    };
    for id in &ids {
        if let Some(t) = facets.tags.iter().find(|t| t.ids.contains(id)) {
            t.ids.iter().for_each(&mut push);
        } else if let Some(t) = facets.teams.iter().find(|t| t.ids.contains(id)) {
            t.ids.iter().for_each(&mut push);
        } else {
            push(id);
        }
    }
    out
}

fn skip_reason(r: &str) -> TaskBulkSkipReason {
    match r {
        "view-only" => TaskBulkSkipReason::ViewOnly,
        "not-found" => TaskBulkSkipReason::NotFound,
        _ => TaskBulkSkipReason::Invalid,
    }
}

fn status_reason(status: u16) -> Option<TaskBulkSkipReason> {
    match status {
        403 => Some(TaskBulkSkipReason::ViewOnly),
        404 => Some(TaskBulkSkipReason::NotFound),
        400 | 409 => Some(TaskBulkSkipReason::Invalid),
        _ => None,
    }
}

fn merge_undo(a: TaskUndo, b: TaskUndo) -> TaskUndo {
    match (a, b) {
        (TaskUndo::Nothing, x) | (x, TaskUndo::Nothing) => x,
        (TaskUndo::Patches { tasks: mut a }, TaskUndo::Patches { tasks: b }) => {
            a.extend(b);
            TaskUndo::Patches { tasks: a }
        }
        (TaskUndo::Restore { trash_ids: mut a }, TaskUndo::Restore { trash_ids: b }) => {
            a.extend(b);
            TaskUndo::Restore { trash_ids: a }
        }
        (TaskUndo::Places { tasks: mut a }, TaskUndo::Places { tasks: b }) => {
            a.extend(b);
            TaskUndo::Places { tasks: a }
        }
        (TaskUndo::Delete { task_ids: mut a }, TaskUndo::Delete { task_ids: b }) => {
            a.extend(b);
            TaskUndo::Delete { task_ids: a }
        }
        (a, _) => a,
    }
}

fn empty_outcome(skipped: Vec<TaskBulkSkip>) -> TaskBulkOutcome {
    TaskBulkOutcome {
        result: TaskChangeResult {
            tasks: vec![],
            changes: vec![],
            queued: false,
            undo: TaskUndo::Nothing,
        },
        skipped,
    }
}

fn merge_outcome(into: &mut TaskBulkOutcome, o: TaskBulkOutcome) {
    into.result.tasks.extend(o.result.tasks);
    into.result.changes.extend(o.result.changes);
    into.result.queued |= o.result.queued;
    let undo = std::mem::replace(&mut into.result.undo, TaskUndo::Nothing);
    into.result.undo = merge_undo(undo, o.result.undo);
    into.skipped.extend(o.skipped);
}

/// The fields a bulk change may set (as `bulk_set_tasks`).
const BULK_KEYS: [&str; 8] = [
    "status",
    "priority",
    "dueDate",
    "dueTime",
    "assigneeId",
    "tagIds",
    "teamId",
    "reminderAt",
];

fn bulk_patch_value(c: &TaskChanges) -> Result<Value, CoreError> {
    let patch = c.to_patch();
    crate::task_detail::validate(&patch)?;
    let mut v = patch.to_value();
    if let Some(o) = v.as_object_mut() {
        o.retain(|k, _| BULK_KEYS.contains(&k.as_str()));
        if o.is_empty() {
            return Err(CoreError::Server {
                status: 400,
                message: "Nothing to change in bulk".into(),
                code: None,
            });
        }
    }
    Ok(v)
}

/// A bulk change: an action or fields.
#[derive(Clone)]
enum BulkOp {
    Action(TaskBulkAction),
    Set(Box<TaskChanges>),
}

/// The stored tasks asked about, and their workspaces' lists.
type TasksAndFacets = (Vec<(String, api::Task)>, HashMap<String, WsFacets>);

// ───────── Core internals ─────────

impl Core {
    /// Whether the server has the account-wide saved views (and partial bulk changes):
    /// `"saved-views"` in `GET /api/health` `features`. Asked once, then remembered
    /// (`recheck_server_features` forgets it); offline before it is known: false, not remembered.
    pub(crate) fn has_saved_views(&self) -> bool {
        let mut known = self
            .feed
            .saved_views
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(k) = *known {
            return k;
        }
        match self.api.health() {
            Ok(h) => {
                let k = h.has("saved-views");
                *known = Some(k);
                k
            }
            Err(ApiError::Network(_)) | Err(ApiError::SignedOut) => false,
            Err(ApiError::Http { status, .. }) if status >= 500 || status == 429 => false,
            Err(_) => {
                *known = Some(false);
                false
            }
        }
    }

    fn stored_views(&self) -> Option<Vec<SavedTaskView>> {
        let j = self.store.as_ref()?.app_value(VIEWS_KEY).ok()??;
        serde_json::from_str(&j).ok()
    }

    fn store_views(&self, views: &[SavedTaskView]) {
        if let (Some(s), Ok(j)) = (&self.store, serde_json::to_string(views)) {
            let _ = s.set_app_value(VIEWS_KEY, Some(&j));
        }
    }

    /// Put one view into the stored list (replacing one with its id), or take it out.
    fn store_view(&self, id: &str, view: Option<&SavedTaskView>) {
        let Some(mut list) = self.stored_views() else {
            if let Some(v) = view {
                self.store_views(std::slice::from_ref(v));
            }
            return;
        };
        match (list.iter().position(|v| v.id == id), view) {
            (Some(i), Some(v)) => list[i] = v.clone(),
            (Some(i), None) => {
                list.remove(i);
            }
            (None, Some(v)) => list.push(v.clone()),
            (None, None) => {}
        }
        self.store_views(&list);
    }

    /// The account's workspaces with the user's role, in the user's order (stored; fetched
    /// and stored when none are).
    fn my_workspaces(&self) -> Result<Vec<api::Workspace>, CoreError> {
        if let Some(ws) = self
            .store
            .as_ref()
            .and_then(|s| s.workspaces().ok().flatten())
            .filter(|w| !w.is_empty())
        {
            return Ok(ws);
        }
        let ws = self.api.workspaces()?;
        if let Some(s) = &self.store {
            let _ = s.put_workspaces(&ws);
        }
        Ok(ws)
    }

    fn stored_roles(&self) -> HashMap<String, String> {
        self.store
            .as_ref()
            .and_then(|s| s.workspaces().ok().flatten())
            .unwrap_or_default()
            .into_iter()
            .map(|w| (w.id, w.role))
            .collect()
    }

    /// Every view of the account from the server (stored for offline).
    fn fetch_views(&self) -> Result<Vec<SavedTaskView>, CoreError> {
        let list = if self.has_saved_views() {
            self.api.saved_views()?
        } else {
            let me = self.user_id();
            let mut out: Vec<SavedTaskView> = Vec::new();
            for w in self.my_workspaces()? {
                for v in self.api.task_views(&w.id)? {
                    if !out.iter().any(|o| o.id == v.id) {
                        out.push(SavedTaskView::from_task_view(v, &me, &w.role));
                    }
                }
            }
            out.sort_by(|a, b| a.position.total_cmp(&b.position));
            out
        };
        self.store_views(&list);
        Ok(list)
    }

    /// A view as last listed (fetched when this device has none).
    fn known_view(&self, id: &str) -> Result<SavedTaskView, CoreError> {
        if let Some(v) = self
            .stored_views()
            .and_then(|l| l.into_iter().find(|v| v.id == id))
        {
            return Ok(v);
        }
        self.fetch_views()?
            .into_iter()
            .find(|v| v.id == id)
            .ok_or_else(|| CoreError::Server {
                status: 404,
                message: "View not found".into(),
                code: None,
            })
    }

    /// A view from the older per-workspace API, as an account view.
    fn from_legacy(&self, v: api::TaskView) -> SavedTaskView {
        let role = self
            .stored_roles()
            .get(&v.workspace_id)
            .cloned()
            .unwrap_or_default();
        SavedTaskView::from_task_view(v, &self.user_id(), &role)
    }

    /// The workspace an older server keeps a new personal view in: its first pick, else the
    /// default workspace, else the first.
    fn legacy_home(&self, scope: &ViewScope) -> Result<String, CoreError> {
        if let ViewScope::Picked(ids) = scope {
            if let Some(first) = ids.first() {
                return Ok(first.clone());
            }
        }
        let ws = self.my_workspaces()?;
        let default = ws.iter().find(|w| self.is_default_workspace(&w.id));
        default
            .or_else(|| ws.first())
            .map(|w| w.id.clone())
            .ok_or_else(|| CoreError::Server {
                status: 400,
                message: "No workspace".into(),
                code: None,
            })
    }

    fn is_default_workspace(&self, id: &str) -> bool {
        self.store
            .as_ref()
            .and_then(|s| s.workspace_extras(id).ok().flatten())
            .is_some_and(|e| e.is_default)
    }

    /// One workspace's members, tags and teams: from the server (and stored), or this
    /// device's copy when offline (`true` = from the copy). None offline without a copy.
    fn ws_facets(&self, ws: &str) -> Result<Option<(WsFacets, bool)>, CoreError> {
        let fetched = (|| -> Result<WsFacets, ApiError> {
            Ok(WsFacets {
                members: self.api.members(ws)?,
                tags: self.api.tags(ws)?,
                teams: self.api.teams(ws)?,
            })
        })();
        match fetched {
            Ok(f) => {
                if let (Some(s), Ok(j)) = (&self.store, serde_json::to_string(&f)) {
                    let _ = s.set_app_value(&facets_key(ws), Some(&j));
                }
                Ok(Some((f, false)))
            }
            Err(ApiError::Network(_)) => Ok(self.stored_facets(ws).map(|f| (f, true))),
            Err(e) => Err(e.into()),
        }
    }

    fn stored_facets(&self, ws: &str) -> Option<WsFacets> {
        let j = self.store.as_ref()?.app_value(&facets_key(ws)).ok()??;
        serde_json::from_str(&j).ok()
    }

    /// The selected workspaces in the user's order (empty: all of them).
    fn selected_workspaces(&self, ids: &[String]) -> Result<Vec<String>, CoreError> {
        let all = self.my_workspaces()?;
        if ids.is_empty() {
            return Ok(all.into_iter().map(|w| w.id).collect());
        }
        let mut out: Vec<String> = all
            .iter()
            .filter(|w| ids.contains(&w.id))
            .map(|w| w.id.clone())
            .collect();
        // Ids the stored list doesn't know yet (a workspace just joined): at the end.
        for id in ids {
            if !out.contains(id) {
                out.push(id.clone());
            }
        }
        Ok(out)
    }

    fn permission_of(&self, t: &api::Task, roles: &HashMap<String, String>) -> TaskPermission {
        let role = roles.get(&t.workspace_id).cloned().unwrap_or_default();
        let member = !role.is_empty() && role != "viewer";
        let me = self.user_id();
        let can_edit = if role == "viewer" {
            false
        } else if let Some(page) = &t.page_id {
            match self.notebook_role_of_page(&t.workspace_id, page) {
                Some(r) => r != "view",
                // Not known on this device: members may, others may not.
                None => member,
            }
        } else {
            member
        };
        let mine = t.assignee_id.as_deref() == Some(me.as_str()) && !me.is_empty();
        TaskPermission {
            task_id: t.id.clone(),
            workspace_id: t.workspace_id.clone(),
            can_complete: can_edit || (mine && role != "viewer"),
            can_set_team_and_tags: can_edit && member,
            can_edit,
            role,
        }
    }

    /// The user's role on the notebook a page is in ("view", "edit" or "manage"), as `GET
    /// /tree` last said; none when this device doesn't know.
    fn notebook_role_of_page(&self, ws: &str, page_id: &str) -> Option<String> {
        let store = self.store.as_ref()?;
        let tree = store.tree(ws).ok()??;
        let section = &tree.pages.iter().find(|p| p.id == page_id)?.section_id;
        let notebook = &tree.sections.iter().find(|s| &s.id == section)?.notebook_id;
        let extras = store.workspace_extras(ws).ok()??;
        extras.notebooks.get(notebook).map(|n| n.my_role.clone())
    }

    fn stored_task(&self, id: &str) -> Option<api::Task> {
        self.store.as_ref()?.task(id).ok().flatten()
    }

    /// What each task was before a change of `keys` (completing: its open subtasks too).
    fn undo_snapshot(&self, ids: &[String], keys: &[String], complete: bool) -> Vec<TaskWas> {
        let mut was: Vec<TaskWas> = Vec::new();
        let snap = |t: &api::Task| -> TaskWas {
            let v = serde_json::to_value(t).unwrap_or(Value::Null);
            let mut p = serde_json::Map::new();
            for k in keys {
                p.insert(k.clone(), v.get(k).cloned().unwrap_or(Value::Null));
            }
            TaskWas {
                task_id: t.id.clone(),
                patch_json: Value::Object(p).to_string(),
                place: None,
            }
        };
        for id in ids {
            let Some(t) = self.stored_task(id) else {
                continue;
            };
            was.push(snap(&t));
            if complete {
                let subs = self
                    .store
                    .as_ref()
                    .and_then(|s| s.tasks(&t.workspace_id).ok().flatten())
                    .unwrap_or_default();
                for s in subs.iter().filter(|s| {
                    s.parent_id.as_deref() == Some(id.as_str())
                        && s.status != "done"
                        && s.recurrence.is_none()
                        && !ids.contains(&s.id)
                }) {
                    was.push(snap(s));
                }
            }
        }
        was
    }

    /// One partial batch (servers with `saved-views`): the server skips what the user can't
    /// change. Network errors come back as `Network` with nothing changed.
    fn send_partial(
        &self,
        ids: &[String],
        action: BatchAction,
        patch: Option<&Value>,
    ) -> Result<TaskBulkOutcome, CoreError> {
        self.send_queued_quietly();
        if self.unsent_task_changes() > 0 {
            return Err(CoreError::Network {
                message: "earlier task changes are still waiting".into(),
            });
        }
        let keys: Vec<String> = patch
            .and_then(Value::as_object)
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default();
        let was = if action == BatchAction::Delete {
            vec![]
        } else {
            self.undo_snapshot(ids, &keys, action == BatchAction::Complete)
        };
        let r = {
            let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
            self.api.batch_tasks_partial(
                ids,
                action,
                if action == BatchAction::Set {
                    patch
                } else {
                    None
                },
            )?
        };
        let skipped: HashSet<&str> = r.skipped.iter().map(|s| s.id.as_str()).collect();
        if let Some(store) = &self.store {
            let gone: Vec<String> = if action == BatchAction::Delete {
                ids.iter()
                    .filter(|id| !skipped.contains(id.as_str()))
                    .cloned()
                    .collect()
            } else {
                vec![]
            };
            let _ = nv_sync::apply_placed(store, &r.tasks, &gone, &[]);
        }
        let undo = if action == BatchAction::Delete {
            let trash: Vec<String> = r.trash.iter().map(|t| t.trash_id.clone()).collect();
            if trash.is_empty() {
                TaskUndo::Nothing
            } else {
                TaskUndo::Restore { trash_ids: trash }
            }
        } else {
            let tasks: Vec<TaskWas> = was
                .into_iter()
                .filter(|w| !skipped.contains(w.task_id.as_str()))
                .collect();
            if tasks.is_empty() {
                TaskUndo::Nothing
            } else {
                TaskUndo::Patches { tasks }
            }
        };
        let skipped = r
            .skipped
            .iter()
            .map(|s| TaskBulkSkip {
                task_id: s.id.clone(),
                reason: skip_reason(&s.reason),
                message: s.message.clone(),
            })
            .collect();
        Ok(TaskBulkOutcome {
            result: TaskChangeResult {
                tasks: r.tasks.into_iter().map(task).collect(),
                changes: r.changes,
                queued: false,
                undo,
            },
            skipped,
        })
    }

    /// The usual bulk call (one request, or queued offline).
    fn bulk_plain(&self, ids: Vec<String>, op: &BulkOp) -> Result<TaskChangeResult, CoreError> {
        match op {
            BulkOp::Action(a) => self.bulk_tasks(ids, *a),
            BulkOp::Set(c) => self.bulk_set_tasks(ids, c.as_ref().clone()),
        }
    }

    /// Older servers: the usual bulk call; refused as a whole, then task by task.
    fn bulk_fallback(&self, ids: Vec<String>, op: &BulkOp) -> Result<TaskBulkOutcome, CoreError> {
        match self.bulk_plain(ids.clone(), op) {
            Ok(r) => Ok(TaskBulkOutcome {
                result: r,
                skipped: vec![],
            }),
            Err(CoreError::Server { status, .. })
                if ids.len() > 1 && status_reason(status).is_some() =>
            {
                let mut out = empty_outcome(vec![]);
                for id in ids {
                    match self.bulk_plain(vec![id.clone()], op) {
                        Ok(r) => merge_outcome(
                            &mut out,
                            TaskBulkOutcome {
                                result: r,
                                skipped: vec![],
                            },
                        ),
                        Err(CoreError::Server {
                            status, message, ..
                        }) if status_reason(status).is_some() => out.skipped.push(TaskBulkSkip {
                            task_id: id,
                            reason: status_reason(status).unwrap_or(TaskBulkSkipReason::Invalid),
                            message,
                        }),
                        Err(e) => return Err(e),
                    }
                }
                Ok(out)
            }
            Err(e) => Err(e),
        }
    }

    /// A bulk change per task: what this device knows the user can't change is skipped
    /// first; the server skips the rest (or, on older servers, refuses them one by one).
    fn bulk_across(&self, task_ids: Vec<String>, op: BulkOp) -> Result<TaskBulkOutcome, CoreError> {
        let (action, patch) = match &op {
            BulkOp::Action(TaskBulkAction::Complete) => {
                (BatchAction::Complete, Some(json!({ "status": "done" })))
            }
            BulkOp::Action(TaskBulkAction::Reopen) => {
                (BatchAction::Reopen, Some(json!({ "status": "open" })))
            }
            BulkOp::Action(TaskBulkAction::Delete) => (BatchAction::Delete, None),
            BulkOp::Action(a @ (TaskBulkAction::Detach | TaskBulkAction::Duplicate)) => {
                return Ok(TaskBulkOutcome {
                    result: self.bulk_tasks(task_ids, *a)?,
                    skipped: vec![],
                })
            }
            BulkOp::Set(c) => (BatchAction::Set, Some(bulk_patch_value(c)?)),
        };
        let team_or_tags = patch
            .as_ref()
            .and_then(Value::as_object)
            .is_some_and(|o| o.contains_key("teamId") || o.contains_key("tagIds"));
        let roles = self.stored_roles();
        let mut skipped: Vec<TaskBulkSkip> = Vec::new();
        let mut kept: Vec<String> = Vec::new();
        for id in task_ids {
            let Some(t) = self.stored_task(&id) else {
                kept.push(id);
                continue;
            };
            // Only what is certain here (the role); notebook and page rights are the server's.
            let role = roles.get(&t.workspace_id).map(String::as_str).unwrap_or("");
            if role == "viewer" {
                skipped.push(TaskBulkSkip {
                    task_id: id,
                    reason: TaskBulkSkipReason::ViewOnly,
                    message: "You have view-only access in this workspace".into(),
                });
            } else if team_or_tags && !roles.is_empty() && !roles.contains_key(&t.workspace_id) {
                // Not a member there (a task seen through a shared page).
                skipped.push(TaskBulkSkip {
                    task_id: id,
                    reason: TaskBulkSkipReason::Invalid,
                    message: "Teams and tags are for workspace members".into(),
                });
            } else {
                kept.push(id);
            }
        }
        if kept.is_empty() {
            return Ok(empty_outcome(skipped));
        }
        if self.has_saved_views() {
            match self.send_partial(&kept, action, patch.as_ref()) {
                Ok(mut o) => {
                    skipped.append(&mut o.skipped);
                    o.skipped = skipped;
                    return Ok(o);
                }
                Err(CoreError::Network { .. }) => {}
                Err(e) => return Err(e),
            }
        }
        let mut o = self.bulk_fallback(kept, &op)?;
        skipped.append(&mut o.skipped);
        o.skipped = skipped;
        Ok(o)
    }

    /// Bulk changes that differ per task (tags by name, team by name): one partial change per
    /// group of tasks getting the same fields.
    fn bulk_groups(
        &self,
        groups: BTreeMap<String, (TaskChanges, Vec<String>)>,
        skipped: Vec<TaskBulkSkip>,
    ) -> Result<TaskBulkOutcome, CoreError> {
        let mut out = empty_outcome(skipped);
        for (_, (changes, ids)) in groups {
            let o = self.bulk_across(ids, BulkOp::Set(Box::new(changes)))?;
            merge_outcome(&mut out, o);
        }
        Ok(out)
    }

    /// The facets of the workspaces of these tasks (stored tasks only), by workspace.
    fn facets_of_tasks(&self, task_ids: &[String]) -> Result<TasksAndFacets, CoreError> {
        let mut tasks = Vec::new();
        let mut by_ws: HashMap<String, WsFacets> = HashMap::new();
        for id in task_ids {
            if let Some(t) = self.stored_task(id) {
                if !by_ws.contains_key(&t.workspace_id) {
                    let f = self
                        .ws_facets(&t.workspace_id)?
                        .map(|(f, _)| f)
                        .ok_or_else(|| CoreError::Network {
                            message: "this workspace's tags and teams aren't stored yet".into(),
                        })?;
                    by_ws.insert(t.workspace_id.clone(), f);
                }
                tasks.push((id.clone(), t));
            }
        }
        Ok((tasks, by_ws))
    }
}

fn not_stored(id: &str) -> TaskBulkSkip {
    TaskBulkSkip {
        task_id: id.to_string(),
        reason: TaskBulkSkipReason::NotFound,
        message: "Task not found".into(),
    }
}

// ───────── The Core API ─────────

#[uniffi::export]
impl Core {
    /// Whether the server has the account-wide saved views and partial bulk changes
    /// (`"saved-views"` in `GET /api/health`). Without it the calls here fall back to the
    /// per-workspace views (calendar modes not kept) and to the usual bulk calls.
    pub fn saved_views_supported(&self) -> bool {
        self.has_saved_views()
    }

    /// The saved views to list for the Tasks workspace filter `workspace_ids` (empty: all):
    /// every personal view, and the shared views of the selected workspaces. In the server's
    /// order (position). Stored; offline (`Network`): the stored list.
    pub fn saved_views(&self, workspace_ids: Vec<String>) -> Result<Vec<SavedViewInfo>, CoreError> {
        match self.fetch_views() {
            Ok(list) => Ok(list
                .iter()
                .filter(|v| listed(v, &workspace_ids))
                .map(view_info)
                .collect()),
            Err(e @ CoreError::Network { .. }) => self.cached_saved_views(workspace_ids).ok_or(e),
            Err(e) => Err(e),
        }
    }

    /// `saved_views` as stored on this device (local, instant); none before the first list.
    pub fn cached_saved_views(&self, workspace_ids: Vec<String>) -> Option<Vec<SavedViewInfo>> {
        Some(
            self.stored_views()?
                .iter()
                .filter(|v| listed(v, &workspace_ids))
                .map(view_info)
                .collect(),
        )
    }

    /// One view as stored on this device (any workspace filter), or none.
    pub fn cached_saved_view(&self, view_id: String) -> Option<SavedViewInfo> {
        self.stored_views()?
            .iter()
            .find(|v| v.id == view_id)
            .map(view_info)
    }

    /// Save a personal view. `name` 1 to 60 characters; `query_json` as `SavedViewInfo`;
    /// `workspace_ids` empty: all workspaces, else the picked ones (only the user's). `id`: the
    /// app's own id (8 to 64 of A-Z a-z 0-9 _ -) to make a retry safe. At most 500 views.
    #[uniffi::method(default(calendar_mode = None, id = None))]
    pub fn create_saved_view(
        &self,
        name: String,
        query_json: String,
        workspace_ids: Vec<String>,
        presentation: SavedViewPresentation,
        calendar_mode: Option<SavedViewCalendarMode>,
        id: Option<String>,
    ) -> Result<SavedViewInfo, CoreError> {
        let q = crate::saved_views::query(&query_json)?;
        let scope = scope_of(&workspace_ids);
        let made = if self.has_saved_views() {
            self.api.create_saved_view(&api::NewSavedView {
                id,
                name,
                query: q,
                workspaces: scope,
                presentation: presentation_str(presentation).into(),
                calendar_mode: calendar_mode.map(|m| mode_str(m).to_string()),
                position: None,
            })?
        } else {
            let home = self.legacy_home(&scope)?;
            let q = api::legacy_view_query(&q, &scope, presentation_str(presentation));
            self.from_legacy(self.api.create_task_view(&home, &name, &q, false)?)
        };
        self.store_view(&made.id, Some(&made));
        self.views_changed();
        Ok(view_info(&made))
    }

    /// Change a view (see `SavedViewChanges`). Own views, or shared ones for owners and admins
    /// of their workspace (404 for someone else's personal view, 403 without the role).
    pub fn update_saved_view(
        &self,
        view_id: String,
        changes: SavedViewChanges,
    ) -> Result<SavedViewInfo, CoreError> {
        let q = changes
            .query_json
            .as_deref()
            .map(crate::saved_views::query)
            .transpose()?;
        let shared = if changes.unshare {
            Some(None)
        } else {
            changes.share_in_workspace.clone().map(Some)
        };
        let made = if self.has_saved_views() {
            self.api.update_saved_view(
                &view_id,
                &SavedViewPatch {
                    name: changes.name.clone(),
                    query: q,
                    workspaces: changes.workspace_ids.as_deref().map(scope_of),
                    presentation: changes
                        .presentation
                        .map(|p| presentation_str(p).to_string()),
                    calendar_mode: if changes.clear_calendar_mode {
                        Some(None)
                    } else {
                        changes.calendar_mode.map(|m| Some(mode_str(m).to_string()))
                    },
                    position: changes.position,
                    shared_workspace_id: shared,
                },
            )?
        } else {
            let now = self.known_view(&view_id)?;
            let rewrite =
                q.is_some() || changes.workspace_ids.is_some() || changes.presentation.is_some();
            let legacy_q = rewrite.then(|| {
                let scope = changes
                    .workspace_ids
                    .as_deref()
                    .map(scope_of)
                    .unwrap_or_else(|| now.workspaces.clone());
                let pres = changes.presentation.map(presentation_str).unwrap_or(
                    if now.presentation == "calendar" {
                        "calendar"
                    } else {
                        "list"
                    },
                );
                api::legacy_view_query(q.as_ref().unwrap_or(&now.query), &scope, pres)
            });
            let v = self.api.update_task_view(
                &view_id,
                changes.name.as_deref(),
                legacy_q.as_ref(),
                shared.map(|s| s.is_some()),
                changes.position,
            )?;
            self.from_legacy(v)
        };
        self.store_view(&made.id, Some(&made));
        self.views_changed();
        Ok(view_info(&made))
    }

    /// Delete a view everywhere (same rights as `update_saved_view`).
    pub fn delete_saved_view(&self, view_id: String) -> Result<(), CoreError> {
        if self.has_saved_views() {
            self.api.delete_saved_view(&view_id)?;
        } else {
            self.api.delete_task_view(&view_id)?;
        }
        self.store_view(&view_id, None);
        self.views_changed();
        Ok(())
    }

    /// The tasks of a saved view's scope (`account_tasks` over its workspaces; all of them for
    /// an "all" view). A view whose picked workspaces are all gone has none. The view's
    /// filters, sort and group are the app's to apply, for the list and the calendar alike.
    pub fn account_tasks_for_view(&self, view_id: String) -> Result<Vec<AccountTask>, CoreError> {
        let v = self.known_view(&view_id)?;
        match v.workspaces {
            ViewScope::All => self.account_tasks(vec![]),
            ViewScope::Picked(ids) if ids.is_empty() => Ok(vec![]),
            ViewScope::Picked(ids) => self.account_tasks(ids),
        }
    }

    /// `account_tasks_for_view` from this device's copy (local, instant); none when the view or
    /// its tasks aren't stored.
    pub fn cached_account_tasks_for_view(&self, view_id: String) -> Option<Vec<AccountTask>> {
        let v = self.stored_views()?.into_iter().find(|v| v.id == view_id)?;
        match v.workspaces {
            ViewScope::All => self.cached_account_tasks(vec![]),
            ViewScope::Picked(ids) if ids.is_empty() => Some(vec![]),
            ViewScope::Picked(ids) => self.cached_account_tasks(ids),
        }
    }

    /// The filter pickers' lists for the selected workspaces (empty: all): members by user id,
    /// tags and teams merged by name. Stored per workspace; offline, the stored lists
    /// (`offline` true); `Network` when a workspace has none stored.
    pub fn task_facets(&self, workspace_ids: Vec<String>) -> Result<TaskFacets, CoreError> {
        let mut per_ws = Vec::new();
        let mut offline = false;
        for ws in self.selected_workspaces(&workspace_ids)? {
            match self.ws_facets(&ws)? {
                Some((f, from_copy)) => {
                    offline |= from_copy;
                    per_ws.push((ws, f));
                }
                None => {
                    return Err(CoreError::Network {
                        message: "offline, and this workspace's lists aren't stored".into(),
                    })
                }
            }
        }
        let mut f = merge_facets(&per_ws);
        f.offline = offline;
        Ok(f)
    }

    /// `task_facets` from this device's copy only (local, instant); workspaces without a copy
    /// are left out. None when none has one.
    pub fn cached_task_facets(&self, workspace_ids: Vec<String>) -> Option<TaskFacets> {
        let ids = if workspace_ids.is_empty() {
            self.store
                .as_ref()?
                .workspaces()
                .ok()??
                .into_iter()
                .map(|w| w.id)
                .collect()
        } else {
            workspace_ids
        };
        let per_ws: Vec<(String, WsFacets)> = ids
            .into_iter()
            .filter_map(|ws| self.stored_facets(&ws).map(|f| (ws, f)))
            .collect();
        if per_ws.is_empty() {
            return None;
        }
        let mut f = merge_facets(&per_ws);
        f.offline = true;
        Some(f)
    }

    /// Where quick add may put a new task, given the Tasks workspace filter (empty: all).
    pub fn quick_add_targets(
        &self,
        selected_workspace_ids: Vec<String>,
    ) -> Result<QuickAddTargets, CoreError> {
        let all = self.my_workspaces()?;
        let editable: Vec<&api::Workspace> = all.iter().filter(|w| w.role != "viewer").collect();
        let picked: Vec<&api::Workspace> = editable
            .iter()
            .copied()
            .filter(|w| selected_workspace_ids.contains(&w.id))
            .collect();
        let offered = if picked.is_empty() { editable } else { picked };
        let last = self
            .store
            .as_ref()
            .and_then(|s| s.app_value(LAST_QUICK_ADD_KEY).ok().flatten());
        let has = |id: &str| offered.iter().any(|w| w.id == id);
        let default = if offered.len() == 1 {
            Some(offered[0].id.clone())
        } else if let Some(l) = last.filter(|l| has(l.as_str())) {
            Some(l)
        } else if let Some(d) = offered.iter().find(|w| self.is_default_workspace(&w.id)) {
            Some(d.id.clone())
        } else {
            offered.first().map(|w| w.id.clone())
        };
        Ok(QuickAddTargets {
            workspaces: offered
                .into_iter()
                .map(|w| Workspace {
                    id: w.id.clone(),
                    name: w.name.clone(),
                    role: w.role.clone(),
                    created_at: w.created_at.clone(),
                })
                .collect(),
            default_workspace_id: default,
        })
    }

    /// Quick add into `workspace_id`: reads `text` as `parse_quick_add` does (`today` is the
    /// user's local date, YYYY-MM-DD), resolves @person, +team and #tags in that workspace
    /// (a #tag that doesn't exist is made, as the web's quick add does), takes the `group`'s
    /// values that exist there, and creates the task (queued offline). Remembers the
    /// workspace for `quick_add_targets`.
    #[uniffi::method(default(group = None))]
    pub fn quick_add_task(
        &self,
        workspace_id: String,
        text: String,
        today: String,
        group: Option<QuickAddGroup>,
    ) -> Result<QuickAddOutcome, CoreError> {
        let p = crate::quickadd::parse_quick_add(&text, &today);
        if p.title.trim().is_empty() {
            return Err(CoreError::Server {
                status: 400,
                message: "A task needs a title".into(),
                code: None,
            });
        }
        let g = group.unwrap_or_default();
        let facets = self.ws_facets(&workspace_id)?.map(|(f, _)| f);
        let me = self.user_id();
        let mut unresolved: Vec<String> = Vec::new();
        let members: Vec<WorkspaceMember> = facets
            .as_ref()
            .map(|f| {
                f.members
                    .iter()
                    .map(|m| WorkspaceMember {
                        id: m.id.clone(),
                        name: m.name.clone(),
                        email: m.email.clone(),
                        color: m.color.clone(),
                        role: m.role.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let assignee_id = match &p.assignee {
            Some(m) => {
                let r = crate::task_detail::resolve_member(m.clone(), members.clone(), me.clone());
                if r.is_none() {
                    unresolved.push(format!("@{m}"));
                }
                r
            }
            None => g
                .assignee_id
                .filter(|id| facets.is_none() || members.iter().any(|m| &m.id == id)),
        };
        let teams = facets.as_ref().map(|f| f.teams.clone()).unwrap_or_default();
        let team_id = match &p.team {
            Some(t) => {
                let all: Vec<crate::TaskTeam> = teams
                    .iter()
                    .map(|x| crate::TaskTeam {
                        id: x.id.clone(),
                        name: x.name.clone(),
                        color: x.color.clone(),
                        parent_id: x.parent_id.clone(),
                        member_ids: x.member_ids.clone(),
                    })
                    .collect();
                let r = crate::task_detail::resolve_team(t.clone(), all);
                if r.is_none() {
                    unresolved.push(format!("+{t}"));
                }
                r
            }
            None => g.team_name.as_ref().and_then(|n| {
                teams
                    .iter()
                    .find(|x| name_key(&x.name) == name_key(n))
                    .map(|x| x.id.clone())
            }),
        };
        let tags = facets.as_ref().map(|f| f.tags.clone()).unwrap_or_default();
        let find_tag = |n: &str| {
            tags.iter()
                .find(|x| name_key(&x.name) == name_key(n))
                .map(|x| x.id.clone())
        };
        let mut tag_ids: Vec<String> = Vec::new();
        for n in &p.tags {
            let id = match find_tag(n) {
                Some(id) => Some(id),
                None => self
                    .api
                    .create_tag(&workspace_id, n, None)
                    .ok()
                    .map(|t| t.id),
            };
            match id {
                Some(id) if !tag_ids.contains(&id) => tag_ids.push(id),
                Some(_) => {}
                None => unresolved.push(format!("#{n}")),
            }
        }
        for n in g.tag_names.unwrap_or_default() {
            if let Some(id) = find_tag(&n) {
                if !tag_ids.contains(&id) {
                    tag_ids.push(id);
                }
            }
        }
        let t = self.create_task_with(
            workspace_id.clone(),
            NewTaskInput {
                title: p.title.clone(),
                priority: p.priority.or(g.priority),
                due_date: p.due_date.clone().or(g.due_date),
                due_time: p.due_time.clone(),
                recurrence: p.recurrence.clone(),
                assignee_id,
                team_id,
                tag_ids: (!tag_ids.is_empty()).then_some(tag_ids),
                ..Default::default()
            },
        )?;
        if let Some(s) = &self.store {
            let _ = s.set_app_value(LAST_QUICK_ADD_KEY, Some(&workspace_id));
        }
        Ok(QuickAddOutcome {
            task: t,
            workspace_id,
            unresolved,
        })
    }

    /// What the user may do with each task (stored tasks only; others are left out).
    pub fn task_permissions(&self, task_ids: Vec<String>) -> Vec<TaskPermission> {
        let roles = self.stored_roles();
        task_ids
            .iter()
            .filter_map(|id| self.stored_task(id))
            .map(|t| self.permission_of(&t, &roles))
            .collect()
    }

    /// The user's role in a workspace as stored ("owner", "admin", "member", "viewer"), or none.
    pub fn workspace_role(&self, workspace_id: String) -> Option<String> {
        self.stored_roles().remove(&workspace_id)
    }

    /// The bulk bar's complete, reopen and delete across workspaces: per task; what the user
    /// can't change is skipped and listed (detach and duplicate: as `bulk_tasks`, nothing
    /// skipped). The Undo covers only what changed.
    pub fn bulk_tasks_across(
        &self,
        task_ids: Vec<String>,
        action: TaskBulkAction,
    ) -> Result<TaskBulkOutcome, CoreError> {
        self.bulk_across(task_ids, BulkOp::Action(action))
    }

    /// The bulk bar's field changes across workspaces (as `bulk_set_tasks`), per task: tasks
    /// the user can't change, or that the change doesn't fit (an assignee not in that
    /// workspace), are skipped and listed. For tags and teams use the by-name calls.
    pub fn bulk_set_tasks_across(
        &self,
        task_ids: Vec<String>,
        changes: TaskChanges,
    ) -> Result<TaskBulkOutcome, CoreError> {
        self.bulk_across(task_ids, BulkOp::Set(Box::new(changes)))
    }

    /// Add (or with `add` false remove) the tag named `tag_name` on each task, using the tag of
    /// that name in the task's own workspace. Existing tags only: tasks whose workspace has
    /// none are skipped (`NoSuchTag`); tasks that already have it (or, removing, don't) are
    /// left alone without a skip.
    pub fn bulk_tag_tasks_across(
        &self,
        task_ids: Vec<String>,
        tag_name: String,
        add: bool,
    ) -> Result<TaskBulkOutcome, CoreError> {
        let (tasks, facets) = self.facets_of_tasks(&task_ids)?;
        let mut skipped: Vec<TaskBulkSkip> = task_ids
            .iter()
            .filter(|id| !tasks.iter().any(|(t, _)| t == *id))
            .map(|id| not_stored(id))
            .collect();
        let mut groups: BTreeMap<String, (TaskChanges, Vec<String>)> = BTreeMap::new();
        for (id, t) in tasks {
            let tag = facets.get(&t.workspace_id).and_then(|f| {
                f.tags
                    .iter()
                    .find(|x| name_key(&x.name) == name_key(&tag_name))
                    .map(|x| x.id.clone())
            });
            let Some(tag) = tag else {
                if add {
                    skipped.push(TaskBulkSkip {
                        task_id: id,
                        reason: TaskBulkSkipReason::NoSuchTag,
                        message: format!("No tag named {} in its workspace", tag_name.trim()),
                    });
                }
                continue;
            };
            let mut ids = t.tag_ids.clone();
            let has = ids.contains(&tag);
            if add == has {
                continue;
            }
            if add {
                ids.push(tag);
            } else {
                ids.retain(|x| x != &tag);
            }
            let key = ids.join(",");
            let e = groups.entry(key).or_insert_with(|| {
                (
                    TaskChanges {
                        tag_ids: Some(ids.clone()),
                        ..Default::default()
                    },
                    vec![],
                )
            });
            e.1.push(id);
        }
        self.bulk_groups(groups, skipped)
    }

    /// Set the team named `team_name` on each task (the team of that name in the task's own
    /// workspace), or with none clear the team. Tasks whose workspace has no such team are
    /// skipped (`NoSuchTeam`): only admins make teams.
    pub fn bulk_team_tasks_across(
        &self,
        task_ids: Vec<String>,
        team_name: Option<String>,
    ) -> Result<TaskBulkOutcome, CoreError> {
        let Some(name) = team_name else {
            return self.bulk_across(
                task_ids,
                BulkOp::Set(Box::new(TaskChanges {
                    clear_team: true,
                    ..Default::default()
                })),
            );
        };
        let (tasks, facets) = self.facets_of_tasks(&task_ids)?;
        let mut skipped: Vec<TaskBulkSkip> = task_ids
            .iter()
            .filter(|id| !tasks.iter().any(|(t, _)| t == *id))
            .map(|id| not_stored(id))
            .collect();
        let mut groups: BTreeMap<String, (TaskChanges, Vec<String>)> = BTreeMap::new();
        for (id, t) in tasks {
            let team = facets.get(&t.workspace_id).and_then(|f| {
                f.teams
                    .iter()
                    .find(|x| name_key(&x.name) == name_key(&name))
                    .map(|x| x.id.clone())
            });
            let Some(team) = team else {
                skipped.push(TaskBulkSkip {
                    task_id: id,
                    reason: TaskBulkSkipReason::NoSuchTeam,
                    message: format!("No team named {} in its workspace", name.trim()),
                });
                continue;
            };
            if t.team_id.as_deref() == Some(team.as_str()) {
                continue;
            }
            let e = groups.entry(team.clone()).or_insert_with(|| {
                (
                    TaskChanges {
                        team_id: Some(team.clone()),
                        ..Default::default()
                    },
                    vec![],
                )
            });
            e.1.push(id);
        }
        self.bulk_groups(groups, skipped)
    }

    /// Bulk assign's list: everyone in any workspace of the selected tasks, with the ones of
    /// those workspaces they are not in (show them disabled: "Not in <Workspace>").
    pub fn bulk_assign_candidates(
        &self,
        task_ids: Vec<String>,
    ) -> Result<Vec<AssignCandidate>, CoreError> {
        let (_, facets) = self.facets_of_tasks(&task_ids)?;
        let order = self.selected_workspaces(&facets.keys().cloned().collect::<Vec<_>>())?;
        let per_ws: Vec<(String, WsFacets)> = order
            .into_iter()
            .filter_map(|ws| facets.get(&ws).cloned().map(|f| (ws, f)))
            .collect();
        let all_ws: Vec<String> = per_ws.iter().map(|(w, _)| w.clone()).collect();
        Ok(merge_facets(&per_ws)
            .members
            .into_iter()
            .map(|p| AssignCandidate {
                missing_workspace_ids: all_ws
                    .iter()
                    .filter(|w| !p.workspace_ids.contains(w))
                    .cloned()
                    .collect(),
                id: p.id,
                name: p.name,
                email: p.email,
                color: p.color,
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(id: &str, name: &str, color: &str) -> api::Tag {
        serde_json::from_value(json!({ "id": id, "name": name, "color": color })).unwrap()
    }
    fn team(id: &str, name: &str, parent: Option<&str>, members: &[&str]) -> api::Team {
        serde_json::from_value(
            json!({ "id": id, "name": name, "parentId": parent, "memberIds": members }),
        )
        .unwrap()
    }
    fn member(id: &str, name: &str) -> api::Member {
        serde_json::from_value(json!({ "id": id, "name": name, "email": format!("{id}@x.y") }))
            .unwrap()
    }

    #[test]
    fn facets_merge_by_name_and_person() {
        let a = WsFacets {
            members: vec![member("u1", "Ann"), member("u2", "Bob")],
            tags: vec![
                tag("ta", "Waiting", "#111111"),
                tag("tb", "Home", "#222222"),
            ],
            teams: vec![
                team("ea", "Eng", None, &["u1"]),
                team("ea2", "Web", Some("ea"), &["u2"]),
            ],
        };
        let b = WsFacets {
            members: vec![member("u1", "Ann"), member("u3", "Cy")],
            tags: vec![tag("tc", " waiting ", "#333333")],
            teams: vec![team("eb", "eng", None, &["u3"])],
        };
        let f = merge_facets(&[("w1".into(), a), ("w2".into(), b)]);
        let names: Vec<&str> = f.tags.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["Home", "Waiting"]);
        let w = &f.tags[1];
        assert_eq!(
            (w.ids.clone(), w.color.as_str()),
            (vec!["ta".to_string(), "tc".into()], "#111111")
        );
        assert_eq!(w.workspace_ids, vec!["w1".to_string(), "w2".into()]);
        let eng = f.teams.iter().find(|t| t.name == "Eng").unwrap();
        assert_eq!(eng.ids, vec!["ea".to_string(), "eb".into()]);
        assert_eq!(eng.subteam_ids, vec!["ea2".to_string()]);
        assert_eq!(eng.member_ids, vec!["u1".to_string(), "u3".into()]);
        let web = f.teams.iter().find(|t| t.name == "Web").unwrap();
        assert_eq!(web.parent_name.as_deref(), Some("Eng"));
        let ann = f.members.iter().find(|p| p.id == "u1").unwrap();
        assert_eq!(ann.workspace_ids, vec!["w1".to_string(), "w2".into()]);
        assert_eq!(f.members.len(), 3);

        assert_eq!(
            expand_facet_ids(f.clone(), vec!["tc".into(), "eb".into(), "zz".into()]),
            vec!["ta", "tc", "ea", "eb", "zz"]
        );
    }

    #[test]
    fn shared_views_follow_the_filter() {
        let mut v: SavedTaskView = serde_json::from_value(json!({
            "id": "v1", "ownerId": "u1", "sharedWorkspaceId": null, "workspaces": "all",
            "presentation": "calendar", "calendarMode": "week", "name": "Mine",
            "query": { "filters": {}, "sort": "due", "group": "none" }, "position": 1,
            "createdAt": "t", "updatedAt": "t", "canEdit": true
        }))
        .unwrap();
        assert!(listed(&v, &["w9".into()]));
        let i = view_info(&v);
        assert!(i.all_workspaces && !i.scope_gone);
        assert_eq!(i.presentation, SavedViewPresentation::Calendar);
        assert_eq!(i.calendar_mode, Some(SavedViewCalendarMode::Week));
        v.shared_workspace_id = Some("w1".into());
        v.workspaces = ViewScope::Picked(vec!["w1".into()]);
        assert!(listed(&v, &[]));
        assert!(listed(&v, &["w1".into(), "w2".into()]));
        assert!(!listed(&v, &["w2".into()]));
        v.shared_workspace_id = None;
        v.workspaces = ViewScope::Picked(vec![]);
        assert!(view_info(&v).scope_gone);
    }

    #[test]
    fn undo_merges_by_kind() {
        let a = TaskUndo::Restore {
            trash_ids: vec!["a".into()],
        };
        let b = TaskUndo::Restore {
            trash_ids: vec!["b".into()],
        };
        assert_eq!(
            merge_undo(a, b),
            TaskUndo::Restore {
                trash_ids: vec!["a".into(), "b".into()]
            }
        );
        assert_eq!(
            merge_undo(TaskUndo::Nothing, TaskUndo::Delete { task_ids: vec![] }),
            TaskUndo::Delete { task_ids: vec![] }
        );
    }
}
