//! Saved task views and page backlinks. The truth is the server: `server/routes/savedViews.ts`
//! (`/saved-views`, the account-wide API of servers with the `saved-views` feature),
//! `server/routes/teams.ts` (`/workspaces/:id/task-views`, `/task-views/:id`, the older
//! per-workspace API, still answered by newer servers) and `server/routes/pages.ts`
//! (`/pages/:id/backlinks`).

use serde_json::{json, Value};

use crate::*;

impl Client {
    /// The caller's own saved views of a workspace plus the shared ones, in position order
    /// (GET /workspaces/:id/task-views).
    pub fn task_views(&self, workspace_id: &str) -> Result<Vec<TaskView>, ApiError> {
        self.call(
            "GET",
            &format!("/workspaces/{}/task-views", encode_component(workspace_id)),
            None,
        )
    }

    /// POST /workspaces/:id/task-views. `query` is `{filters, sort, group}`; `shared` needs an
    /// owner or admin.
    pub fn create_task_view(
        &self,
        workspace_id: &str,
        name: &str,
        query: &Value,
        shared: bool,
    ) -> Result<TaskView, ApiError> {
        self.call(
            "POST",
            &format!("/workspaces/{}/task-views", encode_component(workspace_id)),
            Some(&json!({ "name": name, "query": query, "shared": shared })),
        )
    }

    /// PATCH /task-views/:id: only what is given changes.
    pub fn update_task_view(
        &self,
        id: &str,
        name: Option<&str>,
        query: Option<&Value>,
        shared: Option<bool>,
        position: Option<f64>,
    ) -> Result<TaskView, ApiError> {
        let mut body = json!({});
        if let Some(n) = name {
            body["name"] = json!(n);
        }
        if let Some(q) = query {
            body["query"] = q.clone();
        }
        if let Some(s) = shared {
            body["shared"] = json!(s);
        }
        if let Some(p) = position {
            body["position"] = json!(p);
        }
        self.call(
            "PATCH",
            &format!("/task-views/{}", encode_component(id)),
            Some(&body),
        )
    }

    /// DELETE /task-views/:id.
    pub fn delete_task_view(&self, id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "DELETE",
            &format!("/task-views/{}", encode_component(id)),
            None,
        )?;
        Ok(())
    }

    /// The caller's personal views and the shared views of every workspace they are in, in
    /// position order (GET /saved-views; servers with the `saved-views` feature).
    pub fn saved_views(&self) -> Result<Vec<SavedTaskView>, ApiError> {
        self.call("GET", "/saved-views", None)
    }

    /// POST /saved-views: a personal view. A client id makes it idempotent (409 only when the id
    /// is someone else's).
    pub fn create_saved_view(&self, v: &NewSavedView) -> Result<SavedTaskView, ApiError> {
        let mut body = json!({
            "name": v.name,
            "query": v.query,
            "workspaces": v.workspaces,
            "presentation": v.presentation,
        });
        if let Some(id) = &v.id {
            body["id"] = json!(id);
        }
        if let Some(m) = &v.calendar_mode {
            body["calendarMode"] = json!(m);
        }
        if let Some(p) = v.position {
            body["position"] = json!(p);
        }
        self.call("POST", "/saved-views", Some(&body))
    }

    /// PATCH /saved-views/:id: only what `patch` sets is sent.
    pub fn update_saved_view(
        &self,
        id: &str,
        patch: &SavedViewPatch,
    ) -> Result<SavedTaskView, ApiError> {
        let mut body = json!({});
        if let Some(n) = &patch.name {
            body["name"] = json!(n);
        }
        if let Some(q) = &patch.query {
            body["query"] = q.clone();
        }
        if let Some(w) = &patch.workspaces {
            body["workspaces"] = json!(w);
        }
        if let Some(p) = &patch.presentation {
            body["presentation"] = json!(p);
        }
        if let Some(m) = &patch.calendar_mode {
            body["calendarMode"] = json!(m);
        }
        if let Some(p) = patch.position {
            body["position"] = json!(p);
        }
        if let Some(s) = &patch.shared_workspace_id {
            body["sharedWorkspaceId"] = json!(s);
        }
        self.call(
            "PATCH",
            &format!("/saved-views/{}", encode_component(id)),
            Some(&body),
        )
    }

    /// DELETE /saved-views/:id (the one view, everywhere).
    pub fn delete_saved_view(&self, id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "DELETE",
            &format!("/saved-views/{}", encode_component(id)),
            None,
        )?;
        Ok(())
    }

    /// Pages that link to this one with `[[...]]` (GET /pages/:id/backlinks), most recently
    /// edited first.
    pub fn backlinks(&self, page_id: &str) -> Result<Vec<PageBacklink>, ApiError> {
        self.call(
            "GET",
            &format!("/pages/{}/backlinks", encode_component(page_id)),
            None,
        )
    }
}

// ───────── Older servers (no `saved-views`): the per-workspace views as account views ─────────

impl SavedTaskView {
    /// A view from `GET /workspaces/:id/task-views` as the account-wide API would describe it:
    /// a shared view is anchored to that workspace; a personal view's scope is
    /// `query.filters.workspaces` (`[]` all, a list picked) or else that workspace alone;
    /// `query.layout` becomes `presentation`. `me` is the caller's user id, `role` theirs in
    /// the workspace (for `can_edit` on shared views).
    pub fn from_task_view(v: TaskView, me: &str, role: &str) -> SavedTaskView {
        let mut query = v.query;
        let mut scope = None;
        let mut presentation = "list".to_string();
        if let Some(o) = query.as_object_mut() {
            if let Some(l) = o.remove("layout") {
                if l == "calendar" {
                    presentation = "calendar".into();
                }
            }
            if let Some(f) = o.get_mut("filters").and_then(Value::as_object_mut) {
                if let Some(Value::Array(ids)) = f.remove("workspaces") {
                    let ids: Vec<String> = ids
                        .into_iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect();
                    scope = Some(if ids.is_empty() {
                        ViewScope::All
                    } else {
                        ViewScope::Picked(ids)
                    });
                }
            }
        }
        let shared = v.shared.then(|| v.workspace_id.clone());
        let workspaces = if shared.is_some() {
            ViewScope::Picked(vec![v.workspace_id.clone()])
        } else {
            scope.unwrap_or_else(|| ViewScope::Picked(vec![v.workspace_id.clone()]))
        };
        let can_edit = v.owner_id == me || (v.shared && matches!(role, "owner" | "admin"));
        SavedTaskView {
            id: v.id,
            owner_id: v.owner_id,
            shared_workspace_id: shared,
            workspaces,
            presentation,
            calendar_mode: None,
            name: v.name,
            query,
            position: v.position,
            updated_at: v.created_at.clone(),
            created_at: v.created_at,
            can_edit,
        }
    }
}

/// The query an older server stores for a view: `query` with the scope in
/// `filters.workspaces` (`[]` = all) and `layout` set to the presentation.
pub fn legacy_view_query(query: &Value, scope: &ViewScope, presentation: &str) -> Value {
    let mut q = query.clone();
    if let Some(o) = q.as_object_mut() {
        o.insert("layout".into(), json!(presentation));
        let ids: Vec<String> = match scope {
            ViewScope::All => vec![],
            ViewScope::Picked(ids) => ids.clone(),
        };
        match o.get_mut("filters").and_then(Value::as_object_mut) {
            Some(f) => {
                f.insert("workspaces".into(), json!(ids));
            }
            None => {
                o.insert("filters".into(), json!({ "workspaces": ids }));
            }
        }
    }
    q
}
