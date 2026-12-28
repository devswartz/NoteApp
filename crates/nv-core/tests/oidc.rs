//! "Sign in with <core>" through the Core API (uniffi boundary), against a scripted transport.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_api::{callback_params, Request, Response, Transport};
use nv_core::*;
use serde_json::json;

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<Response>>>,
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
    fn send(&self, _req: &Request) -> Result<Response, String> {
        self.next()
    }
    fn send_form(&self, _url: &str, _form: &str) -> Result<Response, String> {
        self.next()
    }
}

const ISS: &str = "https://core.example";

fn config(passwords: bool) -> serde_json::Value {
    json!({ "signupOpen": false, "localPasswords": passwords,
            "oidc": { "name": "Church Platform", "issuer": ISS, "clientId": "notivelo-native", "scopes": "openid email offline_access" } })
}

#[test]
fn options_show_the_button_only_when_advertised() {
    let s = Script::default();
    s.reply(200, config(true))
        .reply(200, config(false))
        .reply(200, json!({ "signupOpen": true }));
    let core = Core::with_transport("https://app.example", Box::new(s.clone()), None);
    let o = core.sign_in_options().unwrap();
    assert_eq!(o.core_name.as_deref(), Some("Church Platform"));
    assert!(o.passwords);
    assert!(
        !core.sign_in_options().unwrap().passwords,
        "AUTH_MODE=oidc: no password form"
    );
    let old = core.sign_in_options().unwrap();
    assert_eq!(old.core_name, None);
    assert!(old.passwords && old.signup_open);
}

#[test]
fn begin_and_finish_sign_in_keeps_the_token_like_today() {
    let s = Script::default();
    s.reply(200, config(true)).reply(
        200,
        json!({ "issuer": ISS, "authorization_endpoint": format!("{ISS}/auth"), "token_endpoint": format!("{ISS}/token") }),
    );
    let core = Core::with_transport("https://app.example", Box::new(s.clone()), None);
    let start = core
        .begin_core_sign_in("com.devswartz.notivelo:/oauth/callback".into())
        .unwrap();
    let q = callback_params(&start.authorize_url);
    assert_eq!(q["state"], start.state);
    s.reply(200, json!({ "access_token": "at", "expires_in": 900, "refresh_token": "rt", "id_token": "idt" }))
        .reply(200, json!({ "outcome": "created", "user": { "id": "u7", "email": "n@church.example", "name": "N", "color": "#000000", "emailVerified": true } }));
    let signed = core
        .finish_core_sign_in(format!(
            "com.devswartz.notivelo:/oauth/callback?code=c&state={}",
            start.state
        ))
        .unwrap();
    assert_eq!(signed.user.id, "u7");
    assert_eq!(signed.refresh_token, "oidc1.rt");
    assert_eq!(core.refresh_token().as_deref(), Some("oidc1.rt"));

    let cancelled = {
        s.reply(200, config(true)).reply(
            200,
            json!({ "issuer": ISS, "authorization_endpoint": format!("{ISS}/auth"), "token_endpoint": format!("{ISS}/token") }),
        );
        let st = core
            .begin_core_sign_in("notivelo://oauth/callback".into())
            .unwrap();
        core.finish_core_sign_in(format!(
            "notivelo://oauth/callback?error=access_denied&state={}",
            st.state
        ))
        .unwrap_err()
    };
    assert!(
        matches!(cancelled, CoreError::Server { status: 401, code: Some(ref c), .. } if c == "access_denied")
    );
}

#[test]
fn create_account_follows_what_the_server_says_about_sign_up() {
    let core_only = |signup: Option<&str>, direct: Option<bool>| {
        let mut c = config(false);
        if let Some(v) = signup {
            c["signup"] = json!(v);
        }
        if let Some(v) = direct {
            c["signupDirect"] = json!(v);
        }
        c
    };
    let ask = |cfg: serde_json::Value| {
        let s = Script::default();
        s.reply(200, cfg);
        Core::with_transport("https://app.example", Box::new(s.clone()), None)
            .sign_in_options()
            .unwrap()
            .core_signup
    };
    assert_eq!(ask(core_only(Some("open"), Some(true))), CoreSignup::Direct);
    assert_eq!(ask(core_only(Some("open"), None)), CoreSignup::Explain);
    assert_eq!(ask(core_only(Some("invite"), None)), CoreSignup::Invite);
    assert_eq!(
        ask(core_only(Some("invite"), Some(true))),
        CoreSignup::Invite,
        "invitation only wins"
    );
    assert_eq!(ask(core_only(None, None)), CoreSignup::Off, "older server");
    // With passwords on, the form keeps its own "Create an account".
    let mut both = config(true);
    both["signup"] = json!("open");
    both["signupDirect"] = json!(true);
    assert_eq!(ask(both), CoreSignup::Off);
    assert_eq!(ask(json!({ "signupOpen": true })), CoreSignup::Off);
}

#[test]
fn begin_core_sign_up_opens_the_sign_up_page_when_the_core_lists_it() {
    let s = Script::default();
    let mut cfg = config(false);
    cfg["signup"] = json!("open");
    cfg["signupDirect"] = json!(true);
    s.reply(200, cfg.clone()).reply(
        200,
        json!({ "issuer": ISS, "authorization_endpoint": format!("{ISS}/auth"), "token_endpoint": format!("{ISS}/token"), "prompt_values_supported": ["consent", "create"] }),
    );
    let core = Core::with_transport("https://app.example", Box::new(s.clone()), None);
    let start = core
        .begin_core_sign_up("com.devswartz.notivelo:/oauth/callback".into())
        .unwrap();
    let q = callback_params(&start.authorize_url);
    assert_eq!(q["prompt"], "create consent");
    assert_eq!(q["state"], start.state);
    s.reply(200, json!({ "access_token": "at", "expires_in": 900, "refresh_token": "rt", "id_token": "idt" }))
        .reply(200, json!({ "outcome": "created", "user": { "id": "u9", "email": "new@church.example", "name": "New", "color": "#000000", "emailVerified": true } }));
    let signed = core
        .finish_core_sign_in(format!(
            "com.devswartz.notivelo:/oauth/callback?code=c&state={}",
            start.state
        ))
        .unwrap();
    assert_eq!(signed.user.id, "u9");

    // A core that doesn't list it: the same request as signing in.
    s.reply(200, cfg).reply(
        200,
        json!({ "issuer": ISS, "authorization_endpoint": format!("{ISS}/auth"), "token_endpoint": format!("{ISS}/token") }),
    );
    let plain = core
        .begin_core_sign_up("com.devswartz.notivelo:/oauth/callback".into())
        .unwrap();
    assert_eq!(callback_params(&plain.authorize_url)["prompt"], "consent");
}
