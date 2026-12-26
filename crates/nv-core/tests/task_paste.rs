//! Pasting a task clipboard that was cut or copied in another account (or on another server):
//! the originals aren't here, so the paste makes new tasks from the payload, as the web's
//! `recreate` does (`src/store/taskClipboard.ts`). A scripted transport plays the server.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<Response>>>,
    seen: Arc<Mutex<Vec<Request>>>,
    /// No network: every request fails.
    down: Arc<AtomicBool>,
}

impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back(Response {
            status,
            body: body.to_string(),
            request_id: None,
        });
        self
    }
    /// The requests since the last call: "METHOD /path" and the body.
    fn take(&self) -> Vec<(String, Value)> {
        self.seen
            .lock()
            .unwrap()
            .drain(..)
            .map(|r| {
                (
                    format!("{} {}", r.method, r.url.trim_start_matches(SERVER)),
                    r.body
                        .as_deref()
                        .map(|b| serde_json::from_str(b).unwrap())
                        .unwrap_or(Value::Null),
                )
            })
            .collect()
    }
    fn done(&self) -> bool {
        self.replies.lock().unwrap().is_empty()
    }
}

impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        self.seen.lock().unwrap().push(req.clone());
        if self.down.load(Ordering::SeqCst) {
            return Err("connection refused".into());
        }
        self.replies
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| panic!("an unscripted request: {} {}", req.method, req.url))
    }
}

struct TempDir(PathBuf);
impl TempDir {
    fn new(name: &str) -> TempDir {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        TempDir(
            std::env::temp_dir().join(format!("nv-paste-{name}-{}-{nanos}", std::process::id())),
        )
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

const SERVER: &str = "http://localhost:4417";

fn session() -> Value {
    json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
            "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } })
}

fn task(id: &str, title: &str, page: Option<&str>) -> Value {
    json!({ "id": id, "workspaceId": "w1", "title": title, "status": "open", "priority": 4,
            "dueDate": null, "dueTime": null, "reminderAt": null, "assigneeId": null, "createdBy": "u1",
            "pageId": page, "parentId": null, "completedAt": null, "tagIds": [],
            "createdAt": "2026-11-01", "updatedAt": "2026-11-02" })
}

/// Signed in as u1, with a store that has workspace w1's tree (page p1) and its tasks.
fn core(s: &Script, dir: &TempDir, tasks: Value) -> Arc<Core> {
    let page = json!({ "id": "p1", "sectionId": "s1", "title": "Page", "icon": null, "kind": "canvas",
                       "position": 1.0, "updatedAt": "2026-11-01", "updatedBy": null, "locked": false });
    s.reply(200, session())
        .reply(
            200,
            json!({ "notebooks": [], "sections": [], "pages": [page] }),
        )
        .reply(200, tasks);
    let core = Core::with_transport(SERVER, Box::new(s.clone()), Some(dir.db()));
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    core.tree("w1".into()).unwrap();
    core.tasks("w1".into()).unwrap();
    s.take();
    core
}

/// A clipboard as the web or another device writes it: two tasks (one done, with a due date,
/// a priority and notes) and a subtask of the first, from `account` on `server`.
fn clip(op: &str, account: &str, server: &str) -> TaskClip {
    let payload = json!({
        "v": 1, "op": op,
        "origin": { "server": server, "accountId": account, "workspaceId": "w9" },
        "tasks": [
            { "id": "x1", "title": "Book flights", "status": "done", "dueDate": "2026-12-31", "dueTime": "09:30",
              "priority": 2, "parentId": null, "notes": [{ "type": "paragraph" }] },
            { "id": "x2", "title": "Window seat", "status": "open", "priority": 1, "parentId": "x1" },
            { "id": "x3", "title": "Pack", "status": "open", "dueDate": null, "dueTime": null, "priority": 9 },
        ],
    });
    read_task_clip(payload.to_string(), String::new()).unwrap()
}

fn health(s: &Script) {
    s.reply(200, json!({ "ok": true, "features": ["tasks2"] }));
}

fn place(page: &str) -> TaskPlace {
    TaskPlace {
        page_id: Some(page.into()),
        box_id: Some("b1".into()),
        index: Some(0),
        ..Default::default()
    }
}

#[test]
fn the_clipboard_keeps_what_a_new_task_is_made_from() {
    let c = clip("copy", "u2", SERVER);
    assert_eq!(c.task_ids, ["x1", "x3"], "top-level tasks only");
    assert_eq!(
        c.tasks,
        [
            TaskClipTask {
                id: "x1".into(),
                title: "Book flights".into(),
                due_date: Some("2026-12-31".into()),
                due_time: Some("09:30".into()),
                priority: Some(2),
            },
            TaskClipTask {
                id: "x3".into(),
                title: "Pack".into(),
                due_date: None,
                due_time: None,
                priority: None,
            },
        ]
    );
}

#[test]
fn a_copy_from_another_account_pastes_as_new_tasks_at_the_spot() {
    let dir = TempDir::new("page");
    let s = Script::default();
    let core = core(&s, &dir, json!([]));

    health(&s);
    s.reply(200, task("n1", "Book flights", None))
        .reply(200, task("n2", "Pack", None))
        .reply(
            200,
            json!({ "tasks": [task("n1", "Book flights", Some("p1")), task("n2", "Pack", Some("p1"))] }),
        );
    let r = core
        .paste_task_clip_in(clip("copy", "u2", SERVER), Some(place("p1")), None)
        .unwrap();
    assert_eq!(r.kind, TaskPasteKind::Recreated);
    assert_eq!(r.task_ids.len(), 2);
    assert_eq!(
        r.result.undo,
        TaskUndo::Nothing,
        "as the web: no Undo on it"
    );
    assert!(!r.result.queued);

    let seen = s.take();
    assert_eq!(
        seen.iter().map(|(u, _)| u.as_str()).collect::<Vec<_>>(),
        [
            "GET /api/health",
            // the page's workspace, though none was given
            "POST /api/workspaces/w1/tasks",
            "POST /api/workspaces/w1/tasks",
            "POST /api/tasks/move",
        ]
    );
    // Title, due date and time, priority; open, off any page, nobody's, no notes or subtasks.
    let a = &seen[1].1;
    assert_eq!(
        (&a["title"], &a["dueDate"], &a["dueTime"], &a["priority"]),
        (
            &json!("Book flights"),
            &json!("2026-12-31"),
            &json!("09:30"),
            &json!(2)
        )
    );
    for k in [
        "pageId",
        "parentId",
        "status",
        "description",
        "assigneeId",
        "teamId",
        "tagIds",
    ] {
        assert!(a.get(k).is_none_or(Value::is_null), "{k} is not sent");
    }
    let b = &seen[2].1;
    assert_eq!(
        (&b["title"], &b["priority"]),
        (&json!("Pack"), &json!(4)),
        "a priority that isn't one becomes none (4)"
    );
    assert!(b.get("dueDate").is_none_or(Value::is_null));
    // New ids (the other account's mean nothing here), then one move to where the paste was.
    let ids = [a["id"].as_str().unwrap(), b["id"].as_str().unwrap()];
    assert!(ids.iter().all(|i| !["x1", "x2", "x3"].contains(i)));
    // (The scripted server answers its own ids; the move is of the tasks it answered.)
    assert_eq!(r.task_ids, ["n1", "n2"]);
    assert_eq!(seen[3].1["ids"], json!(["n1", "n2"]));
    assert_eq!(
        (
            &seen[3].1["to"]["pageId"],
            &seen[3].1["to"]["boxId"],
            &seen[3].1["to"]["index"]
        ),
        (&json!("p1"), &json!("b1"), &json!(0))
    );
    assert!(s.done());
}

#[test]
fn in_the_tasks_view_they_become_standalone_tasks_of_the_workspace_in_hand() {
    let dir = TempDir::new("list");
    let s = Script::default();
    let core = core(&s, &dir, json!([]));

    // A cut too: the originals can't be moved from here, so it makes new tasks as well; and a
    // clipboard from another server, whatever its account id.
    for c in [
        clip("cut", "u2", SERVER),
        clip("copy", "u1", "https://else"),
    ] {
        if s.take().is_empty() {
            health(&s);
        }
        s.reply(200, task("n1", "Book flights", None))
            .reply(200, task("n2", "Pack", None));
        let r = core.paste_task_clip_in(c, None, Some("w1".into())).unwrap();
        assert_eq!(r.kind, TaskPasteKind::Recreated);
        assert_eq!(r.task_ids.len(), 2);
        assert_eq!(r.result.tasks.len(), 2);
        let seen = s.take();
        let posts: Vec<&str> = seen
            .iter()
            .map(|(u, _)| u.as_str())
            .filter(|u| u.starts_with("POST"))
            .collect();
        // No move, detach or duplicate of ids that aren't here.
        assert_eq!(posts, ["POST /api/workspaces/w1/tasks"; 2]);
        s.reply(200, json!([]));
        core.tasks("w1".into()).unwrap();
    }
    s.take();

    // Nowhere to put them: refused before anything is made.
    let e = core
        .paste_task_clip(clip("copy", "u2", SERVER), None)
        .unwrap_err();
    assert!(matches!(e, CoreError::Server { status: 400, .. }), "{e:?}");
    assert!(s.take().is_empty());
}

#[test]
fn offline_the_new_tasks_and_their_place_are_queued() {
    let dir = TempDir::new("offline");
    let s = Script::default();
    let core = core(&s, &dir, json!([]));

    s.down.store(true, Ordering::SeqCst);
    let r = core
        .paste_task_clip_in(clip("copy", "u2", SERVER), Some(place("p1")), None)
        .unwrap();
    assert_eq!(r.kind, TaskPasteKind::Recreated);
    assert!(r.result.queued);
    assert_eq!(r.task_ids.len(), 2);
    // Two creates and the move wait; the tasks show at once.
    assert_eq!(core.unsent_task_changes(), 3);
    let mut titles: Vec<String> = core
        .cached_tasks("w1".into())
        .unwrap()
        .into_iter()
        .map(|t| t.title)
        .collect();
    titles.sort();
    assert_eq!(titles, ["Book flights", "Pack"]);
}

#[test]
fn this_accounts_own_copy_still_duplicates_and_a_link_still_links() {
    let dir = TempDir::new("own");
    let s = Script::default();
    let core = core(&s, &dir, json!([task("x1", "Book flights", Some("p1"))]));

    health(&s);
    s.reply(
        200,
        json!({ "tasks": [task("n1", "Book flights", Some("p1"))], "map": { "x1": "n1" } }),
    );
    let r = core
        .paste_task_clip_in(clip("copy", "u1", SERVER), Some(place("p1")), None)
        .unwrap();
    assert_eq!(r.kind, TaskPasteKind::Duplicated);
    let seen = s.take();
    assert_eq!(seen.last().unwrap().0, "POST /api/tasks/duplicate");

    // "Copy link" from another account: chips as before, nothing made.
    let r = core
        .paste_task_clip(clip("link", "u2", SERVER), Some(place("p1")))
        .unwrap();
    assert_eq!(r.kind, TaskPasteKind::Linked);
    assert!(s.take().is_empty());
}
