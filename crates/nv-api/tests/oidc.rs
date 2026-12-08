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
