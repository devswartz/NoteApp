//! The server's JSON types (shared/types.ts), as the REST API returns them. Unknown fields are
//! ignored and missing ones defaulted, so newer and older servers stay readable.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
    pub color: String,
    /// False until the address is confirmed; unverified users can't open pages.
    #[serde(default)]
    pub email_verified: bool,
}

/// Returned by /auth/register, /auth/login and /auth/refresh.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthSession {
    /// Short-lived JWT for `Authorization: Bearer …` and the collab socket.
    pub access_token: String,
    /// Lifetime of the access token in seconds.
    pub expires_in: u64,
    /// Opaque, single-use token for /auth/refresh. The app stores it in the keychain.
    pub refresh_token: String,
    pub user: User,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    /// owner, admin, member or viewer.
    pub role: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notebook {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub color: String,
    /// shared or private.
    pub visibility: String,
    pub created_by: String,
    pub position: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    pub notebook_id: String,
    /// The section this one is nested in, or None at the top level.
    pub parent_id: Option<String>,
    pub name: String,
    pub color: String,
    pub position: f64,
    /// The section's own default template (a template id); none inherits the parent's.
    #[serde(default)]
    pub default_template_id: Option<String>,
    /// "None" chosen here: no inherited default.
    #[serde(default)]
    pub no_default_template: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMeta {
    pub id: String,
    pub section_id: String,
    pub title: String,
    pub icon: Option<String>,
    /// document or canvas.
    pub kind: String,
    pub position: f64,
    pub updated_at: String,
    pub updated_by: Option<String>,
    #[serde(default)]
    pub locked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tree {
    pub notebooks: Vec<Notebook>,
    pub sections: Vec<Section>,
    pub pages: Vec<PageMeta>,
    /// Pages in the Trash that the caller could restore (members and up; absent from older
    /// servers): a task on one shows its page as "in Trash".
    #[serde(default)]
    pub trashed_pages: Vec<TrashedPage>,
}

/// A page in the Trash, as the tree lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrashedPage {
    pub id: String,
    pub title: String,
}

/// POST /workspaces/:id/notebooks: the notebook and the "General" section it starts with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewNotebook {
    pub id: String,
    pub section_id: String,
}

/// DELETE /pages|sections|notebooks/:id: what went to the Trash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trashed {
    pub trash_id: String,
    /// Top-level tasks that went to the Trash with it.
    #[serde(default)]
    pub tasks: u32,
    /// Open top-level tasks kept in the task list (a page deleted with `keepOpenTasks`).
    #[serde(default)]
    pub kept: u32,
}

/// POST /notebooks/:id/move-workspace: what moving a notebook to another workspace changes (or,
/// on a dry run, would change). `server/data/tree/moveWorkspace.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookWorkspaceMove {
    #[serde(default)]
    pub dry_run: bool,
    pub workspace_id: String,
    /// People who can open it now and are not members of the target: they lose access.
    #[serde(default)]
    pub removed_access: Vec<MovePerson>,
    /// Its grants that are removed (people outside the target, and the old workspace's teams).
    #[serde(default)]
    pub removed_grants: Vec<MoveGrant>,
    /// Task assignees who are not members of the target: unassigned.
    #[serde(default)]
    pub unassigned: Vec<MoveUnassigned>,
    /// Tag names the target has no tag for: taken off its tasks.
    #[serde(default)]
    pub dropped_tags: Vec<String>,
    /// Tasks whose team was taken off (teams belong to a workspace).
    #[serde(default)]
    pub teams_removed: u32,
    /// It was shared with its whole workspace: now with the target's members.
    #[serde(default)]
    pub shared_with_workspace: bool,
    /// Tasks that move with it (with their notes and subtasks).
    #[serde(default)]
    pub moved_tasks: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MovePerson {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MoveGrant {
    /// `user` or `team`.
    pub kind: String,
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveUnassigned {
    pub task_id: String,
    #[serde(default)]
    pub title: String,
    pub user_id: String,
    pub name: String,
}

/// POST /pages/:id/move.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMoved {
    pub section_id: String,
    pub position: f64,
}

/// POST /sections/:id/move.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionMoved {
    pub notebook_id: String,
    pub parent_id: Option<String>,
    pub position: f64,
}

/// POST /trash/:kind/:id/restore.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    /// Where it went when its old place was gone ("" when it went back as it was).
    #[serde(default)]
    pub moved_to: String,
}

/// What a Trash entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrashKind {
    Page,
    Section,
    Notebook,
    /// A task deleted on its own (with its subtasks), since v1.5.26.
    Task,
}

impl TrashKind {
    /// The word in the server's paths (`/trash/:kind/:id`).
    pub fn as_str(self) -> &'static str {
        match self {
            TrashKind::Page => "page",
            TrashKind::Section => "section",
            TrashKind::Notebook => "notebook",
            TrashKind::Task => "task",
        }
    }
}

/// One entry of the Trash (GET /workspaces/:id/trash): the item at the top of what was deleted.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub kind: TrashKind,
    pub id: String,
    /// The page's title, or the section's or notebook's name.
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    pub deleted_at: String,
    #[serde(default)]
    pub deleted_by: Option<String>,
    #[serde(default)]
    pub deleted_by_name: Option<String>,
    /// When the daily job removes it for good (60 days after `deleted_at`).
    pub expires_at: String,
    pub days_left: u32,
    /// Where it was: "Notebook > Section" (empty for a notebook).
    #[serde(default)]
    pub path: String,
    /// How many pages and (sub)sections went with it.
    #[serde(default)]
    pub pages: u32,
    #[serde(default)]
    pub sections: u32,
    /// Tasks that went with it (a task: its subtasks).
    #[serde(default)]
    pub tasks: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Checklist {
    pub done: u32,
    pub total: u32,
}

/// The nth weekday of a month ("the 2nd Tuesday"): `n` is 1 to 5, or -1 for the last.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NthWeekday {
    pub n: i8,
    /// 0 Sunday … 6 Saturday.
    pub weekday: u8,
}

/// A repeat rule (shared/types.ts `Recurrence`; the maths is in shared/recurrence.ts). Written
/// the way the web writes it: only the keys that are set are sent.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recurrence {
    /// `day`, `week`, `month`, `year` or `weekday` (Monday to Friday).
    #[serde(default)]
    pub freq: String,
    /// Every n units (1 to 365); absent for `weekday`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval: Option<u32>,
    /// `week`: the days (0 Sunday … 6 Saturday).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_weekday: Option<Vec<u8>>,
    /// `month` (and `year`): the day of the month, 1 to 31, or -1 for the last.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_month_day: Option<i32>,
    /// `month`: "the 2nd Tuesday".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_nth_weekday: Option<NthWeekday>,
    /// The last allowed date, YYYY-MM-DD, inclusive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
    /// Total occurrences in the series, the first included.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// `due` (the default): the next date counts from the due date; `completion`: from the day
    /// it was completed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub basis: Option<String>,
}

/// A rule this core can't read (a newer server's) reads as none rather than failing the task.
fn lenient_recurrence<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Recurrence>, D::Error> {
    let v = Option::<Value>::deserialize(d)?;
    Ok(v.and_then(|v| serde_json::from_value(v).ok()))
}

fn default_priority() -> u8 {
    4
}

fn default_status() -> String {
    "open".into()
}

/// A task as the server sends it (server/tasks.ts `rowToTask`, shared/types.ts `Task`). Every
/// field but the id and the title may be missing (older servers) and unknown ones are ignored
/// (newer servers).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    #[serde(default)]
    pub workspace_id: String,
    pub title: String,
    /// Plain text, up to 50 000 characters.
    #[serde(default)]
    pub description: String,
    /// open or done.
    #[serde(default = "default_status")]
    pub status: String,
    /// 1 urgent … 4 none.
    #[serde(default = "default_priority")]
    pub priority: u8,
    /// Local date, YYYY-MM-DD.
    #[serde(default)]
    pub due_date: Option<String>,
    /// Local time, HH:mm.
    #[serde(default)]
    pub due_time: Option<String>,
    #[serde(default, deserialize_with = "lenient_recurrence")]
    pub recurrence: Option<Recurrence>,
    /// The original single reminder (an ISO instant); the reminder list is `Client::reminders`.
    #[serde(default)]
    pub reminder_at: Option<String>,
    #[serde(default)]
    pub assignee_id: Option<String>,
    /// Who last set the assignee (set by the server); none while unassigned.
    #[serde(default)]
    pub assigned_by: Option<String>,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub page_id: Option<String>,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub team_id: Option<String>,
    /// Who sees it while standalone: workspace, team or private (unified servers; none from
    /// older servers, which means workspace).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audience: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    #[serde(default)]
    pub checklist: Option<Checklist>,
    #[serde(default)]
    pub completed_at: Option<String>,
    /// Who ticked it.
    #[serde(default)]
    pub completed_by: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    /// On the caller's locked page that this sign-in hasn't unlocked: title and text withheld.
    #[serde(default)]
    pub locked: bool,
    /// The box its line is in on its page (task-model servers, `tasks2`; none from older ones).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub box_id: Option<String>,
    /// Whether it has notes (on its page, or on the task when it has no line).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_notes: bool,
    /// The task it was duplicated from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copied_from: Option<String>,
}

/// A new task (POST /workspaces/:id/tasks). The id is the client's (a UUID), so a retried create
/// can't duplicate it: the server returns the task it already made with that id (when the same
/// user made it in the same workspace; 409 otherwise). The web app always sends one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewTask {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recurrence: Option<Recurrence>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reminder_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assignee_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_ids: Option<Vec<String>>,
    /// workspace, team (with `team_id`) or private; none: the server's default (workspace).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audience: Option<String>,
}

/// `Some(None)` is sent as `null`, `Some(Some(v))` as `v` (`None` is skipped before this runs).
fn nullable<S: serde::Serializer, T: Serialize>(
    v: &Option<Option<T>>,
    s: S,
) -> Result<S::Ok, S::Error> {
    match v {
        Some(Some(x)) => x.serialize(s),
        _ => s.serialize_none(),
    }
}

/// A change to a task (PATCH /tasks/:id; shared/types.ts `TaskPatch`, validated by `validate`
/// in server/tasks.ts). A field left `None` is not sent and stays as it is. The fields the
/// server lets you clear are `Option<Option<_>>`: `Some(None)` sends `null`, which is what the
/// web sends to clear one (`updateTask(id, { dueDate: null })`).
#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskPatch {
    /// At most 1000 characters; the server trims it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// At most 50 000 characters; "" clears it (null is refused).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// `open` or `done`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// 1 to 4.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    /// YYYY-MM-DD.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub due_date: Option<Option<String>>,
    /// HH:mm.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub due_time: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub recurrence: Option<Option<Recurrence>>,
    /// An ISO instant.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub reminder_at: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub assignee_id: Option<Option<String>>,
    /// Move the task to a note, or (null) off its note.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub page_id: Option<Option<String>>,
    /// Make it a subtask of a top-level task, or (null) a task of its own.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub parent_id: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "nullable")]
    pub team_id: Option<Option<String>>,
    /// The whole tag list (at most 50); an empty list clears it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag_ids: Option<Vec<String>>,
}

impl TaskPatch {
    /// Nothing to send.
    pub fn is_empty(&self) -> bool {
        self == &TaskPatch::default()
    }

    /// The PATCH body.
    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

/// A workspace-wide task tag (GET /workspaces/:id/tags).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: String,
    #[serde(default)]
    pub workspace_id: String,
    pub name: String,
    /// #rrggbb.
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub created_at: String,
    /// Live tasks carrying the tag (done included, Trash not); only the list answers it, and
    /// older servers leave it out.
    #[serde(default)]
    pub task_count: Option<u32>,
}

/// A team, or (with `parent_id`) a subteam, one level deep (GET /workspaces/:id/teams).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    pub id: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub member_ids: Vec<String>,
}

/// A workspace member as other members see them (GET /workspaces/:id/members).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    /// Empty for someone the identity core lists who has no Notivelo account yet (the server
    /// sends `id: null`; core-org-authority, change spec §5).
    #[serde(default, deserialize_with = "null_as_empty")]
    pub id: String,
    /// Empty when the server doesn't send one (`null` or absent).
    #[serde(default, deserialize_with = "null_as_empty")]
    pub email: String,
    #[serde(default, deserialize_with = "null_as_empty")]
    pub name: String,
    #[serde(default)]
    pub color: String,
    /// owner, admin, member or viewer.
    #[serde(default)]
    pub role: String,
}

/// When a reminder fires (shared/types.ts `ReminderSpec`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReminderSpec {
    /// A fixed instant (ISO).
    At { at: String },
    /// This many minutes (0 to 86 400) before the task is due: its due time, or the user's
    /// default reminder time on its due date.
    Before { minutes: u32 },
}

/// One of the caller's reminders on a task (GET /tasks/:id/reminders).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    pub id: String,
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub user_id: String,
    #[serde(flatten)]
    pub spec: ReminderSpec,
    /// When it fires next (ISO), or none once fired, without a due date, or when the task is done.
    #[serde(default)]
    pub next_fire_at: Option<String>,
    #[serde(default)]
    pub last_fired_at: Option<String>,
    #[serde(default)]
    pub created_at: String,
}

/// A page hit in a search (GET /workspaces/:id/search; shared/types.ts `SearchResult.pages`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    /// The matching text with matched terms between `«` and `»`; empty for a title-only match
    /// (and always for a locked page: its text is never indexed).
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub notebook_name: String,
    #[serde(default)]
    pub section_name: String,
    /// "Notebook › Section › Subsection".
    #[serde(default)]
    pub path: String,
}

/// A task hit in a search: the task, and a snippet only when its description matched.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchTask {
    #[serde(flatten)]
    pub task: Task,
    #[serde(default)]
    pub snippet: Option<String>,
}

/// What a search finds, best match first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct SearchResult {
    #[serde(default)]
    pub pages: Vec<SearchPage>,
    #[serde(default)]
    pub tasks: Vec<SearchTask>,
}

/// One comment in a thread (server/routes/comments.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    #[serde(default)]
    pub thread_id: String,
    #[serde(default)]
    pub author_id: String,
    pub body: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub edited_at: Option<String>,
}

/// A comment thread on a text selection of a page, with its comments oldest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentThread {
    pub id: String,
    #[serde(default)]
    pub page_id: String,
    #[serde(default)]
    pub workspace_id: String,
    /// The selected text when the thread was started (at most 500 characters).
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub resolved_at: Option<String>,
    #[serde(default)]
    pub resolved_by: Option<String>,
    #[serde(default)]
    pub comments: Vec<Comment>,
}

// ───────── Sharing (server/routes/workspaces.ts) ─────────

/// A pending workspace invite (GET /workspaces/:id/members, for owners and admins).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingInvite {
    pub email: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub invited_by: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    /// When the emailed link stops working (an admin can resend).
    #[serde(default)]
    pub expires_at: Option<String>,
}

/// GET /workspaces/:id/members: the members, and (owners and admins only) the pending invites.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct MemberList {
    #[serde(default)]
    pub members: Vec<Member>,
    #[serde(default)]
    pub invites: Vec<PendingInvite>,
}

/// What an invite did (POST /workspaces/:id/members, `.../invites/:email/resend`): `status` is
/// `added` (an existing, verified account joined at once) or `invited` (an invite link was
/// made). `invite_url` is there for `invited`, so the caller can hand it over when the server
/// sent no mail (`emailed` false).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteResult {
    pub status: String,
    #[serde(default)]
    pub emailed: bool,
    #[serde(default)]
    pub invite_url: Option<String>,
}

/// The page an invite link is for, when it is a single-page invite.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvitedPage {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub can_edit: bool,
}

/// GET /invites/:token: what an invite link is for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteInfo {
    pub workspace_id: String,
    #[serde(default)]
    pub workspace_name: String,
    #[serde(default)]
    pub invited_by_name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub expired: bool,
    #[serde(default)]
    pub page: Option<InvitedPage>,
}

/// POST /invites/:token/accept: where the invite led (`page_id` for a single-page invite).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptedInvite {
    pub workspace_id: String,
    #[serde(default)]
    pub page_id: Option<String>,
}

/// GET /notebooks/:id/shares: a notebook's visibility, creator and the people it is shared with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookShares {
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub user_ids: Vec<String>,
}

/// One person a page is shared with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageShare {
    pub user_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub can_edit: bool,
    /// A member of the page's workspace (their role still caps the share).
    #[serde(default)]
    pub member: bool,
}

/// A pending invite to a page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInvite {
    pub email: String,
    #[serde(default)]
    pub can_edit: bool,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub created_at: String,
}

/// GET /pages/:id/shares (and the answer of every page share change).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct PageShares {
    #[serde(default)]
    pub shares: Vec<PageShare>,
    #[serde(default)]
    pub invites: Vec<PageInvite>,
}

/// POST /pages/:id/shares: `status` `shared` or `invited`, and the lists as they are now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageShareResult {
    pub status: String,
    #[serde(default)]
    pub emailed: bool,
    #[serde(default)]
    pub invite_url: Option<String>,
    #[serde(flatten)]
    pub lists: PageShares,
}

/// GET /shared-pages: a page someone shared with the caller.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedPage {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub workspace_name: String,
    #[serde(default)]
    pub member: bool,
    #[serde(default)]
    pub can_edit: bool,
    #[serde(default)]
    pub shared_by_name: Option<String>,
    #[serde(default)]
    pub shared_at: String,
}

/// GET /pages/:id/people: someone who can open a page (server/access.ts `PagePerson`). The server
/// sends no email and no role.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PagePerson {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: String,
    /// A member of the page's workspace (else they have the page through a page share only).
    #[serde(default)]
    pub member: bool,
    /// May edit the page, and so its tasks.
    #[serde(default)]
    pub can_edit: bool,
}

// ───────── Version history (server/versions.ts) ─────────

/// One saved version of a page (GET /pages/:id/versions, newest first).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageVersion {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author_id: Option<String>,
    /// `auto`, `manual`, or `restore` (taken just before a restore).
    #[serde(default)]
    pub reason: String,
    /// When the content was last edited before this snapshot.
    #[serde(default)]
    pub at: String,
    #[serde(default)]
    pub created_at: String,
}

// ───────── Locked pages (server/routes/locks.ts) ─────────

/// A device that can unlock with Face ID / Touch ID / biometrics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockDevice {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub last_used_at: Option<String>,
    #[serde(default)]
    pub expires_at: String,
}

/// GET /locked-notes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockedNotes {
    #[serde(default)]
    pub has_password: bool,
    #[serde(default)]
    pub unlocked: bool,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub idle_ms: u64,
    #[serde(default)]
    pub locked_pages: u32,
    #[serde(default)]
    pub failures: u32,
    #[serde(default)]
    pub blocked_until: Option<String>,
    #[serde(default)]
    pub tries_before_lockout: u32,
    #[serde(default)]
    pub devices: Vec<LockDevice>,
}

/// POST /locked-notes/devices: a new device secret, handed out once.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewLockDevice {
    pub id: String,
    pub secret: String,
    #[serde(default)]
    pub expires_at: String,
}

impl std::fmt::Debug for NewLockDevice {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NewLockDevice")
            .field("id", &self.id)
            .field("secret", &"<hidden>")
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

// ───────── Account (server/routes/auth.ts, reminders.ts, oauth/routes.ts) ─────────

/// GET /notifications/settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSettings {
    /// IANA time zone; due dates and times are read in it.
    pub time_zone: String,
    pub email_enabled: bool,
    /// HH:mm used for "before" reminders on tasks with a due date but no time.
    pub default_reminder_time: String,
    pub digest_enabled: bool,
    /// HH:mm local time of the daily digest.
    pub digest_time: String,
    /// Catch up on/off (docs/design/catch-up-api.md). None: the server has no Catch up yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catch_up: Option<bool>,
    /// The merged return toast on/off, on every device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catch_up_toast: Option<bool>,
    /// Push for @mentions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub push_mentions: Option<bool>,
    /// Push for notebooks set to *All activity*.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub push_followed: Option<bool>,
}

/// Body of PATCH /notifications/settings: only the fields set are sent.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSettingsPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_reminder_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub digest_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub digest_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catch_up: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catch_up_toast: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub push_mentions: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub push_followed: Option<bool>,
}

/// GET /me/connected-apps: an AI app the user allowed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedApp {
    pub client_id: String,
    pub name: String,
    #[serde(default)]
    pub client_uri: Option<String>,
    /// `dcr` or `cimd`: how the app registered.
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub connected_at: String,
    #[serde(default)]
    pub last_used_at: Option<String>,
}

/// An uploaded file (shared/types.ts `UploadedFile`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UploadedFile {
    pub id: String,
    /// Path on the API origin, `/uploads/<id><ext>`: what documents store. Sign it to open it.
    pub url: String,
    pub name: String,
    /// Reported from the (allow-listed) extension, never from the client.
    pub mime: String,
    pub size: u64,
}

/// A key for signing file links (shared/fileLinks.ts `FileKey`): the server hands out one that
/// lasts 6 to 12 hours.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileKey {
    /// The user it is for.
    pub u: String,
    /// Expiry, unix seconds.
    pub e: u64,
    /// HMAC key.
    pub k: String,
    /// Set on a key for an unlocked sign-in (also opens files on its locked pages).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub l: Option<String>,
}

/// A file's bytes with the type the server served it as.
#[derive(Debug, Clone, PartialEq)]
pub struct FileData {
    pub bytes: Vec<u8>,
    /// `Content-Type` without parameters, e.g. `image/png`.
    pub mime: String,
}

/// GET /notifications: one in-app notification (the bell inbox).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppNotification {
    pub id: String,
    /// mention, assigned, shared, comment, reminder, invite or other.
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub actor_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    /// In-app path to open, e.g. `/w/<ws>/p/<page>`.
    #[serde(default)]
    pub link: Option<String>,
    /// Free-form extras (`pageId`, `taskId`, ...).
    #[serde(default)]
    pub data: Option<serde_json::Value>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub read_at: Option<String>,
}

/// GET /notifications: a page of the inbox and the unread count of the whole inbox.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotificationList {
    #[serde(default)]
    pub items: Vec<AppNotification>,
    #[serde(default)]
    pub unread: u64,
}

/// The `{id, name}` of a workspace in the deletion preview.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceRef {
    pub id: String,
    pub name: String,
}

/// A workspace that is deleted with the account. `has_others`: other people are in it, so it is
/// deleted for everyone; `Some(false)` when it is the account's alone. Absent from older servers,
/// which is read as "for everyone", as the web does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedWorkspace {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub has_others: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferredWorkspace {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub new_owner_name: String,
}

/// GET /auth/account/deletion-preview.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDeletionPreview {
    #[serde(default)]
    pub deleted_workspaces: Vec<DeletedWorkspace>,
    #[serde(default)]
    pub transferred_workspaces: Vec<TransferredWorkspace>,
    #[serde(default)]
    pub shared_ownership: Vec<WorkspaceRef>,
    #[serde(default)]
    pub left_workspaces: Vec<WorkspaceRef>,
    #[serde(default)]
    pub private_notebooks: u64,
    /// How the deletion is confirmed: `password`, `reauth` or `shared`. Absent from older servers
    /// (= password). `shared`: the account is on the shared login and is deleted as a whole, in
    /// every app that uses it, on the sign-in service's page (`shared_delete_url`); DELETE
    /// /auth/account answers 409 `delete_at_core`.
    #[serde(default)]
    pub delete_confirm: Option<String>,
    /// `shared` only: the sign-in service's "delete your account" page, as the server sends it.
    #[serde(default)]
    pub shared_delete_url: Option<String>,
    /// `shared`: always sent; the team workspaces the sign-in service refuses the deletion for
    /// (the user is their organisation's only owner and others are in it). Absent from older
    /// servers.
    #[serde(default)]
    pub blocked_workspaces: Vec<WorkspaceRef>,
    /// `shared` only: team workspaces of an organisation the user is alone in. They are not
    /// deleted with the account: the organisation is closed when the account is deleted.
    #[serde(default)]
    pub closing_workspaces: Vec<WorkspaceRef>,
}

/// The code of "this account is deleted as a whole at the sign-in service" (409 from DELETE
/// /auth/account).
pub const DELETE_AT_CORE: &str = "delete_at_core";

impl AccountDeletionPreview {
    /// The account is deleted at the sign-in service, never here (`deleteConfirm: "shared"`).
    pub fn is_shared(&self) -> bool {
        self.delete_confirm.as_deref() == Some("shared")
    }

    /// The server's `sharedDeleteUrl`, unchanged, when the account is shared and the address is
    /// one the apps may open in the browser: absolute https with a host, no spaces or control
    /// characters, no user info, at most 4000 characters. Anything else is none: the apps then
    /// say so and never build the address themselves.
    pub fn usable_shared_delete_url(&self) -> Option<&str> {
        if !self.is_shared() {
            return None;
        }
        let url = self.shared_delete_url.as_deref()?;
        let rest = url
            .get(..8)
            .filter(|p| p.eq_ignore_ascii_case("https://"))
            .map(|_| &url[8..])?;
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        let host = authority.rsplit_once(':').map_or(authority, |(h, port)| {
            if port.chars().all(|c| c.is_ascii_digit()) {
                h
            } else {
                authority
            }
        });
        let plain = url.len() <= 4000
            && !url
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || c == '\\');
        let host_ok = !host.is_empty()
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
            && host.chars().any(|c| c.is_ascii_alphanumeric());
        (plain && host_ok).then_some(url)
    }
}

/// Where a template is offered (`TemplateMeta.sections`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSection {
    pub section_id: String,
    #[serde(default = "yes")]
    pub include_subsections: bool,
}

fn yes() -> bool {
    true
}

/// A page template (GET /workspaces/:id/templates), without its content.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateMeta {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    /// "workspace" or "private".
    pub visibility: String,
    /// "canvas" or "document".
    pub kind: String,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub task_count: u64,
    #[serde(default)]
    pub file_count: u64,
    #[serde(default)]
    pub can_manage: bool,
    #[serde(default)]
    pub scoped: bool,
    #[serde(default)]
    pub sections: Vec<TemplateSection>,
}

/// POST /templates/:id/use and the pending-template claim: content to insert, with new tasks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateUse {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    /// "canvas" or "document".
    #[serde(default)]
    pub kind: String,
    pub content: Value,
    #[serde(default)]
    pub task_ids: Vec<String>,
    /// Only on the pending claim.
    #[serde(default)]
    pub template_id: Option<String>,
    /// Only on the pending claim.
    #[serde(default)]
    pub name: Option<String>,
}

/// POST /sections/:id/pages.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageCreated {
    pub id: String,
    #[serde(default)]
    pub pending_template: Option<PendingTemplateRef>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PendingTemplateRef {
    pub id: String,
    pub name: String,
}

/// POST /reminders/snooze.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snoozed {
    pub task_id: String,
    /// ISO instant the reminder fires again.
    pub until: String,
}

/// One entry of a workspace's activity feed (GET /workspaces/:id/activity).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityItem {
    pub id: i64,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub actor_id: Option<String>,
    pub verb: String,
    /// page, notebook, section, task, member, comment or workspace.
    pub target_type: String,
    pub target_id: String,
    pub summary: String,
    pub created_at: String,
}

/// A saved view of All Tasks (GET /workspaces/:id/task-views).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    pub id: String,
    pub workspace_id: String,
    pub owner_id: String,
    pub shared: bool,
    pub name: String,
    /// `{filters, sort, group}` exactly as the web stores it.
    pub query: serde_json::Value,
    pub position: f64,
    pub created_at: String,
}

/// A saved task view above workspaces (GET /saved-views, servers with the `saved-views`
/// feature; `SavedTaskView` in shared/types.ts). Personal views belong to their owner and cover
/// all of the owner's workspaces or the picked ones; a shared view is anchored to one workspace
/// (`shared_workspace_id`) and every member there sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTaskView {
    pub id: String,
    pub owner_id: String,
    /// None: personal.
    #[serde(default)]
    pub shared_workspace_id: Option<String>,
    /// The scope: `All`, or the picked workspace ids (only ones the caller is in; empty when
    /// every pick has gone: the view asks the user to pick again). Shared: `[shared_workspace_id]`.
    pub workspaces: ViewScope,
    /// list or calendar.
    #[serde(default = "list")]
    pub presentation: String,
    /// week, month or none.
    #[serde(default)]
    pub calendar_mode: Option<String>,
    pub name: String,
    /// `{filters, sort, group, base?, showCompleted?, order?}`, without `filters.workspaces`
    /// and `layout` (those are `workspaces` and `presentation`).
    pub query: serde_json::Value,
    pub position: f64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    /// The caller may change or delete it.
    #[serde(default)]
    pub can_edit: bool,
}

fn list() -> String {
    "list".into()
}

/// A saved view's workspace scope: `"all"` or a list of workspace ids on the wire.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ViewScope {
    All,
    Picked(Vec<String>),
}

impl Serialize for ViewScope {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            ViewScope::All => s.serialize_str("all"),
            ViewScope::Picked(ids) => ids.serialize(s),
        }
    }
}

impl<'de> Deserialize<'de> for ViewScope {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        match serde_json::Value::deserialize(d)? {
            serde_json::Value::String(s) if s == "all" => Ok(ViewScope::All),
            serde_json::Value::Array(a) => Ok(ViewScope::Picked(
                a.into_iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect(),
            )),
            // Absent or anything else: treat as all (never hide a view).
            _ => Ok(ViewScope::All),
        }
    }
}

/// A new personal view (POST /saved-views).
#[derive(Debug, Clone, PartialEq)]
pub struct NewSavedView {
    /// The client's id (8 to 64 of `[A-Za-z0-9_-]`), so a retried upload is idempotent.
    pub id: Option<String>,
    pub name: String,
    pub query: serde_json::Value,
    /// `All` or picked ids; an empty pick is refused by the server (400).
    pub workspaces: ViewScope,
    /// list or calendar.
    pub presentation: String,
    /// week or month.
    pub calendar_mode: Option<String>,
    pub position: Option<f64>,
}

/// A change to a saved view (PATCH /saved-views/:id): only what is set is sent.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SavedViewPatch {
    pub name: Option<String>,
    pub query: Option<serde_json::Value>,
    pub workspaces: Option<ViewScope>,
    pub presentation: Option<String>,
    /// Some(None) clears it.
    pub calendar_mode: Option<Option<String>>,
    pub position: Option<f64>,
    /// Some(Some(ws)) shares the view in `ws` (admin there; the scope narrows to it);
    /// Some(None) unshares it (its owner only).
    pub shared_workspace_id: Option<Option<String>>,
}

/// A task a partial bulk change left alone (POST /tasks/batch `{partial: true}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSkip {
    pub id: String,
    /// view-only (the caller can't edit it), not-found (gone or not visible) or invalid (the
    /// change doesn't apply to it, e.g. a tag of another workspace).
    pub reason: String,
    #[serde(default)]
    pub message: String,
}

/// A page that links to another (GET /pages/:id/backlinks).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBacklink {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    pub section_name: String,
    pub notebook_name: String,
    pub updated_at: String,
}

/// POST /auth/resend-verification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationSent {
    /// The email was confirmed already: nothing was sent.
    #[serde(default)]
    pub already_verified: bool,
}

/// POST /auth/verify-code and /auth/verify-invite.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailVerified {
    #[serde(default)]
    pub email_verified: bool,
    /// The workspace joined (verify-invite only; none when the account was confirmed already).
    #[serde(default)]
    pub workspace_id: Option<String>,
}

/// POST /feedback.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FeedbackSent {
    /// It reached an admin's inbox (false when the server cannot send mail: it is logged there).
    #[serde(default)]
    pub delivered: bool,
}

/// POST /workspaces/import: the workspace made from the export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedWorkspace {
    pub workspace_id: String,
    pub name: String,
}

/// POST /client-errors: what the web's errorReporting sends (every field but the first two is
/// optional and cut to length by the server).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientErrorReport {
    /// `error`, `unhandledrejection` or `react`.
    pub kind: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stack: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_stack: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

/// GET /me/export: the zip and the file name the server suggests.
#[derive(Debug, Clone, PartialEq)]
pub struct DataExport {
    pub bytes: Vec<u8>,
    /// From `Content-Disposition`, if the server sent one.
    pub filename: Option<String>,
}

/// Quiet hours for one workspace (`GET /notifications/quiet-hours`): reminders inside the window
/// wait until it ends. HH:mm local time; a start after the end wraps midnight.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietHours {
    pub workspace_id: String,
    pub start: String,
    pub end: String,
}

/// What `POST /notifications/test` answers.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TestSent {
    #[serde(default)]
    pub sent: u32,
    #[serde(default)]
    pub failed: u32,
    #[serde(default)]
    pub skipped: u32,
}

// ───────── Catch up (docs/design/catch-up-api.md, server/routes/catchup.ts) ─────────

/// A notebook a Catch up group belongs to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpNotebook {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
}

/// Someone who changed a page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpActor {
    pub id: String,
    pub name: String,
}

/// What others did on a page since you last caught up.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CatchUpCounts {
    #[serde(default)]
    pub comments: u64,
    #[serde(default)]
    pub replies: u64,
    #[serde(default)]
    pub resolved: u64,
    #[serde(default)]
    pub edits: u64,
    #[serde(default)]
    pub renames: u64,
    #[serde(default)]
    pub tasks_added: u64,
    #[serde(default)]
    pub tasks_done: u64,
}

/// A page row of the Catch up list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpPage {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub actors: Vec<CatchUpActor>,
    pub latest_at: String,
    #[serde(default)]
    pub counts: CatchUpCounts,
    #[serde(default)]
    pub snippet: Option<String>,
    #[serde(default)]
    pub locked: bool,
}

/// A notebook's pages (notebook none: "Shared with me", single-page shares).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpGroup {
    #[serde(default)]
    pub notebook: Option<CatchUpNotebook>,
    #[serde(default)]
    pub pages: Vec<CatchUpPage>,
}

/// GET /catchup.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpList {
    pub enabled: bool,
    pub generated_at: String,
    #[serde(default)]
    pub items: Vec<CatchUpGroup>,
    #[serde(default)]
    pub total_pages: u64,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

/// GET /catchup/count.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpCount {
    pub enabled: bool,
    #[serde(default)]
    pub toast: bool,
    #[serde(default)]
    pub generated_at: String,
    #[serde(default)]
    pub pages: u64,
    #[serde(default)]
    pub changes: u64,
    #[serde(default)]
    pub notebooks: u64,
}

/// GET /catchup/pages/:id/edits.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpPageEdits {
    pub page_id: String,
    #[serde(default)]
    pub paragraphs: Option<u64>,
    #[serde(default)]
    pub first_line: Option<String>,
    #[serde(default)]
    pub since: Option<String>,
}

/// One page opened, for POST /catchup/seen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatchUpSeen {
    pub page_id: String,
    pub seen_at: String,
    #[serde(default)]
    pub marker: Option<String>,
}

/// POST /catchup/seen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CatchUpSeenResult {
    #[serde(default)]
    pub accepted: u64,
    #[serde(default)]
    pub stored: u64,
}

/// A notebook or single shared page and its follow level (GET /follow).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FollowItem {
    /// "notebook" or "page".
    pub scope: String,
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    /// "all", "catchup" or "muted".
    pub level: String,
}

/// GET /follow.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FollowList {
    #[serde(default)]
    pub items: Vec<FollowItem>,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

/// A string field that may be `null`: read as "".
fn null_as_empty<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_default())
}
