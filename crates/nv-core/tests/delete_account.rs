//! Delete account through the Core for an account on the shared login: the preview says
//! `shared` and carries the server's address; DELETE is refused with `delete_at_core` and the
//! session stays. HTTP is scripted.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<(u16, Value)>>>,
    seen: Arc<Mutex<Vec<String>>>,
}
impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back((status, body));
        self
    }
    fn take(&self) -> Vec<String> {
        self.seen.lock().unwrap().drain(..).collect()
    }
}
impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        let path = req.url.split("/api").nth(1).unwrap_or(&req.url);
        self.seen
            .lock()
            .unwrap()
            .push(format!("{} {path}", req.method));
        let (status, body) = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| format!("unscripted: {} {}", req.method, req.url))?;
        Ok(Response {
            status,
            body: body.to_string(),
            request_id: None,
        })
    }
}

fn core(s: &Script) -> Arc<Core> {
    s.reply(
        200,
        json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
    );
    let core = Core::with_transport("http://localhost:4417", Box::new(s.clone()), None);
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    s.take();
    core
}

const URL: &str = "https://id.example.test/account/delete?app=notivelo&return_to=https%3A%2F%2Fapp.example.test%2F";

#[test]
fn a_password_account_reads_as_before() {
    let s = Script::default();
    let core = core(&s);
    // An older server: no `deleteConfirm`. No second request is made.
    s.reply(
        200,
        json!({ "deletedWorkspaces": [{ "id": "w1", "name": "Mine" }], "privateNotebooks": 2 }),
    );
    let p = core.account_deletion_preview().unwrap();
    assert_eq!(s.take(), ["GET /auth/account/deletion-preview"]);
    assert_eq!(p.delete_confirm, None);
    assert_eq!(p.shared_delete_url, None);
    assert_eq!(p.shared_provider, None);
    assert_eq!(p.deleted_workspaces[0].name, "Mine");
    assert_eq!(p.deleted_workspaces[0].has_others, None);
    assert!(p.blocked_workspaces.is_empty() && p.closing_workspaces.is_empty());
    assert_eq!(p.private_notebooks, 2);

    s.reply(200, json!({ "deleteConfirm": "password" }));
    let p = core.account_deletion_preview().unwrap();
    assert_eq!(p.delete_confirm.as_deref(), Some("password"));
    assert_eq!(p.shared_delete_url, None);
}

#[test]
fn a_shared_account_gets_the_servers_url_and_the_accounts_name() {
    let s = Script::default();
    let core = core(&s);
    s.reply(
        200,
        json!({ "deleteConfirm": "shared", "sharedDeleteUrl": URL,
                "deletedWorkspaces": [{ "id": "w1", "name": "Mine", "hasOthers": false }],
                "blockedWorkspaces": [{ "id": "w2", "name": "Choir" }],
                "closingWorkspaces": [{ "id": "w3", "name": "Drafts" }] }),
    );
    s.reply(
        200,
        json!({ "signupOpen": true,
                "oidc": { "name": "Notivelo account", "issuer": "https://id.example.test" } }),
    );
    let p = core.account_deletion_preview().unwrap();
    assert_eq!(p.deleted_workspaces[0].has_others, Some(false));
    assert_eq!(p.blocked_workspaces[0].name, "Choir");
    assert_eq!(p.closing_workspaces[0].name, "Drafts");
    assert_eq!(
        s.take(),
        ["GET /auth/account/deletion-preview", "GET /auth/config"]
    );
    assert_eq!(p.delete_confirm.as_deref(), Some("shared"));
    assert_eq!(p.shared_delete_url.as_deref(), Some(URL));
    assert_eq!(p.shared_provider.as_deref(), Some("Notivelo account"));

    // The name can't be read: still shared, with the address.
    s.reply(
        200,
        json!({ "deleteConfirm": "shared", "sharedDeleteUrl": URL }),
    );
    s.reply(500, json!({ "error": "nope" }));
    let p = core.account_deletion_preview().unwrap();
    assert_eq!(p.shared_delete_url.as_deref(), Some(URL));
    assert_eq!(p.shared_provider, None);

    // Shared, but no address the apps may open: shared with none, never a password account.
    for bad in [
        json!(null),
        json!("http://id.example.test/account/delete"),
        json!("notivelo://x"),
    ] {
        s.reply(
            200,
            json!({ "deleteConfirm": "shared", "sharedDeleteUrl": bad }),
        );
        s.reply(200, json!({ "signupOpen": true }));
        let p = core.account_deletion_preview().unwrap();
        assert_eq!(p.delete_confirm.as_deref(), Some("shared"));
        assert_eq!(p.shared_delete_url, None);
    }
}

#[test]
fn deleting_a_shared_account_is_refused_and_the_session_stays() {
    let s = Script::default();
    let core = core(&s);
    s.reply(
        409,
        json!({ "error": "This account is your Notivelo account.", "code": "delete_at_core",
                "deleteConfirm": "shared", "sharedDeleteUrl": URL }),
    );
    match core.delete_account("pw".into()).unwrap_err() {
        CoreError::Server { status, code, .. } => {
            assert_eq!((status, code.as_deref()), (409, Some("delete_at_core")))
        }
        e => panic!("{e:?}"),
    }
    assert_eq!(s.take(), ["DELETE /auth/account"]);
    // Still signed in: the next call goes out with the session.
    s.reply(200, json!({ "deleteConfirm": "shared" }));
    s.reply(200, json!({ "signupOpen": true }));
    assert!(core.account_deletion_preview().is_ok());
}
