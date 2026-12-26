//! Asking for access to a notebook, and deciding such a request. The truth is the server:
//! `server/routes/accessRequests.ts` (web v1.5.40, `docs/design/request-access.md`).

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::*;

/// One request for access to a notebook, as its requester or someone who can decide it sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessRequest {
    pub id: String,
    #[serde(default)]
    pub notebook_id: String,
    #[serde(default)]
    pub notebook_name: String,
    #[serde(default)]
    pub notebook_color: Option<String>,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub workspace_name: String,
    #[serde(default)]
    pub requester_id: String,
    #[serde(default)]
    pub requester_name: String,
    /// Only for people who can decide the request.
    #[serde(default)]
    pub requester_email: Option<String>,
    /// view, edit or manage: the role asked for while pending (none: "Either"), the role given
    /// once approved.
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub message: String,
    /// pending, approved, declined or cancelled.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub decided_by: Option<String>,
    #[serde(default)]
    pub decided_by_name: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub decided_at: Option<String>,
    #[serde(default)]
    pub can_decide: bool,
    #[serde(default)]
    pub mine: bool,
    /// POST /access-requests only: the pending request that was already there came back.
    #[serde(default)]
    pub deduped: bool,
}

/// GET /access-requests: the pending requests the user can decide, and their own pending ones.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AccessRequests {
    #[serde(default)]
    pub incoming: Vec<AccessRequest>,
    #[serde(default)]
    pub outgoing: Vec<AccessRequest>,
}

impl Client {
    /// Ask for access to a notebook, named by its id or by the id of a page in it
    /// (POST /access-requests). `role` view or edit; none asks for either. 404: not a notebook
    /// in a workspace the user belongs to; 409 `has_access`; 429 `recently_declined` or
    /// `rate_limited`. A second ask while one is pending answers that one, `deduped`.
    pub fn request_access(
        &self,
        notebook_id: Option<&str>,
        page_id: Option<&str>,
        role: Option<&str>,
        message: &str,
    ) -> Result<AccessRequest, ApiError> {
        let mut body = Map::new();
        if let Some(id) = notebook_id {
            body.insert("notebookId".into(), json!(id));
        } else if let Some(id) = page_id {
            body.insert("pageId".into(), json!(id));
        }
        if let Some(role) = role {
            body.insert("role".into(), json!(role));
        }
        if !message.trim().is_empty() {
            body.insert("message".into(), json!(message.trim()));
        }
        self.call("POST", "/access-requests", Some(&Value::Object(body)))
    }

    /// The pending requests to decide and the user's own (GET /access-requests).
    pub fn access_requests(&self) -> Result<AccessRequests, ApiError> {
        self.call("GET", "/access-requests", None)
    }

    /// One request (GET /access-requests/:id); 404 unless the user asked or can decide it.
    pub fn access_request(&self, id: &str) -> Result<AccessRequest, ApiError> {
        self.call(
            "GET",
            &format!("/access-requests/{}", encode_component(id)),
            None,
        )
    }

    /// Give the requester `role` (view, edit or manage) on the notebook
    /// (POST /access-requests/:id/approve). 409 `already_decided` or `not_member`.
    pub fn approve_access_request(&self, id: &str, role: &str) -> Result<AccessRequest, ApiError> {
        self.call(
            "POST",
            &format!("/access-requests/{}/approve", encode_component(id)),
            Some(&json!({ "role": role })),
        )
    }

    /// Decline the request (POST /access-requests/:id/decline). 409 `already_decided`.
    pub fn decline_access_request(&self, id: &str) -> Result<AccessRequest, ApiError> {
        self.call(
            "POST",
            &format!("/access-requests/{}/decline", encode_component(id)),
            Some(&json!({})),
        )
    }

    /// The requester takes their pending request back (DELETE /access-requests/:id).
    pub fn withdraw_access_request(&self, id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "DELETE",
            &format!("/access-requests/{}", encode_component(id)),
            None,
        )?;
        Ok(())
    }
}
