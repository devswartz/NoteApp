//! Universal Core sign-in (OIDC code + PKCE, public client) against a scripted transport.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_api::{
    callback_params, pkce_challenge, ApiError, Client, Request, Response, Transport, OIDC_PREFIX,
};
use serde_json::json;

#[derive(Debug, Clone, PartialEq)]
enum Seen {
    Json(Request),
    Form { url: String, form: String },
}

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<Response>>>,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Script {
    fn reply(&self, status: u16, body: serde_json::Value) -> &Self {
        self.replies.lock().unwrap().push_back(Response {
            status,
            body: body.to_string(),
            request_id: None,
        });
        self
    }
    fn seen(&self) -> Vec<Seen> {
        self.seen.lock().unwrap().clone()
    }
    fn next(&self) -> Result<Response, String> {
        Ok(self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("an unscripted request"))
    }
}

impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        self.seen.lock().unwrap().push(Seen::Json(req.clone()));
        self.next()
    }
    fn send_form(&self, url: &str, form: &str) -> Result<Response, String> {
        self.seen.lock().unwrap().push(Seen::Form {
            url: url.into(),
            form: form.into(),
        });
        self.next()
    }
}

const ISS: &str = "https://core.example";
const REDIRECT: &str = "com.devswartz.notivelo:/oauth/callback";

fn config() -> serde_json::Value {
    json!({ "signupMode": "invite", "signupOpen": false, "localPasswords": true,
            "oidc": { "name": "Church Platform", "issuer": ISS, "clientId": "notivelo-native", "scopes": "openid email profile offline_access", "loginUrl": "/api/auth/oidc/login" } })
}
fn discovery() -> serde_json::Value {
    json!({ "issuer": ISS, "authorization_endpoint": format!("{ISS}/auth"), "token_endpoint": format!("{ISS}/token"), "revocation_endpoint": format!("{ISS}/token/revocation"), "jwks_uri": format!("{ISS}/jwks") })
}
fn user() -> serde_json::Value {
    json!({ "id": "u1", "email": "a@church.example", "name": "Ann", "color": "#123456", "emailVerified": true })
}

fn begin(s: &Script, c: &Client) -> (String, std::collections::HashMap<String, String>) {
    s.reply(200, config()).reply(200, discovery());
    let start = c.oidc_begin(REDIRECT).unwrap();
    let q = callback_params(&start.authorize_url);
    assert!(start.authorize_url.starts_with(&format!("{ISS}/auth?")));
    (start.state, q)
}

fn form_of(seen: &Seen) -> std::collections::HashMap<String, String> {
    match seen {
        Seen::Form { form, .. } => callback_params(&format!("?{form}")),
        other => panic!("expected a form post, got {other:?}"),
    }
}

#[test]
fn auth_config_says_whether_to_offer_the_core() {
    let s = Script::default();
    s.reply(200, config())
        .reply(200, json!({ "signupMode": "invite", "signupOpen": true }));
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let cfg = c.auth_config().unwrap();
    assert_eq!(cfg.native_oidc().unwrap().name, "Church Platform");
    assert_eq!(cfg.local_passwords, Some(true));
    let none = c.auth_config().unwrap();
    assert!(none.native_oidc().is_none(), "older servers: no button");
}

#[test]
fn full_flow_pkce_link_refresh_and_sign_out() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let (state, q) = begin(&s, &c);
    assert_eq!(q["response_type"], "code");
    assert_eq!(q["client_id"], "notivelo-native");
    assert_eq!(q["redirect_uri"], REDIRECT);
    assert_eq!(q["code_challenge_method"], "S256");
    assert_eq!(q["prompt"], "consent", "offline_access needs consent");
    assert_eq!(q["scope"], "openid email profile offline_access");
    assert_eq!(q["state"], state);
    assert!(q["nonce"].len() >= 32);

    s.reply(200, json!({ "access_token": "at1", "expires_in": 900, "refresh_token": "rt1", "id_token": "idt", "token_type": "Bearer" }))
        .reply(200, json!({ "user": user(), "outcome": "linked" }));
    let session = c
        .oidc_complete(&format!(
            "{REDIRECT}?code=abc%2Bdef&state={state}&iss=https%3A%2F%2Fcore.example"
        ))
        .unwrap();
    assert_eq!(session.user.email, "a@church.example");
    assert_eq!(session.refresh_token, format!("{OIDC_PREFIX}rt1"));
    assert_eq!(
        c.session_refresh_token().as_deref(),
        Some("oidc1.rt1"),
        "stored like today, marked as the core's"
    );

    let seen = s.seen();
    let token = form_of(&seen[2]);
    assert!(matches!(&seen[2], Seen::Form { url, .. } if url == "https://core.example/token"));
    assert_eq!(token["grant_type"], "authorization_code");
    assert_eq!(token["code"], "abc+def");
    assert_eq!(token["redirect_uri"], REDIRECT);
    assert_eq!(
        pkce_challenge(&token["code_verifier"]),
        q["code_challenge"],
        "the verifier matches the challenge"
    );
    let Seen::Json(link) = &seen[3] else { panic!() };
    assert_eq!(link.url, "https://app.example/api/auth/oidc/link");
    assert_eq!(link.bearer.as_deref(), Some("at1"));
    assert!(link
        .body
        .as_deref()
        .unwrap()
        .contains("\"idToken\":\"idt\""));

    // Calls use the core's access token as the bearer.
    s.reply(200, json!([]));
    c.workspaces().unwrap();
    let Seen::Json(w) = &s.seen()[4] else {
        panic!()
    };
    assert_eq!(w.bearer.as_deref(), Some("at1"));

    // Refresh goes to the core, rotates, and keeps the marker.
    s.reply(
        200,
        json!({ "access_token": "at2", "expires_in": 900, "refresh_token": "rt2" }),
    );
    let r = c.refresh().unwrap();
    assert_eq!(r.access_token, "at2");
    assert_eq!(c.session_refresh_token().as_deref(), Some("oidc1.rt2"));
    let f = form_of(&s.seen()[5]);
    assert_eq!(f["grant_type"], "refresh_token");
    assert_eq!(f["refresh_token"], "rt1");
    assert_eq!(f["client_id"], "notivelo-native");

    // Sign-out revokes at the core, not at /auth/logout.
    s.reply(200, json!({}));
    c.logout();
    let last = s.seen().pop().unwrap();
    assert!(
        matches!(&last, Seen::Form { url, .. } if url == "https://core.example/token/revocation")
    );
    assert_eq!(form_of(&last)["token"], "rt2");
    assert!(c.session_refresh_token().is_none());
}

#[test]
fn restore_after_restart_finds_the_core_again_and_a_refused_refresh_signs_out() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    s.reply(200, config())
        .reply(200, discovery())
        .reply(
            200,
            json!({ "access_token": "at9", "expires_in": 900, "refresh_token": "rt9" }),
        )
        .reply(200, user());
    let sess = c.restore("oidc1.rt8").unwrap();
    assert_eq!(sess.user.id, "u1");
    assert_eq!(c.session_refresh_token().as_deref(), Some("oidc1.rt9"));
    let Seen::Json(me) = &s.seen()[3] else {
        panic!()
    };
    assert_eq!(me.url, "https://app.example/api/me");

    s.reply(400, json!({ "error": "invalid_grant" }));
    assert_eq!(c.refresh(), Err(ApiError::SignedOut));
    assert!(c.session_refresh_token().is_none());
}

#[test]
fn the_callback_must_match_the_pending_sign_in() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let _ = begin(&s, &c);
    let e = c
        .oidc_complete(&format!("{REDIRECT}?code=x&state=forged"))
        .unwrap_err();
    assert!(matches!(e, ApiError::Http { code: Some(ref c), .. } if c == "oidc_state"));
    // Single use: the pending sign-in is gone after any answer.
    let e = c
        .oidc_complete(&format!("{REDIRECT}?code=x&state=forged"))
        .unwrap_err();
    assert!(matches!(e, ApiError::Http { code: Some(ref c), .. } if c == "oidc_no_pending"));

    let (state, _) = begin(&s, &c);
    let e = c
        .oidc_complete(&format!("{REDIRECT}?error=access_denied&state={state}"))
        .unwrap_err();
    assert!(
        matches!(e, ApiError::Http { status: 401, code: Some(ref c), .. } if c == "access_denied")
    );

    let (state, _) = begin(&s, &c);
    let e = c
        .oidc_complete(&format!(
            "{REDIRECT}?code=x&state={state}&iss=https%3A%2F%2Fevil.example"
        ))
        .unwrap_err();
    assert!(matches!(e, ApiError::Http { code: Some(ref c), .. } if c == "oidc_issuer"));
    assert!(
        s.seen().iter().all(|x| !matches!(x, Seen::Form { .. })),
        "nothing was exchanged"
    );
}

#[test]
fn a_server_without_the_core_refuses_to_begin() {
    let s = Script::default();
    s.reply(200, json!({ "signupMode": "open", "signupOpen": true }));
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let e = c.oidc_begin(REDIRECT).unwrap_err();
    assert!(
        matches!(e, ApiError::Http { status: 404, code: Some(ref c), .. } if c == "oidc_unavailable")
    );
}

#[test]
fn callback_params_decode() {
    let p = callback_params("notivelo://oauth/callback?a=1&b=x%20y+z&a=2#frag");
    assert_eq!(p["a"], "1");
    assert_eq!(p["b"], "x y z");
    assert_eq!(
        pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        "RFC 7636 appendix B"
    );
}

// ── Contract v0 alignment: resource, per-platform client, refresh discipline (review R1) ──

fn config_v0(clients: serde_json::Value) -> serde_json::Value {
    json!({ "signupMode": "invite", "signupOpen": false, "localPasswords": true,
            "oidc": { "name": "Church Platform", "issuer": ISS, "clientId": "notivelo-native", "clients": clients,
                      "scopes": "openid email profile offline_access", "audience": "https://app.example/api" } })
}

#[test]
fn resource_and_the_platform_client_come_from_the_server() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let mut clients = serde_json::Map::new();
    clients.insert(nv_api::native_platform().into(), json!("notivelo-here"));
    s.reply(200, config_v0(serde_json::Value::Object(clients)))
        .reply(200, discovery());
    let start = c.oidc_begin(REDIRECT).unwrap();
    let q = callback_params(&start.authorize_url);
    assert_eq!(q["client_id"], "notivelo-here", "this platform's client id");
    assert_eq!(
        q["resource"], "https://app.example/api",
        "RFC 8707 resource = our API"
    );
    s.reply(200, json!({ "access_token": "at1", "expires_in": 900, "refresh_token": "rt1", "id_token": "idt" }))
        .reply(200, json!({ "user": user(), "outcome": "existing" }));
    c.oidc_complete(&format!("{REDIRECT}?code=c&state={}", start.state))
        .unwrap();
    let token = form_of(&s.seen()[2]);
    assert_eq!(token["resource"], "https://app.example/api");
    assert_eq!(token["client_id"], "notivelo-here");
    s.reply(
        200,
        json!({ "access_token": "at2", "expires_in": 900, "refresh_token": "rt2" }),
    );
    c.refresh().unwrap();
    let r = form_of(&s.seen()[4]);
    assert_eq!(r["resource"], "https://app.example/api");

    // A platform not rolled out yet (absent from `clients`) gets no button.
    let s2 = Script::default();
    s2.reply(200, config_v0(json!({ "nowhere": "x" })));
    let c2 = Client::with_transport("https://app.example", Box::new(s2.clone()));
    assert!(c2.auth_config().unwrap().native_oidc().is_none());
}

#[test]
fn the_rotated_token_is_persisted_before_anything_else_can_fail() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let kept = Arc::new(Mutex::new(Vec::<String>::new()));
    let k = kept.clone();
    c.set_on_rotated(Some(Arc::new(move |t: &str| {
        k.lock().unwrap().push(t.to_string())
    })));
    // Restore: the core rotates rt8 → rt9, then GET /me fails (the server is down).
    s.reply(200, config())
        .reply(200, discovery())
        .reply(
            200,
            json!({ "access_token": "at9", "expires_in": 900, "refresh_token": "rt9" }),
        )
        .reply(503, json!({}))
        .reply(503, json!({}))
        .reply(503, json!({}));
    assert!(c.restore("oidc1.rt8").is_err());
    assert_eq!(
        kept.lock().unwrap().as_slice(),
        ["oidc1.rt9"],
        "rt9 reached secure storage"
    );
    assert_eq!(
        c.session_refresh_token().as_deref(),
        Some("oidc1.rt9"),
        "and rt8 is never sent again"
    );
}

#[test]
fn no_refresh_while_offline_and_only_invalid_grant_signs_out() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    c.resume_unchecked("oidc1.rt1", serde_json::from_value(user()).unwrap());
    c.set_reachable(false);
    assert!(matches!(c.refresh(), Err(ApiError::Network(_))));
    assert!(s.seen().is_empty(), "the refresh token wasn't spent");
    assert_eq!(c.session_refresh_token().as_deref(), Some("oidc1.rt1"));

    c.set_reachable(true);
    s.reply(200, config()).reply(200, discovery()).reply(
        400,
        json!({ "error": "invalid_request", "error_description": "bad resource" }),
    );
    assert!(matches!(
        c.refresh(),
        Err(ApiError::Http { status: 400, .. })
    ));
    assert_eq!(
        c.session_refresh_token().as_deref(),
        Some("oidc1.rt1"),
        "a misconfiguration keeps the session"
    );
    s.reply(400, json!({ "error": "invalid_grant" }));
    assert_eq!(c.refresh(), Err(ApiError::SignedOut));
    assert!(c.session_refresh_token().is_none());
}

#[test]
fn concurrent_callers_share_one_refresh() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    c.resume_unchecked("oidc1.rt1", serde_json::from_value(user()).unwrap());
    s.reply(200, config()).reply(200, discovery()).reply(
        200,
        json!({ "access_token": "at2", "expires_in": 900, "refresh_token": "rt2" }),
    );
    let tokens: Vec<String> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..8)
            .map(|_| sc.spawn(|| c.access_token().unwrap()))
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    assert!(tokens.iter().all(|t| t == "at2"));
    let forms = s
        .seen()
        .iter()
        .filter(|x| matches!(x, Seen::Form { .. }))
        .count();
    assert_eq!(forms, 1, "one refresh, so rt1 is presented exactly once");
}

/// A step-up ("Sign in again" after `core_reauth_required`) extends the same grant at the core, and
/// revoking any refresh token of a grant revokes all of it. So signing in again while signed in
/// must only replace the stored token: no revocation of the old one. Only `logout` revokes.
#[test]
fn signing_in_again_replaces_the_token_without_revoking_the_old_one() {
    let s = Script::default();
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let revocations = |s: &Script| {
        s.seen()
            .iter()
            .filter(|x| matches!(x, Seen::Form { url, .. } if url.ends_with("/revocation")))
            .count()
    };
    let (state, _) = begin(&s, &c);
    s.reply(200, json!({ "access_token": "at1", "expires_in": 900, "refresh_token": "rt1", "id_token": "idt", "token_type": "Bearer" }))
        .reply(200, json!({ "user": user(), "outcome": "linked" }));
    c.oidc_complete(&format!("{REDIRECT}?code=c1&state={state}"))
        .unwrap();
    assert_eq!(c.session_refresh_token().as_deref(), Some("oidc1.rt1"));

    // Sign in again while signed in (the same grant, now with core:orgs.manage).
    let (state, _) = begin(&s, &c);
    s.reply(200, json!({ "access_token": "at2", "expires_in": 900, "refresh_token": "rt2", "id_token": "idt2", "token_type": "Bearer" }))
        .reply(200, json!({ "user": user(), "outcome": "linked" }));
    c.oidc_complete(&format!("{REDIRECT}?code=c2&state={state}"))
        .unwrap();
    assert_eq!(c.session_refresh_token().as_deref(), Some("oidc1.rt2"));
    assert_eq!(revocations(&s), 0, "the old refresh token is not revoked");
    assert!(
        !s.seen()
            .iter()
            .any(|x| matches!(x, Seen::Json(r) if r.url.ends_with("/auth/logout"))),
        "nor signed out at the server"
    );

    // The new token refreshes (the grant is alive).
    s.reply(
        200,
        json!({ "access_token": "at3", "expires_in": 900, "refresh_token": "rt3" }),
    );
    c.refresh().unwrap();
    assert_eq!(form_of(s.seen().last().unwrap())["refresh_token"], "rt2");

    // Only sign-out revokes, once, with the current token.
    s.reply(200, json!({}));
    c.logout();
    assert_eq!(revocations(&s), 1);
    assert_eq!(form_of(s.seen().last().unwrap())["token"], "rt3");
}

/// "Create account": `prompt=create` only when the core's discovery document lists it, and never
/// when sign-up is by invitation. State, nonce and PKCE are the same as for signing in.
#[test]
fn sign_up_asks_for_the_sign_up_page_only_when_the_core_lists_it() {
    let with_create = || {
        let mut d = discovery();
        d["prompt_values_supported"] = json!(["none", "login", "consent", "create"]);
        d
    };
    let open = |scopes: &str| {
        let mut c = config();
        c["signup"] = json!("open");
        c["signupDirect"] = json!(true);
        c["oidc"]["scopes"] = json!(scopes);
        c
    };
    let prompt = |cfg: serde_json::Value, disc: serde_json::Value, signup: bool| {
        let s = Script::default();
        s.reply(200, cfg).reply(200, disc);
        let c = Client::with_transport("https://app.example", Box::new(s.clone()));
        let start = if signup {
            c.oidc_begin_signup(REDIRECT).unwrap()
        } else {
            c.oidc_begin(REDIRECT).unwrap()
        };
        let q = callback_params(&start.authorize_url);
        assert_eq!(q["state"], start.state);
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["redirect_uri"], REDIRECT);
        assert!(q["nonce"].len() >= 32);
        q.get("prompt").cloned()
    };
    let offline = "openid email profile offline_access";

    // A core that doesn't list it gets today's request.
    assert_eq!(
        prompt(open(offline), discovery(), true).as_deref(),
        Some("consent")
    );
    // Listed: the sign-up page, and consent still (the refresh token needs it).
    assert_eq!(
        prompt(open(offline), with_create(), true).as_deref(),
        Some("create consent")
    );
    assert_eq!(
        prompt(open("openid email profile"), with_create(), true).as_deref(),
        Some("create")
    );
    // Signing in is unchanged whatever the core lists.
    assert_eq!(
        prompt(open(offline), with_create(), false).as_deref(),
        Some("consent")
    );
    assert_eq!(
        prompt(open("openid email profile"), with_create(), false),
        None
    );
    // Invitation only: never the sign-up page, whatever the core lists.
    let mut invite = open(offline);
    invite["signup"] = json!("invite");
    assert_eq!(
        prompt(invite, with_create(), true).as_deref(),
        Some("consent")
    );
    // The server decides: without its `signupDirect` (off switch, older server, sign-up not
    // open) discovery alone never sends it.
    let mut switched_off = open(offline);
    switched_off["signupDirect"] = json!(false);
    assert_eq!(
        prompt(switched_off, with_create(), true).as_deref(),
        Some("consent")
    );
    let mut unsaid = open(offline);
    unsaid.as_object_mut().unwrap().remove("signup");
    assert_eq!(
        prompt(unsaid, with_create(), true).as_deref(),
        Some("consent")
    );
}

#[test]
fn a_core_that_refuses_the_sign_up_page_is_not_asked_again() {
    let s = Script::default();
    let mut d = discovery();
    d["prompt_values_supported"] = json!(["consent", "create"]);
    let mut cfg = config();
    cfg["signup"] = json!("open");
    cfg["signupDirect"] = json!(true);
    s.reply(200, cfg.clone()).reply(200, d.clone());
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let start = c.oidc_begin_signup(REDIRECT).unwrap();
    assert_eq!(
        callback_params(&start.authorize_url)["prompt"],
        "create consent"
    );
    assert!(!c.oidc_create_refused());
    // Never with a second-factor demand: a new account couldn't finish it.
    assert!(!callback_params(&start.authorize_url).contains_key("acr_values"));
    // Rolled back: the core still lists the value and answers invalid_request.
    let err = c
        .oidc_complete(&format!(
            "{REDIRECT}?error=invalid_request&state={}",
            start.state
        ))
        .unwrap_err();
    assert!(
        matches!(err, ApiError::Http { code: Some(ref c), .. } if c == "oidc_create_refused"),
        "the app starts again once"
    );
    assert!(c.oidc_create_refused());
    // The next try is the sign-in page (which offers "Create an account"), and it works.
    s.reply(200, cfg).reply(200, d);
    let again = c.oidc_begin_signup(REDIRECT).unwrap();
    assert_eq!(callback_params(&again.authorize_url)["prompt"], "consent");
    // A second invalid_request (no `create` was sent this time) is the normal error: no loop.
    let e = c
        .oidc_complete(&format!(
            "{REDIRECT}?error=invalid_request&state={}",
            again.state
        ))
        .unwrap_err();
    assert!(matches!(e, ApiError::Http { code: Some(ref c), .. } if c == "invalid_request"));

    // The answer must carry our state, and the core's issuer when it names one.
    let s3 = Script::default();
    let mut cfg3 = config();
    cfg3["signup"] = json!("open");
    cfg3["signupDirect"] = json!(true);
    let mut d3 = discovery();
    d3["prompt_values_supported"] = json!(["create"]);
    s3.reply(200, cfg3).reply(200, d3);
    let c3 = Client::with_transport("https://app.example", Box::new(s3.clone()));
    let start3 = c3.oidc_begin_signup(REDIRECT).unwrap();
    let e = c3
        .oidc_complete(&format!(
            "{REDIRECT}?error=invalid_request&iss=https%3A%2F%2Fevil.example&state={}",
            start3.state
        ))
        .unwrap_err();
    assert!(matches!(e, ApiError::Http { code: Some(ref c), .. } if c == "invalid_request"));
    assert!(!c3.oidc_create_refused());

    // A refused sign-in (no `create` sent) changes nothing.
    let s2 = Script::default();
    s2.reply(200, config()).reply(200, discovery());
    let c2 = Client::with_transport("https://app.example", Box::new(s2.clone()));
    let start2 = c2.oidc_begin(REDIRECT).unwrap();
    let _ = c2.oidc_complete(&format!(
        "{REDIRECT}?error=invalid_request&state={}",
        start2.state
    ));
    assert!(!c2.oidc_create_refused());
}

#[test]
fn sign_up_comes_back_signed_in_like_sign_in() {
    let s = Script::default();
    let mut d = discovery();
    d["prompt_values_supported"] = json!(["create"]);
    let mut cfg = config();
    cfg["signup"] = json!("open");
    cfg["signupDirect"] = json!(true);
    s.reply(200, cfg).reply(200, d);
    let c = Client::with_transport("https://app.example", Box::new(s.clone()));
    let start = c.oidc_begin_signup(REDIRECT).unwrap();
    assert_eq!(
        callback_params(&start.authorize_url)["prompt"],
        "create consent"
    );
    s.reply(200, json!({ "access_token": "at1", "expires_in": 900, "refresh_token": "rt1", "id_token": "idt", "token_type": "Bearer" }))
        .reply(200, json!({ "user": user(), "outcome": "created" }));
    let session = c
        .oidc_complete(&format!("{REDIRECT}?code=abc&state={}", start.state))
        .unwrap();
    assert_eq!(session.user.email, "a@church.example");
    assert_eq!(session.refresh_token, format!("{OIDC_PREFIX}rt1"));
    // A callback for another state is refused, as for signing in.
    s.reply(200, {
        let mut c2 = config();
        c2["signup"] = json!("open");
        c2
    })
    .reply(200, discovery());
    c.oidc_begin_signup(REDIRECT).unwrap();
    assert!(c
        .oidc_complete(&format!("{REDIRECT}?code=abc&state=someone-elses"))
        .is_err());
}
