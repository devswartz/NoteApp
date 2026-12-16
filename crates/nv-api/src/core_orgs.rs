//! Membership management at the identity core (ADR-081, core orgs contract v0.5 §14.3, §15.3;
//! Notivelo change spec §4).
//!
//! When the server says the core is the authority for workspaces (`GET /api/auth/config`
//! `membershipAuthority: "core"`), invites, role changes, removals, leaving and renames go to the
//! core's `/v1` directly with a **user-bound** token, never through our server:
//!
//! * **Token.** The sign-in named both resources (our API and `<core>/v1`) and the scope
//!   `core:orgs.manage` (`oidc.rs`). A refresh with `resource=<core>/v1` gives a `/v1` token
//!   (`aud` = `<core>/v1`, at most 300 s). It is held in memory only and reused until 30 s before it
//!   expires. The refresh runs under the same lock as every other refresh (`Client::refreshing`):
//!   one refresh token, rotated on every use, serves both resources, so two refreshes must never
//!   overlap. The rotated refresh token goes to `on_rotated` (the keychain) before anything else.
//! * **Old sessions.** A sign-in made before the core resource was added gets `invalid_target`:
//!   the session is kept, and the call fails with code `core_reauth_required` (the app offers
//!   "Sign in with …" once). A password session can't reach the core at all:
//!   `core_sign_in_required`, with a sentence.
//! * **Writes.** Every `POST`/`PATCH`/`DELETE` carries an `Idempotency-Key`. The key belongs to the
//!   user's action: a network error, `429`, `503` or `5xx` leaves the outcome unknown, so the same
//!   request (same method, path, body and version) sent again within an hour reuses the key and
//!   the core replays its first answer instead of acting twice. `PATCH`/`DELETE` of an org or a
//!   membership carry `If-Match: "<version>"` (from our server's lists).
//! * **Errors** become full sentences with the core's code (`forbidden_role`, `last_owner`,
//!   `already_member`, `personal_org`, `invitation_used`, `invitation_expired`,
//!   `version_conflict`, `rate_limited`, `unavailable`, …): see `core_error`.
//! * Sign-out revokes the refresh token at the core (`oidc_logout`) and drops the `/v1` token.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::oidc::{form, http_error, AuthConfig, OIDC_PREFIX};
use crate::{encode_component, ApiError, Client, Member, MemberList, PendingInvite};

/// A request to the core's `/v1`. `Debug` hides the token and the body.
#[derive(Clone, PartialEq)]
pub struct CoreRequest {
    pub method: &'static str,
    pub url: String,
    pub bearer: String,
    pub body: Option<String>,
    /// `Idempotency-Key`, `If-Match`.
    pub headers: Vec<(String, String)>,
}

impl std::fmt::Debug for CoreRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CoreRequest")
            .field("method", &self.method)
            .field("url", &self.url)
            .field("bearer", &"<hidden>")
            .field(
                "body",
                &self.body.as_ref().map(|b| format!("<{} bytes>", b.len())),
            )
            .field("headers", &self.headers)
            .finish()
    }
}

impl CoreRequest {
    /// A header's value (tests).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

/// The core's answer.
#[derive(Debug, Clone, PartialEq)]
pub struct CoreReply {
    pub status: u16,
    pub body: String,
    /// `Retry-After` in seconds (429, 503).
    pub retry_after: Option<u64>,
    pub request_id: Option<String>,
}

/// A pending invitation at the core (`GET`/`POST /v1/orgs/{org}/invitations`).
#[derive(Debug, Clone, PartialEq)]
pub struct CoreInvitation {
    /// The invitation's id (`DELETE …/invitations/{id}`).
    pub id: String,
    pub email: String,
    /// The Notivelo role it gives (owner, admin, member, viewer).
    pub role: String,
    pub expires_at: Option<String>,
    pub created_at: Option<String>,
}

/// A workspace's identity-core organization, as our server lists it (`GET /workspaces`).
#[derive(Debug, Clone, PartialEq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceOrg {
    pub id: String,
    /// The core org id. Absent on servers before core-org-authority: see `org_id()`.
    #[serde(default)]
    pub org_id: Option<String>,
    /// The org's version, for `If-Match` on a rename.
    #[serde(default)]
    pub org_version: Option<u64>,
    /// `personal` or `team` (absent: not known).
    #[serde(default)]
    pub kind: Option<String>,
    /// The same as `kind: "personal"`, as some servers name it.
    #[serde(default)]
    pub personal: Option<bool>,
    #[serde(default)]
    pub role: String,
}

impl WorkspaceOrg {
    /// The core org id to call. TODO(core-org-authority): servers that don't list `orgId` yet get
    /// the workspace id, which is the org id of every team workspace (kept ids, change spec §1);
    /// a personal workspace's org id differs and the core answers 404 there until the server
    /// lists `orgId`.
    pub fn org_id(&self) -> String {
        self.org_id.clone().unwrap_or_else(|| self.id.clone())
    }

    pub fn is_personal(&self) -> bool {
        self.personal == Some(true) || self.kind.as_deref() == Some("personal")
    }
}

/// What the core needs about one listed member (in the order of `Roster::list.members`).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct MemberOrgInfo {
    /// Their Notivelo user id; none for someone in the org without a Notivelo account yet.
    pub user_id: Option<String>,
    /// Their core account id (`sub`). Servers that don't list it: the user id, which is the
    /// `sub` of every imported account (change spec §1).
    pub sub: Option<String>,
    /// For `If-Match` on a role change or removal.
    pub membership_version: Option<u64>,
}

/// GET /workspaces/:id/members with what the core needs about each member.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Roster {
    pub list: MemberList,
    pub info: Vec<MemberOrgInfo>,
}

/// Codes with which our server refuses a membership change because the identity core manages
/// members now (`WORKSPACE_AUTHORITY=core`): the app then asks `/api/auth/config` and goes to the
/// core.
pub const AUTHORITY_CODES: [&str; 4] = [
    "manage_on_web",
    "manage_at_core",
    "membership_authority_core",
    "core_authority",
];

/// Which way membership changes go (`Client::membership_path`).
#[derive(Debug, Clone, PartialEq)]
pub enum MembershipPath {
    /// Our server's routes, as before (`WORKSPACE_AUTHORITY=local`, and every older server).
    Server,
    /// The identity core's `/v1`, with this session's user-bound token.
    Core,
    /// The core is the authority, but this session can't reach it (a password sign-in, or no
    /// core resource advertised): the sentence to show.
    Unavailable { message: String, code: String },
}

/// Notivelo role → core `org_role` (change spec §3.1).
pub fn core_role(role: &str) -> &'static str {
    match role {
        "owner" => "owner",
        "admin" => "admin",
        "viewer" | "guest" => "guest",
        _ => "member",
    }
}

/// Core `org_role` → Notivelo role; unknown values are the least privilege (§8).
pub fn notivelo_role(org_role: &str) -> &'static str {
    match org_role {
        "owner" => "owner",
        "admin" => "admin",
        "member" => "member",
        _ => "viewer",
    }
}

/// A `/v1` token is reused until this long before it expires.
const TOKEN_MARGIN: Duration = Duration::from_secs(30);
/// A native `/v1` token's lifetime when the core doesn't say (ADR-081: at most 300 s).
const DEFAULT_TOKEN_LIFE: u64 = 300;
/// An action whose outcome is unknown keeps its `Idempotency-Key` this long (the core keeps
/// keys 24 h).
const KEY_LIFE: Duration = Duration::from_secs(3600);
/// `/api/auth/config` is read again after this long.
const CONFIG_LIFE: Duration = Duration::from_secs(300);

#[derive(Default)]
pub(crate) struct CoreOrgsState {
    /// The `/v1` access token and when it expires. Memory only.
    token: Mutex<Option<(String, Instant)>>,
    /// Request fingerprint → (Idempotency-Key, when made) for actions with an unknown outcome.
    keys: Mutex<HashMap<String, (String, Instant)>>,
    config: Mutex<Option<(AuthConfig, Instant)>>,
}

const REAUTH: &str = "core_reauth_required";
const SIGN_IN: &str = "core_sign_in_required";

fn reauth_error(name: &str) -> ApiError {
    http_error(
        401,
        &format!(
            "Sign in again with {name} to manage members: this sign-in was made before member management moved there."
        ),
        Some(REAUTH),
    )
}

/// A UUID v4, for `Idempotency-Key: notivelo-native:<uuid>`.
fn uuid_v4() -> Result<String, ApiError> {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 16];
    ring::rand::SystemRandom::new()
        .fill(&mut b)
        .map_err(|_| ApiError::Decode("no randomness".into()))?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    ))
}

/// The core's refusal as a sentence with its code (change spec §4, "Errors").
pub fn core_error(r: &CoreReply) -> ApiError {
    let v: Value = serde_json::from_str(&r.body).unwrap_or(Value::Null);
    let code = v["code"].as_str().unwrap_or("").to_string();
    let request_id = v["request_id"]
        .as_str()
        .map(String::from)
        .or_else(|| r.request_id.clone());
    let msg: String = match (r.status, code.as_str()) {
        (403, "forbidden_role") => {
            "Only an owner can do that in this workspace. Ask an owner.".into()
        }
        (403, "invitation_email_mismatch") => {
            "This invitation was sent to a different email address.".into()
        }
        (409, "last_owner") => {
            "A workspace needs at least one owner. Make someone else an owner first.".into()
        }
        (409, "already_member") => "That person is already a member of this workspace.".into(),
        (409, "personal_org") => {
            "This is a personal workspace, so it has no other members. Create a team workspace to work with others.".into()
        }
        (409, "invitation_used") => {
            "That invitation has already been accepted or taken back.".into()
        }
        (409, "org_not_active") => {
            "This workspace is closing or closed, so its members can't change.".into()
        }
        (410, _) => "That invitation has expired. Send a new one.".into(),
        (412, _) => "Someone else changed this just now. Reload and try again.".into(),
        (404, _) => {
            "This workspace or person wasn't found for member management. Reload and try again."
                .into()
        }
        (429, _) | (503, _) => {
            let wait = r
                .retry_after
                .map(|s| format!(" in {} seconds", s.max(1)))
                .unwrap_or_else(|| " in a minute".into());
            format!("Membership changes are unavailable right now. Try again{wait}.")
        }
        (400, _) | (422, _) => {
            let field = v["errors"][0]["path"].as_str().unwrap_or("");
            if field.contains("email") || code == "invalid_email" {
                "Enter a valid email address.".into()
            } else if code == "foreign_app_role" {
                "That role can't be given here.".into()
            } else {
                format!(
                    "The membership change was refused: {}.",
                    v["title"]
                        .as_str()
                        .or(v["detail"].as_str())
                        .unwrap_or("invalid request")
                        .trim_end_matches('.')
                )
            }
        }
        (428, _) => "Membership change failed (the app sent no version). Reload and try again."
            .into(),
        (s, _) if s >= 500 => {
            "Membership changes are unavailable right now. Try again in a minute.".into()
        }
        (s, _) => format!("The membership change was refused ({s})."),
    };
    let code = if code.is_empty() {
        match r.status {
            412 => "version_conflict".to_string(),
            429 => "rate_limited".to_string(),
            s if s >= 500 => "unavailable".to_string(),
            _ => String::new(),
        }
    } else {
        code
    };
    ApiError::Http {
        status: r.status,
        message: msg,
        code: Some(code).filter(|c| !c.is_empty()),
        request_id,
    }
}

fn opt_str(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(String::from)
}

fn invitation(v: &Value) -> Option<CoreInvitation> {
    Some(CoreInvitation {
        id: opt_str(&v["id"])?,
        email: v["email"].as_str().unwrap_or_default().to_string(),
        role: notivelo_role(v["org_role"].as_str().unwrap_or("member")).to_string(),
        expires_at: opt_str(&v["expires_at"]),
        created_at: opt_str(&v["created_at"]),
    })
}

/// One member of `GET /workspaces/:id/members`, as either server shape: today's
/// `{ id, email, name, color, role }`, or a core member without a Notivelo account
/// (`id`/`userId` null, `email` null or absent, `name`/`displayName` from the core).
fn roster_member(v: &Value) -> (Member, MemberOrgInfo) {
    let user_id = opt_str(&v["id"]).or_else(|| opt_str(&v["userId"]));
    let sub = opt_str(&v["sub"]).or_else(|| user_id.clone());
    let name = opt_str(&v["name"])
        .or_else(|| opt_str(&v["displayName"]))
        .unwrap_or_else(|| "Member".into());
    let member = Member {
        id: user_id.clone().unwrap_or_default(),
        email: opt_str(&v["email"]).unwrap_or_default(),
        name,
        color: opt_str(&v["color"]).unwrap_or_else(|| "#9ca3af".into()),
        role: opt_str(&v["role"]).unwrap_or_else(|| "member".into()),
    };
    let info = MemberOrgInfo {
        user_id,
        sub,
        membership_version: v["membershipVersion"]
            .as_u64()
            .or_else(|| v["membership_version"].as_u64()),
    };
    (member, info)
}

impl Client {
    /// `/api/auth/config`, read at most every 5 minutes.
    fn auth_config_cached(&self) -> Result<AuthConfig, ApiError> {
        if let Some((c, at)) = self.oidc.orgs.config.lock().unwrap().clone() {
            if at.elapsed() < CONFIG_LIFE {
                return Ok(c);
            }
        }
        let c = self.auth_config()?;
        *self.oidc.orgs.config.lock().unwrap() = Some((c.clone(), Instant::now()));
        Ok(c)
    }

    /// Which way membership changes go for this server and session (see the module docs).
    /// Reads `/api/auth/config` when it hasn't in the last 5 minutes.
    pub fn membership_path(&self) -> Result<MembershipPath, ApiError> {
        let cfg = self.auth_config_cached()?;
        Ok(self.path_from(&cfg))
    }

    /// As `membership_path`, from what was last read (no request); none when nothing was read in
    /// the last 5 minutes.
    pub fn known_membership_path(&self) -> Option<MembershipPath> {
        let (cfg, at) = self.oidc.orgs.config.lock().unwrap().clone()?;
        (at.elapsed() < CONFIG_LIFE).then(|| self.path_from(&cfg))
    }

    /// Forget the server's sign-in config (read again at the next `membership_path`).
    pub fn forget_auth_config(&self) {
        *self.oidc.orgs.config.lock().unwrap() = None;
    }

    fn path_from(&self, cfg: &AuthConfig) -> MembershipPath {
        if cfg.membership_authority.as_deref() != Some("core") {
            return MembershipPath::Server;
        }
        let oidc = cfg.native_oidc();
        let name = oidc
            .map(|o| o.name.clone())
            .unwrap_or_else(|| "your Notivelo account".into());
        let core_session = self
            .session_refresh_token()
            .is_some_and(|r| r.starts_with(OIDC_PREFIX));
        if oidc.and_then(|o| o.core_api.as_ref()).is_none() {
            return MembershipPath::Unavailable {
                message: "Members of this workspace are managed in the Notivelo web app for now."
                    .into(),
                code: "manage_on_web".into(),
            };
        }
        if !core_session {
            return MembershipPath::Unavailable {
                message: format!(
                    "Sign in with your Notivelo account to manage members: sign out, then choose “Sign in with {name}”."
                ),
                code: SIGN_IN.into(),
            };
        }
        MembershipPath::Core
    }

    /// Drop the `/v1` token (sign-out, a new sign-in, a rejected token).
    pub(crate) fn forget_core_token(&self) {
        *self.oidc.orgs.token.lock().unwrap() = None;
    }

    fn held_core_token(&self) -> Option<String> {
        let t = self.oidc.orgs.token.lock().unwrap();
        let (tok, exp) = t.as_ref()?;
        (exp.saturating_duration_since(Instant::now()) > TOKEN_MARGIN).then(|| tok.clone())
    }

    /// A user-bound `/v1` token: the one held, or a refresh with `resource=<core>/v1` (single
    /// flight with every other refresh of this session).
    pub fn core_access_token(&self) -> Result<String, ApiError> {
        if let Some(t) = self.held_core_token() {
            return Ok(t);
        }
        let _one = self.refreshing.lock().unwrap();
        if let Some(t) = self.held_core_token() {
            return Ok(t);
        }
        let Some(stored) = self.session_refresh_token() else {
            return Err(ApiError::SignedOut);
        };
        let cfg = self.auth_config_cached()?;
        let name = cfg
            .native_oidc()
            .map(|o| o.name.clone())
            .unwrap_or_else(|| "your Notivelo account".into());
        if !stored.starts_with(OIDC_PREFIX) {
            return Err(http_error(
                409,
                &format!(
                    "Sign in with your Notivelo account to manage members: sign out, then choose “Sign in with {name}”."
                ),
                Some(SIGN_IN),
            ));
        }
        if !self.is_reachable() {
            return Err(ApiError::Network(
                "offline: membership changes need a connection".into(),
            ));
        }
        let e = self.core_endpoints()?;
        let core_api = e.core_api.clone().ok_or_else(|| {
            http_error(
                409,
                "Members of this workspace are managed in the Notivelo web app for now.",
                Some("manage_on_web"),
            )
        })?;
        let rt = &stored[OIDC_PREFIX.len()..];
        let pairs = [
            ("grant_type", "refresh_token"),
            ("refresh_token", rt),
            ("client_id", e.client_id.as_str()),
            ("resource", core_api.as_str()),
        ];
        // Sent once (see oidc.rs, "Refresh discipline").
        let res = self.core_form(&e.token_endpoint, &form(&pairs))?;
        if res.status == 400 || res.status == 401 {
            let data: Value = serde_json::from_str(&res.body).unwrap_or(Value::Null);
            let err = data["error"].as_str().unwrap_or("");
            if err == "invalid_target" || err == "invalid_scope" {
                // A grant from before the core resource (or its scope) was added: the session
                // stays; one new sign-in adds it.
                return Err(reauth_error(&name));
            }
            if res.status == 401 || err == "invalid_grant" || err == "invalid_client" {
                self.forget_if_current(&stored);
                return Err(ApiError::SignedOut);
            }
            return Err(http_error(
                res.status,
                data["error_description"]
                    .as_str()
                    .unwrap_or("The sign-in provider refused the request"),
                Some(err).filter(|e| !e.is_empty()),
            ));
        }
        let t = Self::token_answer(res)?;
        // Persist the rotated refresh token first (the keychain), then use the new token.
        if let Some(new) = &t.refresh_token {
            self.adopt_refresh(&format!("{OIDC_PREFIX}{new}"));
        }
        let life = t.expires_in.unwrap_or(DEFAULT_TOKEN_LIFE);
        *self.oidc.orgs.token.lock().unwrap() = Some((
            t.access_token.clone(),
            Instant::now() + Duration::from_secs(life),
        ));
        Ok(t.access_token)
    }

    /// The `Idempotency-Key` for this request: the one an earlier try with an unknown outcome
    /// used, else a new one.
    fn action_key(&self, fingerprint: &str) -> Result<String, ApiError> {
        let mut keys = self.oidc.orgs.keys.lock().unwrap();
        keys.retain(|_, (_, at)| at.elapsed() < KEY_LIFE);
        if let Some((k, _)) = keys.get(fingerprint) {
            return Ok(k.clone());
        }
        let k = format!("notivelo-native:{}", uuid_v4()?);
        keys.insert(fingerprint.to_string(), (k.clone(), Instant::now()));
        Ok(k)
    }

    fn settle_key(&self, fingerprint: &str) {
        self.oidc.orgs.keys.lock().unwrap().remove(fingerprint);
    }

    /// One call to `<core>/v1<path>`. Writes carry an `Idempotency-Key` (kept for a retry while
    /// the outcome is unknown) and `If-Match` when `version` is given. A rejected token is
    /// refreshed once; a network error or 503 is tried once more with the same key.
    fn core_call(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&Value>,
        version: Option<u64>,
    ) -> Result<CoreReply, ApiError> {
        let mut token = self.core_access_token()?;
        let e = self.core_endpoints()?;
        let base = e
            .core_api
            .clone()
            .ok_or_else(|| http_error(409, "Member management isn't available.", None))?;
        let body = body.map(|b| b.to_string());
        let write = method != "GET";
        let fingerprint = format!(
            "{method} {path} {} {:?}",
            body.as_deref().unwrap_or(""),
            version
        );
        let key = if write {
            Some(self.action_key(&fingerprint)?)
        } else {
            None
        };
        let mut refreshed = false;
        let mut tries = 0;
        loop {
            let mut headers = Vec::new();
            if let Some(k) = &key {
                headers.push(("Idempotency-Key".to_string(), k.clone()));
            }
            if let Some(v) = version {
                headers.push(("If-Match".to_string(), format!("\"{v}\"")));
            }
            let req = CoreRequest {
                method,
                url: format!("{base}{path}"),
                bearer: token.clone(),
                body: body.clone(),
                headers,
            };
            match self.transport.send_core(&req) {
                Err(err) => {
                    tries += 1;
                    if tries < 2 && self.is_reachable() {
                        std::thread::sleep(Duration::from_millis(400));
                        continue;
                    }
                    return Err(ApiError::Network(err));
                }
                Ok(r) if r.status == 401 && !refreshed => {
                    refreshed = true;
                    self.forget_core_token();
                    token = self.core_access_token()?;
                }
                Ok(r) if r.status == 401 || (r.status == 403 && is_scope_error(&r)) => {
                    self.forget_core_token();
                    let name = self
                        .auth_config_cached()
                        .ok()
                        .and_then(|c| c.native_oidc().map(|o| o.name.clone()))
                        .unwrap_or_else(|| "your Notivelo account".into());
                    self.settle_key(&fingerprint);
                    return Err(reauth_error(&name));
                }
                Ok(r) if r.status == 503 && tries < 1 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(400));
                }
                Ok(r) => {
                    if r.status < 500 && r.status != 429 {
                        self.settle_key(&fingerprint);
                    }
                    return Ok(r);
                }
            }
        }
    }

    /// A write whose `If-Match` version may be unknown (a server that doesn't list versions
    /// yet): sent with the version we have; without one, the core's `412` names the current
    /// version and the write is sent once more with it. TODO(core-org-authority): drop the
    /// fallback once every server lists `orgVersion` and `membershipVersion`.
    fn core_versioned(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&Value>,
        version: Option<u64>,
    ) -> Result<CoreReply, ApiError> {
        let r = self.core_call(method, path, body, Some(version.unwrap_or(0)))?;
        if r.status == 412 && version.is_none() {
            let v: Value = serde_json::from_str(&r.body).unwrap_or(Value::Null);
            if let Some(current) = v["current_version"].as_u64() {
                return self.core_call(method, path, body, Some(current));
            }
        }
        Ok(r)
    }

    fn core_ok(r: CoreReply) -> Result<Value, ApiError> {
        if !(200..300).contains(&r.status) {
            return Err(core_error(&r));
        }
        Ok(serde_json::from_str(&r.body).unwrap_or(Value::Null))
    }

    /// Rename a workspace's org (`PATCH /v1/orgs/{org}`, owners and admins).
    pub fn core_rename_org(
        &self,
        org: &str,
        version: Option<u64>,
        name: &str,
    ) -> Result<(), ApiError> {
        let path = format!("/orgs/{}", encode_component(org));
        Self::core_ok(self.core_versioned(
            "PATCH",
            &path,
            Some(&json!({ "name": name })),
            version,
        )?)?;
        Ok(())
    }

    /// Invite by email (`POST /v1/orgs/{org}/invitations`); the core sends the email.
    /// `return_to` is the web address of the workspace.
    pub fn core_invite(
        &self,
        org: &str,
        email: &str,
        role: &str,
        return_to: &str,
    ) -> Result<CoreInvitation, ApiError> {
        let path = format!("/orgs/{}/invitations", encode_component(org));
        let body = json!({ "email": email.trim(), "org_role": core_role(role), "roles": [], "return_to": return_to });
        let v = Self::core_ok(self.core_call("POST", &path, Some(&body), None)?)?;
        Ok(invitation(&v).unwrap_or(CoreInvitation {
            id: String::new(),
            email: email.trim().to_string(),
            role: role.to_string(),
            expires_at: None,
            created_at: None,
        }))
    }

    /// The org's pending invitations (`GET /v1/orgs/{org}/invitations`, owners and admins).
    pub fn core_invitations(&self, org: &str) -> Result<Vec<CoreInvitation>, ApiError> {
        let path = format!("/orgs/{}/invitations", encode_component(org));
        let v = Self::core_ok(self.core_call("GET", &path, None, None)?)?;
        Ok(v["invitations"]
            .as_array()
            .map(|a| a.iter().filter_map(invitation).collect())
            .unwrap_or_default())
    }

    /// Take back an invitation (`DELETE /v1/orgs/{org}/invitations/{id}`; again: still 204).
    pub fn core_revoke_invitation(&self, org: &str, id: &str) -> Result<(), ApiError> {
        let path = format!(
            "/orgs/{}/invitations/{}",
            encode_component(org),
            encode_component(id)
        );
        Self::core_ok(self.core_call("DELETE", &path, None, None)?)?;
        Ok(())
    }

    /// Change a member's role (`PATCH /v1/orgs/{org}/members/{sub}`). Only owners give or take
    /// `admin` and `owner` (Q7).
    pub fn core_set_member_role(
        &self,
        org: &str,
        sub: &str,
        version: Option<u64>,
        role: &str,
    ) -> Result<(), ApiError> {
        let path = format!(
            "/orgs/{}/members/{}",
            encode_component(org),
            encode_component(sub)
        );
        let body = json!({ "org_role": core_role(role), "roles": [] });
        Self::core_ok(self.core_versioned("PATCH", &path, Some(&body), version)?)?;
        Ok(())
    }

    /// Remove someone else (`DELETE /v1/orgs/{org}/members/{sub}`).
    pub fn core_remove_member(
        &self,
        org: &str,
        sub: &str,
        version: Option<u64>,
    ) -> Result<(), ApiError> {
        let path = format!(
            "/orgs/{}/members/{}",
            encode_component(org),
            encode_component(sub)
        );
        Self::core_ok(self.core_versioned("DELETE", &path, None, version)?)?;
        Ok(())
    }

    /// Leave (`DELETE /v1/orgs/{org}/members/me`).
    pub fn core_leave(&self, org: &str, version: Option<u64>) -> Result<(), ApiError> {
        let path = format!("/orgs/{}/members/me", encode_component(org));
        Self::core_ok(self.core_versioned("DELETE", &path, None, version)?)?;
        Ok(())
    }

    /// Hand the workspace over (`POST /v1/orgs/{org}/transfer-ownership`, owners): `to_sub`
    /// becomes the owner and the caller keeps `keep_as` (admin, member or viewer).
    pub fn core_transfer_ownership(
        &self,
        org: &str,
        to_sub: &str,
        keep_as: &str,
    ) -> Result<(), ApiError> {
        let path = format!("/orgs/{}/transfer-ownership", encode_component(org));
        let body = json!({ "to_sub": to_sub, "keep_as": core_role(keep_as) });
        Self::core_ok(self.core_call("POST", &path, Some(&body), None)?)?;
        Ok(())
    }

    /// The caller's workspaces with their core orgs (`GET /workspaces`: `orgId`, `orgVersion`,
    /// `kind`, where the server lists them).
    pub fn workspace_orgs(&self) -> Result<Vec<WorkspaceOrg>, ApiError> {
        self.call("GET", "/workspaces", None)
    }

    /// GET /workspaces/:id/members, with each member's core `sub` and version, and members the
    /// core lists who have no Notivelo account yet (`id` empty).
    pub fn member_roster(&self, workspace_id: &str) -> Result<Roster, ApiError> {
        let v: Value = self.call(
            "GET",
            &format!("/workspaces/{}/members", encode_component(workspace_id)),
            None,
        )?;
        let mut out = Roster::default();
        for m in v["members"].as_array().into_iter().flatten() {
            let (member, info) = roster_member(m);
            out.list.members.push(member);
            out.info.push(info);
        }
        out.list.invites =
            serde_json::from_value::<Vec<PendingInvite>>(v["invites"].clone()).unwrap_or_default();
        Ok(out)
    }
}

fn is_scope_error(r: &CoreReply) -> bool {
    serde_json::from_str::<Value>(&r.body)
        .map(|v| v["code"] == "insufficient_scope")
        .unwrap_or(false)
}
