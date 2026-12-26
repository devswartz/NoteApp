//! Access requests through the Core against a scripted transport, and the words around them.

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
    body: Arc<Mutex<Option<String>>>,
}
impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back((status, body));
        self
    }
    /// The requests since the last call, as "METHOD /path".
    fn take(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .drain(..)
            .map(|(m, u, _)| format!("{m} {}", u.split("/api").nth(1).unwrap_or(&u)))
            .collect()
    }
    fn last_body(&self) -> Value {
        let b = self.body.lock().unwrap().clone();
        serde_json::from_str(&b.unwrap_or_else(|| "null".into())).unwrap()
    }
}
impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        *self.body.lock().unwrap() = req.body.clone();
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
        TempDir(std::env::temp_dir().join(format!("nv-accreq-{}-{nanos}", std::process::id())))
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

fn core(s: &Script, dir: &TempDir) -> Arc<Core> {
    s.reply(
        200,
        json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
    );
    let core = Core::with_transport("http://localhost:4417", Box::new(s.clone()), Some(dir.db()));
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    s.take();
    core
}

fn wire(id: &str, status: &str, role: Value, mine: bool, can_decide: bool) -> Value {
    json!({ "id": id, "notebookId": "n1", "notebookName": "Plans", "notebookColor": "#336699",
            "workspaceId": "w1", "workspaceName": "Team", "requesterId": "u2", "requesterName": "Sam Rivers",
            "requesterEmail": if mine { Value::Null } else { json!("sam@b.c") },
            "role": role, "message": "For the launch", "status": status, "decidedBy": null,
            "decidedByName": if status == "pending" { Value::Null } else { json!("Ann") },
            "createdAt": "2026-12-01T10:00:00.000Z",
            "decidedAt": if status == "pending" { Value::Null } else { json!("2026-12-01T11:00:00.000Z") },
            "canDecide": can_decide, "mine": mine })
}

#[test]
fn ask_list_and_withdraw() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);

    // Ask by page, for either role; Manage is never asked for; the message is trimmed and capped.
    s.reply(200, wire("r1", "pending", Value::Null, true, false));
    let long = format!("  {}  ", "x".repeat(600));
    let r = core
        .request_notebook_access(None, Some("p1".into()), Some(GrantRole::Manage), long)
        .unwrap();
    assert_eq!(s.take(), ["POST /access-requests"]);
    let body = s.last_body();
    assert_eq!(body["pageId"], json!("p1"));
    assert!(body.get("role").is_none() && body.get("notebookId").is_none());
    assert_eq!(body["message"].as_str().unwrap().len(), 500);
    assert_eq!(
        (
            r.status,
            r.role,
            r.mine,
            r.deduped,
            r.requester_email.clone()
        ),
        (AccessRequestStatus::Pending, None, true, false, None)
    );
    assert_eq!(
        access_request_sent_text(r.clone()),
        "Request sent to the people who manage “Plans”"
    );

    // By notebook, to edit; a pending one comes back deduped.
    let mut dup = wire("r1", "pending", json!("edit"), true, false);
    dup["deduped"] = json!(true);
    s.reply(200, dup);
    let r = core
        .request_notebook_access(
            Some("n1".into()),
            None,
            Some(GrantRole::Edit),
            String::new(),
        )
        .unwrap();
    assert_eq!(s.last_body(), json!({ "notebookId": "n1", "role": "edit" }));
    assert_eq!(r.role, Some(GrantRole::Edit));
    assert_eq!(access_request_sent_text(r), "You already asked for “Plans”");

    s.reply(
        200,
        json!({ "incoming": [wire("r2", "pending", json!("view"), false, true)],
                "outgoing": [wire("r1", "pending", json!("edit"), true, false)] }),
    );
    let l = core.access_requests().unwrap();
    assert!(l.supported);
    assert_eq!(
        (l.incoming[0].id.as_str(), l.outgoing[0].id.as_str()),
        ("r2", "r1")
    );
    assert!(l.incoming[0].can_decide && !l.incoming[0].mine);
    assert_eq!(l.incoming[0].requester_email.as_deref(), Some("sam@b.c"));

    s.take();
    s.reply(200, json!({ "ok": true }));
    core.withdraw_access_request("r1".into()).unwrap();
    assert_eq!(s.take(), ["DELETE /access-requests/r1"]);
}

#[test]
fn an_older_server_is_unsupported_and_refusals_come_through() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);

    s.reply(404, json!({ "error": "Not found" }));
    let l = core.access_requests().unwrap();
    assert!(!l.supported && l.incoming.is_empty() && l.outgoing.is_empty());

    s.reply(500, json!({ "error": "boom" }));
    assert!(matches!(
        core.access_requests(),
        Err(CoreError::Server { status: 500, .. })
    ));

    s.reply(
        409,
        json!({ "error": "You can already open this notebook", "code": "has_access" }),
    );
    match core.request_notebook_access(Some("n1".into()), None, None, String::new()) {
        Err(CoreError::Server {
            status,
            message,
            code,
        }) => {
            assert_eq!((status, code.as_deref()), (409, Some("has_access")));
            assert_eq!(
                access_request_ask_error(status, message),
                "You can already open it."
            );
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(
        access_request_ask_error(404, "Not found".into()),
        "You can only ask for notebooks in workspaces you belong to."
    );
    assert_eq!(
        access_request_ask_error(429, "Too many access requests. Try again later.".into()),
        "Too many access requests. Try again later."
    );
    assert_eq!(
        access_request_ask_error(500, " ".into()),
        "Could not send the request."
    );
}

#[test]
fn approve_and_decline() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);

    s.reply(200, wire("r2", "pending", json!("edit"), false, true));
    let r = core.access_request("r2".into()).unwrap();
    assert_eq!(s.take(), ["GET /access-requests/r2"]);
    assert_eq!(access_request_who(r.clone()), "Sam Rivers · sam@b.c");
    assert_eq!(access_request_give_label(r.clone()), "Give Sam");
    assert_eq!(
        access_request_asked_line(r.clone(), "5 minutes ago".into()),
        "asked 5 minutes ago to edit"
    );
    assert_eq!(access_request_outcome(r.clone(), String::new()), "");

    s.reply(200, wire("r2", "approved", json!("manage"), false, false));
    let done = core
        .approve_access_request("r2".into(), GrantRole::Manage)
        .unwrap();
    assert_eq!(s.take(), ["POST /access-requests/r2/approve"]);
    assert_eq!(s.last_body(), json!({ "role": "manage" }));
    assert_eq!(done.status, AccessRequestStatus::Approved);
    assert_eq!(
        access_request_approved_text(r.clone(), GrantRole::Manage),
        "Sam Rivers can now manage “Plans”"
    );
    assert_eq!(
        access_request_outcome(done.clone(), "just now".into()),
        "Approved by Ann just now: Manage."
    );
    // Once decided, the role is what was given, not what was asked.
    assert_eq!(
        access_request_asked_line(done, "1 hour ago".into()),
        "asked 1 hour ago"
    );

    s.reply(200, wire("r2", "declined", Value::Null, false, false));
    let done = core.decline_access_request("r2".into()).unwrap();
    assert_eq!(s.take(), ["POST /access-requests/r2/decline"]);
    assert_eq!(
        access_request_declined_text(r),
        "Declined. Sam Rivers will be told."
    );
    assert_eq!(
        access_request_outcome(done, "just now".into()),
        "Declined by Ann just now."
    );

    s.reply(
        409,
        json!({ "error": "This request was already approved", "code": "already_decided" }),
    );
    match core.approve_access_request("r2".into(), GrantRole::View) {
        Err(CoreError::Server {
            status, message, ..
        }) => {
            assert_eq!(
                (status, message.as_str()),
                (409, "This request was already approved")
            )
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn the_words_for_the_requester() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);
    s.reply(200, wire("r1", "pending", Value::Null, true, false));
    let mine = core.access_request("r1".into()).unwrap();
    assert_eq!(access_request_who(mine.clone()), "You");
    assert_eq!(
        access_request_asked_line(mine.clone(), "yesterday".into()),
        "asked yesterday"
    );
    assert_eq!(
        access_request_outcome(mine, String::new()),
        "Waiting for someone who manages “Plans” to decide."
    );
    s.reply(200, wire("r1", "cancelled", Value::Null, true, false));
    let mut gone = core.access_request("r1".into()).unwrap();
    assert_eq!(
        access_request_outcome(gone.clone(), "2 days ago".into()),
        "Withdrawn 2 days ago."
    );
    gone.status = AccessRequestStatus::Approved;
    gone.decided_by_name = None;
    assert_eq!(
        access_request_outcome(gone, "today".into()),
        "Approved today."
    );

    assert_eq!(
        access_request_pending_note("Plans".into()),
        "Access requested. You’ll be told when someone who manages “Plans” decides."
    );
    assert_eq!(
        access_request_ask_description(Some("Plans".into()), false),
        "Ask the people who manage “Plans” to share it with you."
    );
    assert_eq!(
        access_request_ask_description(None, false),
        "Ask the people who manage this notebook to share it with you."
    );
    assert_eq!(
        access_request_ask_description(Some("Q3".into()), true),
        "Ask the people who manage the notebook of “Q3” to share it with you."
    );
    assert_eq!(
        access_request_ask_description(Some("  ".into()), true),
        "Ask the people who manage the notebook this page is in to share it with you."
    );
    assert_eq!(
        access_request_role_help(GrantRole::Edit),
        "Write pages, add sections and pages, work on tasks."
    );
}

#[test]
fn the_request_a_notification_opens() {
    let id = |l: &str| access_request_id_in_link(Some(l.into()));
    assert_eq!(id("/w/w1/requests/r1").as_deref(), Some("r1"));
    assert_eq!(id("/w/w1/requests/r1?x=1").as_deref(), Some("r1"));
    assert_eq!(id("/w/w1/notes?nb=n1"), None);
    assert_eq!(id("/w/w1/requests/"), None);
    assert_eq!(id("/w/w1/requests/r1/more"), None);
    assert_eq!(id("/w/w1/p/p1"), None);
    assert_eq!(access_request_id_in_link(None), None);
}
