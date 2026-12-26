//! Workspace icon, colour and the user's own workspace order (web v1.5.36 / v1.5.40,
//! docs/design/workspace-icons.md on main). The truth is the server: `server/routes/workspaces.ts`
//! (`icon` / `iconColor` on `GET /workspaces`, `GET /tree`, `POST /workspaces` and
//! `PATCH /workspaces/:id`) and `server/routes/accessRequests.ts` (`PUT /me/workspace-order`;
//! `GET /tree` sends the order back as `workspaceOrder`).

use serde::Deserialize;
use serde_json::{json, Value};

use crate::*;

/// A workspace's icon and colour as the server sends them. Both are absent on older servers and
/// null when never set.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLook {
    pub id: String,
    /// A preset id ("folder", "home", ...) or "emoji:<one emoji>"; None is the default folder.
    #[serde(default)]
    pub icon: Option<String>,
    /// "#rrggbb"; None is no colour.
    #[serde(default)]
    pub icon_color: Option<String>,
}

/// The parts of `GET /tree` that say how the workspaces look and in which order they go.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLooks {
    /// The account's own order (ids); None when it was never set or the server keeps none.
    #[serde(default)]
    pub workspace_order: Option<Vec<String>>,
    #[serde(default)]
    pub workspaces: Vec<WorkspaceLook>,
}

impl Client {
    /// Icon and colour of every workspace of the caller (`GET /workspaces`).
    pub fn workspace_looks(&self) -> Result<Vec<WorkspaceLook>, ApiError> {
        self.call("GET", "/workspaces", None)
    }

    /// Icons, colours and the account's workspace order (`GET /tree`, unified servers).
    pub fn workspace_looks_and_order(&self) -> Result<WorkspaceLooks, ApiError> {
        self.call("GET", "/tree", None)
    }

    /// A new workspace with an icon and colour (`POST /workspaces`); answers its id. None leaves
    /// the field out (the default folder, no colour).
    pub fn create_workspace_with_look(
        &self,
        name: &str,
        icon: Option<&str>,
        icon_color: Option<&str>,
    ) -> Result<String, ApiError> {
        let mut body = json!({ "name": name });
        if let Some(i) = icon {
            body["icon"] = json!(i);
        }
        if let Some(c) = icon_color {
            body["iconColor"] = json!(c);
        }
        let v: Value = self.call("POST", "/workspaces", Some(&body))?;
        v["id"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| ApiError::Decode("no workspace id".into()))
    }

    /// Set a workspace's icon and colour (`PATCH /workspaces/:id`; owners and admins, else 403).
    /// Both are sent: None resets (the default folder / no colour).
    pub fn set_workspace_look(
        &self,
        workspace_id: &str,
        icon: Option<&str>,
        icon_color: Option<&str>,
    ) -> Result<(), ApiError> {
        let _: Value = self.call(
            "PATCH",
            &format!("/workspaces/{}", encode_component(workspace_id)),
            Some(&json!({ "icon": icon, "iconColor": icon_color })),
        )?;
        Ok(())
    }

    /// Save the caller's own order of their workspaces on the account
    /// (`PUT /me/workspace-order`); answers the order as saved.
    pub fn set_workspace_order(&self, ids: &[String]) -> Result<Vec<String>, ApiError> {
        let v: Value = self.call("PUT", "/me/workspace-order", Some(&json!({ "order": ids })))?;
        Ok(v["order"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_else(|| ids.to_vec()))
    }
}
