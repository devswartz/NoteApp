//! Live pages through the Core, against the stand-in collab server (crates/nv-sync/tests/support)
//! with HTTP scripted: `open_live_page` returns at once and reconnects; edits made offline are
//! kept in the store and sent by a new Core (an app restart); 4401 refreshes the session through
//! the Core, a rejected refresh ends with `SignedOut`, 4403 with `NoAccess` (unsent
//! edits are kept, as refused changes); `open_page` reports drops the old way.

#[path = "../../nv-sync/tests/support/mod.rs"]
mod support;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use nv_model::yrs::{ReadTxn, Transact};
use serde_json::{json, Value};
use support::{read_text, type_text, wait_for, TestServer};

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<(u16, Value)>>>,
    seen: Arc<Mutex<Vec<String>>>,
    bodies: Arc<Mutex<Vec<(String, Value)>>>,
}
impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back((status, body));
        self
    }
    fn seen(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }
    /// The JSON bodies sent so far, each with its "METHOD path".
    fn bodies(&self, base: &str) -> Vec<(String, Value)> {
        self.bodies
            .lock()
            .unwrap()
            .iter()
            .map(|(what, body)| (what.trim_start_matches(base).to_string(), body.clone()))
            .collect()
    }
    fn done(&self) -> bool {
        self.replies.lock().unwrap().is_empty()
    }
}
impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        self.seen
            .lock()
            .unwrap()
            .push(format!("{} {}", req.method, req.url));
        if let Some(body) = req
            .body
            .as_deref()
            .and_then(|b| serde_json::from_str(b).ok())
        {
            self.bodies
                .lock()
                .unwrap()
                .push((format!("{} {}", req.method, req.url), body));
        }
        let (status, mut body) = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| format!("unscripted: {} {}", req.method, req.url))?;
        // A scripted task with the id "?" takes the id the request names (its body's, else its path's).
        if body["id"] == "?" {
            let sent: Option<Value> = req
                .body
                .as_deref()
                .and_then(|b| serde_json::from_str(b).ok());
            let id = sent
                .as_ref()
                .and_then(|b| b["id"].as_str())
                .or_else(|| req.url.rsplit('/').next())
                .unwrap_or_default();
            body["id"] = json!(id);
        }
        Ok(Response {
            status,
            body: body.to_string(),
            request_id: None,
        })
    }
}

struct TempDir(PathBuf);
impl TempDir {
    fn new(name: &str) -> TempDir {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        TempDir(std::env::temp_dir().join(format!("nv-live-{name}-{}-{nanos}", std::process::id())))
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

fn session(access: &str) -> Value {
    json!({ "accessToken": access, "expiresIn": 900, "refreshToken": format!("ref-{access}"),
            "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } })
}

fn tree(locked: bool) -> Value {
    json!({ "notebooks": [], "sections": [], "pages": [
        { "id": "page-1", "sectionId": "s1", "title": "Page", "icon": null, "kind": "canvas",
          "position": 1.0, "updatedAt": "2026-11-01", "updatedBy": null, "locked": locked } ] })
}

#[derive(Default)]
struct Events {
    statuses: Mutex<Vec<LiveStatus>>,
    changes: Mutex<u32>,
}
impl LivePageListener for Events {
    fn on_status(&self, s: LiveStatus) {
        self.statuses.lock().unwrap().push(s);
    }
    fn on_change(&self, _: PageInfo) {
        *self.changes.lock().unwrap() += 1;
    }
}
impl Events {
    fn all(&self) -> Vec<LiveStatus> {
        self.statuses.lock().unwrap().clone()
    }
    fn syncs(&self) -> usize {
        self.all()
            .iter()
            .filter(|s| **s == LiveStatus::Synced)
            .count()
    }
    fn reconnecting(&self) -> bool {
        self.all()
            .iter()
            .any(|s| matches!(s, LiveStatus::Reconnecting { .. }))
    }
    fn last(&self) -> Option<LiveStatus> {
        self.all().last().cloned()
    }
}

/// A core signed in (token `acc`) that knows page-1 (unlocked), with short reconnect delays.
fn core(server: &TestServer, dir: &TempDir, s: &Script, restore: bool) -> Arc<Core> {
    let core = Core::with_transport(&server.base, Box::new(s.clone()), Some(dir.db()));
    core.set_reconnect_delays(Duration::from_millis(20), Duration::from_millis(100));
    s.reply(200, session("acc"));
    if restore {
        core.restore_session("ref-acc".into()).unwrap();
    } else {
        core.sign_in("a@b.c".into(), "pw".into()).unwrap();
        s.reply(200, tree(false));
        core.tree("w1".into()).unwrap();
    }
    core
}

/// An edit: a new field with `text` in it, made on a copy of the page.
fn edit(live: &LivePage, field: &str, text: &str) {
    let doc = nv_model::doc_from_update(&live.document()).unwrap();
    let before = doc.transact().state_vector();
    type_text(&doc, field, text);
    live.apply_update(doc.transact().encode_state_as_update_v1(&before))
        .unwrap();
}

fn text_of(live: &LivePage, field: &str) -> String {
    read_text(&nv_model::doc_from_update(&live.document()).unwrap(), field)
}

#[test]
fn offline_edits_are_kept_across_a_restart_and_4401_refreshes_through_the_core() {
    let server = TestServer::start(&["acc"]);
    server.set_offline(true);
    let dir = TempDir::new("restart");
    {
        let s = Script::default();
        let core = core(&server, &dir, &s, false);
        let ev = Arc::new(Events::default());
        let t = Instant::now();
        let live = core.open_live_page("page-1".into(), ev.clone()).unwrap();
        assert!(t.elapsed() < Duration::from_millis(200), "returns at once");
        wait_for("offline", || ev.reconnecting());
        edit(&live, "box:new", "typed offline");
        wait_for("the edit to be kept", || {
            core.unsent_pages() == ["page-1"] && live.unsent_updates() == 1
        });
        live.close();
        assert_eq!(
            ev.last(),
            Some(LiveStatus::Ended {
                reason: LiveEnd::Closed,
                message: "closed".into()
            })
        );
        assert_eq!(core.store_error(), None);
    }

    // The app starts again (a new Core on the same store), now online.
    server.set_offline(false);
    let s = Script::default();
    let core = core(&server, &dir, &s, true);
    assert_eq!(core.unsent_pages(), ["page-1"]);
    let ev = Arc::new(Events::default());
    let live = core.open_live_page("page-1".into(), ev.clone()).unwrap();
    assert_eq!(
        text_of(&live, "box:new"),
        "typed offline",
        "applied at open"
    );
    wait_for("sync", || ev.syncs() == 1);
    wait_for("the server to get the edit", || {
        server.text("box:new") == "typed offline"
    });
    wait_for("the receipt", || {
        core.unsent_pages().is_empty() && live.unsent_updates() == 0
    });
    assert_eq!(text_of(&live, "box:main"), "Hello");

    // The token lapses: the server closes with 4401, the core refreshes, and it's back at once.
    server.set_tokens(&["acc2"]);
    s.reply(200, session("acc2"));
    server.kick(Some(4401));
    wait_for("a second sync", || ev.syncs() == 2);
    assert!(s.seen().last().unwrap().ends_with("/api/auth/refresh"));
    assert_eq!(core.refresh_token().as_deref(), Some("ref-acc2"), "rotated");
    assert!(ev.all().iter().any(|st| matches!(
        st,
        LiveStatus::Reconnecting {
            in_ms: 0,
            code: Some(4401),
            ..
        }
    )));

    // Next time the refresh is rejected: signed out, and it stops.
    server.set_tokens(&[]);
    s.reply(401, json!({ "error": "Session expired" }));
    server.kick(Some(4401));
    wait_for("the end", || {
        matches!(ev.last(), Some(LiveStatus::Ended { .. }))
    });
    assert!(matches!(
        ev.last(),
        Some(LiveStatus::Ended {
            reason: LiveEnd::SignedOut,
            ..
        })
    ));
    assert_eq!(core.user(), None);
    live.close();
}

/// The server refuses the page (4403) while edits made offline still wait: the page ends and its
/// stored copy goes, but the edits are not deleted. They are listed as refused, counted as
/// unsent (so sign-out asks), survive a restart, are not sent on every sync, and go to the server
/// when access is back.
#[test]
fn no_access_ends_the_page_and_keeps_its_unsent_edits() {
    let server = TestServer::start(&["acc"]);
    server.set_offline(true);
    let dir = TempDir::new("forbidden");
    let s = Script::default();
    let first = core(&server, &dir, &s, false);
    let ev = Arc::new(Events::default());
    let live = first.open_live_page("page-1".into(), ev.clone()).unwrap();
    wait_for("offline", || ev.reconnecting());
    edit(&live, "box:new", "typed offline");
    wait_for("the edit to be kept", || !first.unsent_pages().is_empty());

    server.set_forbidden(true);
    server.set_offline(false);
    wait_for("the end", || {
        matches!(ev.last(), Some(LiveStatus::Ended { .. }))
    });
    assert!(matches!(
        ev.last(),
        Some(LiveStatus::Ended {
            reason: LiveEnd::NoAccess,
            ..
        })
    ));
    live.close();
    assert_eq!(first.cached_page_document("page-1".into()), None);
    let kept = |core: &Core| {
        // Not waiting to be sent on the next sync, but unsent, and listed with the reason.
        assert!(core.unsent_pages().is_empty());
        let pending = core.pending_changes();
        assert_eq!(pending.pages_with_edits, ["page-1"]);
        assert_eq!(pending.total, 1);
        let refused = core.refused_changes();
        assert_eq!(refused.len(), 1, "{refused:?}");
        assert_eq!(refused[0].kind, "edits");
        assert_eq!(refused[0].record_id, "page-1");
        assert_eq!(refused[0].title, "Page");
        assert_eq!(refused[0].reason, "No access to this page");
    };
    kept(&first);
    // The app is told once, in the words its "couldn't be saved" notice shows.
    let told = first.push_changes().unwrap().refused;
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(
        told[0].starts_with("edits page-1: No access to this page. Your edits to "),
        "{told:?}"
    );
    assert!(first.push_changes().unwrap().refused.is_empty());
    // Not tried again on every sync.
    let before = server.connections();
    assert!(!first.flush_page_edits("page-1".into(), 2_000).unwrap());
    assert_eq!(server.connections(), before);
    kept(&first);
    drop(first);

    // A restart tries once more; still refused: parked again, nothing lost, nothing said twice.
    let again = core(&server, &dir, &s, true);
    assert_eq!(again.unsent_pages(), ["page-1"]);
    assert!(!again.flush_page_edits("page-1".into(), 5_000).unwrap());
    kept(&again);
    assert!(again.push_changes().unwrap().refused.is_empty());
    drop(again);

    // Access is back (re-shared, e-mail verified): the next start sends them.
    server.set_forbidden(false);
    let last = core(&server, &dir, &s, true);
    assert!(last.flush_page_edits("page-1".into(), 10_000).unwrap());
    assert_eq!(server.text("box:new"), "typed offline");
    assert!(last.refused_changes().is_empty());
    assert_eq!(last.pending_changes().total, 0);
}

/// The user gives the refused edits up: only then are they deleted.
#[test]
fn refused_page_edits_go_when_the_user_gives_them_up() {
    let server = TestServer::start(&["acc"]);
    server.set_offline(true);
    let dir = TempDir::new("forbidden-discard");
    let s = Script::default();
    let core = core(&server, &dir, &s, false);
    let ev = Arc::new(Events::default());
    let live = core.open_live_page("page-1".into(), ev.clone()).unwrap();
    wait_for("offline", || ev.reconnecting());
    edit(&live, "box:new", "typed offline");
    wait_for("the edit to be kept", || !core.unsent_pages().is_empty());
    server.set_forbidden(true);
    server.set_offline(false);
    wait_for("the end", || {
        matches!(ev.last(), Some(LiveStatus::Ended { .. }))
    });
    live.close();
    let r = core.refused_changes().remove(0);
    assert!(!core.discard_refused_change("page".into(), r.seq).unwrap());
    assert!(!core
        .discard_refused_change("edits".into(), r.seq + 1)
        .unwrap());
    assert_eq!(core.pending_changes().total, 1);
    assert!(core.discard_refused_change(r.kind.clone(), r.seq).unwrap());
    assert!(!core.discard_refused_change(r.kind, r.seq).unwrap());
    assert!(core.refused_changes().is_empty());
    assert_eq!(core.pending_changes().total, 0);
}

/// A core that also knows section s1 (so a page made offline goes to the queue).
fn core_with_section(server: &TestServer, dir: &TempDir, s: &Script) -> Arc<Core> {
    let core = core(server, dir, s, false);
    s.reply(
        200,
        json!({ "notebooks": [], "sections": [
            { "id": "s1", "notebookId": "n1", "parentId": null, "name": "S", "color": "#996633", "position": 1.0 }
        ], "pages": tree(false)["pages"] }),
    );
    core.tree("w1".into()).unwrap();
    core
}

/// The race the Android offline worker found: a page made offline, open in the editor, must not
/// reach the server (which doesn't know its local id and answers 4403) and so must keep its
/// stored copy and unsent edits.
#[test]
fn a_page_made_offline_is_not_connected_and_keeps_its_edits() {
    let server = TestServer::start(&["acc"]);
    // The server doesn't know the local id: any connection to it ends with 4403.
    server.set_forbidden(true);
    let dir = TempDir::new("local-page");
    let s = Script::default();
    let core = core_with_section(&server, &dir, &s);
    let local = core.queue_create_page("s1".into(), "Draft".into()).unwrap();
    assert!(core.is_local_node(local.clone()));

    let ev = Arc::new(Events::default());
    let live = core.open_live_page(local.clone(), ev.clone()).unwrap();
    edit(&live, "box:new", "typed offline");
    wait_for("the edit to be kept", || {
        core.unsent_pages().contains(&local)
    });
    // Longer than several reconnect delays (20-100 ms).
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(server.connections(), 0, "a local page must not connect");
    assert!(
        !matches!(ev.last(), Some(LiveStatus::Ended { .. })),
        "{:?}",
        ev.all()
    );
    assert!(core.unsent_pages().contains(&local));
    // More edits are kept too.
    edit(&live, "box:more", "and more");
    assert_eq!(text_of(&live, "box:more"), "and more");
    live.close();
    assert!(core.unsent_pages().contains(&local));
    assert!(core.cached_page_document(local.clone()).is_some());
    // Reopened (as after a restart): the edits come back, still without connecting.
    let ev = Arc::new(Events::default());
    let live = core.open_live_page(local.clone(), ev.clone()).unwrap();
    assert_eq!(text_of(&live, "box:new"), "typed offline");
    assert_eq!(text_of(&live, "box:more"), "and more");
    live.close();
    assert_eq!(server.connections(), 0);
}

#[test]
fn a_locked_page_keeps_its_edits_in_memory_only() {
    let server = TestServer::start(&["acc"]);
    server.set_offline(true);
    let dir = TempDir::new("locked");
    let s = Script::default();
    let core = core(&server, &dir, &s, false);
    s.reply(200, tree(true));
    core.tree("w1".into()).unwrap();
    let ev = Arc::new(Events::default());
    let live = core.open_live_page("page-1".into(), ev.clone()).unwrap();
    wait_for("offline", || ev.reconnecting());
    edit(&live, "box:new", "secret");
    wait_for("the edit to be queued", || live.unsent_updates() == 1);
    assert!(core.unsent_pages().is_empty(), "not on disk");
    server.set_offline(false);
    wait_for("the server to get it", || {
        server.text("box:new") == "secret"
    });
    wait_for("the receipt", || live.unsent_updates() == 0);
    live.close();
    assert_eq!(core.cached_page_document("page-1".into()), None);
}

#[derive(Default)]
struct OldEvents(Mutex<Vec<SyncStatus>>);
impl PageListener for OldEvents {
    fn on_status(&self, s: SyncStatus) {
        self.0.lock().unwrap().push(s);
    }
    fn on_change(&self, _: PageInfo) {}
}

#[test]
fn open_page_reports_drops_the_old_way_and_reconnects() {
    let server = TestServer::start(&["acc"]);
    let dir = TempDir::new("old");
    let s = Script::default();
    let core = core(&server, &dir, &s, false);
    let ev = Arc::new(OldEvents::default());
    let live = core.open_page("page-1".into(), ev.clone()).unwrap();
    let syncs = || {
        ev.0.lock()
            .unwrap()
            .iter()
            .filter(|s| **s == SyncStatus::Synced)
            .count()
    };
    wait_for("sync", || syncs() == 1);
    server.kick(None);
    wait_for("a second sync", || syncs() == 2);
    server.kick(Some(1012));
    wait_for("a third sync", || syncs() == 3);
    let all = ev.0.lock().unwrap().clone();
    assert!(
        all.iter().any(|s| matches!(s, SyncStatus::Failed { .. })),
        "{all:?}"
    );
    assert!(all
        .iter()
        .any(|s| matches!(s, SyncStatus::Closed { code: 1012, .. })));
    live.close();
    assert_eq!(
        ev.0.lock().unwrap().last(),
        Some(&SyncStatus::Closed {
            code: 1000,
            reason: "closed".into()
        })
    );
    // A closed page refuses edits.
    assert!(live.apply_update(vec![0, 0]).is_err());
}

fn task_json(id: &str, title: &str, parent: Option<&str>, settings: bool) -> Value {
    json!({ "id": id, "workspaceId": "w1", "title": title, "status": "open",
            "priority": if settings { 1 } else { 4 },
            "dueDate": if settings { json!("2026-12-31") } else { Value::Null },
            "dueTime": null, "reminderAt": null, "assigneeId": null, "createdBy": "u1",
            "pageId": "page-1", "parentId": parent, "completedAt": null,
            "tagIds": if settings { json!(["g1"]) } else { json!([]) },
            "createdAt": "2026-11-01", "updatedAt": "2026-11-02" })
}

/// What every native app gets from opening its boxes with the core's page store (`page_tasks`
/// passed to `open_live`; Windows since parity gap 7): the task line is made on the page, Enter
/// on it makes the next task with the first one's settings, and Tab sends the parent task. The
/// session keeps no settings copy for the app to carry out.
#[test]
fn a_live_box_with_the_page_store_copies_settings_on_enter_and_sends_the_parent_on_tab() {
    let server = TestServer::start(&["acc"]);
    let dir = TempDir::new("page-tasks");
    let s = Script::default();
    let core = core(&server, &dir, &s, false);
    let ev = Arc::new(Events::default());
    let live = core.open_live_page("page-1".into(), ev.clone()).unwrap();
    wait_for("sync", || ev.syncs() == 1);
    let id = live.create_box(10.0, 10.0, 300.0, 1.0).unwrap();
    let tasks = core.clone().page_tasks("w1".into(), Some("page-1".into()));
    let session = EditorSession::open_live(live.clone(), format!("box:{id}"), tasks).unwrap();
    let before = s.seen().len();

    // A task line: made in the workspace, on the page. The server gives it settings.
    s.reply(200, task_json("?", "Buy milk", None, true));
    assert!(session
        .command("insertTask".into(), r#"{"title":"Buy milk"}"#.into())
        .unwrap());
    let first = session.state().focus_task_id.expect("the new task");
    wait_for("the create", || {
        s.done() && core.cached_task(first.clone()).is_some()
    });

    // Enter: the next task, then the first one's priority, due date and tags on it.
    s.reply(200, task_json("?", "", None, false))
        .reply(200, json!([]))
        .reply(200, task_json("?", "", None, true));
    assert!(session.key("Enter".into()));
    let second = session.state().focus_task_id.expect("the next task");
    assert_ne!(second, first);
    assert!(
        session.take_task_copies().is_empty(),
        "the page store copies the settings itself"
    );
    wait_for("the create and the copy", || s.done());

    // Tab: a subtask of the first.
    s.reply(200, task_json("?", "", Some(&first), true));
    assert!(session.key("Tab".into()));
    assert_eq!(session.enclosing_tasks(), std::slice::from_ref(&first));
    wait_for("the parent", || s.done());

    let seen = s.seen()[before..].to_vec();
    let path = |p: &str| format!("{}{p}", server.base);
    assert_eq!(
        seen,
        [
            format!("POST {}", path("/api/workspaces/w1/tasks")),
            format!("POST {}", path("/api/workspaces/w1/tasks")),
            format!("GET {}", path("/api/workspaces/w1/members")),
            format!("PATCH {}", path(&format!("/api/tasks/{second}"))),
            format!("PATCH {}", path(&format!("/api/tasks/{second}"))),
        ]
    );
    let bodies: Vec<Value> = s
        .bodies(&server.base)
        .into_iter()
        .filter(|(what, _)| what.contains("/tasks"))
        .map(|(_, b)| b)
        .collect();
    let n = bodies.len();
    assert_eq!(
        (
            bodies[n - 4]["id"].as_str(),
            bodies[n - 4]["pageId"].as_str()
        ),
        (Some(first.as_str()), Some("page-1"))
    );
    assert_eq!(bodies[n - 3]["id"].as_str(), Some(second.as_str()));
    assert_eq!(
        bodies[n - 2],
        json!({ "priority": 1, "dueDate": "2026-12-31", "tagIds": ["g1"], "assigneeId": null }),
        "the first task has no assignee, so the new one (made assigned to the person typing) gets none"
    );
    assert_eq!(
        (
            bodies[n - 4]["assigneeId"].as_str(),
            bodies[n - 3]["assigneeId"].as_str()
        ),
        (Some("u1"), Some("u1")),
        "new task lines are assigned to the person typing"
    );
    assert_eq!(bodies[n - 1], json!({ "parentId": first }));
    assert_eq!(core.task_error(), None);
    live.close();
}
