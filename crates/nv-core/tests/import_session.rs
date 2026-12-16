//! The sign-in import (final-release-plan §5.4, §6.1 R1/R5): `Core::import_session` forks the
//! old app's refresh token (POST /auth/fork) into a new token family. The old app's family is
//! never spent or rotated, so the old app (Tauri on Windows, still installed) keeps working
//! beside the native one. Shared by every platform's import.

use std::sync::{Arc, Mutex};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

const SERVER: &str = "http://localhost:4417";

/// A server with two token families: the old app's ("old-*") and whatever /auth/fork starts
/// ("new-*"). Records every auth request.
#[derive(Default)]
struct State {
    /// The old app's current refresh token in its family.
    old_family: Mutex<String>,
    /// The forked family's current refresh token, once forked.
    new_family: Mutex<Option<String>>,
    /// (path, refreshToken in the body) of every auth request.
    auth_calls: Mutex<Vec<(String, String)>>,
    /// Every /auth/fork answers this instead (status, body); `None` = the real behaviour.
    fork_answer: Mutex<Option<(u16, Value)>>,
    down: Mutex<bool>,
    keychain: Arc<Mutex<Vec<String>>>,
}

#[derive(Clone)]
struct Fake(Arc<State>);

impl Fake {
    fn new() -> Fake {
        let f = Fake(Arc::default());
        *f.0.old_family.lock().unwrap() = "old-1".into();
        f
    }
}

fn reply(status: u16, body: Value) -> Result<Response, String> {
    Ok(Response {
        status,
        body: body.to_string(),
        request_id: None,
    })
}

fn session(access: &str, refresh: &str) -> Value {
    json!({
        "accessToken": access, "refreshToken": refresh, "expiresIn": 900,
        "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true }
    })
}

impl Transport for Fake {
    fn send(&self, req: &Request) -> Result<Response, String> {
        if *self.0.down.lock().unwrap() {
            return Err("could not resolve host".into());
        }
        let path = req.url.split("/api").nth(1).unwrap_or("").to_string();
        if path.starts_with("/auth/") {
            let body: Value = serde_json::from_str(req.body.as_deref().unwrap_or("{}")).unwrap();
            let token = body["refreshToken"].as_str().unwrap_or("").to_string();
            self.0
                .auth_calls
                .lock()
                .unwrap()
                .push((path.clone(), token.clone()));
            let expired = || {
                reply(
                    401,
                    json!({ "error": "Session expired, please sign in again" }),
                )
            };
            match path.as_str() {
                "/auth/fork" => {
                    if let Some((status, body)) = self.0.fork_answer.lock().unwrap().clone() {
                        return reply(status, body);
                    }
                    if token != *self.0.old_family.lock().unwrap() {
                        return expired();
                    }
                    *self.0.new_family.lock().unwrap() = Some("new-1".into());
                    return reply(200, session("acc-new-1", "new-1"));
                }
                "/auth/refresh" => {
                    let mut old = self.0.old_family.lock().unwrap();
                    if token == *old {
                        let n: u32 = old[4..].parse().unwrap();
                        *old = format!("old-{}", n + 1);
                        return reply(200, session("acc-old", &old));
                    }
                    let mut new = self.0.new_family.lock().unwrap();
                    if new.as_deref() == Some(token.as_str()) {
                        let n: u32 = token[4..].parse().unwrap();
                        let next = format!("new-{}", n + 1);
                        *new = Some(next.clone());
                        return reply(200, session(&format!("acc-{next}"), &next));
                    }
                    return expired();
                }
                _ => return reply(404, json!({ "error": "Not found" })),
            }
        }
        let bearer = req.bearer.clone().unwrap_or_default();
        if !bearer.starts_with("acc-new-") {
            return reply(401, json!({ "error": "Not signed in" }));
        }
        match path.as_str() {
            "/workspaces" => reply(
                200,
                json!([{ "id": "w1", "name": "Home", "role": "owner", "createdAt": "2026-12-01T00:00:00Z" }]),
            ),
            _ => reply(404, json!({ "error": "Not found" })),
        }
    }
}

struct Keeper(Arc<Mutex<Vec<String>>>);
impl TokenListener for Keeper {
    fn on_token_rotated(&self, refresh_token: String) {
        self.0.lock().unwrap().push(refresh_token);
    }
}

fn core(fake: &Fake) -> Arc<Core> {
    let core = Core::with_transport(SERVER, Box::new(fake.clone()), None);
    core.set_token_listener(Arc::new(Keeper(fake.0.keychain.clone())));
    core
}

#[test]
fn import_forks_the_old_token_into_a_new_family() {
    let fake = Fake::new();
    let core = core(&fake);

    let s = core.import_session("old-1".into()).unwrap();
    assert_eq!(s.user.email, "a@b.c");
    assert_eq!(s.refresh_token, "new-1");
    assert_eq!(core.refresh_token().as_deref(), Some("new-1"));
    // The new token reached the app's keychain.
    assert_eq!(
        fake.0.keychain.lock().unwrap().as_slice(),
        ["new-1".to_string()]
    );
    // Only /auth/fork saw the old token: it was never refreshed (rotated) by the new app.
    assert_eq!(
        fake.0.auth_calls.lock().unwrap().as_slice(),
        [("/auth/fork".to_string(), "old-1".to_string())]
    );
    // The imported session works.
    assert_eq!(core.workspaces().unwrap().len(), 1);
}

#[test]
fn both_apps_keep_refreshing_after_an_import() {
    let fake = Fake::new();
    let core = core(&fake);
    core.import_session("old-1".into()).unwrap();

    // The old app refreshes its own token: its family is untouched by the fork.
    let old_app = Core::with_transport(SERVER, Box::new(fake.clone()), None);
    let old = old_app.restore_session("old-1".into()).unwrap();
    assert_eq!(old.refresh_token, "old-2");

    // The new app refreshes its own family, never the old token.
    let again = core.resume_session("ignored".into());
    match again {
        ResumeOutcome::Restored { signed_in } => assert_eq!(signed_in.refresh_token, "new-2"),
        other => panic!("expected Restored, got {other:?}"),
    }
    assert_eq!(fake.0.keychain.lock().unwrap().last().unwrap(), "new-2");
    let calls = fake.0.auth_calls.lock().unwrap();
    let refreshed_old_by_new_app = calls
        .iter()
        .filter(|(p, t)| p == "/auth/refresh" && t.starts_with("old-"))
        .count();
    assert_eq!(
        refreshed_old_by_new_app, 1,
        "only the old app's own refresh"
    );
}

#[test]
fn a_rejected_old_token_is_signed_out() {
    let fake = Fake::new();
    let core = core(&fake);
    let err = core
        .import_session("old-0-rotated-long-ago".into())
        .unwrap_err();
    assert!(matches!(err, CoreError::SignedOut), "{err:?}");
    assert_eq!(core.refresh_token(), None);
    assert!(fake.0.keychain.lock().unwrap().is_empty());
}

#[test]
fn a_proxy_401_page_is_not_a_sign_out() {
    let fake = Fake::new();
    *fake.0.fork_answer.lock().unwrap() = Some((401, json!("<html>login to wifi</html>")));
    let err = core(&fake).import_session("old-1".into()).unwrap_err();
    assert!(
        matches!(err, CoreError::Server { status: 401, .. }),
        "{err:?}"
    );
}

#[test]
fn no_network_or_a_rate_limit_can_be_retried_later() {
    let fake = Fake::new();
    let core = core(&fake);
    *fake.0.down.lock().unwrap() = true;
    let err = core.import_session("old-1".into()).unwrap_err();
    assert!(matches!(err, CoreError::Network { .. }), "{err:?}");

    *fake.0.down.lock().unwrap() = false;
    *fake.0.fork_answer.lock().unwrap() = Some((429, json!({ "error": "Too many requests" })));
    let err = core.import_session("old-1".into()).unwrap_err();
    assert!(
        matches!(err, CoreError::Server { status: 429, .. }),
        "{err:?}"
    );
    assert_eq!(core.refresh_token(), None);

    // Next launch: it works, and the old token is still the old app's.
    *fake.0.fork_answer.lock().unwrap() = None;
    assert_eq!(
        core.import_session("old-1".into()).unwrap().refresh_token,
        "new-1"
    );
    assert_eq!(*fake.0.old_family.lock().unwrap(), "old-1");
}
