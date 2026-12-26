//! Workspace icon, colour and order through the Core against a scripted transport: what each
//! call sends, what is kept on the device, and how the workspace lists follow the order.

#![allow(clippy::type_complexity)]

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<(u16, Value)>>>,
    seen: Arc<Mutex<Vec<(String, String, Option<String>)>>>,
    /// The bodies of the requests the last `take` returned.
    taken: Arc<Mutex<Vec<Option<String>>>>,
}
impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back((status, body));
        self
    }
    /// The requests since the last call, as "METHOD /path".
    fn take(&self) -> Vec<String> {
        let seen: Vec<_> = self.seen.lock().unwrap().drain(..).collect();
        *self.taken.lock().unwrap() = seen.iter().map(|(_, _, b)| b.clone()).collect();
        seen.into_iter()
            .map(|(m, u, _)| format!("{m} {}", u.split("/api").nth(1).unwrap_or(&u)))
            .collect()
    }
    /// The body of request `n` of the last `take`.
    fn body_of(&self, n: usize) -> Value {
        let b = self.taken.lock().unwrap()[n].clone();
        serde_json::from_str(&b.unwrap_or_else(|| "null".into())).unwrap()
    }
}
impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        self.seen
            .lock()
            .unwrap()
            .push((req.method.into(), req.url.clone(), req.body.clone()));
        let (status, body) = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| panic!("unscripted: {} {}", req.method, req.url));
        Ok(Response {
            status,
            body: body.to_string(),
            request_id: None,
        })
    }
}

struct TempDir(PathBuf);
impl TempDir {
    fn new() -> TempDir {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        TempDir(std::env::temp_dir().join(format!("nv-wslook-{}-{nanos}", std::process::id())))
    }
    fn db(&self) -> String {
        self.0.join("store.db").to_string_lossy().into_owned()
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn session() -> Value {
    json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
            "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } })
}

fn ws(id: &str) -> Value {
    json!({ "id": id, "name": format!("Space {id}"), "role": "owner", "createdAt": "2026-11-01" })
}

fn core(s: &Script, dir: &TempDir) -> Arc<Core> {
    s.reply(200, session());
    let core = Core::with_transport("http://localhost:4417", Box::new(s.clone()), Some(dir.db()));
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    s.reply(200, json!([ws("w1"), ws("w2"), ws("w3")]));
    core.workspaces().unwrap();
    s.take();
    core
}

fn server_error(e: CoreError) -> (u16, String) {
    match e {
        CoreError::Server {
            status, message, ..
        } => (status, message),
        e => panic!("{e:?}"),
    }
}

fn health(features: &[&str]) -> Value {
    json!({ "ok": true, "version": "1.5.122", "features": features })
}

fn names(ws: Vec<Workspace>) -> String {
    ws.into_iter().map(|w| w.id).collect::<Vec<_>>().join(" ")
}

fn look<'a>(l: &'a WorkspaceLooks, id: &str) -> (Option<&'a str>, Option<&'a str>) {
    l.looks
        .iter()
        .find(|x| x.workspace_id == id)
        .map_or((None, None), |x| {
            (x.icon.as_deref(), x.icon_color.as_deref())
        })
}

#[test]
fn the_tree_brings_icons_colours_and_the_accounts_order() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);
    assert_eq!(core.cached_workspace_looks(), WorkspaceLooks::default());

    s.reply(200, health(&["unified", "workspace-order"]));
    s.reply(
        200,
        json!({ "defaultWorkspaceId": "w1", "workspaceOrder": ["w3", "w1", "w3", "gone"],
                "workspaces": [{ "id": "w1", "name": "One", "icon": "church", "iconColor": "#10b981", "notebooks": [] },
                               { "id": "w2", "name": "Two", "icon": null, "iconColor": null },
                               { "id": "w3", "name": "Three", "icon": "emoji:🎉" }],
                "sections": [], "pages": [], "trashedPages": [] }),
    );
    let l = core.refresh_workspace_looks().unwrap();
    assert_eq!(s.take(), ["GET /health", "GET /tree"]);
    assert_eq!(l.order, ["w3", "w1", "gone"]);
    assert_eq!(look(&l, "w1"), (Some("church"), Some("#10b981")));
    assert_eq!(look(&l, "w3"), (Some("emoji:🎉"), None));
    assert_eq!(
        l.looks.len(),
        2,
        "a workspace without an icon or colour has no entry"
    );
    // Kept on the device, and the workspace lists follow the order (the rest keep the server's).
    assert_eq!(core.cached_workspace_looks(), l);
    assert_eq!(names(core.cached_workspaces().unwrap()), "w3 w1 w2");
    s.reply(200, json!([ws("w1"), ws("w2"), ws("w3")]));
    assert_eq!(names(core.workspaces().unwrap()), "w3 w1 w2");
    assert_eq!(
        core.cached_account_tree()
            .unwrap()
            .workspaces
            .iter()
            .map(|w| w.id.as_str())
            .collect::<Vec<_>>(),
        ["w3", "w1", "w2"]
    );
}

#[test]
fn an_older_server_sends_the_looks_with_the_workspace_list() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);
    s.reply(200, health(&[]));
    let mut w2 = ws("w2");
    w2["icon"] = json!("home");
    w2["iconColor"] = json!("#6366f1");
    s.reply(200, json!([ws("w1"), w2]));
    let l = core.refresh_workspace_looks().unwrap();
    assert_eq!(s.take(), ["GET /health", "GET /workspaces"]);
    assert_eq!(look(&l, "w2"), (Some("home"), Some("#6366f1")));
    assert!(l.order.is_empty());
}

#[test]
fn the_order_is_saved_on_the_device_and_with_the_account() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);

    s.reply(200, json!({ "order": ["w2", "w1", "w3"] }));
    let l = core
        .set_workspace_order(vec!["w2".into(), "w1".into(), "w2".into(), "w3".into()])
        .unwrap();
    assert_eq!(s.take(), ["PUT /me/workspace-order"]);
    assert_eq!(s.body_of(0), json!({ "order": ["w2", "w1", "w3"] }));
    assert_eq!(l.order, ["w2", "w1", "w3"]);
    assert_eq!(names(core.cached_workspaces().unwrap()), "w2 w1 w3");

    // A server that keeps no order: the device's order still changes, without an error.
    s.reply(404, json!({ "error": "Not found" }));
    let l = core
        .set_workspace_order(vec!["w3".into(), "w2".into(), "w1".into()])
        .unwrap();
    assert_eq!(l.order, ["w3", "w2", "w1"]);
    assert_eq!(names(core.cached_workspaces().unwrap()), "w3 w2 w1");

    // The account has none yet: this device's order is sent to it (as the web does).
    s.take();
    s.reply(200, health(&["unified", "workspace-order"]));
    s.reply(
        200,
        json!({ "workspaceOrder": null, "workspaces": [{ "id": "w1" }] }),
    );
    s.reply(200, json!({ "order": ["w3", "w2", "w1"] }));
    let l = core.refresh_workspace_looks().unwrap();
    assert_eq!(
        s.take(),
        ["GET /health", "GET /tree", "PUT /me/workspace-order"]
    );
    assert_eq!(l.order, ["w3", "w2", "w1"]);

    // Another server refusal is told, with the device's order already changed.
    s.reply(
        400,
        json!({ "error": "order must be a list of workspace ids" }),
    );
    let e = core.set_workspace_order(vec!["w1".into()]).unwrap_err();
    assert_eq!(server_error(e).0, 400);
    assert_eq!(core.cached_workspace_looks().order, ["w1"]);
}

#[test]
fn owners_and_admins_set_the_icon_and_colour() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);

    s.reply(200, json!({ "ok": true }));
    let l = core
        .set_workspace_look(
            "w1".into(),
            Some("briefcase".into()),
            Some("#0EA5E9".into()),
        )
        .unwrap();
    assert_eq!(s.take(), ["PATCH /workspaces/w1"]);
    assert_eq!(
        s.body_of(0),
        json!({ "icon": "briefcase", "iconColor": "#0ea5e9" })
    );
    assert_eq!(look(&l, "w1"), (Some("briefcase"), Some("#0ea5e9")));

    // None resets: both are sent as null, and the workspace shows the folder again.
    s.reply(200, json!({ "ok": true }));
    let l = core.set_workspace_look("w1".into(), None, None).unwrap();
    s.take();
    assert_eq!(s.body_of(0), json!({ "icon": null, "iconColor": null }));
    assert!(l.looks.is_empty());

    // A member is refused, and nothing changes on the device.
    s.take();
    s.reply(
        403,
        json!({ "error": "You need to be an admin of this workspace" }),
    );
    let e = core
        .set_workspace_look("w2".into(), Some("star".into()), None)
        .unwrap_err();
    assert_eq!(server_error(e).0, 403);
    assert!(core.cached_workspace_looks().looks.is_empty());
}

#[test]
fn a_new_workspace_takes_its_icon_and_colour() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);

    s.reply(200, json!({ "id": "w9" }));
    s.reply(200, json!([ws("w1"), ws("w2"), ws("w3"), ws("w9")]));
    let id = core
        .create_workspace_with_look(
            "Church".into(),
            Some("church".into()),
            Some("#8b5cf6".into()),
        )
        .unwrap();
    assert_eq!(id, "w9");
    assert_eq!(s.take(), ["POST /workspaces", "GET /workspaces"]);
    assert_eq!(
        s.body_of(0),
        json!({ "name": "Church", "icon": "church", "iconColor": "#8b5cf6" })
    );
    assert_eq!(
        look(&core.cached_workspace_looks(), "w9"),
        (Some("church"), Some("#8b5cf6"))
    );

    // Without a pick only the name is sent.
    s.reply(200, json!({ "id": "w10" }));
    s.reply(200, json!([ws("w1")]));
    core.create_workspace_with_look("Plain".into(), None, None)
        .unwrap();
    s.take();
    assert_eq!(s.body_of(0), json!({ "name": "Plain" }));
}
