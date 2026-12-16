//! Membership management at the identity core (ADR-081): the `/v1` token flow, the writes with
//! `Idempotency-Key` and `If-Match`, key reuse on retry, and the error sentences, against an
//! in-process mock core that behaves like core-v1.10 (refresh rotation and reuse detection,
//! `invalid_target` for grants without the core resource, idempotent replay, versions).

#![allow(clippy::type_complexity)]

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nv_api::core_orgs::MembershipPath;
use nv_api::{
    ApiError, Client, CoreReply, CoreRequest, Request, Response, Transport, User, OIDC_PREFIX,
};
use serde_json::{json, Value};

const ISS: &str = "https://core.example";
const CORE_API: &str = "https://core.example/v1";
const APP_API: &str = "https://app.example/api";
const ORG: &str = "11111111-1111-4111-8111-111111111111";

#[derive(Default)]
struct State {
    /// Current refresh token; a spent one presented again revokes the grant.
    refresh: Mutex<String>,
    generation: AtomicUsize,
    revoked: Mutex<bool>,
    /// The grant named the core resource (sign-in after ADR-081).
    core_granted: Mutex<bool>,
    /// Token endpoint calls, by resource.
    core_refreshes: AtomicUsize,
    app_refreshes: AtomicUsize,
    /// Valid `/v1` tokens.
    v1_tokens: Mutex<Vec<String>>,
    /// `/v1` lifetime the mock issues.
    v1_life: Mutex<u64>,
    /// Every `/v1` request.
    seen: Mutex<Vec<CoreRequest>>,
    /// Forced answers for the next `/v1` requests (None: no response, a network error).
    forced: Mutex<VecDeque<Option<(u16, Value, Option<u64>)>>>,
    /// Idempotency store: key → (request hash, status, body).
    replay: Mutex<HashMap<String, (String, u16, Value)>>,
    org_version: Mutex<u64>,
    member_version: Mutex<u64>,
    invitations: Mutex<Vec<Value>>,
    /// Writes the core actually applied (replays excluded).
    applied: AtomicUsize,
    /// Rotated refresh tokens the app was told of.
    rotated: Mutex<Vec<String>>,
    membership_authority: Mutex<Option<String>>,
}

#[derive(Clone)]
struct MockCore(Arc<State>);

fn reply(status: u16, body: Value) -> Result<Response, String> {
    Ok(Response {
        status,
        body: body.to_string(),
        request_id: None,
    })
}

fn core_reply(status: u16, body: Value, retry_after: Option<u64>) -> Result<CoreReply, String> {
    Ok(CoreReply {
        status,
        body: if body.is_null() {
            String::new()
        } else {
            body.to_string()
        },
        retry_after,
        request_id: None,
    })
}

fn problem(status: u16, code: &str) -> Value {
    json!({ "type": format!("https://core.example/problems/{code}"), "title": code, "status": status, "code": code, "request_id": "req_1" })
}

fn form_value(form: &str, key: &str) -> Option<String> {
    form.split('&')
        .find_map(|kv| kv.strip_prefix(&format!("{key}=")))
        .map(|v| v.replace("%2F", "/").replace("%3A", ":"))
}

impl MockCore {
    fn new() -> MockCore {
        let s = State::default();
        *s.refresh.lock().unwrap() = "ref0".into();
        *s.core_granted.lock().unwrap() = true;
        *s.v1_life.lock().unwrap() = 300;
        *s.org_version.lock().unwrap() = 7;
        *s.member_version.lock().unwrap() = 3;
        *s.membership_authority.lock().unwrap() = Some("core".into());
        MockCore(Arc::new(s))
    }

    fn client(&self) -> Client {
        let c = Client::with_transport("https://app.example", Box::new(self.clone()));
        let st = self.0.clone();
        c.set_on_rotated(Some(Arc::new(move |t: &str| {
            st.rotated.lock().unwrap().push(t.to_string());
        })));
        c.resume_unchecked(&format!("{OIDC_PREFIX}ref0"), user());
        c
    }

    fn force(&self, r: Option<(u16, Value, Option<u64>)>) {
        self.0.forced.lock().unwrap().push_back(r);
    }

    fn seen(&self) -> Vec<CoreRequest> {
        self.0.seen.lock().unwrap().clone()
    }

    fn core_refreshes(&self) -> usize {
        self.0.core_refreshes.load(Ordering::SeqCst)
    }

    fn apply(&self, req: &CoreRequest) -> (u16, Value) {
        let path = req.url.strip_prefix(CORE_API).unwrap_or("").to_string();
        let if_match = req
            .header("If-Match")
            .map(|v| v.trim_matches('"').parse::<u64>().unwrap_or(0));
        let check = |current: u64| -> Option<(u16, Value)> {
            match if_match {
                None => Some((428, problem(428, "precondition_required"))),
                Some(v) if v != current => {
                    let mut p = problem(412, "version_conflict");
                    p["current_version"] = json!(current);
                    Some((412, p))
                }
                _ => None,
            }
        };
        let org_path = format!("/orgs/{ORG}");
        match (req.method, path.as_str()) {
            ("PATCH", p) if p == org_path => {
                let mut v = self.0.org_version.lock().unwrap();
                if let Some(r) = check(*v) {
                    return r;
                }
                *v += 1;
                let body: Value = serde_json::from_str(req.body.as_deref().unwrap()).unwrap();
                (
                    200,
                    json!({ "id": ORG, "kind": "team", "name": body["name"], "version": *v }),
                )
            }
            ("POST", p) if p == format!("{org_path}/invitations") => {
                let body: Value = serde_json::from_str(req.body.as_deref().unwrap()).unwrap();
                let mut inv = self.0.invitations.lock().unwrap();
                let id = format!("inv-{}", inv.len() + 1);
                let i = json!({ "id": id, "status": "pending", "email": body["email"], "org_role": body["org_role"],
                                "roles": [], "expires_at": "2026-12-26T00:00:00Z", "created_at": "2026-12-12T00:00:00Z" });
                inv.push(i.clone());
                (201, i)
            }
            ("GET", p) if p == format!("{org_path}/invitations") => (
                200,
                json!({ "org": ORG, "invitations": *self.0.invitations.lock().unwrap() }),
            ),
            ("DELETE", p) if p.starts_with(&format!("{org_path}/invitations/")) => {
                let id = p.rsplit('/').next().unwrap().to_string();
                self.0
                    .invitations
                    .lock()
                    .unwrap()
                    .retain(|i| i["id"] != json!(id));
                (204, Value::Null)
            }
            ("PATCH", p) | ("DELETE", p) if p.starts_with(&format!("{org_path}/members/")) => {
                let mut v = self.0.member_version.lock().unwrap();
                if let Some(r) = check(*v) {
                    return r;
                }
                *v += 1;
                if req.method == "PATCH" {
                    (
                        200,
                        json!({ "sub": "s2", "org_role": "admin", "membership_version": *v }),
                    )
                } else {
                    (204, Value::Null)
                }
            }
            ("POST", p) if p == format!("{org_path}/transfer-ownership") => (
                200,
                json!({ "org": ORG, "owner": "s2", "keep_as": "admin" }),
            ),
            _ => (404, problem(404, "not_found")),
        }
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

impl Transport for MockCore {
    fn send(&self, req: &Request) -> Result<Response, String> {
        if req.url.ends_with("/api/auth/config") {
            let mut cfg = json!({ "signupOpen": false, "localPasswords": true,
                "oidc": { "name": "Notivelo ID", "issuer": ISS, "clientId": "notivelo-native",
                          "scopes": "openid offline_access", "audience": APP_API, "coreApi": CORE_API } });
            if let Some(a) = &*self.0.membership_authority.lock().unwrap() {
                cfg["membershipAuthority"] = json!(a);
            }
            return reply(200, cfg);
        }
        if req.url.contains("/.well-known/openid-configuration") {
            return reply(
                200,
                json!({ "issuer": ISS, "authorization_endpoint": format!("{ISS}/auth"),
                        "token_endpoint": format!("{ISS}/token"), "revocation_endpoint": format!("{ISS}/token/revocation") }),
            );
        }
        reply(404, json!({ "error": "Not found" }))
    }

    fn send_form(&self, url: &str, form: &str) -> Result<Response, String> {
        if url == format!("{ISS}/token/revocation") {
            *self.0.revoked.lock().unwrap() = true;
            return reply(200, json!({}));
        }
        assert_eq!(url, format!("{ISS}/token"));
        std::thread::sleep(Duration::from_millis(30));
        let presented = form_value(form, "refresh_token").unwrap();
        let resource = form_value(form, "resource");
        let mut cur = self.0.refresh.lock().unwrap();
        let mut revoked = self.0.revoked.lock().unwrap();
        if *revoked || presented != *cur {
            *revoked = true;
            return reply(400, json!({ "error": "invalid_grant" }));
        }
        let n = self.0.generation.fetch_add(1, Ordering::SeqCst) + 1;
        if resource.as_deref() == Some(CORE_API) {
            if !*self.0.core_granted.lock().unwrap() {
                // Checked before rotation: the presented token stays valid.
                return reply(400, json!({ "error": "invalid_target" }));
            }
            self.0.core_refreshes.fetch_add(1, Ordering::SeqCst);
            *cur = format!("ref{n}");
            let tok = format!("v1-{n}");
            self.0.v1_tokens.lock().unwrap().push(tok.clone());
            let life = *self.0.v1_life.lock().unwrap();
            return reply(
                200,
                json!({ "access_token": tok, "expires_in": life, "refresh_token": *cur, "scope": "core:orgs.manage" }),
            );
        }
        self.0.app_refreshes.fetch_add(1, Ordering::SeqCst);
        *cur = format!("ref{n}");
        reply(
            200,
            json!({ "access_token": format!("app-{n}"), "expires_in": 900, "refresh_token": *cur }),
        )
    }

    fn send_core(&self, req: &CoreRequest) -> Result<CoreReply, String> {
        self.0.seen.lock().unwrap().push(req.clone());
        if let Some(f) = self.0.forced.lock().unwrap().pop_front() {
            return match f {
                None => Err("connection reset".into()),
                Some((status, body, retry)) => core_reply(status, body, retry),
            };
        }
        if !self.0.v1_tokens.lock().unwrap().contains(&req.bearer) {
            return core_reply(401, problem(401, "invalid_token"), None);
        }
        let write = req.method != "GET";
        let key = req.header("Idempotency-Key").map(String::from);
        if write && key.is_none() {
            return core_reply(400, problem(400, "invalid_request"), None);
        }
        let hash = format!(
            "{} {} {}",
            req.method,
            req.url,
            req.body.clone().unwrap_or_default()
        );
        if let Some(k) = &key {
            if let Some((h, status, body)) = self.0.replay.lock().unwrap().get(k).cloned() {
                if h != hash {
                    return core_reply(422, problem(422, "idempotency_key_reused"), None);
                }
                return core_reply(status, body, None);
            }
        }
        let (status, body) = self.apply(req);
        if write && (200..300).contains(&status) {
            self.0.applied.fetch_add(1, Ordering::SeqCst);
        }
        if let Some(k) = key {
            if status < 500 {
                self.0
                    .replay
                    .lock()
                    .unwrap()
                    .insert(k, (hash, status, body.clone()));
            }
        }
        core_reply(status, body, None)
    }
}

fn code_of(e: &ApiError) -> Option<String> {
    match e {
        ApiError::Http { code, .. } => code.clone(),
        _ => None,
    }
}

fn message_of(e: &ApiError) -> String {
    match e {
        ApiError::Http { message, .. } => message.clone(),
        other => other.to_string(),
    }
}

#[test]
fn the_path_follows_the_server_and_the_session() {
    let core = MockCore::new();
    let c = core.client();
    assert_eq!(c.membership_path().unwrap(), MembershipPath::Core);

    // A password session can't reach the core: a sentence, not a silent failure.
    let pw = MockCore::new();
    let c2 = Client::with_transport("https://app.example", Box::new(pw.clone()));
    c2.resume_unchecked("plain-refresh", user());
    match c2.membership_path().unwrap() {
        MembershipPath::Unavailable { message, code } => {
            assert_eq!(code, "core_sign_in_required");
            assert!(message.contains("Sign in with Notivelo ID"), "{message}");
        }
        other => panic!("{other:?}"),
    }

    // A server without the flag (local authority, every older server): our own routes.
    let local = MockCore::new();
    *local.0.membership_authority.lock().unwrap() = None;
    let c3 = local.client();
    assert_eq!(c3.membership_path().unwrap(), MembershipPath::Server);
    // The answer is kept: no second config read.
    assert_eq!(c3.known_membership_path(), Some(MembershipPath::Server));
}

#[test]
fn sign_in_names_both_resources_and_the_manage_scope() {
    let core = MockCore::new();
    let c = Client::with_transport("https://app.example", Box::new(core.clone()));
    let start = c
        .oidc_begin("com.devswartz.notivelo:/oauth/callback")
        .unwrap();
    let url = start.authorize_url;
    assert!(
        url.contains("resource=https%3A%2F%2Fapp.example%2Fapi"),
        "{url}"
    );
    assert!(
        url.contains("resource=https%3A%2F%2Fcore.example%2Fv1"),
        "{url}"
    );
    assert!(url.contains("core%3Aorgs.manage"), "{url}");
}

#[test]
fn the_v1_token_comes_from_one_refresh_and_is_reused() {
    let core = MockCore::new();
    let c = core.client();
    c.core_rename_org(ORG, Some(7), "Design").unwrap();
    c.core_rename_org(ORG, Some(8), "Design team").unwrap();
    assert_eq!(core.core_refreshes(), 1, "one refresh for both writes");
    // The rotated refresh token reached secure storage, and the session holds it.
    assert_eq!(
        *core.0.rotated.lock().unwrap(),
        vec![format!("{OIDC_PREFIX}ref1")]
    );
    assert_eq!(
        c.session_refresh_token().unwrap(),
        format!("{OIDC_PREFIX}ref1")
    );
    // The app API refresh still works with the rotated token (no reuse).
    c.refresh().unwrap();
    assert!(!*core.0.revoked.lock().unwrap());
    let seen = core.seen();
    assert_eq!(seen[0].method, "PATCH");
    assert_eq!(seen[0].url, format!("{CORE_API}/orgs/{ORG}"));
    assert_eq!(seen[0].bearer, "v1-1");
    assert_eq!(seen[0].header("If-Match"), Some("\"7\""));
    assert!(seen[0]
        .header("Idempotency-Key")
        .unwrap()
        .starts_with("notivelo-native:"));
    assert_ne!(
        seen[0].header("Idempotency-Key"),
        seen[1].header("Idempotency-Key"),
        "two actions, two keys"
    );
}

#[test]
fn parallel_writes_share_one_refresh() {
    let core = MockCore::new();
    let c = core.client();
    std::thread::scope(|s| {
        for i in 0..8 {
            let c = &c;
            s.spawn(move || {
                c.core_invite(
                    ORG,
                    &format!("p{i}@example.test"),
                    "member",
                    "https://app.example/w/ws1",
                )
                .unwrap();
            });
        }
    });
    assert_eq!(core.core_refreshes(), 1);
    assert!(!*core.0.revoked.lock().unwrap());
    assert_eq!(core.0.invitations.lock().unwrap().len(), 8);
}

#[test]
fn a_token_near_expiry_is_refreshed() {
    let core = MockCore::new();
    *core.0.v1_life.lock().unwrap() = 20; // under the 30 s margin: never reused
    let c = core.client();
    c.core_rename_org(ORG, Some(7), "A").unwrap();
    c.core_rename_org(ORG, Some(8), "B").unwrap();
    assert_eq!(core.core_refreshes(), 2);
}

#[test]
fn a_rejected_token_is_refreshed_once() {
    let core = MockCore::new();
    let c = core.client();
    core.force(Some((401, problem(401, "invalid_token"), None)));
    c.core_rename_org(ORG, Some(7), "A").unwrap();
    assert_eq!(core.core_refreshes(), 2);
    let seen = core.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        seen[0].header("Idempotency-Key"),
        seen[1].header("Idempotency-Key")
    );
}

#[test]
fn an_old_grant_asks_for_one_new_sign_in_and_keeps_the_session() {
    let core = MockCore::new();
    *core.0.core_granted.lock().unwrap() = false;
    let c = core.client();
    let e = c.core_rename_org(ORG, Some(7), "A").unwrap_err();
    assert_eq!(code_of(&e).as_deref(), Some("core_reauth_required"));
    assert!(message_of(&e).contains("Sign in again with Notivelo ID"));
    // Signed in as before: the app API still refreshes with the same token.
    assert_eq!(
        c.session_refresh_token().unwrap(),
        format!("{OIDC_PREFIX}ref0")
    );
    c.refresh().unwrap();
    assert!(!*core.0.revoked.lock().unwrap());
}

#[test]
fn a_password_session_gets_a_sentence() {
    let core = MockCore::new();
    let c = Client::with_transport("https://app.example", Box::new(core.clone()));
    c.resume_unchecked("plain-refresh", user());
    let e = c.core_access_token().unwrap_err();
    assert_eq!(code_of(&e).as_deref(), Some("core_sign_in_required"));
    assert!(core.seen().is_empty());
}

#[test]
fn writes_send_what_the_contract_asks() {
    let core = MockCore::new();
    let c = core.client();
    let inv = c
        .core_invite(
            ORG,
            " Bo@Example.test ",
            "viewer",
            "https://app.example/w/ws1",
        )
        .unwrap();
    assert_eq!(inv.id, "inv-1");
    assert_eq!(inv.role, "viewer");
    let list = c.core_invitations(ORG).unwrap();
    assert_eq!(list.len(), 1);
    c.core_revoke_invitation(ORG, "inv-1").unwrap();
    c.core_set_member_role(ORG, "s2", Some(3), "admin").unwrap();
    c.core_remove_member(ORG, "s2", Some(4)).unwrap();
    c.core_leave(ORG, Some(5)).unwrap();
    c.core_transfer_ownership(ORG, "s2", "admin").unwrap();

    let seen = core.seen();
    let lines: Vec<String> = seen
        .iter()
        .map(|r| format!("{} {}", r.method, r.url.strip_prefix(CORE_API).unwrap()))
        .collect();
    assert_eq!(
        lines,
        vec![
            format!("POST /orgs/{ORG}/invitations"),
            format!("GET /orgs/{ORG}/invitations"),
            format!("DELETE /orgs/{ORG}/invitations/inv-1"),
            format!("PATCH /orgs/{ORG}/members/s2"),
            format!("DELETE /orgs/{ORG}/members/s2"),
            format!("DELETE /orgs/{ORG}/members/me"),
            format!("POST /orgs/{ORG}/transfer-ownership"),
        ]
    );
    let body =
        |i: usize| -> Value { serde_json::from_str(seen[i].body.as_deref().unwrap()).unwrap() };
    assert_eq!(
        body(0),
        json!({ "email": "Bo@Example.test", "org_role": "guest", "roles": [], "return_to": "https://app.example/w/ws1" })
    );
    assert!(seen[1].header("Idempotency-Key").is_none(), "a read");
    assert_eq!(body(3), json!({ "org_role": "admin", "roles": [] }));
    assert_eq!(seen[3].header("If-Match"), Some("\"3\""));
    assert_eq!(seen[4].header("If-Match"), Some("\"4\""));
    assert_eq!(seen[5].header("If-Match"), Some("\"5\""));
    assert_eq!(body(6), json!({ "to_sub": "s2", "keep_as": "admin" }));
    for (i, r) in seen.iter().enumerate() {
        if r.method != "GET" {
            assert!(r.header("Idempotency-Key").is_some(), "request {i}");
        }
    }
}

#[test]
fn an_unknown_outcome_keeps_the_key_for_the_retry() {
    let core = MockCore::new();
    let c = core.client();
    // The first try: no answer, then a 503 on the automatic second try.
    core.force(None);
    core.force(Some((503, problem(503, "unavailable"), Some(5))));
    let e = c
        .core_invite(
            ORG,
            "bo@example.test",
            "member",
            "https://app.example/w/ws1",
        )
        .unwrap_err();
    assert_eq!(code_of(&e).as_deref(), Some("unavailable"));
    assert!(
        message_of(&e).contains("Try again in 5 seconds"),
        "{}",
        message_of(&e)
    );
    // The person taps "Try again": the same key, so the core applies it once.
    c.core_invite(
        ORG,
        "bo@example.test",
        "member",
        "https://app.example/w/ws1",
    )
    .unwrap();
    let seen = core.seen();
    let keys: Vec<_> = seen
        .iter()
        .map(|r| r.header("Idempotency-Key").unwrap().to_string())
        .collect();
    assert_eq!(keys.len(), 3);
    assert!(keys.iter().all(|k| *k == keys[0]), "{keys:?}");
    assert_eq!(core.0.applied.load(Ordering::SeqCst), 1);
}

#[test]
fn a_settled_action_gets_a_new_key() {
    let core = MockCore::new();
    let c = core.client();
    c.core_set_member_role(ORG, "s2", Some(3), "admin").unwrap();
    let first_key = core.seen()[0]
        .header("Idempotency-Key")
        .unwrap()
        .to_string();
    // The same change again with the version read before: the first answer settled its key, so
    // this is a new action; the version is stale now: 412 with a sentence.
    let e = c
        .core_set_member_role(ORG, "s2", Some(3), "admin")
        .unwrap_err();
    assert_eq!(code_of(&e).as_deref(), Some("version_conflict"));
    assert!(message_of(&e).contains("Reload"));
    assert_ne!(core.seen()[1].header("Idempotency-Key").unwrap(), first_key);
    assert_eq!(core.0.applied.load(Ordering::SeqCst), 1);
}

#[test]
fn without_a_listed_version_the_412_names_it() {
    let core = MockCore::new();
    let c = core.client();
    c.core_rename_org(ORG, None, "Design").unwrap();
    let seen = core.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].header("If-Match"), Some("\"0\""));
    assert_eq!(seen[1].header("If-Match"), Some("\"7\""));
    assert_ne!(
        seen[0].header("Idempotency-Key"),
        seen[1].header("Idempotency-Key")
    );
}

#[test]
fn refusals_become_sentences() {
    let cases: Vec<(u16, &str, &str, &str)> = vec![
        (403, "forbidden_role", "forbidden_role", "Ask an owner"),
        (409, "last_owner", "last_owner", "at least one owner"),
        (409, "already_member", "already_member", "already a member"),
        (409, "personal_org", "personal_org", "personal workspace"),
        (
            409,
            "invitation_used",
            "invitation_used",
            "already been accepted",
        ),
        (410, "invitation_expired", "invitation_expired", "expired"),
        (429, "rate_limited", "rate_limited", "Try again"),
        (404, "not_found", "not_found", "wasn't found"),
    ];
    for (status, code, want_code, want_text) in cases {
        let core = MockCore::new();
        let c = core.client();
        core.force(Some((status, problem(status, code), None)));
        let e = c.core_rename_org(ORG, Some(7), "A").unwrap_err();
        assert_eq!(code_of(&e).as_deref(), Some(want_code), "{status} {code}");
        assert!(
            message_of(&e).contains(want_text),
            "{status} {code}: {}",
            message_of(&e)
        );
        match e {
            ApiError::Http { status: s, .. } => assert_eq!(s, status),
            other => panic!("{other:?}"),
        }
    }
}

#[test]
fn insufficient_scope_asks_for_a_new_sign_in() {
    let core = MockCore::new();
    let c = core.client();
    core.force(Some((403, problem(403, "insufficient_scope"), None)));
    let e = c.core_rename_org(ORG, Some(7), "A").unwrap_err();
    assert_eq!(code_of(&e).as_deref(), Some("core_reauth_required"));
}

#[test]
fn sign_out_drops_the_v1_token_and_revokes() {
    let core = MockCore::new();
    let c = core.client();
    c.core_rename_org(ORG, Some(7), "A").unwrap();
    c.logout();
    assert!(
        *core.0.revoked.lock().unwrap(),
        "the refresh token was revoked at the core"
    );
    assert!(matches!(c.core_access_token(), Err(ApiError::SignedOut)));
}

#[test]
fn member_lists_take_people_without_an_account() {
    // GET /workspaces/:id/members as a core-authority server answers it.
    struct Members;
    impl Transport for Members {
        fn send(&self, req: &Request) -> Result<Response, String> {
            if req.url.ends_with("/api/auth/refresh") {
                return reply(
                    200,
                    json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "r2",
                            "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
                );
            }
            assert!(
                req.url.ends_with("/api/workspaces/ws1/members"),
                "{}",
                req.url
            );
            reply(
                200,
                json!({ "members": [
                    { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "role": "owner", "sub": "u1", "membershipVersion": 4 },
                    { "id": null, "email": null, "name": "Core Person", "color": "#9ca3af", "role": "member", "coreOnly": true },
                    { "userId": null, "displayName": "Other", "role": "viewer", "sub": "s9", "membershipVersion": 2 },
                ], "invites": [] }),
            )
        }
    }
    let c = Client::with_transport("https://app.example", Box::new(Members));
    c.resume_unchecked("r", user());
    let roster = c.member_roster("ws1").unwrap();
    let names: Vec<_> = roster
        .list
        .members
        .iter()
        .map(|m| m.name.as_str())
        .collect();
    assert_eq!(names, vec!["Ann", "Core Person", "Other"]);
    assert_eq!(roster.list.members[1].id, "");
    assert_eq!(roster.list.members[1].email, "");
    assert_eq!(roster.info[0].sub.as_deref(), Some("u1"));
    assert_eq!(roster.info[0].membership_version, Some(4));
    assert_eq!(roster.info[1].sub, None);
    assert_eq!(roster.info[2].sub.as_deref(), Some("s9"));
    assert_eq!(roster.info[2].membership_version, Some(2));
    // `members()` (assignees, sharing) leaves people without an account out, and reads `null`.
    let people = c.members("ws1").unwrap();
    assert_eq!(people.len(), 1);
    assert_eq!(people[0].id, "u1");
}
