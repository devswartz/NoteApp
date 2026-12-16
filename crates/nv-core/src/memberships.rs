//! Who manages a workspace's members, and the identity-core path (ADR-081; Notivelo change spec
//! §4, §5; core orgs contract v0.5 §14.3, §15.3).
//!
//! The existing calls (`invite_member`, `resend_invite`, `revoke_invite`, `set_member_role`,
//! `remove_member`, `leave_workspace`, `rename_workspace`, `workspace_people`) keep their
//! signatures. Each asks `nv_api::Client::membership_path` which way to go:
//!
//! * **Server** (`GET /api/auth/config` has no `membershipAuthority: "core"`: every server today,
//!   and `WORKSPACE_AUTHORITY=local`): our server's routes, exactly as before.
//! * **Core**: the identity core's `/v1` with this sign-in's user-bound token (`nv_api::core_orgs`).
//!   The org id, the org's version and each member's `sub` and version come from our server's
//!   lists (`GET /workspaces`, `GET /workspaces/:id/members`), read fresh before each write. After
//!   a write our server learns of it from the core (webhooks); the app reads the member list again
//!   as it does today.
//! * **Unavailable**: the core is the authority but this session can't reach it (a password
//!   sign-in): every change fails with a sentence (`core_sign_in_required`) instead of failing
//!   silently.
//!
//! In member lists, someone the core lists without a Notivelo account has an empty `email`, the
//! core's display name (or "Member") as `name`, and their core account id as `id` (stable, and
//! what role changes and removals take). Such people can't be assigned tasks or shared with
//! (`members()` leaves them out).
//!
//! Q7: only owners give or take `admin` and `owner` (the core enforces it; `membership_policy`
//! tells the apps which roles to offer). Personal workspaces have no invitations, role changes or
//! leaving.

use nv_api as api;
use nv_api::core_orgs::MembershipPath;

use crate::{Core, CoreError, WorkspaceMember};

/// What the member screens should offer for one workspace (`membership_policy`).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct MembershipPolicy {
    /// "server" (our server manages members, as before) or "core" (the identity core does; the
    /// app writes there directly).
    pub authority: String,
    /// Your role here: owner, admin, member or viewer.
    pub my_role: String,
    /// A personal workspace: no invites, no role changes, no leaving (offer "create a team
    /// workspace" instead).
    pub personal: bool,
    /// Show "Invite".
    pub can_invite: bool,
    /// The roles you may give when inviting or changing someone's role, in menu order. Only
    /// owners get admin and owner (Q7); empty when you can't change roles.
    pub assignable_roles: Vec<String>,
    /// Show "Leave workspace".
    pub can_leave: bool,
    /// Show rename.
    pub can_rename: bool,
    /// When set, membership changes can't be made from this sign-in: show this sentence where the
    /// actions would be (e.g. a password sign-in while the identity core manages members).
    pub blocked_reason: Option<String>,
    /// `blocked_reason`'s code: `core_sign_in_required`, `manage_on_web`.
    pub blocked_code: Option<String>,
}

/// A workspace this device no longer has (left, removed by someone else, or deleted; change spec
/// §5): its stored notebooks, pages, tasks and queued changes are gone. Show "You no longer have
/// access to “name”." and, when `dropped_changes` > 0, that that many unsent changes were
/// discarded.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct RemovedWorkspaceNotice {
    pub workspace_id: String,
    /// As last stored; empty when unknown.
    pub name: String,
    pub dropped_changes: u32,
}

/// The core's sentence for a refused change, as a `CoreError`.
fn refusal(status: u16, message: &str, code: &str) -> CoreError {
    CoreError::Server {
        status,
        message: message.to_string(),
        code: Some(code.to_string()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Route {
    Server,
    Core,
}

/// Our server refused a membership change because the identity core manages members now.
fn is_authority_refusal(e: &api::ApiError) -> bool {
    matches!(e, api::ApiError::Http { status: 409, code: Some(c), .. }
        if api::core_orgs::AUTHORITY_CODES.contains(&c.as_str()))
}

/// Roles an owner or admin may give (Q7: admin and owner only by owners).
fn assignable(my_role: &str, personal: bool) -> Vec<String> {
    if personal {
        return vec![];
    }
    let roles: &[&str] = match my_role {
        "owner" => &["owner", "admin", "member", "viewer"],
        "admin" => &["member", "viewer"],
        _ => &[],
    };
    roles.iter().map(|r| r.to_string()).collect()
}

/// A member's id in the lists the apps get: their user id, or for someone without a Notivelo
/// account their core `sub`, or (a server that lists neither) a placeholder no write accepts.
fn listed_id(m: &api::Member, info: &api::MemberOrgInfo, index: usize) -> String {
    if !m.id.is_empty() {
        return m.id.clone();
    }
    info.sub
        .clone()
        .unwrap_or_else(|| format!("no-account-{index}"))
}

impl Core {
    /// Read the workspace list and store it (best effort). Workspaces it no longer lists are
    /// purged from the store with a notice (`take_removed_workspaces`).
    pub(crate) fn store_fresh_workspaces(&self) {
        if let (Some(store), Ok(ws)) = (&self.store, self.api.workspaces()) {
            let _ = store.put_workspaces(&ws);
        }
    }

    /// No notice for a workspace this device itself left or deleted.
    pub(crate) fn dismiss_removed(&self, workspace_id: &str) {
        if let Some(store) = &self.store {
            let _ = store.dismiss_removed_workspace(workspace_id);
        }
    }

    /// Which way membership changes go, from what is known without a request: the server's
    /// config as last read (`membership_policy` reads it), else our server (every server before
    /// core-org-authority; a server where the core manages members refuses with an authority code
    /// and `route_write` switches).
    pub(crate) fn known_route(&self) -> Result<Route, CoreError> {
        Self::route_of(
            self.api
                .known_membership_path()
                .unwrap_or(MembershipPath::Server),
        )
    }

    fn route_of(p: MembershipPath) -> Result<Route, CoreError> {
        match p {
            MembershipPath::Server => Ok(Route::Server),
            MembershipPath::Core => Ok(Route::Core),
            MembershipPath::Unavailable { message, code } => Err(refusal(409, &message, &code)),
        }
    }

    /// Run a membership change the way it goes now: on our server, or at the core. When our
    /// server refuses because the core manages members (409 with an authority code), the
    /// server's config is read again and the change goes to the core (or fails with the
    /// sentence for this sign-in).
    pub(crate) fn route_write<T>(
        &self,
        server: impl FnOnce() -> Result<T, api::ApiError>,
        core: impl FnOnce() -> Result<T, CoreError>,
    ) -> Result<T, CoreError> {
        match self.known_route()? {
            Route::Core => core(),
            Route::Server => match server() {
                Err(e) if is_authority_refusal(&e) => {
                    self.api.forget_auth_config();
                    match Self::route_of(self.api.membership_path()?)? {
                        Route::Core => core(),
                        Route::Server => Err(e.into()),
                    }
                }
                r => r.map_err(CoreError::from),
            },
        }
    }

    /// The workspace's core org (fresh from `GET /workspaces`).
    fn org_of(&self, workspace_id: &str) -> Result<api::WorkspaceOrg, CoreError> {
        self.api
            .workspace_orgs()?
            .into_iter()
            .find(|w| w.id == workspace_id)
            .ok_or_else(|| refusal(404, "This workspace is no longer available.", "not_found"))
    }

    fn personal_refusal() -> CoreError {
        refusal(
            409,
            "This is a personal workspace, so it has no other members. Create a team workspace to work with others.",
            "personal_org",
        )
    }

    /// The member with this listed id (user id or core `sub`), with their core `sub` and version.
    fn roster_entry(
        &self,
        workspace_id: &str,
        member_id: &str,
    ) -> Result<(api::Member, api::MemberOrgInfo), CoreError> {
        let r = self.api.member_roster(workspace_id)?;
        r.list
            .members
            .into_iter()
            .zip(r.info)
            .enumerate()
            .find(|(i, (m, info))| listed_id(m, info, *i) == member_id)
            .map(|(_, e)| e)
            .ok_or_else(|| {
                refusal(
                    404,
                    "That person is no longer a member of this workspace. Reload the list.",
                    "not_found",
                )
            })
    }

    fn sub_of(info: &api::MemberOrgInfo) -> Result<String, CoreError> {
        info.sub.clone().ok_or_else(|| {
            refusal(
                409,
                "This person can't be changed from the app yet. Use the Notivelo web app.",
                "manage_on_web",
            )
        })
    }

    /// The web address of a workspace (the core's invitation sends the invitee back there).
    fn workspace_web_url(&self, workspace_id: &str) -> String {
        format!(
            "{}/w/{}",
            self.api.base_url(),
            api::encode_component(workspace_id)
        )
    }

    // ───────── The core path of the existing calls (sharing.rs, workspace_admin.rs) ─────────

    /// The member list (with people the core lists without a Notivelo account); the invites
    /// from the core when `core_invites`, else our server's.
    pub(crate) fn people(
        &self,
        workspace_id: &str,
        core_invites: bool,
    ) -> Result<(Vec<WorkspaceMember>, Vec<crate::sharing::PendingInvite>), CoreError> {
        let r = self.api.member_roster(workspace_id)?;
        let members = r
            .list
            .members
            .iter()
            .zip(&r.info)
            .enumerate()
            .map(|(i, (m, info))| WorkspaceMember {
                id: listed_id(m, info, i),
                name: m.name.clone(),
                email: m.email.clone(),
                color: m.color.clone(),
                role: m.role.clone(),
            })
            .collect();
        // Pending invitations live at the core (owners and admins); our server's list is the
        // fallback when the core can't be asked (it's then at most stale).
        let me = self.api.user().map(|u| u.id);
        let mine = r
            .list
            .members
            .iter()
            .find(|m| Some(&m.id) == me.as_ref())
            .map(|m| m.role.clone())
            .unwrap_or_default();
        let from_core = if !core_invites {
            None
        } else if mine == "owner" || mine == "admin" {
            self.org_of(workspace_id)
                .ok()
                .and_then(|o| self.api.core_invitations(&o.org_id()).ok())
        } else {
            Some(vec![])
        };
        let invites = match from_core {
            Some(list) => list
                .into_iter()
                .map(|i| crate::sharing::PendingInvite {
                    email: i.email,
                    role: i.role,
                    invited_by: None,
                    created_at: i.created_at,
                    expires_at: i.expires_at,
                })
                .collect(),
            None => r
                .list
                .invites
                .into_iter()
                .map(crate::sharing::invite)
                .collect(),
        };
        Ok((members, invites))
    }

    pub(crate) fn core_invite(
        &self,
        workspace_id: &str,
        email: &str,
        role: Option<&str>,
    ) -> Result<crate::sharing::InviteResult, CoreError> {
        let org = self.org_of(workspace_id)?;
        if org.is_personal() {
            return Err(Self::personal_refusal());
        }
        self.api.core_invite(
            &org.org_id(),
            email,
            role.unwrap_or("member"),
            &self.workspace_web_url(workspace_id),
        )?;
        // The core sends the email; there is no link to hand over.
        Ok(crate::sharing::InviteResult {
            status: "invited".into(),
            emailed: true,
            invite_url: None,
        })
    }

    fn find_invitation(
        &self,
        org: &str,
        email: &str,
    ) -> Result<Option<api::CoreInvitation>, CoreError> {
        let want = email.trim().to_lowercase();
        Ok(self
            .api
            .core_invitations(org)?
            .into_iter()
            .find(|i| i.email.trim().to_lowercase() == want))
    }

    /// Resend = take back the pending invitation and send a new one (contract: no resend call).
    pub(crate) fn core_resend(
        &self,
        workspace_id: &str,
        email: &str,
    ) -> Result<crate::sharing::InviteResult, CoreError> {
        let org = self.org_of(workspace_id)?;
        let org_id = org.org_id();
        let role = match self.find_invitation(&org_id, email)? {
            Some(i) => {
                self.api.core_revoke_invitation(&org_id, &i.id)?;
                i.role
            }
            None => "member".into(),
        };
        self.core_invite(workspace_id, email, Some(&role))
    }

    pub(crate) fn core_revoke(&self, workspace_id: &str, email: &str) -> Result<(), CoreError> {
        let org = self.org_of(workspace_id)?;
        let org_id = org.org_id();
        if let Some(i) = self.find_invitation(&org_id, email)? {
            self.api.core_revoke_invitation(&org_id, &i.id)?;
        }
        Ok(())
    }

    pub(crate) fn core_set_role(
        &self,
        workspace_id: &str,
        member_id: &str,
        role: &str,
    ) -> Result<(), CoreError> {
        let org = self.org_of(workspace_id)?;
        if org.is_personal() {
            return Err(Self::personal_refusal());
        }
        let (_, info) = self.roster_entry(workspace_id, member_id)?;
        let sub = Self::sub_of(&info)?;
        self.api
            .core_set_member_role(&org.org_id(), &sub, info.membership_version, role)?;
        Ok(())
    }

    pub(crate) fn core_remove(&self, workspace_id: &str, member_id: &str) -> Result<(), CoreError> {
        let org = self.org_of(workspace_id)?;
        let (m, info) = self.roster_entry(workspace_id, member_id)?;
        if self
            .api
            .user()
            .is_some_and(|u| !m.id.is_empty() && u.id == m.id)
        {
            if org.is_personal() {
                return Err(Self::personal_refusal());
            }
            self.api
                .core_leave(&org.org_id(), info.membership_version)?;
            return Ok(());
        }
        let sub = Self::sub_of(&info)?;
        self.api
            .core_remove_member(&org.org_id(), &sub, info.membership_version)?;
        Ok(())
    }

    pub(crate) fn core_leave(&self, workspace_id: &str) -> Result<(), CoreError> {
        let me = self.api.user().map(|u| u.id).ok_or(CoreError::SignedOut)?;
        self.core_remove(workspace_id, &me)
    }

    pub(crate) fn core_rename(&self, workspace_id: &str, name: &str) -> Result<(), CoreError> {
        let org = self.org_of(workspace_id)?;
        self.api
            .core_rename_org(&org.org_id(), org.org_version, name.trim())?;
        Ok(())
    }
}

#[uniffi::export]
impl Core {
    /// Workspaces dropped from this device since the last call because the server no longer
    /// lists them (you were removed, or the workspace was deleted), oldest first; each is
    /// returned once. Workspaces you left or deleted from this device are not included. Local.
    pub fn take_removed_workspaces(&self) -> Vec<RemovedWorkspaceNotice> {
        self.store
            .as_ref()
            .and_then(|s| s.take_removed_workspaces().ok())
            .unwrap_or_default()
            .into_iter()
            .map(|r| RemovedWorkspaceNotice {
                workspace_id: r.id,
                name: r.name,
                dropped_changes: r.dropped_changes,
            })
            .collect()
    }

    /// What the member screens should offer for this workspace: who manages members (our server
    /// or the identity core), your role, whether it is personal, and which roles you may give
    /// (only owners give admin and owner). Online only.
    pub fn membership_policy(&self, workspace_id: String) -> Result<MembershipPolicy, CoreError> {
        let path = self.api.membership_path()?;
        let org = self.org_of(&workspace_id)?;
        let personal = org.is_personal();
        let manager = org.role == "owner" || org.role == "admin";
        let (authority, blocked) = match path {
            MembershipPath::Server => ("server", None),
            MembershipPath::Core => ("core", None),
            MembershipPath::Unavailable { message, code } => ("core", Some((message, code))),
        };
        Ok(MembershipPolicy {
            authority: authority.into(),
            can_invite: manager && !personal,
            assignable_roles: assignable(&org.role, personal),
            can_leave: !personal,
            can_rename: manager,
            personal,
            my_role: org.role,
            blocked_reason: blocked.as_ref().map(|b| b.0.clone()),
            blocked_code: blocked.map(|b| b.1),
        })
    }

    /// Hand the workspace to another member (owners): they become an owner and you stay as
    /// `keep_as` (admin, member or viewer). With the identity core this is its
    /// transfer-ownership call; on our own server it makes them an owner and changes your role.
    pub fn transfer_workspace_ownership(
        &self,
        workspace_id: String,
        member_id: String,
        keep_as: String,
    ) -> Result<(), CoreError> {
        let me = self.api.user().map(|u| u.id).ok_or(CoreError::SignedOut)?;
        self.route_write(
            || {
                self.api
                    .set_member_role(&workspace_id, &member_id, "owner")?;
                self.api.set_member_role(&workspace_id, &me, &keep_as)
            },
            || {
                let org = self.org_of(&workspace_id)?;
                let (_, info) = self.roster_entry(&workspace_id, &member_id)?;
                let sub = Self::sub_of(&info)?;
                Ok(self
                    .api
                    .core_transfer_ownership(&org.org_id(), &sub, &keep_as)?)
            },
        )?;
        self.store_fresh_workspaces();
        Ok(())
    }
}
