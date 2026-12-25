//! Membership calls when the identity core manages workspaces (ADR-081, change spec §4–§5):
//! the existing Core calls go to our server first, switch to the core when the server says the
//! core is the authority, and give a sentence when this sign-in can't reach the core. Against a
//! routed mock of our server plus the core.

#![allow(clippy::type_complexity)]

use std::sync::{Arc, Mutex};

use nv_api::{CoreReply, CoreRequest, Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

const ISS: &str = "https://core.example";
const CORE_API: &str = "https://core.example/v1";
const ORG: &str = "11111111-1111-4111-8111-111111111111";

#[derive(Default)]
struct State {
    /// `membershipAuthority` in /api/auth/config.
    authority: Option<String>,
    /// Our server's requests, "METHOD /path".
    server: Mutex<Vec<String>>,
    /// The core's requests.
    core: Mutex<Vec<CoreRequest>>,
}

#[derive(Clone)]
struct Mock(Arc<State>);

fn reply(status: u16, body: Value) -> Result<Response, String> {
    Ok(Response {
        status,
        body: body.to_string(),
        request_id: None,
    })
}

impl Transport for Mock {
    fn send(&self, req: &Request) -> Result<Response, String> {
        if req.url.contains("/.well-known/openid-configuration") {
            return reply(
                200,
                json!({ "issuer": ISS, "authorization_endpoint": format!("{ISS}/auth"), "token_endpoint": format!("{ISS}/token") }),
            );
        }
        let path = req.url.split("/api").nth(1).unwrap_or("").to_string();
        self.0
            .server
            .lock()
            .unwrap()
            .push(format!("{} {path}", req.method));
        let core = self.0.authority.as_deref() == Some("core");
        match (req.method, path.as_str()) {
            ("GET", "/auth/config") => {
                let mut c = json!({ "signupOpen": false,
                    "oidc": { "name": "Notivelo ID", "issuer": ISS, "clientId": "notivelo-native",
                              "scopes": "openid offline_access", "audience": "https://app.example/api", "coreApi": CORE_API } });
                if let Some(a) = &self.0.authority {
                    c["membershipAuthority"] = json!(a);
                }
                reply(200, c)
            }
            ("POST", "/auth/refresh") => reply(
                200,
                json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "pw2",
                        "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
            ),
            ("GET", "/workspaces") => reply(
                200,
                json!([
                    { "id": "ws1", "name": "Team", "role": "owner", "createdAt": "2026-01-01", "orgId": ORG, "orgVersion": 5, "kind": "team" },
                    { "id": "ws2", "name": "Mine", "role": "owner", "createdAt": "2026-01-01", "orgId": "22222222-2222-4222-8222-222222222222", "kind": "personal" },
                    { "id": "ws3", "name": "Other", "role": "admin", "createdAt": "2026-01-01" },
                ]),
            ),
            ("GET", "/workspaces/ws1/members") => reply(
                200,
                json!({ "members": [
                    { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "role": "owner", "sub": "u1", "membershipVersion": 4 },
                    { "id": null, "email": null, "name": "Core Person", "color": "#9ca3af", "role": "member", "sub": "s9", "membershipVersion": 2 },
                ], "invites": [ { "email": "stale@example.test", "role": "member" } ] }),
            ),
            (_, p) if core && p.starts_with("/workspaces/") => reply(
                409,
                json!({ "error": "Members of this workspace are managed by Notivelo ID.", "code": "manage_at_core" }),
            ),
            ("POST", "/workspaces/ws1/members") => {
                reply(200, json!({ "status": "invited", "emailed": true }))
            }
            _ => reply(404, json!({ "error": "Not found" })),
        }
    }

    fn send_form(&self, url: &str, form: &str) -> Result<Response, String> {
        assert_eq!(url, format!("{ISS}/token"));
        if form.contains("resource=https%3A%2F%2Fcore.example%2Fv1") {
            return reply(
                200,
                json!({ "access_token": "v1", "expires_in": 300, "refresh_token": "r2" }),
            );
        }
        reply(
            200,
            json!({ "access_token": "app", "expires_in": 900, "refresh_token": "r3" }),
        )
    }

    fn send_core(&self, req: &CoreRequest) -> Result<CoreReply, String> {
        self.0.core.lock().unwrap().push(req.clone());
        let path = req.url.strip_prefix(CORE_API).unwrap_or("");
        let (status, body) = match (req.method, path) {
            ("POST", p) if p.ends_with("/invitations") => (
                201,
                json!({ "id": "inv-1", "status": "pending", "email": "bo@example.test", "org_role": "member" }),
            ),
            ("GET", p) if p.ends_with("/invitations") => (
                200,
                json!({ "org": ORG, "invitations": [ { "id": "inv-1", "email": "bo@example.test", "org_role": "guest", "expires_at": "2026-12-26T00:00:00Z" } ] }),
            ),
            ("DELETE", p) if p.contains("/invitations/") => (204, Value::Null),
            ("PATCH", _) => (200, json!({})),
            ("DELETE", _) => (204, Value::Null),
            _ => (404, json!({ "code": "not_found" })),
        };
        Ok(CoreReply {
            status,
            body: if body.is_null() {
                String::new()
            } else {
                body.to_string()
            },
            retry_after: None,
            request_id: None,
        })
    }
}

fn user() -> User {
    User {
        id: "u1".into(),
        email: "a@b.c".into(),
        name: "Ann".into(),
        color: "#123456".into(),
        email_verified: true,
    }
}

fn core_with(authority: Option<&str>, refresh: &str) -> (Arc<Core>, Mock) {
    let mock = Mock(Arc::new(State {
        authority: authority.map(String::from),
        ..Default::default()
    }));
    let core = Core::with_transport("https://app.example", Box::new(mock.clone()), None);
    core.resume_offline(refresh.into(), user());
    (core, mock)
}

fn core_lines(m: &Mock) -> Vec<String> {
    m.0.core
        .lock()
        .unwrap()
        .iter()
        .map(|r| format!("{} {}", r.method, r.url.strip_prefix(CORE_API).unwrap()))
        .collect()
}

fn code(e: &CoreError) -> Option<String> {
    match e {
        CoreError::Server { code, .. } => code.clone(),
        _ => None,
    }
}

#[test]
fn a_server_refusal_switches_writes_to_the_core() {
    let (core, mock) = core_with(Some("core"), "oidc1.r1");
    let r = core
        .invite_member("ws1".into(), "bo@example.test".into(), None)
        .unwrap();
    assert_eq!(r.status, "invited");
    assert!(r.emailed);
    assert_eq!(r.invite_url, None);
    assert_eq!(
        core_lines(&mock),
        vec![format!("POST /orgs/{ORG}/invitations")]
    );
    let sent = mock.0.core.lock().unwrap()[0].clone();
    let body: Value = serde_json::from_str(sent.body.as_deref().unwrap()).unwrap();
    assert_eq!(body["return_to"], "https://app.example/w/ws1");
    assert_eq!(body["org_role"], "member");
    assert!(sent.header("Idempotency-Key").is_some());

    // The way is known now: the next change goes straight to the core.
    mock.0.server.lock().unwrap().clear();
    core.set_member_role("ws1".into(), "s9".into(), "viewer".into())
        .unwrap();
    let server = mock.0.server.lock().unwrap().clone();
    assert!(
        !server.iter().any(|l| l.starts_with("PATCH")),
        "not sent to our server: {server:?}"
    );
    let last = mock.0.core.lock().unwrap().last().unwrap().clone();
    assert_eq!(last.method, "PATCH");
    assert!(last.url.ends_with(&format!("/orgs/{ORG}/members/s9")));
    assert_eq!(last.header("If-Match"), Some("\"2\""));
    let body: Value = serde_json::from_str(last.body.as_deref().unwrap()).unwrap();
    assert_eq!(body["org_role"], "guest");
}

#[test]
fn people_without_an_account_and_core_invitations_are_listed() {
    let (core, _mock) = core_with(Some("core"), "oidc1.r1");
    let policy = core.membership_policy("ws1".into()).unwrap();
    assert_eq!(policy.authority, "core");
    let people = core.workspace_people("ws1".into()).unwrap();
    assert_eq!(people.members.len(), 2);
    assert_eq!(people.members[1].id, "s9");
    assert_eq!(people.members[1].email, "");
    assert_eq!(people.members[1].name, "Core Person");
    // The core's pending invitations, not our server's stale list.
    assert_eq!(people.invites.len(), 1);
    assert_eq!(people.invites[0].email, "bo@example.test");
    assert_eq!(people.invites[0].role, "viewer");
}

#[test]
fn leave_rename_resend_and_revoke_go_to_the_core() {
    let (core, mock) = core_with(Some("core"), "oidc1.r1");
    core.membership_policy("ws1".into()).unwrap();
    core.rename_workspace("ws1".into(), "Design".into())
        .unwrap();
    core.resend_invite("ws1".into(), "Bo@Example.test".into())
        .unwrap();
    core.revoke_invite("ws1".into(), "bo@example.test".into())
        .unwrap();
    core.leave_workspace("ws1".into()).unwrap();
    assert_eq!(
        core_lines(&mock),
        vec![
            format!("PATCH /orgs/{ORG}"),
            format!("GET /orgs/{ORG}/invitations"),
            format!("DELETE /orgs/{ORG}/invitations/inv-1"),
            format!("POST /orgs/{ORG}/invitations"),
            format!("GET /orgs/{ORG}/invitations"),
            format!("DELETE /orgs/{ORG}/invitations/inv-1"),
            format!("DELETE /orgs/{ORG}/members/me"),
        ]
    );
    let seen = mock.0.core.lock().unwrap().clone();
    assert_eq!(seen[0].header("If-Match"), Some("\"5\""));
    // Resend keeps the invitation's role.
    let body: Value = serde_json::from_str(seen[3].body.as_deref().unwrap()).unwrap();
    assert_eq!(body["org_role"], "guest");
    assert_eq!(seen[6].header("If-Match"), Some("\"4\""));
}

#[test]
fn personal_workspaces_and_roles_follow_q7() {
    let (core, mock) = core_with(Some("core"), "oidc1.r1");
    let personal = core.membership_policy("ws2".into()).unwrap();
    assert!(personal.personal);
    assert!(!personal.can_invite);
    assert!(!personal.can_leave);
    assert!(personal.assignable_roles.is_empty());
    let owner = core.membership_policy("ws1".into()).unwrap();
    assert_eq!(
        owner.assignable_roles,
        vec!["owner", "admin", "member", "viewer"]
    );
    assert!(owner.can_invite);
    // Admins don't get admin or owner (Q7).
    let admin = core.membership_policy("ws3".into()).unwrap();
    assert_eq!(admin.assignable_roles, vec!["member", "viewer"]);
    // An invite into a personal workspace never reaches the core.
    let e = core
        .invite_member("ws2".into(), "bo@example.test".into(), None)
        .unwrap_err();
    assert_eq!(code(&e).as_deref(), Some("personal_org"));
    assert!(core_lines(&mock).is_empty());
}

#[test]
fn a_password_sign_in_gets_a_sentence_not_a_silent_failure() {
    let (core, mock) = core_with(Some("core"), "pw1");
    let e = core
        .set_member_role("ws1".into(), "s9".into(), "viewer".into())
        .unwrap_err();
    assert_eq!(code(&e).as_deref(), Some("core_sign_in_required"));
    match &e {
        CoreError::Server { message, .. } => {
            assert!(message.contains("Sign in with Notivelo ID"), "{message}")
        }
        other => panic!("{other:?}"),
    }
    assert!(core_lines(&mock).is_empty());
    let policy = core.membership_policy("ws1".into()).unwrap();
    assert_eq!(
        policy.blocked_code.as_deref(),
        Some("core_sign_in_required")
    );
    assert!(policy.blocked_reason.is_some());
}

#[test]
fn a_local_authority_server_keeps_the_old_routes() {
    let (core, mock) = core_with(None, "pw1");
    let r = core
        .invite_member("ws1".into(), "bo@example.test".into(), None)
        .unwrap();
    assert_eq!(r.status, "invited");
    assert!(core_lines(&mock).is_empty());
    let server = mock.0.server.lock().unwrap().clone();
    assert!(server.contains(&"POST /workspaces/ws1/members".to_string()));
    assert!(
        !server.contains(&"GET /auth/config".to_string()),
        "{server:?}"
    );
    let policy = core.membership_policy("ws1".into()).unwrap();
    assert_eq!(policy.authority, "server");
    assert_eq!(policy.blocked_reason, None);
}

#[test]
fn teams_and_notebooks_on_an_invite_are_not_dropped_at_the_core() {
    // The core keeps no Teams or notebooks for an invitation: nothing is offered, and an invite
    // that names some is refused before anyone is invited.
    let (core, mock) = core_with(Some("core"), "oidc1.r1");
    let e = core
        .invite_member_with(
            "ws1".into(),
            "bo@example.test".into(),
            None,
            vec!["t1".into()],
            vec![],
        )
        .unwrap_err();
    assert_eq!(code(&e).as_deref(), Some("invite_extras_unavailable"));
    assert!(core_lines(&mock).is_empty());
    // Nothing picked: the plain invitation.
    let r = core
        .invite_member_with("ws1".into(), "bo@example.test".into(), None, vec![], vec![])
        .unwrap();
    assert_eq!(r.status, "invited");
    assert_eq!(
        core_lines(&mock),
        vec![format!("POST /orgs/{ORG}/invitations")]
    );
}
