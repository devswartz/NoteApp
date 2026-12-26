//! The task model for the apps (docs/design/task-model.md, phases 4 and 5): where tasks are
//! (move, attach, detach, duplicate), the bulk bar (`bulk_tasks`), one delete to Trash with
//! Undo (`trash_tasks`, `undo_tasks`), the task clipboard (Excel-style cut that stays faded until
//! a paste, copy = duplicate, "Copy link" chips) and a task's notes as JSON.
//!
//! **Servers.** The placement calls need the `tasks2` feature (`task_model_supported`); against
//! an older server they fail with `Server { status: 501, code: "tasks2_unsupported" }` and the
//! apps keep today's behaviour (a cut deletes the lines and a paste re-creates them). Complete,
//! reopen, set and delete fall back to one request per task. A restore falls back to creating
//! the task again from its stored fields (as before) when the server has no task Trash.
//!
//! **Offline.** Like every task write (`tasks.rs`), a change the server can't be reached for is
//! queued in the store (`nv_store::TaskOp`) and applied to the stored tasks at once. A queued
//! duplicate makes its copies under local ids, renamed to the server's ids when it is sent
//! (`Store::remap_id`, in the store and in later queued changes); a queued bulk delete names its
//! Trash entry by a local id the same way, so an Undo queued after it still finds it.

use std::collections::{HashMap, HashSet};

use nv_api::{ApiError, BatchAction, Client, PlaceTo};
use nv_store::{Store, TaskOp};
use nv_sync::SentTask;
use serde_json::{json, Value};

use crate::client::task;
use crate::tasks::{new_task_id, now_iso, stored_sent, Wrote};
use crate::{Core, CoreError, Task};

// ───────── Records ─────────

/// Where tasks go: a page (its box, and a spot: `index` among the box's top-level lines, or
/// right after `after_task_id`), or a task's notes (`parent_task_id`: they become its subtasks).
/// `EditorSession::task_place` gives the spot at the caret; the app adds the page.
#[derive(Debug, Clone, Default, PartialEq, Eq, uniffi::Record)]
pub struct TaskPlace {
    #[uniffi(default = None)]
    pub page_id: Option<String>,
    /// The box's id (without `box:`); none: the page's first box.
    #[uniffi(default = None)]
    pub box_id: Option<String>,
    #[uniffi(default = None)]
    pub index: Option<u32>,
    #[uniffi(default = None)]
    pub after_task_id: Option<String>,
    #[uniffi(default = None)]
    pub parent_task_id: Option<String>,
}

impl TaskPlace {
    fn to_api(&self) -> PlaceTo {
        PlaceTo {
            page_id: self.page_id.clone(),
            box_id: self.box_id.clone(),
            index: self.index,
            after_task_id: self.after_task_id.clone(),
            parent_task_id: self.parent_task_id.clone(),
            workspace_id: None,
        }
    }
}

/// The bulk bar's actions (one request, one Undo). Fields: `bulk_set_tasks`; move:
/// `move_tasks`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TaskBulkAction {
    Complete,
    Reopen,
    /// To Trash.
    Delete,
    /// Break free from their pages.
    Detach,
    Duplicate,
}

/// A task id and what it was, for an Undo.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskWas {
    pub task_id: String,
    /// Its fields to put back (a TaskPatch as JSON), for `Patches`. For `Places`, of a task
    /// without a line that went to another workspace: `{"workspaceId": …}`, the one it was in.
    pub patch_json: String,
    /// Where it was, for `Places` (none: it had no line).
    pub place: Option<TaskPlace>,
}

/// How to take a task change back (`undo_tasks`): the toast's Undo and Cmd/Ctrl+Z.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum TaskUndo {
    /// Nothing to take back (`Nothing`, not `None`: Swift's optionals own that name).
    Nothing,
    /// Restore these Trash entries.
    Restore { trash_ids: Vec<String> },
    /// Put these fields back (complete, reopen, set).
    Patches { tasks: Vec<TaskWas> },
    /// Put these tasks back where they were (move, detach).
    Places { tasks: Vec<TaskWas> },
    /// Delete these (the copies a duplicate made).
    Delete { task_ids: Vec<String> },
}

/// What a task change did.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TaskChangeResult {
    /// The tasks as they are now (a duplicate: the copies; a delete: none).
    pub tasks: Vec<Task>,
    /// Across workspaces: what had to change, for the toast.
    pub changes: Vec<String>,
    /// Kept on this device until the server can be reached.
    pub queued: bool,
    pub undo: TaskUndo,
}

/// A task clipboard's operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TaskClipOp {
    /// Excel-style: nothing changes until the paste, which moves.
    Cut,
    /// The paste duplicates.
    Copy,
    /// The paste makes "Copy link" chips.
    Link,
}

/// What to put on the system clipboard for tasks: the payload as JSON (Apple UTI
/// `com.notivelo.clip`, a registered Windows format, Android ClipData mime), HTML with the same
/// payload in `data-nv-clip` (what every app reads), and plain text for other apps.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskClipData {
    pub json: String,
    pub html: String,
    pub text: String,
}

/// A task clipboard read back (`read_task_clip`).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskClip {
    pub op: TaskClipOp,
    /// The top-level tasks, in order (subtasks go with their parents).
    pub task_ids: Vec<String>,
    pub workspace_id: Option<String>,
    pub account_id: Option<String>,
    /// The server it came from (its base URL); empty when unknown.
    pub server: String,
    pub from_page_id: Option<String>,
    /// Editor JSON of the text copied around the task lines, without them (a JSON array);
    /// empty when there is none. Paste it as well (`EditorSession::paste_fragment_json`).
    pub fragment_without_tasks: String,
    /// The top-level tasks as they were copied, in `task_ids` order: what a paste in another
    /// account makes its new tasks from (the originals can't be reached there).
    pub tasks: Vec<TaskClipTask>,
}

/// One copied task's fields in the payload (`TaskClip::tasks`): what the web's `recreate` keeps.
/// Status, notes, subtasks, assignee, team and tags do not travel to another account.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskClipTask {
    pub id: String,
    pub title: String,
    /// Local date, YYYY-MM-DD.
    pub due_date: Option<String>,
    /// Local time, HH:mm.
    pub due_time: Option<String>,
    /// 1 urgent … 4 none; none when the payload has no valid one (the new task gets 4).
    pub priority: Option<u8>,
}

/// What a paste of tasks did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TaskPasteKind {
    /// A cut: the tasks moved (the server put their lines in).
    Moved,
    /// A copy: new tasks (the server put their lines in).
    Duplicated,
    /// "Copy link": insert chips (`EditorSession::insert_task_links` with `task_ids`).
    Linked,
    /// A cut pasted where there is no page (the Tasks view): the tasks left their pages.
    Detached,
    /// Cut or copied in another account (or on another server): new tasks made from the
    /// payload's fields. Say "Pasted a new task (the originals aren't in this account)".
    Recreated,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TaskPasteResult {
    pub kind: TaskPasteKind,
    /// The tasks that landed (copies for a duplicate, the linked ids for a link).
    pub task_ids: Vec<String>,
    pub result: TaskChangeResult,
}

/// A task's notes (`task_notes_json`).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskNotesData {
    pub markdown: String,
    /// The children of its line as ProseMirror JSON (an array).
    pub notes_json: String,
    /// On its page (edit them there), or on the task (`set_task_notes`).
    pub placed: bool,
}

/// The pending cut of this device (never synced).
#[derive(Debug, Clone, Default)]
pub(crate) struct Cut {
    ids: Vec<String>,
}

/// The task-model state kept by the Core.
#[derive(Default)]
pub(crate) struct ModelState {
    /// Whether the server has `tasks2`; none until known.
    tasks2: std::sync::Mutex<Option<bool>>,
    cut: std::sync::Mutex<Option<Cut>>,
    /// A queued bulk delete's local Trash id → the server's Trash ids, once sent.
    trash_refs: std::sync::Mutex<HashMap<String, Vec<String>>>,
}

fn lock<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl ModelState {
    pub(crate) fn clear(&self) {
        *lock(&self.tasks2) = None;
        *lock(&self.cut) = None;
        lock(&self.trash_refs).clear();
    }

    /// A sent change's answer, for Undo tokens made while it waited.
    pub(crate) fn record_sent(&self, op: &TaskOp, sent: &SentTask) {
        if let (
            TaskOp::Batch {
                trash_ref: Some(r), ..
            },
            SentTask::Placed { remap, .. },
        ) = (op, sent)
        {
            let ids: Vec<String> = remap
                .iter()
                .filter(|(l, _)| l == r)
                .map(|(_, s)| s.clone())
                .collect();
            lock(&self.trash_refs).insert(r.clone(), ids);
        }
    }
}

fn unsupported() -> CoreError {
    CoreError::Server {
        status: 501,
        message: "This server can't move or copy tasks yet. Update the server.".into(),
        code: Some("tasks2_unsupported".into()),
    }
}

fn decode_err(e: impl std::fmt::Display) -> ApiError {
    ApiError::Decode(e.to_string())
}

// ───────── Sending a queued change ─────────

/// Send one task change (queued or not) and say what the server answered.
pub(crate) fn send_task_op(
    api: &Client,
    workspace_id: &str,
    task_id: &str,
    op: &TaskOp,
) -> Result<SentTask, ApiError> {
    let placed = |tasks: Vec<nv_api::Task>| SentTask::Placed {
        tasks,
        gone: vec![],
        remap: vec![],
    };
    match op {
        TaskOp::Create { task } => api
            .create_task(workspace_id, task)
            .map(|t| SentTask::Task(Box::new(t))),
        TaskOp::Update { patch } => api
            .update_task(task_id, patch)
            .map(|t| SentTask::Task(Box::new(t))),
        // Gone already (deleted elsewhere, or a retry after the first one arrived).
        TaskOp::Delete => match api.trash_task(task_id, None) {
            Ok(_) | Err(ApiError::Http { status: 404, .. }) => Ok(SentTask::Deleted),
            Err(e) => Err(e),
        },
        TaskOp::Move { ids, to, attach } => {
            let r = if *attach {
                api.attach_tasks(ids, to)
            } else {
                api.move_tasks(ids, to)
            }?;
            Ok(placed(r.tasks))
        }
        TaskOp::Detach { ids } => api.detach_tasks(ids).map(placed),
        TaskOp::Duplicate {
            ids,
            subtasks,
            to,
            copies,
        } => {
            let r = api.duplicate_tasks(ids, *subtasks, to.as_ref())?;
            let remap: Vec<(String, String)> = copies
                .iter()
                .filter_map(|(orig, local)| Some((local.clone(), r.ids.get(orig)?.clone())))
                .collect();
            Ok(SentTask::Placed {
                gone: copies.iter().map(|(_, l)| l.clone()).collect(),
                tasks: r.tasks,
                remap,
            })
        }
        TaskOp::Batch {
            ids,
            action,
            patch,
            trash_ref,
        } => {
            let r = api.batch_tasks(ids, *action, patch.as_ref(), None)?;
            let gone = if *action == BatchAction::Delete {
                ids.clone()
            } else {
                vec![]
            };
            let remap = match (trash_ref, r.trash.first()) {
                (Some(local), Some(t)) => vec![(local.clone(), t.trash_id.clone())],
                _ => vec![],
            };
            Ok(SentTask::Placed {
                tasks: r.tasks,
                gone,
                remap,
            })
        }
        TaskOp::Restore {
            trash_id,
            place_line,
            ..
        } => {
            api.restore_trashed_task(trash_id, *place_line)?;
            Ok(placed(vec![]))
        }
        TaskOp::Notes { notes } => {
            api.put_task_notes(task_id, notes)?;
            Ok(placed(vec![]))
        }
    }
}

/// A placement change's effect on the stored tasks (while it waits, and again over a fresh
/// list until it is sent).
pub(crate) fn apply_placement_locally(store: &Store, op: &TaskOp, user_id: &str) {
    let edit = |id: &str, f: &dyn Fn(&mut nv_api::Task)| {
        if let Some(mut t) = store.task(id).ok().flatten() {
            f(&mut t);
            let _ = store.put_task(&t);
        }
    };
    let place = |t: &mut nv_api::Task, to: &PlaceTo, ids: &[String]| {
        if let Some(p) = &to.parent_task_id {
            let parent = store.task(p).ok().flatten();
            t.parent_id = Some(p.clone());
            t.page_id = parent.as_ref().and_then(|x| x.page_id.clone());
            t.box_id = parent.and_then(|x| x.box_id);
        } else if let Some(w) = &to.workspace_id {
            // Off any page, in that workspace (a subtask moved with its parent stays its subtask).
            if !t.parent_id.as_ref().is_some_and(|p| ids.contains(p)) {
                t.parent_id = None;
            }
            t.page_id = None;
            t.box_id = None;
            t.workspace_id = w.clone();
        } else {
            // A subtask moved with its parent keeps it; one moved alone becomes top-level.
            if !t.parent_id.as_ref().is_some_and(|p| ids.contains(p)) {
                t.parent_id = None;
            }
            t.page_id = to.page_id.clone();
            t.box_id = to.box_id.clone();
        }
    };
    match op {
        TaskOp::Move { ids, to, .. } => {
            // To another workspace: the subtasks that were not named go with their parents.
            let mut all = ids.clone();
            if to.workspace_id.is_some() {
                for id in ids {
                    let Some(t) = store.task(id).ok().flatten() else {
                        continue;
                    };
                    let list = store.tasks(&t.workspace_id).ok().flatten();
                    for sub in list.unwrap_or_default() {
                        if sub.parent_id.as_deref() == Some(id) && !all.contains(&sub.id) {
                            all.push(sub.id);
                        }
                    }
                }
            }
            for id in &all {
                edit(id, &|t| place(t, to, &all));
            }
        }
        TaskOp::Detach { ids } => {
            for id in ids {
                edit(id, &|t| {
                    t.page_id = None;
                    t.box_id = None;
                    if !t.parent_id.as_ref().is_some_and(|p| ids.contains(p)) {
                        t.parent_id = None;
                    }
                });
            }
        }
        TaskOp::Duplicate {
            copies, to, ids, ..
        } => {
            let local: HashMap<&str, &str> = copies
                .iter()
                .map(|(o, l)| (o.as_str(), l.as_str()))
                .collect();
            for (orig, copy) in copies {
                if store.task(copy).ok().flatten().is_some() {
                    continue;
                }
                let Some(mut t) = store.task(orig).ok().flatten() else {
                    continue;
                };
                t.id = copy.clone();
                t.copied_from = Some(orig.clone());
                t.status = "open".into();
                t.completed_at = None;
                t.completed_by = None;
                t.created_by = user_id.to_string();
                t.created_at = now_iso();
                t.updated_at = String::new();
                // A copied subtask hangs under its parent's copy.
                if let Some(p) = t.parent_id.clone() {
                    if let Some(pc) = local.get(p.as_str()) {
                        t.parent_id = Some(pc.to_string());
                    } else if let Some(to) = to {
                        place(&mut t, to, ids);
                    }
                } else if let Some(to) = to {
                    place(&mut t, to, ids);
                }
                let _ = store.put_task(&t);
            }
        }
        TaskOp::Batch {
            ids, action, patch, ..
        } => match action {
            BatchAction::Delete => {
                for id in ids {
                    let _ = store.remove_task(id);
                }
            }
            BatchAction::Complete | BatchAction::Reopen | BatchAction::Set => {
                let p = match action {
                    BatchAction::Complete => json!({ "status": "done" }),
                    BatchAction::Reopen => json!({ "status": "open" }),
                    _ => patch.clone().unwrap_or(Value::Null),
                };
                for id in ids {
                    let done = *action == BatchAction::Complete;
                    edit(id, &|t| apply_patch(t, &p, user_id));
                    // Completing a parent completes its open subtasks (the server does too).
                    if done {
                        for sub in subtasks_of(store, id) {
                            edit(&sub.id, &|t| apply_patch(t, &p, user_id));
                        }
                    }
                }
            }
            _ => {}
        },
        TaskOp::Restore { tasks, .. } => {
            for t in tasks {
                if store.task(&t.id).ok().flatten().is_none() {
                    let _ = store.put_task(t);
                }
            }
        }
        TaskOp::Notes { notes } => {
            if let TaskOp::Notes { .. } = op {
                let has = !notes.is_empty();
                for id in op.ids() {
                    edit(&id, &|t| t.has_notes = has);
                }
            }
        }
        _ => {}
    }
}

fn apply_patch(t: &mut nv_api::Task, patch: &Value, user_id: &str) {
    let Ok(mut v) = serde_json::to_value(&*t) else {
        return;
    };
    if let (Some(o), Some(p)) = (v.as_object_mut(), patch.as_object()) {
        for (k, x) in p {
            o.insert(k.clone(), x.clone());
        }
        match p.get("status").and_then(Value::as_str) {
            Some("done") if t.status != "done" => {
                o.insert("completedAt".into(), json!(now_iso()));
                o.insert("completedBy".into(), json!(user_id));
            }
            Some("open") => {
                o.insert("completedAt".into(), Value::Null);
                o.insert("completedBy".into(), Value::Null);
            }
            _ => {}
        }
    }
    if let Ok(n) = serde_json::from_value(v) {
        *t = n;
    }
}

/// Stored open subtasks of a task (not recurring ones: the server leaves those alone).
fn subtasks_of(store: &Store, id: &str) -> Vec<nv_api::Task> {
    let Some(t) = store.task(id).ok().flatten() else {
        return vec![];
    };
    store
        .tasks(&t.workspace_id)
        .ok()
        .flatten()
        .unwrap_or_default()
        .into_iter()
        .filter(|s| {
            s.parent_id.as_deref() == Some(id) && s.status != "done" && s.recurrence.is_none()
        })
        .collect()
}

/// The stored task, if any.
fn stored(core: &Core, id: &str) -> Option<nv_api::Task> {
    core.store.as_ref()?.task(id).ok().flatten()
}

/// The workspace a `Places` undo names for a task that had no line (`TaskWas::patch_json`).
fn was_in_workspace(patch_json: &str) -> Option<String> {
    let v: Value = serde_json::from_str(patch_json).ok()?;
    v["workspaceId"]
        .as_str()
        .filter(|w| !w.is_empty())
        .map(str::to_string)
}

fn place_of(t: &nv_api::Task) -> Option<TaskPlace> {
    if let Some(p) = &t.parent_id {
        return Some(TaskPlace {
            parent_task_id: Some(p.clone()),
            ..Default::default()
        });
    }
    t.page_id.as_ref().map(|p| TaskPlace {
        page_id: Some(p.clone()),
        box_id: t.box_id.clone(),
        ..Default::default()
    })
}

// ───────── The payload (src/lib/taskClip.ts) ─────────

const CLIP_ATTR: &str = "data-nv-clip";

fn esc_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn unesc_attr(s: &str) -> String {
    s.replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn esc_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// "12 Dec" / "12 Dec 14:30" for a due date, '' without one (taskClip.ts `dueLabel`).
pub(crate) fn due_label(date: Option<&str>, time: Option<&str>) -> String {
    let Some(d) = date else {
        return String::new();
    };
    let parts: Vec<&str> = d.split('-').collect();
    if parts.len() != 3 {
        return String::new();
    }
    let (Ok(m), Ok(day)) = (parts[1].parse::<usize>(), parts[2].parse::<u32>()) else {
        return String::new();
    };
    if !(1..=12).contains(&m) {
        return String::new();
    }
    match time {
        Some(t) if !t.is_empty() => format!("{day} {} {t}", MONTHS[m - 1]),
        _ => format!("{day} {}", MONTHS[m - 1]),
    }
}

fn clip_task_json(t: &nv_api::Task) -> Value {
    json!({
        "id": t.id, "title": t.title, "status": if t.status == "done" { "done" } else { "open" },
        "dueDate": t.due_date, "dueTime": t.due_time, "priority": t.priority, "parentId": t.parent_id,
    })
}

fn task_text_line(v: &Value) -> String {
    let due = due_label(v["dueDate"].as_str(), v["dueTime"].as_str());
    let title = v["title"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled task");
    format!(
        "- [{}] {title}{}",
        if v["status"] == "done" { "x" } else { " " },
        if due.is_empty() {
            String::new()
        } else {
            format!(" (due {due})")
        }
    )
}

/// The payload's JSON, HTML and text (`makePayload`, `payloadHtml`, `payloadText`).
pub(crate) fn clip_data(
    op: TaskClipOp,
    tasks: &[Value],
    origin: Value,
    from_page: Option<&str>,
    fragment: Option<Value>,
) -> TaskClipData {
    let mut p = json!({
        "v": 1,
        "op": match op { TaskClipOp::Cut => "cut", TaskClipOp::Copy => "copy", TaskClipOp::Link => "link" },
        "origin": origin,
        "tasks": tasks,
    });
    if let Some(pg) = from_page {
        p["from"] = json!({ "pageId": pg });
    }
    if let Some(f) = fragment.filter(Value::is_array) {
        p["fragment"] = f;
    }
    let json = p.to_string();
    let ids: HashSet<&str> = tasks.iter().filter_map(|t| t["id"].as_str()).collect();
    let top: Vec<&Value> = tasks
        .iter()
        .filter(|t| !t["parentId"].as_str().is_some_and(|p| ids.contains(p)))
        .collect();
    let mut lines = Vec::new();
    for t in &top {
        lines.push(task_text_line(t));
        for s in tasks.iter().filter(|s| s["parentId"] == t["id"]) {
            lines.push(format!("  {}", task_text_line(s)));
        }
    }
    let items: String = top
        .iter()
        .map(|t| {
            let due = due_label(t["dueDate"].as_str(), t["dueTime"].as_str());
            let title = t["title"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("Untitled task");
            format!(
                "<li>{} {}{}</li>",
                if t["status"] == "done" { "☑" } else { "☐" },
                esc_html(title),
                if due.is_empty() {
                    String::new()
                } else {
                    format!(" <em>(due {})</em>", esc_html(&due))
                }
            )
        })
        .collect();
    TaskClipData {
        html: format!("<ul {CLIP_ATTR}=\"{}\">{items}</ul>", esc_attr(&json)),
        text: lines.join("\n"),
        json,
    }
}

/// taskRef ids in editor JSON: (top-level ones in order, all).
fn fragment_task_ids(nodes: &[Value]) -> Vec<String> {
    fn walk(ns: &[Value], in_task: bool, top: &mut Vec<String>) {
        for n in ns {
            if n["type"] == "taskRef" {
                if let Some(id) = n["attrs"]["taskId"].as_str() {
                    if !in_task {
                        top.push(id.to_string());
                    }
                }
                walk(n["content"].as_array().map_or(&[], |v| v), true, top);
            } else if let Some(c) = n["content"].as_array() {
                walk(c, in_task, top);
            }
        }
    }
    let mut top = Vec::new();
    walk(nodes, false, &mut top);
    top
}

/// Editor JSON without its task lines, dropping lists left empty (`withoutTaskLines`).
fn without_task_lines(nodes: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for n in nodes {
        if n["type"] == "taskRef" {
            continue;
        }
        match n["content"].as_array() {
            Some(c) => {
                let kids = without_task_lines(c);
                let t = n["type"].as_str().unwrap_or("");
                if kids.is_empty() && !c.is_empty() && t != "paragraph" && t != "heading" {
                    continue;
                }
                let mut m = n.clone();
                m["content"] = Value::Array(kids);
                out.push(m);
            }
            None => out.push(n.clone()),
        }
    }
    out
}

/// Anything but empty paragraphs?
fn has_content(nodes: &[Value]) -> bool {
    nodes.iter().any(|n| {
        n["type"] != "paragraph"
            || n["content"].as_array().is_some_and(|c| {
                c.iter().any(|x| {
                    x["type"] != "text" || !x["text"].as_str().unwrap_or("").trim().is_empty()
                })
            })
    })
}

/// Read a task clipboard: the payload JSON (the app's own clipboard type), else the HTML's
/// `data-nv-clip`. None when it isn't one (then paste the HTML or text as usual).
#[uniffi::export]
pub fn read_task_clip(json: String, html: String) -> Option<TaskClip> {
    let from_html = || {
        let i = html.find(&format!("{CLIP_ATTR}=\""))? + CLIP_ATTR.len() + 2;
        let j = html[i..].find('"')? + i;
        Some(unesc_attr(&html[i..j]))
    };
    let text = if json.trim().is_empty() {
        from_html()?
    } else {
        json
    };
    let v: Value = serde_json::from_str(&text).ok()?;
    if v["v"] != 1 {
        return None;
    }
    let op = match v["op"].as_str()? {
        "cut" => TaskClipOp::Cut,
        "copy" => TaskClipOp::Copy,
        "link" => TaskClipOp::Link,
        _ => return None,
    };
    let tasks: Vec<&Value> = v["tasks"]
        .as_array()?
        .iter()
        .filter(|t| {
            t["id"]
                .as_str()
                .is_some_and(|i| !i.is_empty() && i.len() <= 100)
        })
        .collect();
    if tasks.is_empty() {
        return None;
    }
    let ids: HashSet<&str> = tasks.iter().filter_map(|t| t["id"].as_str()).collect();
    let mut top: Vec<String> = tasks
        .iter()
        .filter(|t| !t["parentId"].as_str().is_some_and(|p| ids.contains(p)))
        .filter_map(|t| t["id"].as_str().map(str::to_string))
        .collect();
    let mut rest = String::new();
    if let Some(f) = v["fragment"].as_array() {
        // The fragment's order is the note's order.
        let order = fragment_task_ids(f);
        if !order.is_empty() {
            top.sort_by_key(|id| order.iter().position(|x| x == id).unwrap_or(usize::MAX));
        }
        let r = without_task_lines(f);
        if has_content(&r) {
            rest = Value::Array(r).to_string();
        }
    }
    let s = |k: &str| {
        v["origin"][k]
            .as_str()
            .filter(|x| !x.is_empty())
            .map(str::to_string)
    };
    let field = |t: &Value, k: &str| t[k].as_str().filter(|x| !x.is_empty()).map(str::to_string);
    let copied = top
        .iter()
        .filter_map(|id| tasks.iter().find(|t| t["id"].as_str() == Some(id.as_str())))
        .map(|t| TaskClipTask {
            id: t["id"].as_str().unwrap_or_default().to_string(),
            title: t["title"].as_str().unwrap_or_default().to_string(),
            due_date: field(t, "dueDate"),
            due_time: field(t, "dueTime"),
            priority: t["priority"]
                .as_u64()
                .filter(|p| (1..=4).contains(p))
                .map(|p| p as u8),
        })
        .collect();
    Some(TaskClip {
        op,
        task_ids: top,
        workspace_id: s("workspaceId"),
        account_id: s("accountId"),
        server: v["origin"]["server"].as_str().unwrap_or("").to_string(),
        from_page_id: v["from"]["pageId"].as_str().map(str::to_string),
        fragment_without_tasks: rest,
        tasks: copied,
    })
}

// ───────── The Core's calls ─────────

impl Core {
    /// `tasks2` known, or asked once.
    fn tasks2(&self) -> bool {
        let mut known = lock(&self.tasks.model.tasks2);
        if let Some(k) = *known {
            return k;
        }
        match self.api.health() {
            Ok(h) => {
                *known = Some(h.has("tasks2"));
                h.has("tasks2")
            }
            Err(ApiError::Network(_)) | Err(ApiError::SignedOut) => false,
            Err(ApiError::Http { status, .. }) if status >= 500 || status == 429 => false,
            Err(_) => {
                *known = Some(false);
                false
            }
        }
    }

    /// The server is known to keep deleted tasks in its Trash (no request made).
    pub(crate) fn task_trash_known(&self) -> bool {
        *lock(&self.tasks.model.tasks2) == Some(true)
    }

    /// For the placement calls: the server has them, or (offline, not yet known) they can be
    /// queued if a store keeps them. Older servers: `unsupported`.
    fn need_tasks2(&self) -> Result<(), CoreError> {
        if self.tasks2() {
            return Ok(());
        }
        let known = *lock(&self.tasks.model.tasks2);
        match known {
            // Not known (offline): queue; the server decides when it's sent.
            None if self.store.is_some() => Ok(()),
            _ => Err(unsupported()),
        }
    }

    /// Run one placement change through the ordered queue (`tasks.rs`).
    fn placement_write(&self, op: TaskOp) -> Result<(SentTask, bool), CoreError> {
        let ids = op.ids();
        let first = ids.first().cloned().unwrap_or_default();
        let ws = stored(self, &first)
            .map(|t| t.workspace_id)
            .unwrap_or_default();
        match self.task_write(&ws, &first, None, op.clone())? {
            Wrote::Sent(s) => {
                self.tasks.model.record_sent(&op, &s);
                if let Some(store) = &self.store {
                    stored_sent(store, &first, s.clone());
                }
                Ok((s, false))
            }
            Wrote::Queued => Ok((
                SentTask::Placed {
                    tasks: vec![],
                    gone: vec![],
                    remap: vec![],
                },
                true,
            )),
        }
    }

    fn now_tasks(&self, sent: &SentTask, fallback: &[String]) -> Vec<Task> {
        match sent {
            SentTask::Placed { tasks, .. } if !tasks.is_empty() => {
                tasks.iter().cloned().map(task).collect()
            }
            _ => fallback
                .iter()
                .filter_map(|id| stored(self, id).map(task))
                .collect(),
        }
    }

    fn places_undo(&self, ids: &[String]) -> TaskUndo {
        TaskUndo::Places {
            tasks: ids
                .iter()
                .filter_map(|id| stored(self, id))
                .map(|t| TaskWas {
                    place: place_of(&t),
                    task_id: t.id,
                    patch_json: String::new(),
                })
                .collect(),
        }
    }

    /// The trash ids a token names (a queued bulk delete's local id once it is sent).
    fn resolve_trash(&self, ids: &[String]) -> Vec<String> {
        let refs = lock(&self.tasks.model.trash_refs);
        ids.iter()
            .flat_map(|i| refs.get(i).cloned().unwrap_or_else(|| vec![i.clone()]))
            .collect()
    }
}

impl Core {
    /// New tasks from a clipboard's fields, put where the paste was: for tasks that aren't in
    /// this account (the web's `recreate` in `src/store/taskClipboard.ts`). A task that can't
    /// be made is left out; none made: the last error.
    fn recreate_clip(
        &self,
        clip: &TaskClip,
        to: Option<TaskPlace>,
        workspace_id: Option<String>,
    ) -> Result<TaskPasteResult, CoreError> {
        self.need_tasks2()?;
        // The destination's workspace, else the one in hand.
        let ws = to
            .as_ref()
            .and_then(|t| match (&t.page_id, &t.parent_task_id) {
                (Some(p), _) => self.page_workspace(p),
                (None, Some(parent)) => stored(self, parent).map(|t| t.workspace_id),
                (None, None) => None,
            })
            .or(workspace_id)
            .filter(|w| !w.is_empty());
        let Some(ws) = ws else {
            return Err(CoreError::Server {
                status: 400,
                message: "Open a workspace to paste these tasks into".into(),
                code: None,
            });
        };
        let mut made: Vec<String> = Vec::new();
        let mut failed = None;
        for t in &clip.tasks {
            let new = nv_api::NewTask {
                id: Some(new_task_id()),
                title: t.title.clone(),
                page_id: None,
                parent_id: None,
                description: None,
                priority: Some(t.priority.unwrap_or(4)),
                due_date: t.due_date.clone(),
                due_time: t.due_time.clone(),
                recurrence: None,
                reminder_at: None,
                assignee_id: None,
                team_id: None,
                tag_ids: None,
                audience: None,
            };
            match crate::task_detail::validate_new(&new).and_then(|()| self.create(&ws, new, false))
            {
                Ok(t) => made.push(t.id),
                Err(e) => failed = Some(e),
            }
        }
        if made.is_empty() {
            return Err(failed.unwrap_or(CoreError::Server {
                status: 400,
                message: "Nothing to paste: copy the tasks again".into(),
                code: None,
            }));
        }
        let mut queued = self.task_changes_waiting();
        let mut changes = vec![];
        // As the web: the tasks are made either way; a move that fails leaves them off the page.
        if let Some(to) = to.filter(|t| t.to_api().is_valid()) {
            if let Ok(r) = self.move_tasks(made.clone(), to) {
                queued |= r.queued;
                changes = r.changes;
            }
        }
        Ok(TaskPasteResult {
            kind: TaskPasteKind::Recreated,
            result: TaskChangeResult {
                tasks: made
                    .iter()
                    .filter_map(|id| stored(self, id).map(task))
                    .collect(),
                changes,
                queued,
                undo: TaskUndo::Nothing,
            },
            task_ids: made,
        })
    }
}

#[uniffi::export]
impl Core {
    /// Whether the server has the task model's calls (`tasks2` in `/api/health`): move, attach,
    /// detach, duplicate, bulk, notes. Asked once, then remembered; false offline until known.
    pub fn task_model_supported(&self) -> bool {
        self.tasks2()
    }

    /// Move tasks with their lines (notes, checklists, subtasks) to a page or into a task's
    /// notes: the paste of a cut, a drag, "Move to page…". The server edits both pages (a live
    /// page gets the lines from the server). Tasks without a line are attached. Queued offline.
    pub fn move_tasks(
        &self,
        task_ids: Vec<String>,
        to: TaskPlace,
    ) -> Result<TaskChangeResult, CoreError> {
        self.need_tasks2()?;
        let to = to.to_api();
        if task_ids.is_empty() || !to.is_valid() {
            return Err(CoreError::Server {
                status: 400,
                message: "Say which tasks and where they go".into(),
                code: None,
            });
        }
        let undo = self.places_undo(&task_ids);
        let (sent, queued) = self.placement_write(TaskOp::Move {
            ids: task_ids.clone(),
            to,
            attach: false,
        })?;
        lock(&self.tasks.model.cut).take();
        let changes = vec![];
        Ok(TaskChangeResult {
            tasks: self.now_tasks(&sent, &task_ids),
            changes,
            queued,
            undo,
        })
    }

    /// The bulk bar's Workspace menu (the web's `moveToWorkspace`): the tasks go to another
    /// workspace, off any page, with their notes and subtasks. A subtask named with its parent
    /// goes with it; tasks already in that workspace stay as they are (none to move: nothing is
    /// sent, and the Undo is `Nothing`). The Undo puts each task back on its page, under its
    /// parent, or in the workspace it was in. Queued offline.
    pub fn move_tasks_to_workspace(
        &self,
        task_ids: Vec<String>,
        workspace_id: String,
    ) -> Result<TaskChangeResult, CoreError> {
        self.need_tasks2()?;
        if workspace_id.is_empty() {
            return Err(CoreError::Server {
                status: 400,
                message: "Say which workspace the tasks go to".into(),
                code: None,
            });
        }
        let ids: Vec<String> = task_ids
            .iter()
            .filter(|id| match stored(self, id) {
                Some(t) => {
                    t.workspace_id != workspace_id
                        && !t.parent_id.as_ref().is_some_and(|p| task_ids.contains(p))
                }
                None => true,
            })
            .cloned()
            .collect();
        if ids.is_empty() {
            return Ok(TaskChangeResult {
                tasks: vec![],
                changes: vec![],
                queued: false,
                undo: TaskUndo::Nothing,
            });
        }
        let undo = TaskUndo::Places {
            tasks: ids
                .iter()
                .filter_map(|id| stored(self, id))
                .map(|t| {
                    let place = place_of(&t);
                    TaskWas {
                        patch_json: match place {
                            Some(_) => String::new(),
                            None => json!({ "workspaceId": t.workspace_id }).to_string(),
                        },
                        place,
                        task_id: t.id,
                    }
                })
                .collect(),
        };
        let (sent, queued) = self.placement_write(TaskOp::Move {
            ids: ids.clone(),
            to: PlaceTo {
                workspace_id: Some(workspace_id),
                ..Default::default()
            },
            attach: false,
        })?;
        lock(&self.tasks.model.cut).take();
        Ok(TaskChangeResult {
            tasks: self.now_tasks(&sent, &ids),
            changes: vec![],
            queued,
            undo,
        })
    }

    /// "Break free from page": the lines leave their pages, their notes go onto the tasks.
    /// Queued offline.
    pub fn detach_tasks(&self, task_ids: Vec<String>) -> Result<TaskChangeResult, CoreError> {
        self.need_tasks2()?;
        let undo = self.places_undo(&task_ids);
        let (sent, queued) = self.placement_write(TaskOp::Detach {
            ids: task_ids.clone(),
        })?;
        Ok(TaskChangeResult {
            tasks: self.now_tasks(&sent, &task_ids),
            changes: vec![],
            queued,
            undo,
        })
    }

    /// "Promote": the subtasks among `task_ids` become tasks of their own, each right after its
    /// parent's line (off any page when the parent has none), as the web's `promoteTasks`. One
    /// change per parent; the undo puts every one of them back. Tasks that are not subtasks are
    /// left alone; with no subtask at all it is refused (400). Queued offline.
    pub fn promote_tasks(&self, task_ids: Vec<String>) -> Result<TaskChangeResult, CoreError> {
        self.need_tasks2()?;
        let mut groups: Vec<(String, Vec<String>)> = Vec::new();
        for t in task_ids.iter().filter_map(|id| stored(self, id)) {
            let Some(parent) = t.parent_id else {
                continue;
            };
            match groups.iter_mut().find(|(p, _)| *p == parent) {
                Some((_, kids)) if kids.contains(&t.id) => {}
                Some((_, kids)) => kids.push(t.id),
                None => groups.push((parent, vec![t.id])),
            }
        }
        if groups.is_empty() {
            return Err(CoreError::Server {
                status: 400,
                message: "Only subtasks can be promoted".into(),
                code: None,
            });
        }
        let all: Vec<String> = groups.iter().flat_map(|(_, k)| k.clone()).collect();
        let undo = self.places_undo(&all);
        let (mut tasks, mut queued) = (Vec::new(), false);
        for (parent, ids) in groups {
            let page = stored(self, &parent).and_then(|p| Some((p.page_id.clone()?, p.box_id)));
            let op = match page {
                Some((page_id, box_id)) => TaskOp::Move {
                    ids: ids.clone(),
                    to: PlaceTo {
                        page_id: Some(page_id),
                        box_id,
                        index: None,
                        after_task_id: Some(parent),
                        parent_task_id: None,
                        workspace_id: None,
                    },
                    attach: false,
                },
                None => TaskOp::Detach { ids: ids.clone() },
            };
            let (sent, q) = self.placement_write(op)?;
            queued |= q;
            tasks.extend(self.now_tasks(&sent, &ids));
        }
        Ok(TaskChangeResult {
            tasks,
            changes: vec![],
            queued,
            undo,
        })
    }

    /// Copy then paste: new tasks with the same fields, open, notes and (with `subtasks`)
    /// subtasks copied; at `to`, or right after each original. Offline the copies are made under
    /// local ids at once and renamed when the server has them.
    pub fn duplicate_tasks(
        &self,
        task_ids: Vec<String>,
        subtasks: bool,
        to: Option<TaskPlace>,
    ) -> Result<TaskChangeResult, CoreError> {
        self.need_tasks2()?;
        // Local ids for the copies (subtasks too), for offline and for the remap.
        let mut copies: Vec<(String, String)> = task_ids
            .iter()
            .map(|id| (id.clone(), new_task_id()))
            .collect();
        if subtasks {
            if let Some(store) = &self.store {
                let mut i = 0;
                while i < copies.len() {
                    let parent = copies[i].0.clone();
                    if let Some(t) = store.task(&parent).ok().flatten() {
                        for s in store
                            .tasks(&t.workspace_id)
                            .ok()
                            .flatten()
                            .unwrap_or_default()
                            .into_iter()
                            .filter(|s| s.parent_id.as_deref() == Some(parent.as_str()))
                        {
                            if !copies.iter().any(|(o, _)| o == &s.id) {
                                copies.push((s.id, new_task_id()));
                            }
                        }
                    }
                    i += 1;
                }
            }
        }
        let (sent, queued) = self.placement_write(TaskOp::Duplicate {
            ids: task_ids.clone(),
            subtasks,
            to: to.as_ref().map(TaskPlace::to_api),
            copies: copies.clone(),
        })?;
        let tasks = match &sent {
            SentTask::Placed { tasks, .. } if !queued => {
                tasks.iter().cloned().map(task).collect::<Vec<_>>()
            }
            _ => copies
                .iter()
                .filter(|(o, _)| task_ids.contains(o))
                .filter_map(|(_, l)| stored(self, l).map(task))
                .collect(),
        };
        let mut made: Vec<String> = tasks.iter().map(|t| t.id.clone()).collect();
        if let SentTask::Placed { remap, .. } = &sent {
            made.extend(remap.iter().map(|(_, s)| s.clone()));
            made.sort();
            made.dedup();
        }
        Ok(TaskChangeResult {
            tasks,
            changes: vec![],
            queued,
            undo: TaskUndo::Delete { task_ids: made },
        })
    }

    /// The bulk bar: one request, one Undo (`undo` in the result). Complete also completes
    /// open subtasks (the server's rule); its Undo reopens exactly what it ticked. Older
    /// servers: one request per task (complete, reopen, delete). Queued offline.
    pub fn bulk_tasks(
        &self,
        task_ids: Vec<String>,
        action: TaskBulkAction,
    ) -> Result<TaskChangeResult, CoreError> {
        match action {
            TaskBulkAction::Detach => return self.detach_tasks(task_ids),
            TaskBulkAction::Duplicate => return self.duplicate_tasks(task_ids, true, None),
            TaskBulkAction::Delete => return self.trash_tasks(task_ids),
            TaskBulkAction::Complete | TaskBulkAction::Reopen => {}
        }
        let done = action == TaskBulkAction::Complete;
        let patch = json!({ "status": if done { "done" } else { "open" } });
        self.bulk_patch(
            task_ids,
            patch,
            if done {
                BatchAction::Complete
            } else {
                BatchAction::Reopen
            },
        )
    }

    /// The bulk bar's field changes (due date, assignee, priority, tags, …) on many tasks: one
    /// request, one Undo. Only the bulk-settable fields are sent (status, priority, due date
    /// and time, assignee, tags, team, reminder).
    pub fn bulk_set_tasks(
        &self,
        task_ids: Vec<String>,
        changes: crate::TaskChanges,
    ) -> Result<TaskChangeResult, CoreError> {
        let patch = changes.to_patch();
        crate::task_detail::validate(&patch)?;
        let mut v = patch.to_value();
        if let Some(o) = v.as_object_mut() {
            o.retain(|k, _| {
                [
                    "status",
                    "priority",
                    "dueDate",
                    "dueTime",
                    "assigneeId",
                    "tagIds",
                    "teamId",
                    "reminderAt",
                ]
                .contains(&k.as_str())
            });
            if o.is_empty() {
                return Err(CoreError::Server {
                    status: 400,
                    message: "Nothing to change in bulk".into(),
                    code: None,
                });
            }
        }
        self.bulk_patch(task_ids, v, BatchAction::Set)
    }

    /// One delete for any number of tasks: to Trash with their subtasks, their lines off their
    /// pages. `undo` restores them (the toast's Undo; also from Trash, across restarts). Queued
    /// offline.
    pub fn trash_tasks(&self, task_ids: Vec<String>) -> Result<TaskChangeResult, CoreError> {
        if task_ids.len() == 1 || !self.tasks2() {
            // One task (or an older server): DELETE each; its Trash id is its own id.
            let mut trash = Vec::new();
            for id in &task_ids {
                self.delete_task(id.clone())?;
                trash.push(id.clone());
            }
            return Ok(TaskChangeResult {
                tasks: vec![],
                changes: vec![],
                queued: false,
                undo: TaskUndo::Restore { trash_ids: trash },
            });
        }
        let removed: Vec<nv_api::Task> =
            task_ids.iter().filter_map(|id| stored(self, id)).collect();
        let local_ref = format!("trash-{}", new_task_id());
        let (sent, queued) = self.placement_write(TaskOp::Batch {
            ids: task_ids.clone(),
            action: BatchAction::Delete,
            patch: None,
            trash_ref: Some(local_ref.clone()),
        })?;
        let trash_ids = match (&sent, queued) {
            (_, true) => vec![local_ref],
            (SentTask::Placed { remap, .. }, false) if !remap.is_empty() => {
                remap.iter().map(|(_, s)| s.clone()).collect()
            }
            // One Trash entry per workspace; the server names them after a task in each.
            _ => task_ids.clone(),
        };
        let _ = removed;
        Ok(TaskChangeResult {
            tasks: vec![],
            changes: vec![],
            queued,
            undo: TaskUndo::Restore { trash_ids },
        })
    }

    /// Take a task change back (the toast's Undo, Cmd/Ctrl+Z): restore from Trash, put fields
    /// or places back, or delete copies. Queued offline like the change was.
    pub fn undo_tasks(&self, undo: TaskUndo) -> Result<(), CoreError> {
        match undo {
            TaskUndo::Nothing => Ok(()),
            TaskUndo::Restore { trash_ids } => {
                for t in self.resolve_trash(&trash_ids) {
                    self.restore_task_from_trash(&t, true)?;
                }
                Ok(())
            }
            TaskUndo::Patches { tasks } => {
                for w in tasks {
                    let p: Value = serde_json::from_str(&w.patch_json).unwrap_or(Value::Null);
                    if p.as_object().is_some_and(|o| !o.is_empty()) {
                        self.edit_task(&w.task_id, p)?;
                    }
                }
                Ok(())
            }
            TaskUndo::Places { tasks } => {
                let mut detach = Vec::new();
                for w in tasks {
                    match w.place {
                        Some(p) => {
                            self.move_tasks(vec![w.task_id], p)?;
                        }
                        None => match was_in_workspace(&w.patch_json) {
                            Some(ws) => {
                                self.move_tasks_to_workspace(vec![w.task_id], ws)?;
                            }
                            None => detach.push(w.task_id),
                        },
                    }
                }
                if !detach.is_empty() {
                    self.detach_tasks(detach)?;
                }
                Ok(())
            }
            TaskUndo::Delete { task_ids } => self.trash_tasks(task_ids).map(|_| ()),
        }
    }

    /// Put tasks on the clipboard: `Cut` (Excel-style: they stay where they are, faded, until a
    /// paste moves them; `pending_cut_task_ids`), `Copy` (a paste duplicates) or `Link` (a paste
    /// makes chips). `fragment_json`: the editor JSON of the copied range when copied from a note
    /// (`EditorSession::selection_json`), so the text around the tasks pastes too. Write all
    /// three forms to the system clipboard.
    pub fn task_clipboard(
        &self,
        op: TaskClipOp,
        task_ids: Vec<String>,
        from_page_id: Option<String>,
        fragment_json: Option<String>,
    ) -> TaskClipData {
        let mut tasks: Vec<Value> = Vec::new();
        let mut ws = None;
        for id in &task_ids {
            match stored(self, id) {
                Some(t) => {
                    ws.get_or_insert(t.workspace_id.clone());
                    tasks.push(clip_task_json(&t));
                    // Its subtasks go with it (listed after it, for other apps' text).
                    if let Some(store) = &self.store {
                        for s in store
                            .tasks(&t.workspace_id)
                            .ok()
                            .flatten()
                            .unwrap_or_default()
                            .iter()
                            .filter(|s| s.parent_id.as_deref() == Some(id.as_str()))
                        {
                            if !task_ids.contains(&s.id) {
                                tasks.push(clip_task_json(s));
                            }
                        }
                    }
                }
                None => tasks.push(json!({ "id": id, "title": "", "status": "open" })),
            }
        }
        let origin = json!({
            "server": self.api.base_url(),
            "accountId": self.api.user().map(|u| u.id),
            "workspaceId": ws,
        });
        let fragment = fragment_json.and_then(|f| serde_json::from_str::<Value>(&f).ok());
        *lock(&self.tasks.model.cut) = (op == TaskClipOp::Cut).then(|| Cut {
            ids: task_ids.clone(),
        });
        clip_data(op, &tasks, origin, from_page_id.as_deref(), fragment)
    }

    /// The tasks of this device's pending cut (draw their lines and rows faded, dashed). Empty
    /// when none. Never synced.
    pub fn pending_cut_task_ids(&self) -> Vec<String> {
        lock(&self.tasks.model.cut)
            .as_ref()
            .map(|c| c.ids.clone())
            .unwrap_or_default()
    }

    /// Esc, a new copy, or another app taking the clipboard: the cut is off (nothing changes).
    pub fn cancel_task_cut(&self) {
        lock(&self.tasks.model.cut).take();
    }

    /// Paste a task clipboard (`read_task_clip`) at `to` (a page spot or a task's notes), or
    /// where there is no page (`None`: the Tasks view). A cut moves (detaches without a page;
    /// a source that is gone pastes as a copy); a copy duplicates (standalone copies without a
    /// page); a link answers `Linked` for the editor to insert chips. Older servers:
    /// `tasks2_unsupported`. Tasks cut or copied in another account: `paste_task_clip_in`
    /// (this call knows no workspace for them where there is no page).
    pub fn paste_task_clip(
        &self,
        clip: TaskClip,
        to: Option<TaskPlace>,
    ) -> Result<TaskPasteResult, CoreError> {
        self.paste_task_clip_in(clip, to, None)
    }

    /// `paste_task_clip`, with the workspace in hand (`workspace_id`). Tasks cut or copied in
    /// another account, or on another server, are not here: the paste makes new tasks from
    /// what was copied (`Recreated`; the web's `recreate`): the top-level tasks' title, due
    /// date and time and priority, open. Their notes, subtasks, assignee, team and tags stay
    /// behind, and a cut leaves the originals where they are. The new tasks go to `to`; without
    /// a place they are standalone tasks of `workspace_id`.
    pub fn paste_task_clip_in(
        &self,
        clip: TaskClip,
        to: Option<TaskPlace>,
        workspace_id: Option<String>,
    ) -> Result<TaskPasteResult, CoreError> {
        let me = self.api.user().map(|u| u.id);
        let foreign = clip.account_id.is_some() && clip.account_id != me
            || (!clip.server.is_empty()
                && clip.server.trim_end_matches('/') != self.api.base_url().trim_end_matches('/'));
        if foreign && clip.op != TaskClipOp::Link {
            return self.recreate_clip(&clip, to, workspace_id);
        }
        let ids = clip.task_ids.clone();
        match (clip.op, to) {
            (TaskClipOp::Link, _) => Ok(TaskPasteResult {
                kind: TaskPasteKind::Linked,
                task_ids: ids,
                result: TaskChangeResult {
                    tasks: vec![],
                    changes: vec![],
                    queued: false,
                    undo: TaskUndo::Nothing,
                },
            }),
            (TaskClipOp::Cut, Some(to)) => match self.move_tasks(ids.clone(), to.clone()) {
                Ok(r) => Ok(TaskPasteResult {
                    kind: TaskPasteKind::Moved,
                    task_ids: ids,
                    result: r,
                }),
                // The source is gone: the paste becomes a copy.
                Err(CoreError::Server { status: 404, .. }) => {
                    let r = self.duplicate_tasks(ids, true, Some(to))?;
                    Ok(TaskPasteResult {
                        kind: TaskPasteKind::Duplicated,
                        task_ids: r.tasks.iter().map(|t| t.id.clone()).collect(),
                        result: r,
                    })
                }
                Err(e) => Err(e),
            },
            (TaskClipOp::Cut, None) => {
                let r = self.detach_tasks(ids.clone())?;
                lock(&self.tasks.model.cut).take();
                Ok(TaskPasteResult {
                    kind: TaskPasteKind::Detached,
                    task_ids: ids,
                    result: r,
                })
            }
            (TaskClipOp::Copy, to) => {
                let standalone = to.is_none();
                let mut r = self.duplicate_tasks(ids, true, to)?;
                let made: Vec<String> = r.tasks.iter().map(|t| t.id.clone()).collect();
                if standalone && !made.is_empty() {
                    let d = self.detach_tasks(made.clone())?;
                    r.tasks = d.tasks;
                    r.queued |= d.queued;
                }
                Ok(TaskPasteResult {
                    kind: TaskPasteKind::Duplicated,
                    task_ids: made,
                    result: r,
                })
            }
        }
    }

    /// A task's notes as JSON and Markdown (for a task without a line: edit them with
    /// `set_task_notes`). Older servers: Markdown only, `placed` true.
    pub fn task_notes_json(&self, task_id: String) -> Result<TaskNotesData, CoreError> {
        let n = self.api.task_notes_json(&task_id)?;
        Ok(TaskNotesData {
            markdown: n.markdown,
            notes_json: Value::Array(n.notes).to_string(),
            placed: n.placed,
        })
    }

    /// Set the notes of a task without a line (`notes_json`: an array of ProseMirror nodes).
    /// Queued offline.
    pub fn set_task_notes(&self, task_id: String, notes_json: String) -> Result<(), CoreError> {
        self.need_tasks2()?;
        let notes: Vec<Value> =
            serde_json::from_str(&notes_json).map_err(|e| CoreError::Server {
                status: 400,
                message: format!("notes aren't JSON: {}", decode_err(e)),
                code: None,
            })?;
        let ws = stored(self, &task_id)
            .map(|t| t.workspace_id)
            .unwrap_or_default();
        match self.task_write(&ws, &task_id, None, TaskOp::Notes { notes })? {
            Wrote::Sent(_) | Wrote::Queued => Ok(()),
        }
    }
}

impl Core {
    fn bulk_patch(
        &self,
        task_ids: Vec<String>,
        patch: Value,
        action: BatchAction,
    ) -> Result<TaskChangeResult, CoreError> {
        // What each task was, for Undo (completing also ticks open subtasks: remember them).
        let mut was: Vec<TaskWas> = Vec::new();
        let keys: Vec<String> = patch
            .as_object()
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default();
        let snapshot = |t: &nv_api::Task| -> TaskWas {
            let v = serde_json::to_value(t).unwrap_or(Value::Null);
            let mut p = serde_json::Map::new();
            for k in &keys {
                p.insert(k.clone(), v.get(k).cloned().unwrap_or(Value::Null));
            }
            TaskWas {
                task_id: t.id.clone(),
                patch_json: Value::Object(p).to_string(),
                place: None,
            }
        };
        for id in &task_ids {
            if let Some(t) = stored(self, id) {
                was.push(snapshot(&t));
                if action == BatchAction::Complete {
                    if let Some(store) = &self.store {
                        for s in subtasks_of(store, id) {
                            if !task_ids.contains(&s.id) {
                                was.push(snapshot(&s));
                            }
                        }
                    }
                }
            }
        }
        let undo = TaskUndo::Patches { tasks: was };
        if !self.tasks2() && lock(&self.tasks.model.tasks2).is_some() {
            // An older server: one PATCH per task.
            let mut tasks = Vec::new();
            for id in &task_ids {
                tasks.push(self.edit_task(id, patch.clone())?);
            }
            return Ok(TaskChangeResult {
                tasks,
                changes: vec![],
                queued: false,
                undo,
            });
        }
        let (sent, queued) = self.placement_write(TaskOp::Batch {
            ids: task_ids.clone(),
            action,
            patch: (action == BatchAction::Set).then_some(patch),
            trash_ref: None,
        })?;
        Ok(TaskChangeResult {
            tasks: self.now_tasks(&sent, &task_ids),
            changes: vec![],
            queued,
            undo,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_round_trips_through_html_and_json() {
        let tasks = vec![
            json!({"id": "a", "title": "Buy <milk>", "status": "open", "dueDate": "2026-12-12"}),
            json!({"id": "b", "title": "sub", "status": "done", "parentId": "a"}),
            json!({"id": "c", "title": "", "status": "open"}),
        ];
        let frag = json!([
            {"type": "paragraph", "content": [{"type": "text", "text": "intro"}]},
            {"type": "taskRef", "attrs": {"taskId": "c"}},
            {"type": "taskRef", "attrs": {"taskId": "a"}, "content": [{"type": "taskRef", "attrs": {"taskId": "b"}}]},
        ]);
        let d = clip_data(
            TaskClipOp::Cut,
            &tasks,
            json!({"server": "https://x", "accountId": "u1", "workspaceId": "w1"}),
            Some("p1"),
            Some(frag),
        );
        assert_eq!(
            d.text,
            "- [ ] Buy <milk> (due 12 Dec)\n  - [x] sub\n- [ ] Untitled task"
        );
        assert!(d.html.starts_with("<ul data-nv-clip=\""));
        assert!(d.html.contains("Buy &lt;milk&gt;"));
        for c in [
            read_task_clip(d.json.clone(), String::new()).unwrap(),
            read_task_clip(String::new(), d.html.clone()).unwrap(),
        ] {
            assert_eq!(c.op, TaskClipOp::Cut);
            assert_eq!(c.task_ids, vec!["c", "a"], "top-level, in the note's order");
            assert_eq!(c.workspace_id.as_deref(), Some("w1"));
            assert_eq!(c.from_page_id.as_deref(), Some("p1"));
            assert!(c.fragment_without_tasks.contains("intro"));
            assert!(!c.fragment_without_tasks.contains("taskRef"));
        }
        assert!(read_task_clip("{\"v\":2}".into(), String::new()).is_none());
        assert!(read_task_clip(String::new(), "<p>plain</p>".into()).is_none());
    }

    #[test]
    fn web_payload_reads() {
        // As src/lib/taskClip.ts writes it (single-quoted JSON escapes in the attribute).
        let p = r#"{"v":1,"op":"link","origin":{"server":"","accountId":null,"workspaceId":"w"},"tasks":[{"id":"t1","title":"x","status":"open"}]}"#;
        let html = format!("<ul data-nv-clip=\"{}\"><li>x</li></ul>", esc_attr(p));
        let c = read_task_clip(String::new(), html).unwrap();
        assert_eq!(c.op, TaskClipOp::Link);
        assert_eq!(c.task_ids, vec!["t1"]);
        assert!(c.fragment_without_tasks.is_empty());
    }

    #[test]
    fn due_labels() {
        assert_eq!(due_label(Some("2026-01-05"), None), "5 Jan");
        assert_eq!(due_label(Some("2026-12-12"), Some("14:30")), "12 Dec 14:30");
        assert_eq!(due_label(Some("bad"), None), "");
        assert_eq!(due_label(None, None), "");
    }

    fn task_json(id: &str, parent: Option<&str>, page: Option<&str>) -> nv_api::Task {
        serde_json::from_value(json!({
            "id": id, "workspaceId": "w1", "title": id, "status": "open",
            "parentId": parent, "pageId": page,
        }))
        .unwrap()
    }

    fn store_with(tasks: &[nv_api::Task]) -> Store {
        let s = Store::open_in_memory().unwrap();
        s.put_tasks("w1", tasks).unwrap();
        s
    }

    #[test]
    fn queued_moves_and_detaches_apply_locally() {
        let s = store_with(&[
            task_json("a", None, Some("p1")),
            task_json("b", Some("a"), Some("p1")),
            task_json("c", Some("a"), Some("p1")),
        ]);
        let to = PlaceTo {
            page_id: Some("p2".into()),
            box_id: Some("bx".into()),
            ..Default::default()
        };
        apply_placement_locally(
            &s,
            &TaskOp::Move {
                ids: vec!["a".into(), "b".into()],
                to,
                attach: false,
            },
            "u1",
        );
        let a = s.task("a").unwrap().unwrap();
        assert_eq!(a.page_id.as_deref(), Some("p2"));
        assert_eq!(a.box_id.as_deref(), Some("bx"));
        assert_eq!(
            s.task("b").unwrap().unwrap().parent_id.as_deref(),
            Some("a"),
            "moved with its parent: still its subtask"
        );
        apply_placement_locally(
            &s,
            &TaskOp::Detach {
                ids: vec!["c".into()],
            },
            "u1",
        );
        let c = s.task("c").unwrap().unwrap();
        assert_eq!(
            (c.page_id, c.parent_id),
            (None, None),
            "detached alone: top-level"
        );
    }

    #[test]
    fn a_queued_move_to_a_workspace_takes_the_subtasks_and_leaves_no_copy_behind() {
        let s = store_with(&[
            task_json("a", None, Some("p1")),
            task_json("b", Some("a"), Some("p1")),
            task_json("c", Some("x"), Some("p1")),
            task_json("d", None, None),
        ]);
        s.put_tasks("w2", &[]).unwrap();
        let to = PlaceTo {
            workspace_id: Some("w2".into()),
            ..Default::default()
        };
        assert!(to.is_valid());
        apply_placement_locally(
            &s,
            &TaskOp::Move {
                ids: vec!["a".into(), "c".into()],
                to,
                attach: false,
            },
            "u1",
        );
        let a = s.task("a").unwrap().unwrap();
        assert_eq!(
            (a.workspace_id.as_str(), a.page_id, a.parent_id),
            ("w2", None, None)
        );
        let b = s.task("b").unwrap().unwrap();
        assert_eq!(
            (b.workspace_id.as_str(), b.page_id, b.parent_id.as_deref()),
            ("w2", None, Some("a")),
            "not named: it goes with its parent"
        );
        let c = s.task("c").unwrap().unwrap();
        assert_eq!(
            (c.workspace_id.as_str(), c.parent_id),
            ("w2", None),
            "moved alone: a task of its own"
        );
        let ids = |ws: &str| -> Vec<String> {
            let list = s.tasks(ws).unwrap().unwrap();
            list.into_iter().map(|t| t.id).collect()
        };
        assert_eq!(ids("w1"), ["d"], "no copy stays in the old workspace");
        assert_eq!(ids("w2"), ["a", "c", "b"]);
        // A workspace has no position, and is not given with a page or a parent.
        let bad = |f: &dyn Fn(&mut PlaceTo)| {
            let mut p = PlaceTo {
                workspace_id: Some("w2".into()),
                ..Default::default()
            };
            f(&mut p);
            !p.is_valid()
        };
        assert!(bad(&|p| p.index = Some(0)));
        assert!(bad(&|p| p.after_task_id = Some("a".into())));
        assert!(bad(&|p| p.box_id = Some("bx".into())));
        assert!(bad(&|p| p.page_id = Some("p1".into())));
        assert!(bad(&|p| p.parent_task_id = Some("a".into())));
    }

    #[test]
    fn queued_duplicate_makes_local_copies_then_remaps_them() {
        let s = store_with(&[
            task_json("a", None, Some("p1")),
            task_json("b", Some("a"), Some("p1")),
        ]);
        let op = TaskOp::Duplicate {
            ids: vec!["a".into()],
            subtasks: true,
            to: None,
            copies: vec![("a".into(), "la".into()), ("b".into(), "lb".into())],
        };
        apply_placement_locally(&s, &op, "u1");
        let lb = s.task("lb").unwrap().unwrap();
        assert_eq!(
            lb.parent_id.as_deref(),
            Some("la"),
            "the copy hangs under the copy"
        );
        assert_eq!(lb.copied_from.as_deref(), Some("b"));
        // A later queued change names the local copy.
        s.queue_task_op(
            "w1",
            "la",
            None,
            &TaskOp::Update {
                patch: json!({"title": "x"}),
            },
        )
        .unwrap();
        // The server answers with its ids.
        let sa = serde_json::from_value::<nv_api::Task>(
            json!({"id": "sa", "workspaceId": "w1", "title": "a"}),
        )
        .unwrap();
        let sent = SentTask::Placed {
            tasks: vec![sa],
            gone: vec!["la".into(), "lb".into()],
            remap: vec![("la".into(), "sa".into()), ("lb".into(), "sb".into())],
        };
        stored_sent(&s, "a", sent);
        assert!(s.task("la").unwrap().is_none());
        assert!(s.task("sa").unwrap().is_some());
        let ops = s.task_ops().unwrap();
        assert_eq!(ops[0].task_id, "sa", "later changes follow the server's id");
    }

    #[test]
    fn queued_bulk_complete_ticks_open_subtasks_and_delete_removes() {
        let s = store_with(&[task_json("a", None, None), task_json("b", Some("a"), None)]);
        apply_placement_locally(
            &s,
            &TaskOp::Batch {
                ids: vec!["a".into()],
                action: BatchAction::Complete,
                patch: None,
                trash_ref: None,
            },
            "u1",
        );
        assert_eq!(s.task("b").unwrap().unwrap().status, "done");
        apply_placement_locally(
            &s,
            &TaskOp::Batch {
                ids: vec!["a".into()],
                action: BatchAction::Delete,
                patch: None,
                trash_ref: Some("trash-x".into()),
            },
            "u1",
        );
        assert!(s.task("a").unwrap().is_none());
        assert!(s.task("b").unwrap().is_none(), "subtasks go with it");
    }

    #[test]
    fn trash_refs_resolve_after_send() {
        let m = ModelState::default();
        m.record_sent(
            &TaskOp::Batch {
                ids: vec!["a".into()],
                action: BatchAction::Delete,
                patch: None,
                trash_ref: Some("trash-1".into()),
            },
            &SentTask::Placed {
                tasks: vec![],
                gone: vec![],
                remap: vec![("trash-1".into(), "a".into())],
            },
        );
        assert_eq!(lock(&m.trash_refs)["trash-1"], vec!["a".to_string()]);
    }
}
