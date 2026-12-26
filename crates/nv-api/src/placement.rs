//! Where tasks are, and the one delete (docs/design/task-model.md §3-§6; server/routes/tasks.ts,
//! server/taskPlacement.ts, server/taskTrash.ts): move, attach, detach, duplicate, the bulk bar's
//! batch, a task's notes as JSON, and task Trash. Every call takes ids and is all or nothing on
//! the server. Gate the placement calls on the `tasks2` feature (`Client::health`); the Trash
//! calls need a server with task Trash (v1.5.26+).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;

use crate::{encode_component, ApiError, Client, Task};

/// Where tasks go (`to` of move, attach, duplicate and batch): a page (a box, and a spot in it),
/// a task's notes (they become its subtasks), or a workspace (off any page, as tasks of their
/// own). Give one of `page_id`, `parent_task_id` and `workspace_id`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceTo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    /// The box's id (not `box:<id>`); none: the page's first box.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub box_id: Option<String>,
    /// Position among the box's top-level blocks (or the parent's notes) as they are now;
    /// none: the end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
    /// Right after this task's line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_task_id: Option<String>,
    /// Into this task's notes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_task_id: Option<String>,
    /// Off any page, as tasks of their own in this workspace (the bulk bar's Workspace menu).
    /// It has no position: no `box_id`, `index` or `after_task_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
}

impl PlaceTo {
    /// Whether it says where (one of a page, a parent task and a workspace, as the server
    /// requires).
    pub fn is_valid(&self) -> bool {
        let given = [&self.page_id, &self.parent_task_id, &self.workspace_id]
            .iter()
            .filter(|x| x.is_some())
            .count();
        given == 1
            && !(self.page_id.is_none() && self.box_id.is_some())
            && !(self.workspace_id.is_some()
                && (self.index.is_some() || self.after_task_id.is_some()))
    }
}

/// What a move or attach answers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Placed {
    #[serde(default)]
    pub tasks: Vec<Task>,
    /// Across workspaces: what had to change (an assignee not a member there, the team, tags).
    #[serde(default)]
    pub changes: Vec<String>,
}

/// What a duplicate answers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Duplicated {
    /// The copies.
    #[serde(default)]
    pub tasks: Vec<Task>,
    /// Original id → copy id (subtasks too).
    #[serde(default)]
    pub ids: HashMap<String, String>,
    #[serde(default)]
    pub changes: Vec<String>,
}

/// One Trash entry made by a delete.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskTrashed {
    /// Restore with `restore_trashed_task` (POST /trash/task/:id/restore).
    #[serde(default)]
    pub trash_id: String,
    /// Every task that went (the task and its subtasks).
    #[serde(default)]
    pub ids: Vec<String>,
    /// Whether its line was taken off its page.
    #[serde(default)]
    pub removed_from_page: bool,
}

/// The bulk bar's actions (POST /tasks/batch).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BatchAction {
    Complete,
    Reopen,
    /// Fields (`patch`): status, priority, dueDate, dueTime, assigneeId, tagIds, teamId, reminderAt.
    Set,
    Move,
    Detach,
    Delete,
    Duplicate,
}

/// What a batch answers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Batched {
    /// The tasks as they are now (duplicate: the copies; delete: none).
    #[serde(default)]
    pub tasks: Vec<Task>,
    /// delete: one entry per workspace; restoring each one undoes it.
    #[serde(default)]
    pub trash: Vec<TaskTrashed>,
    #[serde(default)]
    pub changes: Vec<String>,
    /// duplicate: original id → copy id.
    #[serde(default)]
    pub ids: HashMap<String, String>,
    /// `batch_tasks_partial`: the tasks left unchanged and why (empty otherwise).
    #[serde(default)]
    pub skipped: Vec<crate::BatchSkip>,
}

/// A task's notes (GET /tasks/:id/notes).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskNotesJson {
    /// As Markdown, subtasks left out ('' without notes).
    #[serde(default)]
    pub markdown: String,
    /// The children of its line as ProseMirror JSON ([] without; older servers: []).
    #[serde(default)]
    pub notes: Vec<Value>,
    /// On its page (edit them there) or on the task (`put_task_notes`). Older servers: true.
    #[serde(default = "yes")]
    pub placed: bool,
}

fn yes() -> bool {
    true
}

fn body<T: Serialize>(v: &T) -> Result<Value, ApiError> {
    serde_json::to_value(v).map_err(|e| ApiError::Decode(e.to_string()))
}

impl Client {
    /// Move tasks with their lines (notes, checklists, subtask lines) to a page or into a task's
    /// notes (POST /tasks/move): paste after a cut, drag. The server edits both pages.
    pub fn move_tasks(&self, ids: &[String], to: &PlaceTo) -> Result<Placed, ApiError> {
        self.call(
            "POST",
            "/tasks/move",
            Some(&json!({ "ids": ids, "to": body(to)? })),
        )
    }

    /// Put tasks without a line on a page (POST /tasks/attach): their notes go into the page.
    pub fn attach_tasks(&self, ids: &[String], to: &PlaceTo) -> Result<Placed, ApiError> {
        self.call(
            "POST",
            "/tasks/attach",
            Some(&json!({ "ids": ids, "to": body(to)? })),
        )
    }

    /// "Break free from page" (POST /tasks/detach): the lines leave, their notes go onto the
    /// tasks, a subtask detached alone becomes top-level. Answers the tasks as they are now.
    pub fn detach_tasks(&self, ids: &[String]) -> Result<Vec<Task>, ApiError> {
        let v: Value = self.call("POST", "/tasks/detach", Some(&json!({ "ids": ids })))?;
        serde_json::from_value(v["tasks"].clone()).map_err(|e| ApiError::Decode(e.to_string()))
    }

    /// Copy then paste (POST /tasks/duplicate): new ids, the same fields, open, notes copied.
    /// `subtasks` copies the subtasks too; `to` none puts each copy right after its original.
    pub fn duplicate_tasks(
        &self,
        ids: &[String],
        subtasks: bool,
        to: Option<&PlaceTo>,
    ) -> Result<Duplicated, ApiError> {
        let mut b = json!({ "ids": ids, "subtasks": subtasks });
        if let Some(to) = to {
            b["to"] = body(to)?;
        }
        self.call("POST", "/tasks/duplicate", Some(&b))
    }

    /// The bulk bar (POST /tasks/batch): one request, one Undo. `patch` for `Set`, `to` for
    /// `Move` (and optionally `Duplicate`).
    pub fn batch_tasks(
        &self,
        ids: &[String],
        action: BatchAction,
        patch: Option<&Value>,
        to: Option<&PlaceTo>,
    ) -> Result<Batched, ApiError> {
        let mut b = json!({ "ids": ids, "action": action });
        if let Some(p) = patch {
            b["patch"] = p.clone();
        }
        if let Some(to) = to {
            b["to"] = body(to)?;
        }
        self.call("POST", "/tasks/batch", Some(&b))
    }

    /// The bulk bar across workspaces (POST /tasks/batch `{partial: true}`, servers with
    /// `saved-views`): tasks the caller can't change are left alone and listed in `skipped`
    /// instead of failing the whole request; the rest change all or nothing. Only `Complete`,
    /// `Reopen`, `Set` (with `patch`) and `Delete`.
    pub fn batch_tasks_partial(
        &self,
        ids: &[String],
        action: BatchAction,
        patch: Option<&Value>,
    ) -> Result<Batched, ApiError> {
        let mut b = json!({ "ids": ids, "action": action, "partial": true });
        if let Some(p) = patch {
            b["patch"] = p.clone();
        }
        self.call("POST", "/tasks/batch", Some(&b))
    }

    /// A task's notes as JSON and Markdown (GET /tasks/:id/notes).
    pub fn task_notes_json(&self, task_id: &str) -> Result<TaskNotesJson, ApiError> {
        self.call(
            "GET",
            &format!("/tasks/{}/notes", encode_component(task_id)),
            None,
        )
    }

    /// Set the notes of a task without a line (PUT /tasks/:id/notes; 409 for a task on a page).
    pub fn put_task_notes(
        &self,
        task_id: &str,
        notes: &[Value],
    ) -> Result<TaskNotesJson, ApiError> {
        self.call(
            "PUT",
            &format!("/tasks/{}/notes", encode_component(task_id)),
            Some(&json!({ "notes": notes })),
        )
    }

    /// Delete a task to Trash (DELETE /tasks/:id): its subtasks go with it and its line leaves its
    /// page. `anchor` is where the line was when the editor has already taken it out (`{box,
    /// path, parentTaskId, node}`). Older servers delete for good and answer without a Trash
    /// entry: `trash_id` is then empty.
    pub fn trash_task(
        &self,
        task_id: &str,
        anchor: Option<&Value>,
    ) -> Result<TaskTrashed, ApiError> {
        let b = anchor.map(|a| json!({ "anchor": a }));
        let v: Value = self.call(
            "DELETE",
            &format!("/tasks/{}", encode_component(task_id)),
            b.as_ref(),
        )?;
        Ok(serde_json::from_value(v).unwrap_or_default())
    }

    /// Bring a Trash entry of tasks back (POST /trash/task/:id/restore): Undo and Restore.
    /// `place_line` false when the editor's own undo already put the line back.
    pub fn restore_trashed_task(&self, trash_id: &str, place_line: bool) -> Result<(), ApiError> {
        let _: Value = self.call(
            "POST",
            &format!("/trash/task/{}/restore", encode_component(trash_id)),
            Some(&json!({ "placeLine": place_line })),
        )?;
        Ok(())
    }
}
