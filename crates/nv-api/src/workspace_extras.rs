//! Workspace icons, the account's workspace order and notebook access requests (server
//! migration 033: `server/routes/workspaces.ts`, `server/routes/accessRequests.ts`;
//! docs/design/workspace-icons.md, docs/design/request-access.md). Servers list
//! `"access-requests"` and `"workspace-order"` in `GET /api/health` `features`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::*;

/// A workspace's icon fields as `GET /workspaces` and `GET /tree` send them (absent on older
/// servers: both none).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLookRow {
    pub id: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub icon_color: Option<String>,
}

/// The parts of `GET /tree` about workspace looks and order (the rest is ignored).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeLooks {
    #[serde(default)]
    pub workspace_order: Option<Vec<String>>,
    #[serde(default)]
    pub workspaces: Vec<WorkspaceLookRow>,
}

/// One access request (`AccessRequest` in shared/types.ts).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessRequestRow {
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
    #[serde(default)]
    pub requester_email: Option<String>,
    /// view, edit or manage; none when the requester didn't say.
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
    /// Asking again returned the pending request (nobody was told again).
    #[serde(default)]
    pub deduped: bool,
}

/// `GET /access-requests`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AccessRequestLists {
    #[serde(default)]
    pub incoming: Vec<AccessRequestRow>,
    #[serde(default)]
    pub outgoing: Vec<AccessRequestRow>,
}

fn icon_body(
    icon: Option<Option<&str>>,
    icon_color: Option<Option<&str>>,
    into: &mut Map<String, Value>,
) {
    if let Some(i) = icon {
        into.insert("icon".into(), i.map(|s| json!(s)).unwrap_or(Value::Null));
    }
    if let Some(c) = icon_color {
        into.insert(
            "iconColor".into(),
            c.map(|s| json!(s)).unwrap_or(Value::Null),
        );
    }
}

impl Client {
    /// Icon fields of every workspace the caller is in (`GET /workspaces`).
    pub fn workspace_look_rows(&self) -> Result<Vec<WorkspaceLookRow>, ApiError> {
        self.call("GET", "/workspaces", None)
    }

    /// Icons and the account's workspace order from `GET /tree` (unified servers).
    pub fn tree_looks(&self) -> Result<TreeLooks, ApiError> {
        self.call("GET", "/tree", None)
    }

    /// A new workspace with an icon (POST /workspaces); answers its id. `None` leaves a field out.
    pub fn create_workspace_with_icon(
        &self,
        name: &str,
        icon: Option<&str>,
        icon_color: Option<&str>,
    ) -> Result<String, ApiError> {
        let mut body = Map::new();
        body.insert("name".into(), json!(name));
        icon_body(icon.map(Some), icon_color.map(Some), &mut body);
        let v: Value = self.call("POST", "/workspaces", Some(&Value::Object(body)))?;
        v["id"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| ApiError::Decode("no workspace id".into()))
    }

    /// Set a workspace's icon and colour (PATCH /workspaces/:id; owners and admins). Both are
    /// sent: `None` resets (folder, no colour).
    pub fn set_workspace_icon(
        &self,
        workspace_id: &str,
        icon: Option<&str>,
        icon_color: Option<&str>,
    ) -> Result<(), ApiError> {
        let mut body = Map::new();
        icon_body(Some(icon), Some(icon_color), &mut body);
        let _: Value = self.call(
            "PATCH",
            &format!("/workspaces/{}", encode_component(workspace_id)),
            Some(&Value::Object(body)),
        )?;
        Ok(())
    }

    /// Keep the account's workspace order (PUT /me/workspace-order); answers it as saved.
    pub fn set_workspace_order(&self, order: &[String]) -> Result<Vec<String>, ApiError> {
        let v: Value = self.call(
            "PUT",
            "/me/workspace-order",
            Some(&json!({ "order": order })),
        )?;
        Ok(v["order"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_else(|| order.to_vec()))
    }

    /// Ask to open a notebook, by notebook or by one of its pages (POST /access-requests).
    pub fn request_access(
        &self,
        notebook_id: Option<&str>,
        page_id: Option<&str>,
        role: Option<&str>,
        message: Option<&str>,
    ) -> Result<AccessRequestRow, ApiError> {
        let mut body = Map::new();
        if let Some(n) = notebook_id {
            body.insert("notebookId".into(), json!(n));
        }
        if let Some(p) = page_id {
            body.insert("pageId".into(), json!(p));
        }
        if let Some(r) = role {
            body.insert("role".into(), json!(r));
        }
        if let Some(m) = message {
            body.insert("message".into(), json!(m));
        }
        self.call("POST", "/access-requests", Some(&Value::Object(body)))
    }

    /// Requests the caller can decide, and their own (GET /access-requests).
    pub fn access_requests(&self) -> Result<AccessRequestLists, ApiError> {
        self.call("GET", "/access-requests", None)
    }

    /// One request (GET /access-requests/:id).
    pub fn access_request(&self, id: &str) -> Result<AccessRequestRow, ApiError> {
        self.call(
            "GET",
            &format!("/access-requests/{}", encode_component(id)),
            None,
        )
    }

    /// Approve with view, edit or manage (POST /access-requests/:id/approve).
    pub fn approve_access_request(
        &self,
        id: &str,
        role: &str,
    ) -> Result<AccessRequestRow, ApiError> {
        self.call(
            "POST",
            &format!("/access-requests/{}/approve", encode_component(id)),
            Some(&json!({ "role": role })),
        )
    }

    /// Decline (POST /access-requests/:id/decline).
    pub fn decline_access_request(&self, id: &str) -> Result<AccessRequestRow, ApiError> {
        self.call(
            "POST",
            &format!("/access-requests/{}/decline", encode_component(id)),
            Some(&json!({})),
        )
    }

    /// Withdraw one's own pending request (DELETE /access-requests/:id).
    pub fn withdraw_access_request(&self, id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "DELETE",
            &format!("/access-requests/{}", encode_component(id)),
            None,
        )?;
        Ok(())
    }
}
