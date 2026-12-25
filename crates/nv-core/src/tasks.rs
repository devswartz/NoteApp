//! Task writes for the editor (docs/rewrite/status/core.md, "For apple: task calls"): tasks
//! created with the client's id (the engine makes ids: `/task`, Mod+Enter), renamed and deleted,
//! as the web app's `src/store/tasks.ts` does, plus `PageTasks`, a ready-made `TaskCallbacks`
//! over them for `EditorSession`.
//!
//! **Order.** Task writes go to the server one at a time, in the order they were made (the
//! Core holds one lock across them), so a rename never reaches the server before its create
//! (as `src/store/taskWrites.ts` orders them).
//!
//! **Offline.** With a store, a write the server can't be reached for (`CoreError::Network`) is
//! kept in the store's queue (`nv_store::TaskOp`), applied to the stored tasks at once, and
//! the call returns as if it had worked (with the task as it will be). Queued writes are sent,
//! in order, by `send_task_changes()`, which `tasks()` and every task write call first. A queued
//! write the server then refuses (4xx) is kept apart, not sent again by itself, with its message
//! in `task_error()` (`Core::refused_changes`); the next `tasks()` shows the server's task again,
//! and a task made here stays. A write isn't queued (the call throws `Network`
//! as before) without a store, for a task on a page the stored tree doesn't show unlocked, or
//! for an edit of a task the store doesn't know.

use std::collections::HashMap;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nv_api::ApiError;
use nv_store::{Store, TaskOp, TreeOp};
use nv_sync::{PushReport, SentTask};
use serde_json::{json, Value};

use crate::client::task;
use crate::{Core, CoreError, Task, TaskCallbacks, TaskRecurrence};

/// A new task for `Core::create_task_with`.
#[derive(Debug, Clone, PartialEq, Default, uniffi::Record)]
pub struct NewTaskInput {
    /// The task's id, a UUID (`new_task_id()`, or the editor's `TaskCallbacks::new_id`); none:
    /// the core makes one. Creating again with the same id returns the task already made.
    #[uniffi(default = None)]
    pub id: Option<String>,
    /// May be empty: a task line gets its title after it is created.
    pub title: String,
    /// The page the task is written on.
    #[uniffi(default = None)]
    pub page_id: Option<String>,
    /// The task this is a subtask of (it then lives on the parent's page).
    #[uniffi(default = None)]
    pub parent_id: Option<String>,
    /// Create it ticked (an undo bringing back a done task): a second write, after the create.
    #[uniffi(default = false)]
    pub done: bool,
    /// The fields below are the ones a quick-add line sets (`parse_quick_add`); a task made
    /// without them has the server's defaults (priority 4, nothing else).
    #[uniffi(default = None)]
    pub description: Option<String>,
    /// 1 urgent … 4 none.
    #[uniffi(default = None)]
    pub priority: Option<u8>,
    /// Local date, YYYY-MM-DD.
    #[uniffi(default = None)]
    pub due_date: Option<String>,
    /// Local time, HH:mm.
    #[uniffi(default = None)]
    pub due_time: Option<String>,
    #[uniffi(default = None)]
    pub recurrence: Option<TaskRecurrence>,
    #[uniffi(default = None)]
    pub reminder_at: Option<String>,
    #[uniffi(default = None)]
    pub assignee_id: Option<String>,
    #[uniffi(default = None)]
    pub team_id: Option<String>,
    /// Tag ids (`Core::tags`, `Core::create_tag`).
    #[uniffi(default = None)]
    pub tag_ids: Option<Vec<String>>,
}

/// The server's body for a new task (`audience`: none leaves it to the server: workspace).
pub(crate) fn new_task(task: NewTaskInput, audience: Option<String>) -> nv_api::NewTask {
    nv_api::NewTask {
        id: Some(task.id.unwrap_or_else(new_task_id)),
        title: task.title,
        page_id: task.page_id,
        parent_id: task.parent_id,
        description: task.description,
        priority: task.priority,
        due_date: task.due_date,
        due_time: task.due_time,
        recurrence: task.recurrence.as_ref().map(nv_api::Recurrence::from),
        reminder_at: task.reminder_at,
        assignee_id: task.assignee_id,
        team_id: task.team_id,
        tag_ids: task.tag_ids,
        audience,
    }
}

/// A new id for anything the core mints offline (tasks, comment threads): a UUIDv7 (RFC 9562),
/// lower case, as the server's `newId` and the web's `uuidv7` (shared/uuid.ts) make them: 48 bits
/// of Unix milliseconds, then random bits, so ids sort by creation time. Ids made before are
/// UUIDv4 and stay valid; nothing may assume an id's version.
#[uniffi::export]
pub fn new_task_id() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    uuid_v7_at(ms)
}

/// The last millisecond and counter used, so ids made in the same millisecond (or after the clock
/// steps back) still sort in order (RFC 9562, method 1: a counter in the 12-bit `rand_a` field).
static V7_STATE: Mutex<(u64, u16)> = Mutex::new((0, 0));

pub(crate) fn uuid_v7_at(now_ms: u64) -> String {
    let mut b = [0u8; 16];
    if getrandom::getrandom(&mut b).is_err() {
        // No system randomness (never seen): the standard library's randomly keyed hasher.
        use std::hash::BuildHasher;
        for (i, chunk) in b.chunks_mut(8).enumerate() {
            let h = std::collections::hash_map::RandomState::new().hash_one((
                i,
                SystemTime::now(),
                std::thread::current().id(),
            ));
            chunk.copy_from_slice(&h.to_le_bytes());
        }
    }
    let (ms, seq) = {
        let mut st = V7_STATE.lock().unwrap_or_else(|e| e.into_inner());
        let mut ms = now_ms.max(st.0);
        let seq = if ms == st.0 {
            let next = st.1 + 1;
            if next > 0x0fff {
                ms += 1;
                u16::from(b[6] & 0x07)
            } else {
                next
            }
        } else {
            // Start in the lower half so there is room to count up.
            (u16::from(b[6] & 0x07) << 8) | u16::from(b[7])
        };
        *st = (ms, seq);
        (ms, seq)
    };
    b[..6].copy_from_slice(&ms.to_be_bytes()[2..]);
    b[6] = 0x70 | ((seq >> 8) as u8 & 0x0f);
    b[7] = seq as u8;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

#[cfg(test)]
mod uuid_v7_tests {
    use super::*;

    #[test]
    fn v7_layout_time_and_order() {
        let at = 1_796_731_200_000u64; // 2026-12-08T12:00:00Z
        let id = uuid_v7_at(at);
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "7");
        assert!("89ab".contains(&id[19..20]));
        let ms = u64::from_str_radix(&id.replace('-', "")[..12], 16).unwrap();
        assert!(ms >= at);
        let ids: Vec<String> = (0..5000).map(|_| uuid_v7_at(at + 1)).collect();
        let mut sorted = ids.clone();
        sorted.sort();
        assert_eq!(sorted, ids, "same-millisecond ids still sort in order");
        sorted.dedup();
        assert_eq!(sorted.len(), ids.len());
        assert_eq!(&new_task_id()[14..15], "7");
    }

    fn src() -> nv_api::Task {
        serde_json::from_value(json!({
            "id": "a", "workspaceId": "w1", "title": "Call Sam", "status": "done",
            "description": "notes", "priority": 2, "dueDate": "2020-01-02", "dueTime": "09:30",
            "assigneeId": "u1", "teamId": "t1", "tagIds": ["g1", "g2"],
            "reminderAt": "2020-01-02T08:00:00.000Z",
            "recurrence": {"freq": "day", "interval": 1},
        }))
        .unwrap()
    }

    #[test]
    fn enter_copies_assignee_tags_team_priority_and_due_only() {
        let c = settings_to_copy(&src(), |_| Some(true));
        assert_eq!(
            c,
            crate::task_detail::TaskChanges {
                priority: Some(2),
                due_date: Some("2020-01-02".into()),
                due_time: Some("09:30".into()),
                assignee_id: Some("u1".into()),
                team_id: Some("t1".into()),
                tag_ids: Some(vec!["g1".into(), "g2".into()]),
                ..Default::default()
            },
            "a past due date still copies; title, done, notes, reminder and repeat do not"
        );
    }

    #[test]
    fn enter_leaves_a_former_member_unassigned_and_keeps_unknown_ones() {
        let left = settings_to_copy(&src(), |_| Some(false));
        assert_eq!((left.assignee_id, left.clear_assignee), (None, true));
        let mut nobody = src();
        nobody.assignee_id = None;
        assert!(
            settings_to_copy(&nobody, |_| Some(true)).clear_assignee,
            "unassigned stays unassigned, not the person typing"
        );
        assert_eq!(
            settings_to_copy(&src(), |_| None).assignee_id.as_deref(),
            Some("u1"),
            "offline the membership is unknown"
        );
    }
}

/// The Core's task-write state.
#[derive(Default)]
pub(crate) struct TaskState {
    /// Held across each write and across sending the queue: one at a time, in order.
    pub(crate) order: Mutex<()>,
    /// Tasks deleted through this Core, with their subtasks (task first), for `restore_task`.
    deleted: Mutex<HashMap<String, Vec<nv_api::Task>>>,
    /// The last task write the server refused.
    error: Mutex<Option<String>>,
    /// The task model's state (`task_model.rs`): the server's features, the pending cut.
    pub(crate) model: crate::task_model::ModelState,
}

impl TaskState {
    pub(crate) fn clear(&self) {
        self.deleted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        *self.error.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.model.clear();
    }
}

/// What a write did.
pub(crate) enum Wrote {
    /// The server has it (and answered this).
    Sent(SentTask),
    /// Kept in the store's queue, applied to the stored tasks.
    Queued,
}

/// Now as the server writes times (`new Date().toISOString()`).
pub(crate) fn now_iso() -> String {
    let d = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = d.as_secs() as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        d.subsec_millis()
    )
}

/// The task as it will be once the server has the create (`updatedAt` empty, as the web app's
/// optimistic copy: the server's always wins).
fn optimistic(workspace_id: &str, new: &nv_api::NewTask, user_id: &str) -> Option<nv_api::Task> {
    serde_json::from_value(json!({
        "id": new.id, "workspaceId": workspace_id, "title": new.title.trim(),
        "description": new.description.clone().unwrap_or_default(), "status": "open",
        "priority": new.priority.unwrap_or(4), "dueDate": new.due_date, "dueTime": new.due_time,
        "recurrence": new.recurrence, "reminderAt": new.reminder_at, "assigneeId": new.assignee_id,
        "assignedBy": new.assignee_id.as_ref().map(|_| user_id),
        "createdBy": user_id, "pageId": new.page_id, "parentId": new.parent_id, "teamId": new.team_id,
        "tagIds": new.tag_ids.clone().unwrap_or_default(), "completedAt": null,
        "audience": new.audience,
        "createdAt": now_iso(), "updatedAt": "",
    }))
    .ok()
}

/// `patch` (TaskPatch fields) laid over a task.
fn patched(t: &nv_api::Task, patch: &Value, user_id: &str) -> Option<nv_api::Task> {
    let mut v = serde_json::to_value(t).ok()?;
    if let (Some(obj), Some(p)) = (v.as_object_mut(), patch.as_object()) {
        for (k, x) in p {
            let x = match (k.as_str(), x) {
                ("title", Value::String(s)) => Value::String(s.trim().to_string()),
                _ => x.clone(),
            };
            obj.insert(k.clone(), x);
        }
        match patch.get("status").and_then(Value::as_str) {
            Some("done") if t.status != "done" => {
                obj.insert("completedAt".into(), Value::String(now_iso()));
                obj.insert("completedBy".into(), Value::String(user_id.to_string()));
            }
            Some("open") => {
                obj.insert("completedAt".into(), Value::Null);
                obj.insert("completedBy".into(), Value::Null);
            }
            _ => {}
        }
        // "Assigned by" is whoever changed the assignee, and clears when it is unassigned.
        if let Some(a) = patch.get("assigneeId") {
            if a.as_str() != t.assignee_id.as_deref() {
                let by = if a.is_null() {
                    Value::Null
                } else {
                    Value::String(user_id.to_string())
                };
                obj.insert("assignedBy".into(), by);
            }
        }
    }
    serde_json::from_value(v).ok()
}

/// A queued write's effect on the stored tasks.
fn apply_locally(store: &Store, workspace_id: &str, task_id: &str, op: &TaskOp, user_id: &str) {
    match op {
        TaskOp::Create { task } => {
            if store.task(task_id).ok().flatten().is_none() {
                if let Some(t) = optimistic(workspace_id, task, user_id) {
                    let _ = store.put_task(&t);
                }
            }
        }
        TaskOp::Update { patch } => {
            if let Some(t) = store.task(task_id).ok().flatten() {
                if let Some(t) = patched(&t, patch, user_id) {
                    let _ = store.put_task(&t);
                }
            }
        }
        TaskOp::Delete => {
            let _ = store.remove_task(task_id);
        }
        other => crate::task_model::apply_placement_locally(store, other, user_id),
    }
}

/// The task a create or an edit answered with.
fn sent_task(s: SentTask) -> Option<nv_api::Task> {
    match s {
        SentTask::Task(t) => Some(*t),
        _ => None,
    }
}

/// Keep what the server answered to a sent change in the store.
pub(crate) fn stored_sent(store: &Store, task_id: &str, sent: SentTask) {
    match sent {
        SentTask::Task(t) => {
            let _ = store.put_task(&t);
        }
        SentTask::Deleted => {
            let _ = store.remove_task(task_id);
        }
        SentTask::Placed { tasks, gone, remap } => {
            let _ = nv_sync::apply_placed(store, &tasks, &gone, &remap);
        }
    }
}

impl Core {
    /// `restore_task`; `place_line` false when the editor's own undo has put the line back.
    pub(crate) fn restore_task_from_trash(
        &self,
        trash_id: &str,
        place_line: bool,
    ) -> Result<bool, CoreError> {
        let group = self
            .tasks
            .deleted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(trash_id);
        let put_back = |g: &Option<Vec<nv_api::Task>>| {
            if let (Some(s), Some(g)) = (&self.store, g) {
                for t in g {
                    let _ = s.put_task(t);
                }
            }
        };
        // A delete still waiting to be sent: take it back, and that's all.
        if let Some(store) = &self.store {
            let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
            let waiting = store
                .task_ops()
                .unwrap_or_default()
                .into_iter()
                .rev()
                .find(|q| q.task_id == trash_id && matches!(q.op, TaskOp::Delete));
            if let Some(q) = waiting {
                if store.cancel_task_op(q.seq).unwrap_or(false) {
                    put_back(&group);
                    return Ok(true);
                }
            }
        }
        let ws = group
            .as_ref()
            .and_then(|g| g.first())
            .map(|t| t.workspace_id.clone())
            .unwrap_or_default();
        let op = TaskOp::Restore {
            trash_id: trash_id.to_string(),
            place_line,
            tasks: group.clone().unwrap_or_default(),
        };
        match self.task_write(&ws, trash_id, None, op) {
            Ok(_) => {
                put_back(&group);
                Ok(true)
            }
            // No task Trash on this server (or not in it): make it again from its fields.
            Err(CoreError::Server {
                status: 404 | 405, ..
            }) => match group {
                Some(g) => {
                    self.recreate(g)?;
                    Ok(true)
                }
                None => Ok(false),
            },
            Err(e) => {
                if let Some(g) = group {
                    self.tasks
                        .deleted
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(trash_id.to_string(), g);
                }
                Err(e)
            }
        }
    }

    /// Create deleted tasks again with their ids and fields (servers without task Trash).
    fn recreate(&self, group: Vec<nv_api::Task>) -> Result<(), CoreError> {
        // Parents come before their subtasks in the group.
        for t in group {
            let new = nv_api::NewTask {
                id: Some(t.id.clone()),
                title: t.title.clone(),
                description: Some(t.description.clone()),
                due_date: t.due_date.clone(),
                priority: Some(t.priority),
                page_id: t.page_id.clone(),
                parent_id: t.parent_id.clone(),
                due_time: t.due_time.clone(),
                recurrence: t.recurrence.clone(),
                reminder_at: t.reminder_at.clone(),
                assignee_id: t.assignee_id.clone(),
                team_id: t.team_id.clone(),
                tag_ids: Some(t.tag_ids.clone()),
                // A restored standalone task keeps who could see it.
                audience: t.audience.clone(),
            };
            self.create(&t.workspace_id, new, t.status == "done")?;
        }
        Ok(())
    }

    pub(crate) fn user_id(&self) -> String {
        self.api.user().map(|u| u.id).unwrap_or_default()
    }

    pub(crate) fn task_failed_msg(&self, msg: String) {
        eprintln!("[nv-core] task write refused: {msg}");
        *self.tasks.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(msg);
    }

    /// Send one write to the server.
    fn send_op(
        &self,
        workspace_id: &str,
        task_id: &str,
        op: &TaskOp,
    ) -> Result<SentTask, ApiError> {
        crate::task_model::send_task_op(&self.api, workspace_id, task_id, op)
    }

    /// Send queued writes in order, with `order` held (tree changes first: a task may sit on a
    /// page made offline). Stops when the server can't be reached; keeps those it refuses
    /// (`feed.rs`).
    fn send_queued(&self) -> Result<PushReport, CoreError> {
        if self.tree_ops_queued(None) || self.task_changes_waiting() {
            self.push_locked()
        } else {
            Ok(PushReport::default())
        }
    }

    /// Whether a queued change must reach the server before `op` can: one to the same task, or one
    /// that makes something `op` names (refused creates too: the server doesn't have it).
    fn behind_queued(&self, task_id: &str, op: &TaskOp) -> bool {
        let Some(store) = &self.store else {
            return false;
        };
        let mut mine = op.ids();
        mine.push(task_id.to_string());
        let text = serde_json::to_string(op).unwrap_or_default();
        let named = |id: &str| mine.iter().any(|m| m == id) || text.contains(&format!("\"{id}\""));
        let tree = store.tree_ops().unwrap_or_default();
        let tasks = store.task_ops().unwrap_or_default();
        tree.iter()
            .any(|q| matches!(q.op, TreeOp::Create { .. }) && named(&q.node_id))
            || tasks.iter().any(|q| match &q.op {
                TaskOp::Create { .. } => named(&q.task_id),
                TaskOp::Duplicate { copies, .. } => copies.iter().any(|(_, c)| named(c)),
                o => {
                    q.refused.is_none()
                        && (mine.contains(&q.task_id) || o.ids().iter().any(|i| mine.contains(i)))
                }
            })
    }

    /// One write: after the queue, straight to the server, or into the queue when the server
    /// can't be reached (or earlier writes it depends on are still there). `page_id` is the task's
    /// page, for the store's locked-page rule.
    pub(crate) fn task_write(
        &self,
        workspace_id: &str,
        task_id: &str,
        page_id: Option<&str>,
        op: TaskOp,
    ) -> Result<Wrote, CoreError> {
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        if let (TaskOp::Delete, Some(store)) = (&op, &self.store) {
            // A task the server never took: nothing to delete there.
            if store.discard_refused_task(task_id).unwrap_or(false) {
                return Ok(Wrote::Sent(SentTask::Deleted));
            }
        }
        let offline = self.send_queued()?.offline;
        let behind = !offline && self.behind_queued(task_id, &op);
        let err = if offline || behind {
            CoreError::Network {
                message: "earlier task changes are still waiting".into(),
            }
        } else {
            match self.send_op(workspace_id, task_id, &op) {
                Ok(t) => {
                    if let Some(store) = &self.store {
                        let _ = store.supersede_task(task_id, None, &op);
                    }
                    return Ok(Wrote::Sent(t));
                }
                // The copies may be there: queued, they would be made again.
                Err(e @ ApiError::Decode(_)) if matches!(op, TaskOp::Duplicate { .. }) => {
                    return Err(CoreError::from(e));
                }
                Err(e) => CoreError::from(e),
            }
        };
        let (CoreError::Network { .. }, Some(store)) = (&err, &self.store) else {
            return Err(err);
        };
        match store.queue_task_op(workspace_id, task_id, page_id, &op) {
            Ok(Some(_)) => {
                apply_locally(store, workspace_id, task_id, &op, &self.user_id());
                if behind {
                    // An edit may have put a refused create right: try it now.
                    self.send_queued()?;
                }
                Ok(Wrote::Queued)
            }
            _ => Err(err),
        }
    }

    /// The stored tasks with the queued writes laid over them again (after `put_tasks` stored
    /// the server's list, which doesn't have them yet).
    /// Returns whether there were any.
    pub(crate) fn overlay_queued(&self, workspace_id: &str) -> bool {
        let Some(store) = &self.store else {
            return false;
        };
        let user = self.user_id();
        let mut any = false;
        for q in store.task_ops().unwrap_or_default() {
            // One the server refused gives way to the server's record, except what it made.
            let shown = q.refused.is_none() || matches!(q.op, TaskOp::Create { .. });
            if q.workspace_id == workspace_id && shown {
                apply_locally(store, workspace_id, &q.task_id, &q.op, &user);
                any = true;
            }
        }
        any
    }

    /// Send queued task writes before a read of the task list (errors are left for the read).
    pub(crate) fn send_queued_quietly(&self) {
        if self.store.is_some() {
            let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
            let _ = self.send_queued();
        }
    }

    /// The stored task, or what the server sent for it.
    fn stored_or(
        &self,
        task_id: &str,
        sent: Option<nv_api::Task>,
    ) -> Result<nv_api::Task, CoreError> {
        sent.or_else(|| self.store.as_ref()?.task(task_id).ok().flatten())
            .ok_or_else(|| CoreError::Network {
                message: "the task isn't stored".into(),
            })
    }

    /// An edit of an existing task (PATCH).
    pub(crate) fn edit_task(&self, task_id: &str, patch: Value) -> Result<Task, CoreError> {
        self.edit_task_raw(task_id, patch).map(task)
    }

    /// `edit_task`, answering with the task as the server's JSON has it.
    pub(crate) fn edit_task_raw(
        &self,
        task_id: &str,
        patch: Value,
    ) -> Result<nv_api::Task, CoreError> {
        let known = self
            .store
            .as_ref()
            .and_then(|s| s.task(task_id).ok().flatten());
        let (ws, page) = known
            .as_ref()
            .map(|t| (t.workspace_id.clone(), t.page_id.clone()))
            .unwrap_or_default();
        let op = TaskOp::Update { patch };
        // A task the store doesn't know can't be queued: send it, or fail.
        if known.is_none() {
            let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
            let t = sent_task(self.send_op("", task_id, &op)?);
            if let (Some(s), Some(t)) = (&self.store, &t) {
                let _ = s.put_task(t);
            }
            return self.stored_or(task_id, t);
        }
        match self.task_write(&ws, task_id, page.as_deref(), op)? {
            Wrote::Sent(t) => {
                let t = sent_task(t);
                if let (Some(s), Some(t)) = (&self.store, &t) {
                    let _ = s.put_task(t);
                }
                self.stored_or(task_id, t)
            }
            Wrote::Queued => self.stored_or(task_id, None),
        }
    }

    pub(crate) fn create(
        &self,
        workspace_id: &str,
        new: nv_api::NewTask,
        done: bool,
    ) -> Result<nv_api::Task, CoreError> {
        let id = new.id.clone().unwrap_or_default();
        // A subtask lives on its parent's page.
        let page = new.page_id.clone().or_else(|| {
            let parent = new.parent_id.as_ref()?;
            self.store.as_ref()?.task(parent).ok().flatten()?.page_id
        });
        let t = match self.task_write(
            workspace_id,
            &id,
            page.as_deref(),
            TaskOp::Create {
                task: Box::new(new),
            },
        )? {
            Wrote::Sent(t) => {
                let t = sent_task(t);
                if let (Some(s), Some(t)) = (&self.store, &t) {
                    let _ = s.put_task(t);
                }
                self.stored_or(&id, t)?
            }
            Wrote::Queued => self.stored_or(&id, None)?,
        };
        if done && t.status != "done" {
            return self.edit_task_raw(&id, json!({ "status": "done" }));
        }
        Ok(t)
    }
}

impl Core {
    /// Whether task changes wait to be sent (those the server refused don't).
    pub(crate) fn task_changes_waiting(&self) -> bool {
        self.store
            .as_ref()
            .and_then(|s| s.task_ops().ok())
            .is_some_and(|ops| ops.iter().any(|q| q.refused.is_none()))
    }
}

#[uniffi::export]
impl Core {
    /// A new task with the fields given; `task.id` is the client's (one is made when none). With
    /// a store it is added to the stored tasks; offline it is queued (see `send_task_changes`)
    /// and returned as it will be.
    pub fn create_task_with(
        &self,
        workspace_id: String,
        task: NewTaskInput,
    ) -> Result<Task, CoreError> {
        let done = task.done;
        let new = new_task(task, None);
        crate::task_detail::validate_new(&new)?;
        self.create(&workspace_id, new, done)
            .map(crate::client::task)
    }

    /// New tasks like these for copies of boxes pasted onto `page_id` (the web's `cloneTask`):
    /// the same title, notes, status, priority, dates, repeat, assignee, team and tags, each a
    /// task of `page_id` in that page's workspace. Returns old id to new id, the `task_map` for
    /// `LivePage::paste_boxes`. Tasks this device doesn't have stored (or can't read: a locked
    /// page) are left out, so their lines keep the original reference, as on the web. Offline
    /// the copies are queued.
    pub fn clone_tasks_for_page(
        &self,
        page_id: String,
        task_ids: Vec<String>,
    ) -> HashMap<String, String> {
        let mut map = HashMap::new();
        let Some(store) = self.store.clone() else {
            return map;
        };
        let page_ws = self.page_workspace(&page_id);
        for old in task_ids {
            if map.contains_key(&old) {
                continue;
            }
            let Some(src) = store.task(&old).ok().flatten() else {
                continue;
            };
            if src.locked {
                continue;
            }
            let id = new_task_id();
            let new = nv_api::NewTask {
                id: Some(id.clone()),
                title: src.title.clone(),
                page_id: Some(page_id.clone()),
                parent_id: None,
                description: (!src.description.is_empty()).then(|| src.description.clone()),
                priority: Some(src.priority),
                due_date: src.due_date.clone(),
                due_time: src.due_time.clone(),
                recurrence: src.recurrence.clone(),
                reminder_at: None,
                assignee_id: src.assignee_id.clone(),
                team_id: src.team_id.clone(),
                tag_ids: (!src.tag_ids.is_empty()).then(|| src.tag_ids.clone()),
                audience: None,
            };
            let ws = page_ws.clone().unwrap_or_else(|| src.workspace_id.clone());
            if self.create(&ws, new, src.status == "done").is_ok() {
                map.insert(old, id);
            }
        }
        map
    }

    /// Bring back tasks deleted with their lines when that delete is undone (a deleted box
    /// brought back): from Trash as `restore_task` does, but without placing their lines again,
    /// since the undo already brought them back (the web's `restoreDeletedFromPage`). Returns
    /// how many came back.
    pub fn restore_tasks_keep_lines(&self, task_ids: Vec<String>) -> u32 {
        task_ids
            .iter()
            .filter(|id| self.restore_task_from_trash(id, false).unwrap_or(false))
            .count() as u32
    }

    /// Set a task's title (the server trims it). The stored copy is updated; offline the change
    /// is queued when the store knows the task.
    pub fn set_task_title(&self, task_id: String, title: String) -> Result<Task, CoreError> {
        self.edit_task(&task_id, json!({ "title": title }))
    }

    /// Delete a task; its subtasks go with it (on the server and in the store). A task that is
    /// already gone counts as deleted. `restore_task` can bring it back (with a store, which
    /// knows its fields). Offline it is queued.
    pub fn delete_task(&self, task_id: String) -> Result<(), CoreError> {
        let removed = match &self.store {
            Some(s) => s.remove_task(&task_id).unwrap_or_default(),
            None => Vec::new(),
        };
        let (ws, page) = removed
            .first()
            .map(|t| (t.workspace_id.clone(), t.page_id.clone()))
            .unwrap_or_default();
        let put_back = |store: &Option<Arc<Store>>| {
            if let Some(s) = store {
                for t in &removed {
                    let _ = s.put_task(t);
                }
            }
        };
        let result = if removed.is_empty() {
            // Not stored (no store, or a task this device hasn't listed): send it, or fail.
            let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
            match self.send_op("", &task_id, &TaskOp::Delete) {
                Ok(_) | Err(ApiError::Http { status: 404, .. }) => Ok(()),
                Err(e) => Err(CoreError::from(e)),
            }
        } else {
            self.task_write(&ws, &task_id, page.as_deref(), TaskOp::Delete)
                .map(|_| ())
        };
        match result {
            Ok(()) => {
                if !removed.is_empty() {
                    self.tasks
                        .deleted
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(task_id, removed);
                }
                Ok(())
            }
            Err(e) => {
                put_back(&self.store);
                Err(e)
            }
        }
    }

    /// Whether `restore_task` can bring this task back: this Core deleted it (knowing its
    /// fields), or the server keeps deleted tasks in its Trash (task-model servers).
    pub fn can_restore_task(&self, task_id: String) -> bool {
        self.tasks
            .deleted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(&task_id)
            || self.task_trash_known()
    }

    /// Bring back a deleted task with its subtasks (Undo; Restore in Trash): from the server's
    /// Trash with its ids, creator, reminders, history and its line back where it was. A delete
    /// still waiting to be sent is simply cancelled. Servers without task Trash: created again
    /// with the same ids and fields (done ones done again), when this Core deleted it. False
    /// when it can't. Queued offline.
    pub fn restore_task(&self, task_id: String) -> Result<bool, CoreError> {
        self.restore_task_from_trash(&task_id, true)
    }

    /// One task as stored on this device (local, instant), with queued changes applied. None
    /// without a store or for a task not stored.
    pub fn cached_task(&self, task_id: String) -> Option<Task> {
        self.store.as_ref()?.task(&task_id).ok()?.map(task)
    }

    /// Send the task changes queued while offline, in order. Returns how many still wait (0:
    /// all sent); stops at the first one the server can't be reached for. Changes the server
    /// refuses are kept apart (`task_error`, `refused_changes`). `tasks()` and every task write call this first.
    pub fn send_task_changes(&self) -> Result<u32, CoreError> {
        let _one = self.tasks.order.lock().unwrap_or_else(|e| e.into_inner());
        Ok(self.send_queued()?.waiting)
    }

    /// Task changes on this device only: not yet sent, or refused by the server (0 without a
    /// store).
    pub fn unsent_task_changes(&self) -> u32 {
        self.store
            .as_ref()
            .and_then(|s| s.task_ops().ok())
            .map_or(0, |ops| ops.len() as u32)
    }

    /// The last task change the server refused (a queued one, or one `PageTasks` sent), for
    /// diagnostics or a notice. None when none was.
    pub fn task_error(&self) -> Option<String> {
        self.tasks
            .error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Give task `to` the settings of task `from` as Enter on a task line does (assignee if still
    /// a member, tags, team, priority, due date and time; not the title, done state, notes,
    /// reminders or repeat). For an app with its own task store, after its create of `to` is
    /// through (`EditorSession::take_task_copies`); the core's page store does this itself.
    /// Nothing when `from` is not stored on this device. Blocking; queued offline like an edit.
    pub fn copy_task_settings(&self, from: String, to: String) -> Result<(), CoreError> {
        copy_settings(self, &from, &to)
    }

    /// The editor's task store for a page, over this Core: pass it as `tasks` to
    /// `EditorSession::open` (or `open_live`). Its calls return at once (the session calls
    /// them with its lock held, on the caller's thread): titles come from the stored tasks and
    /// this page's own changes, and creates, renames, deletes and restores go to the server on
    /// its own thread, in order (queued offline as above). Tasks are made in `workspace_id`,
    /// on `page_id`. Refused writes show in `task_error()`.
    pub fn page_tasks(
        self: Arc<Self>,
        workspace_id: String,
        page_id: Option<String>,
    ) -> Arc<dyn TaskCallbacks> {
        PageTasks::start(self, workspace_id, page_id)
    }
}

enum Job {
    Create {
        id: String,
        title: String,
        done: bool,
    },
    Title {
        id: String,
        title: String,
    },
    Delete {
        id: String,
    },
    Restore {
        id: String,
        title: String,
    },
    /// The task line moved into another task's notes (`Some`) or out of them (`None`).
    Parent {
        id: String,
        parent: Option<String>,
    },
    /// Enter on a task line: the new task takes the old one's settings.
    Copy {
        from: String,
        to: String,
    },
}

/// The live `PageTasks` by page id, so an editor session on that page can send nesting changes
/// (`set_parent`) through the same ordered queue as its creates, without a new method on the
/// apps' `TaskCallbacks` (the apps wrap the core's store in their own).
static BY_PAGE: Mutex<Vec<(String, std::sync::Weak<PageTasks>)>> = Mutex::new(Vec::new());

/// Tell the page's task store (`Core::page_tasks` for `page_id`) that a task line's parent task
/// changed: Tab made it a subtask of `parent`, Shift+Tab (`None`) a task of its own. Queued in
/// order after the page's creates; sent as the task's `parent_id`. Nothing without such a store.
pub(crate) fn set_parent_on_page(page_id: &str, id: &str, parent: Option<&str>) {
    let tasks = {
        let mut list = BY_PAGE.lock().unwrap_or_else(|e| e.into_inner());
        list.retain(|(_, w)| w.strong_count() > 0);
        list.iter()
            .rev()
            .find(|(p, _)| p == page_id)
            .and_then(|(_, w)| w.upgrade())
    };
    if let Some(t) = tasks {
        t.send(Job::Parent {
            id: id.to_string(),
            parent: parent.map(str::to_string),
        });
    }
}

/// Enter on a task line made task `to` on the page: queue, after its create, the copy of `from`'s
/// settings onto it. False without such a store (nothing is queued).
pub(crate) fn copy_settings_on_page(page_id: &str, from: &str, to: &str) -> bool {
    let tasks = {
        let mut list = BY_PAGE.lock().unwrap_or_else(|e| e.into_inner());
        list.retain(|(_, w)| w.strong_count() > 0);
        list.iter()
            .rev()
            .find(|(p, _)| p == page_id)
            .and_then(|(_, w)| w.upgrade())
    };
    let Some(t) = tasks else {
        return false;
    };
    t.send(Job::Copy {
        from: from.to_string(),
        to: to.to_string(),
    });
    true
}

/// What a new task line takes from the task above it when Enter makes it: assignee (none when
/// that task has none), tags, team, priority, due date and due time. Not the title, done state, notes, reminders, repeat or
/// comments. `is_member`: whether the assignee still is a workspace member (None: unknown, as
/// offline, so the assignee is kept).
pub(crate) fn settings_to_copy(
    src: &nv_api::Task,
    is_member: impl Fn(&str) -> Option<bool>,
) -> crate::task_detail::TaskChanges {
    let assignee = src
        .assignee_id
        .clone()
        .filter(|a| is_member(a) != Some(false));
    crate::task_detail::TaskChanges {
        priority: (src.priority != 4).then_some(src.priority),
        due_date: src.due_date.clone(),
        due_time: src.due_time.clone(),
        // The new line was made assigned to the person typing: an unassigned task (or one whose
        // assignee left) gives an unassigned one, not theirs.
        clear_assignee: assignee.is_none(),
        assignee_id: assignee,
        team_id: src.team_id.clone(),
        tag_ids: (!src.tag_ids.is_empty()).then(|| src.tag_ids.clone()),
        ..Default::default()
    }
}

type Local = Arc<Mutex<HashMap<String, Option<String>>>>;

/// The job is done: the store has its result (or it failed and the store was put back), so
/// titles come from the store again, unless a newer change of the same task waits.
fn settled(core: &Core, local: &Local, id: &str, value: &Option<String>) {
    if core.has_store() {
        let mut l = local.lock().unwrap_or_else(|e| e.into_inner());
        if l.get(id) == Some(value) {
            l.remove(id);
        }
    }
}

/// `Core::page_tasks`: the editor's `TaskCallbacks` over the Core.
struct PageTasks {
    core: Arc<Core>,
    jobs: Mutex<Sender<Job>>,
    /// This page's changes not yet in the store (kept for good without a store): a title, or
    /// None for a task deleted here.
    local: Local,
    /// Tasks deleted here, with their titles, for `restore`.
    deleted: Mutex<HashMap<String, String>>,
}

impl PageTasks {
    fn start(core: Arc<Core>, workspace_id: String, page_id: Option<String>) -> Arc<PageTasks> {
        let (tx, rx) = channel::<Job>();
        let page = page_id.clone();
        let worker = core.clone();
        let local: Local = Arc::default();
        let mine = local.clone();
        let fail = |core: &Core, what: String, r: Result<(), CoreError>| {
            if let Err(e) = r {
                if !matches!(e, CoreError::Network { .. }) {
                    eprintln!("[nv-core] {what}: {e}");
                }
                *core.tasks.error.lock().unwrap_or_else(|e| e.into_inner()) =
                    Some(format!("{what}: {e}"));
            }
        };
        let spawned = std::thread::Builder::new()
            .name("nv-core-tasks".into())
            .spawn(move || {
                let core = worker;
                let create = |id: String, title: String, done: bool| {
                    core.create_task_with(
                        workspace_id.clone(),
                        NewTaskInput {
                            id: Some(id),
                            title,
                            page_id: page_id.clone(),
                            parent_id: None,
                            done,
                            // A task line belongs to the person who typed it (the web's
                            // `newTask`); Enter on a task then lays that task's settings over it.
                            assignee_id: core.api.user().map(|u| u.id),
                            ..Default::default()
                        },
                    )
                    .map(|_| ())
                };
                // Ends when the PageTasks is dropped (the sender goes).
                for job in rx {
                    let (id, value, what, r) = match job {
                        Job::Create { id, title, done } => {
                            let r = create(id.clone(), title.clone(), done);
                            (id, Some(title), "create", r)
                        }
                        Job::Title { id, title } => {
                            let r = core.set_task_title(id.clone(), title.clone()).map(|_| ());
                            (id, Some(title), "rename", r)
                        }
                        Job::Delete { id } => {
                            let r = core.delete_task(id.clone());
                            (id, None, "delete", r)
                        }
                        Job::Parent { id, parent } => {
                            let changes = crate::task_detail::TaskChanges {
                                clear_parent: parent.is_none(),
                                parent_id: parent,
                                ..Default::default()
                            };
                            let r = core.update_task(id.clone(), changes).map(|_| ());
                            // Not a title change: leave this page's titles alone.
                            fail(&core, format!("move task {id}"), r);
                            continue;
                        }
                        Job::Copy { from, to } => {
                            let r = copy_settings(&core, &from, &to);
                            fail(&core, format!("copy settings to task {to}"), r);
                            continue;
                        }
                        Job::Restore { id, title } => {
                            // The editor's undo has put the line back already.
                            let r = match core.restore_task_from_trash(&id, false) {
                                Ok(true) => Ok(()),
                                // Not known to the Core (no store): make it again by its title.
                                Ok(false) => create(id.clone(), title.clone(), false),
                                Err(e) => Err(e),
                            };
                            (id, Some(title), "restore", r)
                        }
                    };
                    fail(&core, format!("{what} task {id}"), r);
                    settled(&core, &mine, &id, &value);
                }
            });
        if let Err(e) = spawned {
            eprintln!("[nv-core] no task thread: {e}");
        }
        let tasks = Arc::new(PageTasks {
            core,
            jobs: Mutex::new(tx),
            local,
            deleted: Mutex::default(),
        });
        if let Some(page) = page {
            BY_PAGE
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push((page, Arc::downgrade(&tasks)));
        }
        tasks
    }

    fn send(&self, job: Job) {
        let _ = self
            .jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .send(job);
    }

    fn set_local(&self, id: &str, title: Option<String>) {
        self.local
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_string(), title);
    }
}

/// Give task `to` the settings of task `from` (see `settings_to_copy`). Needs `from` stored on
/// this device; offline the change is queued like any other edit.
fn copy_settings(core: &Core, from: &str, to: &str) -> Result<(), CoreError> {
    let Some(src) = core
        .store
        .as_ref()
        .and_then(|s| s.task(from).ok().flatten())
    else {
        return Ok(());
    };
    // Someone who left the workspace is not copied. Unknown offline: copy, the server decides.
    let members = core.api.members(&src.workspace_id).ok();
    let changes = settings_to_copy(&src, |a| {
        members.as_ref().map(|m| m.iter().any(|m| m.id == a))
    });
    core.update_task(to.to_string(), changes).map(|_| ())
}

impl TaskCallbacks for PageTasks {
    fn new_id(&self) -> String {
        new_task_id()
    }

    fn create(&self, id: String, title: String, done: bool) {
        self.set_local(&id, Some(title.clone()));
        self.send(Job::Create { id, title, done });
    }

    fn delete(&self, id: String) {
        let title = self.title(id.clone()).unwrap_or_default();
        self.deleted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone(), title);
        self.set_local(&id, None);
        self.send(Job::Delete { id });
    }

    fn restore(&self, id: String) -> bool {
        let Some(title) = self
            .deleted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id)
        else {
            return false;
        };
        self.set_local(&id, Some(title.clone()));
        self.send(Job::Restore { id, title });
        true
    }

    fn title(&self, id: String) -> Option<String> {
        if let Some(local) = self
            .local
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
        {
            return local.clone();
        }
        self.core.cached_task(id).map(|t| t.title)
    }

    fn set_title(&self, id: String, title: String) {
        self.set_local(&id, Some(title.clone()));
        self.send(Job::Title { id, title });
    }
}
