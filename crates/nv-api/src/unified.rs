//! Unified workspaces (docs/design/unified-workspaces.md, server phase 2, `server/routes/unified.ts`):
//! the account-wide reads (`GET /tree`, `/tasks`, `/tasks/completed`, `/search`), the notebook
//! grants API, take-over, the admin notebook list and the default workspace. Servers list
//! `"unified"` in `GET /api/health` `features` when they have them.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::*;

/// `GET /api/health`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Health {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub version: String,
    /// Optional server capabilities ("unified", "changes"); absent from older servers.
    #[serde(default)]
    pub features: Vec<String>,
}

impl Health {
    pub fn has(&self, feature: &str) -> bool {
        self.features.iter().any(|f| f == feature)
    }
}

/// A notebook in `GET /tree`: the notebook, the caller's effective role and "only me".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNotebook {
    #[serde(flatten)]
    pub notebook: Notebook,
    /// view, edit or manage.
    #[serde(default = "view")]
    pub my_role: String,
    #[serde(default)]
    pub only_me: bool,
}

fn view() -> String {
    "view".into()
}

/// Owners/admins: a notebook of the workspace they can't open (name and owner, never content).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherNotebook {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub created_by_name: Option<String>,
}

/// A workspace in `GET /tree`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeWorkspace {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub notebooks: Vec<TreeNotebook>,
    #[serde(default)]
    pub other_notebooks: Vec<OtherNotebook>,
}

/// `GET /tree`: everything the caller can see, across all their workspaces.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedTree {
    #[serde(default)]
    pub default_workspace_id: Option<String>,
    #[serde(default)]
    pub workspaces: Vec<TreeWorkspace>,
    #[serde(default)]
    pub sections: Vec<Section>,
    #[serde(default)]
    pub pages: Vec<PageMeta>,
    #[serde(default)]
    pub trashed_pages: Vec<TrashedPage>,
}

/// A notebook's role and "only me" as `GET /tree` last said.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookAccess {
    pub my_role: String,
    #[serde(default)]
    pub only_me: bool,
}

/// What `GET /tree` says about a workspace beyond its per-workspace tree: kept in the store
/// next to that tree (`Store::put_workspace_extras`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceExtras {
    #[serde(default)]
    pub is_default: bool,
    /// By notebook id.
    #[serde(default)]
    pub notebooks: std::collections::BTreeMap<String, NotebookAccess>,
    #[serde(default)]
    pub other_notebooks: Vec<OtherNotebook>,
}

/// One notebook grant (`NotebookGrant` in shared/types.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookGrant {
    /// user, team or workspace.
    pub principal_kind: String,
    pub principal_id: String,
    /// view, edit or manage.
    pub role: String,
    /// GET answers only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// `GET/PUT/POST/DELETE /notebooks/:id/grants`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookGrants {
    #[serde(default)]
    pub notebook_id: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub grants: Vec<NotebookGrant>,
}

/// `GET /workspaces/:id/notebooks/all` (owners/admins).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminNotebook {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub in_trash: bool,
    #[serde(default)]
    pub grants: Vec<NotebookGrant>,
}

/// A search page hit with its workspace (`GET /search`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSearchPage {
    #[serde(flatten)]
    pub page: SearchPage,
    #[serde(default)]
    pub workspace_id: String,
}

/// `GET /search`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnifiedSearchResult {
    #[serde(default)]
    pub pages: Vec<UnifiedSearchPage>,
    #[serde(default)]
    pub tasks: Vec<SearchTask>,
}

/// `?workspace=a,b` (nothing for "all of mine").
fn ws_query(workspace_ids: &[String]) -> String {
    if workspace_ids.is_empty() {
        return String::new();
    }
    let ids: Vec<String> = workspace_ids.iter().map(|w| encode_component(w)).collect();
    format!("workspace={}", ids.join(","))
}

fn with_query(path: &str, parts: &[String]) -> String {
    let parts: Vec<&str> = parts
        .iter()
        .map(String::as_str)
        .filter(|p| !p.is_empty())
        .collect();
    if parts.is_empty() {
        path.to_string()
    } else {
        format!("{path}?{}", parts.join("&"))
    }
}

impl Client {
    /// `GET /api/health` (who answers, and its `features`).
    pub fn health(&self) -> Result<Health, ApiError> {
        self.call("GET", "/health", None)
    }

    /// `GET /tree`: every notebook the caller can see, all workspaces.
    pub fn unified_tree(&self) -> Result<UnifiedTree, ApiError> {
        self.call("GET", "/tree", None)
    }

    /// `GET /tasks?workspace=`: open (and recently done) tasks across workspaces (empty: all).
    pub fn tasks_in(&self, workspace_ids: &[String]) -> Result<Vec<Task>, ApiError> {
        self.call(
            "GET",
            &with_query("/tasks", &[ws_query(workspace_ids)]),
            None,
        )
    }

    /// `GET /tasks/completed?workspace=&before=&limit=`: done tasks, newest first.
    pub fn completed_tasks_in(
        &self,
        workspace_ids: &[String],
        before: Option<&str>,
        limit: Option<u32>,
    ) -> Result<Vec<Task>, ApiError> {
        let parts = [
            ws_query(workspace_ids),
            before
                .map(|b| format!("before={}", encode_component(b)))
                .unwrap_or_default(),
            limit.map(|l| format!("limit={l}")).unwrap_or_default(),
        ];
        self.call("GET", &with_query("/tasks/completed", &parts), None)
    }

    /// `GET /search?q=&workspace=&limit=`.
    pub fn search_in(
        &self,
        workspace_ids: &[String],
        query: &str,
        limit: Option<u32>,
    ) -> Result<UnifiedSearchResult, ApiError> {
        let parts = [
            format!("q={}", encode_component(query)),
            ws_query(workspace_ids),
            limit.map(|l| format!("limit={l}")).unwrap_or_default(),
        ];
        self.call("GET", &with_query("/search", &parts), None)
    }

    /// `GET /notebooks/:id/grants` (Manage).
    pub fn notebook_grants(&self, notebook_id: &str) -> Result<NotebookGrants, ApiError> {
        self.call(
            "GET",
            &format!("/notebooks/{}/grants", encode_component(notebook_id)),
            None,
        )
    }

    /// `PUT /notebooks/:id/grants {grants}`: replace them all.
    pub fn set_notebook_grants(
        &self,
        notebook_id: &str,
        grants: &[NotebookGrant],
    ) -> Result<NotebookGrants, ApiError> {
        let grants: Vec<Value> = grants
            .iter()
            .map(|g| json!({ "principalKind": g.principal_kind, "principalId": g.principal_id, "role": g.role }))
            .collect();
        self.call(
            "PUT",
            &format!("/notebooks/{}/grants", encode_component(notebook_id)),
            Some(&json!({ "grants": grants })),
        )
    }

    /// `POST /notebooks/:id/grants`: add one grant, or change its role.
    pub fn add_notebook_grant(
        &self,
        notebook_id: &str,
        principal_kind: &str,
        principal_id: &str,
        role: &str,
    ) -> Result<NotebookGrants, ApiError> {
        self.call(
            "POST",
            &format!("/notebooks/{}/grants", encode_component(notebook_id)),
            Some(&json!({ "principalKind": principal_kind, "principalId": principal_id, "role": role })),
        )
    }

    /// `DELETE /notebooks/:id/grants/:kind/:principalId`.
    pub fn remove_notebook_grant(
        &self,
        notebook_id: &str,
        principal_kind: &str,
        principal_id: &str,
    ) -> Result<NotebookGrants, ApiError> {
        self.call(
            "DELETE",
            &format!(
                "/notebooks/{}/grants/{}/{}",
                encode_component(notebook_id),
                encode_component(principal_kind),
                encode_component(principal_id)
            ),
            None,
        )
    }

    /// `POST /notebooks/:id/take-over` (owners/admins, only when nobody can manage it).
    pub fn take_over_notebook(&self, notebook_id: &str) -> Result<NotebookGrants, ApiError> {
        self.call(
            "POST",
            &format!("/notebooks/{}/take-over", encode_component(notebook_id)),
            Some(&json!({})),
        )
    }

    /// `GET /workspaces/:id/notebooks/all` (owners/admins).
    pub fn admin_notebooks(&self, workspace_id: &str) -> Result<Vec<AdminNotebook>, ApiError> {
        let v: Value = self.call(
            "GET",
            &format!(
                "/workspaces/{}/notebooks/all",
                encode_component(workspace_id)
            ),
            None,
        )?;
        serde_json::from_value(v["notebooks"].clone()).map_err(|e| ApiError::Decode(e.to_string()))
    }

    /// `PATCH /me {defaultWorkspaceId}`.
    pub fn set_default_workspace(&self, workspace_id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "PATCH",
            "/me",
            Some(&json!({ "defaultWorkspaceId": workspace_id })),
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_unified_tree_reads_with_and_without_optional_fields() {
        let t: UnifiedTree = serde_json::from_value(json!({
            "defaultWorkspaceId": "w1",
            "workspaces": [
                { "id": "w1", "name": "Personal", "role": "owner", "createdAt": "x", "isDefault": true,
                  "notebooks": [{ "id": "n1", "workspaceId": "w1", "name": "A", "color": "#fff",
                                  "visibility": "private", "createdBy": "u1", "position": 1,
                                  "myRole": "manage", "onlyMe": true }],
                  "otherNotebooks": [{ "id": "n9", "name": "Hidden", "color": "#000", "createdBy": "u2", "createdByName": null }] },
                { "id": "w2", "name": "Work", "role": "member", "createdAt": "y", "isDefault": false, "notebooks": [] }
            ],
            "sections": [], "pages": [], "trashedPages": [{ "id": "p9", "title": "Old" }]
        }))
        .unwrap();
        assert_eq!(t.workspaces[0].notebooks[0].notebook.id, "n1");
        assert_eq!(t.workspaces[0].notebooks[0].my_role, "manage");
        assert!(t.workspaces[0].notebooks[0].only_me);
        assert_eq!(t.workspaces[0].other_notebooks[0].name, "Hidden");
        assert!(t.workspaces[1].other_notebooks.is_empty());
        assert_eq!(t.trashed_pages[0].id, "p9");
    }

    #[test]
    fn workspace_filters_are_comma_lists() {
        assert_eq!(ws_query(&[]), "");
        assert_eq!(ws_query(&["a".into(), "b c".into()]), "workspace=a,b%20c");
        assert_eq!(with_query("/tasks", &[String::new()]), "/tasks");
        assert_eq!(
            with_query("/search", &["q=x".into(), String::new(), "limit=3".into()]),
            "/search?q=x&limit=3"
        );
    }
}
