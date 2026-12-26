//! Asking for access to a notebook and deciding such requests (web v1.5.40,
//! `docs/design/request-access.md`; server `server/routes/accessRequests.ts`). Nothing is stored
//! on the device and nothing is queued: every call needs a connection.
//!
//! The words the web shows around a request (`src/components/sharing/RequestAccess.tsx`,
//! `src/pages/AccessRequestPage.tsx`) are here too, as plain functions, so every app says the
//! same.

use nv_api as api;

use crate::{Core, CoreError, GrantRole};

/// Where a request stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum AccessRequestStatus {
    Pending,
    Approved,
    Declined,
    /// Withdrawn by the requester (or dropped because they left the workspace).
    Cancelled,
}

/// One request for access to a notebook, as its requester or someone who can decide it sees it.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AccessRequest {
    pub id: String,
    pub notebook_id: String,
    pub notebook_name: String,
    pub notebook_color: Option<String>,
    pub workspace_id: String,
    pub workspace_name: String,
    pub requester_id: String,
    pub requester_name: String,
    /// Only for people who can decide the request.
    pub requester_email: Option<String>,
    /// The role asked for while pending (none: either), the role given once approved.
    pub role: Option<GrantRole>,
    pub message: String,
    pub status: AccessRequestStatus,
    pub decided_by_name: Option<String>,
    pub created_at: String,
    pub decided_at: Option<String>,
    /// Pending, and the user manages the notebook: they may approve or decline.
    pub can_decide: bool,
    /// The user asked.
    pub mine: bool,
    /// From `request_notebook_access` only: a pending request was already there and came back.
    pub deduped: bool,
}

/// The user's pending requests, both ways.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AccessRequestList {
    /// False on a server older than v1.5.40 (it has no such route): the apps then hide
    /// "Request access", as the web does without the `access-requests` feature.
    pub supported: bool,
    /// Pending requests the user can decide.
    pub incoming: Vec<AccessRequest>,
    /// The user's own pending requests.
    pub outgoing: Vec<AccessRequest>,
}

fn request(r: api::AccessRequest) -> AccessRequest {
    AccessRequest {
        id: r.id,
        notebook_id: r.notebook_id,
        notebook_name: r.notebook_name,
        notebook_color: r.notebook_color,
        workspace_id: r.workspace_id,
        workspace_name: r.workspace_name,
        requester_id: r.requester_id,
        requester_name: r.requester_name,
        requester_email: r.requester_email.filter(|e| !e.is_empty()),
        role: r
            .role
            .as_deref()
            .filter(|s| matches!(*s, "view" | "edit" | "manage"))
            .map(GrantRole::parse),
        message: r.message,
        status: match r.status.as_str() {
            "approved" => AccessRequestStatus::Approved,
            "declined" => AccessRequestStatus::Declined,
            "cancelled" => AccessRequestStatus::Cancelled,
            _ => AccessRequestStatus::Pending,
        },
        decided_by_name: r.decided_by_name.filter(|n| !n.is_empty()),
        created_at: r.created_at,
        decided_at: r.decided_at,
        can_decide: r.can_decide,
        mine: r.mine,
        deduped: r.deduped,
    }
}

#[uniffi::export]
impl Core {
    /// The pending requests the user can decide and their own pending ones. On a server without
    /// the feature: `supported` false and both lists empty.
    pub fn access_requests(&self) -> Result<AccessRequestList, CoreError> {
        match self.api.access_requests() {
            Ok(l) => Ok(AccessRequestList {
                supported: true,
                incoming: l.incoming.into_iter().map(request).collect(),
                outgoing: l.outgoing.into_iter().map(request).collect(),
            }),
            Err(api::ApiError::Http { status: 404, .. }) => Ok(AccessRequestList {
                supported: false,
                incoming: Vec::new(),
                outgoing: Vec::new(),
            }),
            Err(e) => Err(e.into()),
        }
    }

    /// One request, for its requester or someone who can decide it. `Server` 404 for anyone
    /// else, and when it does not exist.
    pub fn access_request(&self, id: String) -> Result<AccessRequest, CoreError> {
        Ok(request(self.api.access_request(&id)?))
    }

    /// Ask the people who manage a notebook to share it: the notebook by `notebook_id`, or the
    /// one `page_id` is in (a page the user cannot open). `role` View or Edit; none asks for
    /// either (Manage is not asked for). `message` is optional, at most 500 characters.
    ///
    /// Asking again while a request is pending answers that request with `deduped`. `Server`
    /// 404: not a notebook in a workspace the user belongs to; 409: they already have access;
    /// 429: declined in the last day, or too many requests (`access_request_ask_error` words
    /// them).
    pub fn request_notebook_access(
        &self,
        notebook_id: Option<String>,
        page_id: Option<String>,
        role: Option<GrantRole>,
        message: String,
    ) -> Result<AccessRequest, CoreError> {
        let message: String = message.trim().chars().take(500).collect();
        Ok(request(
            self.api.request_access(
                notebook_id.as_deref().filter(|s| !s.is_empty()),
                page_id.as_deref().filter(|s| !s.is_empty()),
                role.filter(|r| *r != GrantRole::Manage)
                    .map(GrantRole::as_str),
                &message,
            )?,
        ))
    }

    /// Approve: the requester gets `role` on the notebook (a better grant they already have is
    /// kept) and is told. `Server` 409 when it was already decided, or the requester left the
    /// workspace; the message says which.
    pub fn approve_access_request(
        &self,
        id: String,
        role: GrantRole,
    ) -> Result<AccessRequest, CoreError> {
        Ok(request(
            self.api.approve_access_request(&id, role.as_str())?,
        ))
    }

    /// Decline: the requester is told, and can ask again a day later.
    pub fn decline_access_request(&self, id: String) -> Result<AccessRequest, CoreError> {
        Ok(request(self.api.decline_access_request(&id)?))
    }

    /// The requester takes their pending request back.
    pub fn withdraw_access_request(&self, id: String) -> Result<(), CoreError> {
        Ok(self.api.withdraw_access_request(&id)?)
    }
}

// ───────── The words (the web's, one copy for every app) ─────────

fn can(role: GrantRole) -> &'static str {
    role.as_str()
}

fn first_name(name: &str) -> &str {
    name.split_whitespace().next().unwrap_or(name)
}

/// The request a notification opens: the id in its link `/w/<workspace>/requests/<id>` (an ask
/// to decide, or a decline). None for any other link (an approval links to the notebook).
#[uniffi::export]
pub fn access_request_id_in_link(link: Option<String>) -> Option<String> {
    let link = link?;
    let path = link.split(['?', '#']).next().unwrap_or("");
    let mut parts = path.trim_matches('/').split('/');
    match (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) {
        (Some("w"), Some(ws), Some("requests"), Some(id), None)
            if !ws.is_empty() && !id.is_empty() =>
        {
            Some(id.to_string())
        }
        _ => None,
    }
}

/// The ask dialog's line under its title. `page`: the request names a page (the "Page not
/// found" screen), `name` then is the page's title when known; otherwise `name` is the
/// notebook's.
#[uniffi::export]
pub fn access_request_ask_description(name: Option<String>, page: bool) -> String {
    let name = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    match (page, name) {
        (false, Some(n)) => format!("Ask the people who manage “{n}” to share it with you."),
        (false, None) => "Ask the people who manage this notebook to share it with you.".into(),
        (true, Some(n)) => {
            format!("Ask the people who manage the notebook of “{n}” to share it with you.")
        }
        (true, None) => {
            "Ask the people who manage the notebook this page is in to share it with you.".into()
        }
    }
}

/// What to say when asking failed: the web's words for 404 and 409, else the server's (a 429
/// says when to ask again).
#[uniffi::export]
pub fn access_request_ask_error(status: u16, message: String) -> String {
    match status {
        404 => "You can only ask for notebooks in workspaces you belong to.".into(),
        409 => "You can already open it.".into(),
        _ if message.trim().is_empty() => "Could not send the request.".into(),
        _ => message,
    }
}

/// The toast after asking.
#[uniffi::export]
pub fn access_request_sent_text(request: AccessRequest) -> String {
    if request.deduped {
        format!("You already asked for “{}”", request.notebook_name)
    } else {
        format!(
            "Request sent to the people who manage “{}”",
            request.notebook_name
        )
    }
}

/// The note that replaces "Request access" while the user's request is pending.
#[uniffi::export]
pub fn access_request_pending_note(notebook_name: String) -> String {
    format!("Access requested. You’ll be told when someone who manages “{notebook_name}” decides.")
}

/// Under the role choice when deciding: what the role lets the requester do.
#[uniffi::export]
pub fn access_request_role_help(role: GrantRole) -> String {
    match role {
        GrantRole::View => "Read pages and see their tasks.",
        GrantRole::Edit => "Write pages, add sections and pages, work on tasks.",
        GrantRole::Manage => "Edit, plus share the notebook and change who has access.",
    }
    .into()
}

/// The label of the role choice when deciding: "Give Sam".
#[uniffi::export]
pub fn access_request_give_label(request: AccessRequest) -> String {
    format!("Give {}", first_name(&request.requester_name))
}

/// Who asked, for the request's first line: "You", or their name and (for deciders) email.
#[uniffi::export]
pub fn access_request_who(request: AccessRequest) -> String {
    if request.mine {
        return "You".into();
    }
    match request.requester_email {
        Some(email) => format!("{} · {email}", request.requester_name),
        None => request.requester_name,
    }
}

/// "asked 5 minutes ago to edit": `ago` is `created_at` as the app words relative times. The
/// role only while pending (afterwards `role` is what was given).
#[uniffi::export]
pub fn access_request_asked_line(request: AccessRequest, ago: String) -> String {
    match request.role {
        Some(role) if request.status == AccessRequestStatus::Pending => {
            format!("asked {ago} to {}", can(role))
        }
        _ => format!("asked {ago}"),
    }
}

/// The line that says where the request stands; empty while the user is to decide it (the
/// Approve / Decline block is shown instead). `ago` is `decided_at` as the app words relative
/// times.
#[uniffi::export]
pub fn access_request_outcome(request: AccessRequest, ago: String) -> String {
    let by = request
        .decided_by_name
        .as_deref()
        .map(|n| format!(" by {n}"))
        .unwrap_or_default();
    match request.status {
        AccessRequestStatus::Pending if request.can_decide => String::new(),
        AccessRequestStatus::Pending => format!(
            "Waiting for someone who manages “{}” to decide.",
            request.notebook_name
        ),
        AccessRequestStatus::Approved => {
            let role = match request.role {
                Some(GrantRole::Manage) => ": Manage",
                Some(GrantRole::Edit) => ": Edit",
                Some(GrantRole::View) => ": View",
                None => "",
            };
            format!("Approved{by} {ago}{role}.")
        }
        AccessRequestStatus::Declined => format!("Declined{by} {ago}."),
        AccessRequestStatus::Cancelled => format!("Withdrawn {ago}."),
    }
}

/// The toast after approving with `role`.
#[uniffi::export]
pub fn access_request_approved_text(request: AccessRequest, role: GrantRole) -> String {
    format!(
        "{} can now {} “{}”",
        request.requester_name,
        can(role),
        request.notebook_name
    )
}

/// The toast after declining.
#[uniffi::export]
pub fn access_request_declined_text(request: AccessRequest) -> String {
    format!("Declined. {} will be told.", request.requester_name)
}
