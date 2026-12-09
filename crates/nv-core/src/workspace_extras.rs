//! Workspace icons, the account's workspace order and notebook access requests in the Core API
//! (docs/design/workspace-icons.md, docs/design/request-access.md; server migration 033).
//!
//! **Backward compatible**: only new calls and new records, no new fields on existing records.
//! Older servers: `workspace_looks` answers no icons and no order, the access-request calls
//! answer 404 (`access_requests_supported` / `workspace_order_supported` say so first).
//! **Online only** for writes; `cached_workspace_looks` reads the last answer offline.

use nv_api as api;
use serde::{Deserialize, Serialize};

use crate::{Core, CoreError};

/// The preset icon ids, in picker order (`shared/workspaceIcons.ts`). Any other stored value that
/// isn't `emoji:<emoji>` draws as `folder`.
pub const WORKSPACE_ICON_PRESETS: [&str; 8] = [
    "folder",
    "home",
    "briefcase",
    "church",
    "school",
    "team",
    "heart",
    "star",
];

/// The colours the picker offers (plus "No colour").
pub const WORKSPACE_ICON_COLORS: [&str; 9] = [
    "#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6",
    "#64748b",
];

/// A workspace's icon: a preset id or `emoji:<one emoji>`, none = folder; colour `#rrggbb`, none =
/// neutral.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct WorkspaceLook {
    pub workspace_id: String,
    pub icon: Option<String>,
    pub icon_color: Option<String>,
}

/// Icons of the caller's workspaces and the account's workspace order.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, uniffi::Record)]
pub struct WorkspaceLooks {
    /// The account's order (ids); none when never set or the server doesn't keep it. Sort with
    /// `order_workspaces`.
    pub order: Option<Vec<String>>,
    pub looks: Vec<WorkspaceLook>,
}

/// How to draw a stored icon value.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum WorkspaceIconKind {
    /// A preset id from `WORKSPACE_ICON_PRESETS` (unknown and missing ids come back as `folder`).
    Preset { id: String },
    /// One emoji, drawn as text.
    Emoji { emoji: String },
}

/// A notebook access request (`AccessRequest` in shared/types.ts).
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
    /// Shown to deciders only.
    pub requester_email: Option<String>,
    /// view, edit or manage; none when the requester didn't say.
    pub role: Option<String>,
    pub message: String,
    /// pending, approved, declined or cancelled.
    pub status: String,
    pub decided_by_name: Option<String>,
    pub created_at: String,
    pub decided_at: Option<String>,
    /// Pending and the caller may approve or decline it.
    pub can_decide: bool,
    /// The caller asked.
    pub mine: bool,
    /// Asking again returned the pending request (nobody was told again).
    pub deduped: bool,
}

/// `access_requests`: what the caller can decide, and their own recent requests.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AccessRequests {
    pub incoming: Vec<AccessRequest>,
    pub outgoing: Vec<AccessRequest>,
}

fn request(r: api::AccessRequestRow) -> AccessRequest {
    AccessRequest {
        id: r.id,
        notebook_id: r.notebook_id,
        notebook_name: r.notebook_name,
        notebook_color: r.notebook_color,
        workspace_id: r.workspace_id,
        workspace_name: r.workspace_name,
        requester_id: r.requester_id,
        requester_name: r.requester_name,
        requester_email: r.requester_email,
        role: r.role,
        message: r.message,
        status: r.status,
        decided_by_name: r.decided_by_name,
        created_at: r.created_at,
        decided_at: r.decided_at,
        can_decide: r.can_decide,
        mine: r.mine,
        deduped: r.deduped,
    }
}

fn look(r: api::WorkspaceLookRow) -> WorkspaceLook {
    WorkspaceLook {
        workspace_id: r.id,
        icon: r.icon.filter(|s| !s.is_empty()),
        icon_color: r.icon_color.filter(|s| !s.is_empty()),
    }
}

/// The preset ids, in picker order.
#[uniffi::export]
pub fn workspace_icon_presets() -> Vec<String> {
    WORKSPACE_ICON_PRESETS
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// The colours the icon picker offers.
#[uniffi::export]
pub fn workspace_icon_colors() -> Vec<String> {
    WORKSPACE_ICON_COLORS
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// How to draw a stored icon value: a known preset, an emoji, else `folder`.
#[uniffi::export]
pub fn workspace_icon_kind(icon: Option<String>) -> WorkspaceIconKind {
    match icon.as_deref() {
        Some(s) if s.starts_with("emoji:") && s.len() > "emoji:".len() => {
            WorkspaceIconKind::Emoji {
                emoji: s["emoji:".len()..].to_string(),
            }
        }
        Some(s) if WORKSPACE_ICON_PRESETS.contains(&s) => {
            WorkspaceIconKind::Preset { id: s.into() }
        }
        _ => WorkspaceIconKind::Preset {
            id: "folder".into(),
        },
    }
}

/// `ids` in the account's `order`: listed ones first in that order, the rest after in the order
/// given (new workspaces go last, as on the web).
#[uniffi::export]
pub fn order_workspaces(ids: Vec<String>, order: Option<Vec<String>>) -> Vec<String> {
    let Some(order) = order else { return ids };
    let rank = |id: &String| order.iter().position(|o| o == id).unwrap_or(usize::MAX);
    let mut out: Vec<(usize, usize, String)> = ids
        .into_iter()
        .enumerate()
        .map(|(i, id)| (rank(&id), i, id))
        .collect();
    out.sort_by_key(|(r, i, _)| (*r, *i));
    out.into_iter().map(|(_, _, id)| id).collect()
}

const LOOKS_KEY: &str = "workspace_looks";

impl Core {
    fn server_has(&self, feature: &str) -> bool {
        self.api.health().map(|h| h.has(feature)).unwrap_or(false)
    }

    fn keep_looks(&self, looks: &WorkspaceLooks) {
        if let (Some(store), Ok(json)) = (&self.store, serde_json::to_string(looks)) {
            let _ = store.put_extra(LOOKS_KEY, Some(&json));
        }
    }

    fn edit_cached_looks(&self, f: impl FnOnce(&mut WorkspaceLooks)) {
        let mut looks = self.cached_workspace_looks().unwrap_or_default();
        f(&mut looks);
        self.keep_looks(&looks);
    }
}

#[uniffi::export]
impl Core {
    /// Whether the server has notebook access requests (`GET /api/health` features). Asked each
    /// time; offline answers false.
    pub fn access_requests_supported(&self) -> bool {
        self.server_has("access-requests")
    }

    /// Whether the server keeps the workspace order with the account. Asked each time; offline
    /// answers false (keep a device order then).
    pub fn workspace_order_supported(&self) -> bool {
        self.server_has("workspace-order")
    }

    /// Icons and the account's workspace order from the server (`GET /tree` when it keeps the
    /// order, else `GET /workspaces`); kept for `cached_workspace_looks`.
    pub fn workspace_looks(&self) -> Result<WorkspaceLooks, CoreError> {
        let looks = if self.workspace_order_supported() {
            let t = self.api.tree_looks()?;
            WorkspaceLooks {
                order: t.workspace_order,
                looks: t.workspaces.into_iter().map(look).collect(),
            }
        } else {
            WorkspaceLooks {
                order: None,
                looks: self
                    .api
                    .workspace_look_rows()?
                    .into_iter()
                    .map(look)
                    .collect(),
            }
        };
        self.keep_looks(&looks);
        Ok(looks)
    }

    /// The last `workspace_looks` answer (with later local changes), none before the first.
    pub fn cached_workspace_looks(&self) -> Option<WorkspaceLooks> {
        let json = self.store.as_ref()?.extra(LOOKS_KEY).ok()??;
        serde_json::from_str(&json).ok()
    }

    /// Make a workspace with an icon (`icon`: a preset id or `emoji:<emoji>`; `icon_color`:
    /// `#rrggbb`; none leaves them unset). Answers its id; the stored workspace list is refreshed.
    pub fn create_workspace_with_icon(
        &self,
        name: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<String, CoreError> {
        let id =
            self.api
                .create_workspace_with_icon(&name, icon.as_deref(), icon_color.as_deref())?;
        if let Some(store) = &self.store {
            if let Ok(ws) = self.api.workspaces() {
                let _ = store.put_workspaces(&ws);
            }
        }
        let (wid, i, c) = (id.clone(), icon, icon_color.map(|c| c.to_lowercase()));
        self.edit_cached_looks(|l| {
            l.looks.retain(|x| x.workspace_id != wid);
            l.looks.push(WorkspaceLook {
                workspace_id: wid,
                icon: i,
                icon_color: c,
            });
        });
        Ok(id)
    }

    /// Set a workspace's icon and colour (owners and admins, else 403; 400 for a value the
    /// server doesn't accept). None resets that part (folder / no colour).
    pub fn set_workspace_icon(
        &self,
        workspace_id: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<(), CoreError> {
        let color = icon_color.map(|c| c.to_lowercase());
        self.api
            .set_workspace_icon(&workspace_id, icon.as_deref(), color.as_deref())?;
        self.edit_cached_looks(|l| {
            l.looks.retain(|x| x.workspace_id != workspace_id);
            l.looks.push(WorkspaceLook {
                workspace_id,
                icon,
                icon_color: color,
            });
        });
        Ok(())
    }

    /// Keep the account's workspace order (ids, every device shows it); answers it as saved.
    pub fn set_workspace_order(&self, order: Vec<String>) -> Result<Vec<String>, CoreError> {
        let saved = self.api.set_workspace_order(&order)?;
        let o = saved.clone();
        self.edit_cached_looks(|l| l.order = Some(o));
        Ok(saved)
    }

    /// Ask to open a notebook, by its id or the id of one of its pages (a link you can't open).
    /// `role`: view, edit or manage (none: let the decider pick); `message` up to 500 characters.
    /// 404 when the notebook isn't in one of your workspaces, 409 `has_access`, 429
    /// `recently_declined` / `rate_limited`.
    pub fn request_access(
        &self,
        notebook_id: Option<String>,
        page_id: Option<String>,
        role: Option<String>,
        message: Option<String>,
    ) -> Result<AccessRequest, CoreError> {
        Ok(request(self.api.request_access(
            notebook_id.as_deref(),
            page_id.as_deref(),
            role.as_deref(),
            message.as_deref().filter(|m| !m.trim().is_empty()),
        )?))
    }

    /// Requests you can decide (pending) and your own recent ones.
    pub fn access_requests(&self) -> Result<AccessRequests, CoreError> {
        let l = self.api.access_requests()?;
        Ok(AccessRequests {
            incoming: l.incoming.into_iter().map(request).collect(),
            outgoing: l.outgoing.into_iter().map(request).collect(),
        })
    }

    /// One request (its requester or someone who can decide it; else 404).
    pub fn access_request(&self, request_id: String) -> Result<AccessRequest, CoreError> {
        Ok(request(self.api.access_request(&request_id)?))
    }

    /// Approve with view, edit or manage (a better grant they already have is kept). 409
    /// `not_member` when they left the workspace, `already_decided` when settled.
    pub fn approve_access_request(
        &self,
        request_id: String,
        role: String,
    ) -> Result<AccessRequest, CoreError> {
        Ok(request(
            self.api.approve_access_request(&request_id, &role)?,
        ))
    }

    /// Decline (the requester is told).
    pub fn decline_access_request(&self, request_id: String) -> Result<AccessRequest, CoreError> {
        Ok(request(self.api.decline_access_request(&request_id)?))
    }

    /// Withdraw your own pending request.
    pub fn withdraw_access_request(&self, request_id: String) -> Result<(), CoreError> {
        Ok(self.api.withdraw_access_request(&request_id)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_kinds() {
        assert_eq!(
            workspace_icon_kind(None),
            WorkspaceIconKind::Preset {
                id: "folder".into()
            }
        );
        assert_eq!(
            workspace_icon_kind(Some("church".into())),
            WorkspaceIconKind::Preset {
                id: "church".into()
            }
        );
        assert_eq!(
            workspace_icon_kind(Some("rocket".into())),
            WorkspaceIconKind::Preset {
                id: "folder".into()
            }
        );
        assert_eq!(
            workspace_icon_kind(Some("emoji:🎸".into())),
            WorkspaceIconKind::Emoji {
                emoji: "🎸".into()
            }
        );
        assert_eq!(
            workspace_icon_kind(Some("emoji:".into())),
            WorkspaceIconKind::Preset {
                id: "folder".into()
            }
        );
    }

    #[test]
    fn ordering() {
        let ids = vec!["a".to_string(), "b".into(), "c".into(), "d".into()];
        assert_eq!(order_workspaces(ids.clone(), None), ids);
        assert_eq!(
            order_workspaces(ids, Some(vec!["c".into(), "x".into(), "a".into()])),
            vec!["c", "a", "b", "d"]
        );
    }

    #[test]
    fn decodes_requests_and_looks() {
        let r: api::AccessRequestRow = serde_json::from_str(
            r#"{"id":"r1","notebookId":"n1","notebookName":"Plans","notebookColor":null,
            "workspaceId":"w1","workspaceName":"Work","requesterId":"u2","requesterName":"Al",
            "role":"edit","message":"","status":"pending","decidedBy":null,"decidedByName":null,
            "createdAt":"2026-12-01T00:00:00Z","decidedAt":null,"canDecide":true,"mine":false}"#,
        )
        .unwrap();
        let r = request(r);
        assert!(r.can_decide && !r.deduped);
        assert_eq!(r.role.as_deref(), Some("edit"));
        let t: api::TreeLooks = serde_json::from_str(
            r##"{"defaultWorkspaceId":"w1","workspaceOrder":["w2","w1"],"workspaces":[
            {"id":"w1","name":"A","icon":"home","iconColor":"#10b981","notebooks":[]},
            {"id":"w2","name":"B"}],"sections":[],"pages":[]}"##,
        )
        .unwrap();
        assert_eq!(t.workspace_order.unwrap(), vec!["w2", "w1"]);
        assert_eq!(look(t.workspaces[1].clone()).icon, None);
        assert_eq!(t.workspaces[0].icon_color.as_deref(), Some("#10b981"));
    }
}
