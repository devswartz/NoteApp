//! Teams and notebooks on a workspace invite (parity gap 53; the web's invite form in
//! `src/components/sharing/MembersPanel.tsx`, `WorkspaceInviteInput` in `shared/types.ts`, and
//! `inviteGrants` in `server/routes/workspaces.ts`): the person joins the picked Teams and gets
//! the picked notebooks, at once when they have an account, else when they accept the invite.
//!
//! Only where our server takes the invite. When the identity core manages members the apps
//! invite at the core, which keeps no Teams or notebooks for an invitation (the web's server
//! stores them beside the core's invitation; there is no call for an app to do that), so
//! `invite_extras` offers nothing there and `invite_member_with` refuses to drop what was picked.

use nv_api::core_orgs::MembershipPath;

use crate::sharing::InviteResult;
use crate::{Core, CoreError, GrantRole, TaskTeam};

/// A notebook the inviter may give with an invite (one they manage).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct InviteNotebookChoice {
    pub id: String,
    pub name: String,
}

/// What the invite form offers beside email and role: empty lists mean "don't show that picker".
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct InviteExtras {
    /// The workspace's Teams (subteams too), in the server's order: "Add to Teams".
    pub teams: Vec<TaskTeam>,
    /// The workspace's notebooks the caller manages, in tree order: "Give notebooks".
    pub notebooks: Vec<InviteNotebookChoice>,
}

/// A notebook to give with an invite, and the access to it.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct InviteNotebook {
    pub id: String,
    pub role: GrantRole,
}

#[uniffi::export]
impl Core {
    /// The Teams and notebooks an invite to this workspace can carry, for the invite form's two
    /// pickers (shown to whoever sees the form: owners and admins). Both lists are empty when
    /// the server has no unified workspaces, or when the identity core manages members (see the
    /// module docs). Online only.
    pub fn invite_extras(&self, workspace_id: String) -> Result<InviteExtras, CoreError> {
        let none = InviteExtras {
            teams: vec![],
            notebooks: vec![],
        };
        if !self.unified() || self.api.membership_path()? != MembershipPath::Server {
            return Ok(none);
        }
        let teams = self.teams(workspace_id.clone())?;
        let notebooks = self
            .api
            .unified_tree()?
            .workspaces
            .into_iter()
            .find(|w| w.id == workspace_id)
            .map(|w| w.notebooks)
            .unwrap_or_default()
            .into_iter()
            .filter(|n| n.my_role == "manage")
            .map(|n| InviteNotebookChoice {
                id: n.notebook.id,
                name: n.notebook.name,
            })
            .collect();
        Ok(InviteExtras { teams, notebooks })
    }

    /// `invite_member`, also naming Teams to add the person to and notebooks to give them
    /// (`team_ids` and `notebooks` from `invite_extras`; both empty: exactly `invite_member`).
    /// 400: a Team or notebook is not in this workspace, or a notebook holds a locked page;
    /// 403: a notebook the caller does not manage. When the identity core manages members and
    /// something was picked: 409 `invite_extras_unavailable`, and nobody is invited.
    pub fn invite_member_with(
        &self,
        workspace_id: String,
        email: String,
        role: Option<String>,
        team_ids: Vec<String>,
        notebooks: Vec<InviteNotebook>,
    ) -> Result<InviteResult, CoreError> {
        if team_ids.is_empty() && notebooks.is_empty() {
            return self.invite_member(workspace_id, email, role);
        }
        let gives: Vec<(String, &str)> = notebooks
            .iter()
            .map(|n| (n.id.clone(), n.role.as_str()))
            .collect();
        self.route_write(
            || {
                self.api
                    .invite_member_with(&workspace_id, &email, role.as_deref(), &team_ids, &gives)
                    .map(crate::sharing::invite_result)
            },
            || {
                Err(CoreError::Server {
                    status: 409,
                    message: "Teams and notebooks can’t be added to an invite from this app yet. Invite them without, then add them once they have joined.".into(),
                    code: Some("invite_extras_unavailable".into()),
                })
            },
        )
    }
}
