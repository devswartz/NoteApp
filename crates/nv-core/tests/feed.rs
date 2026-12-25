//! M7 through the Core API against a small in-memory server with the change feed: bootstrap and
//! incremental pulls, offline tree writes queued and remapped to the server's ids (with a task on
//! a page made offline), refusals, a server without the feed, a workspace that is gone, and a
//! Core without a store.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

const SERVER: &str = "http://localhost:4417";

#[derive(Default)]
struct Db {
    offline: bool,
    no_feed: bool,
    gone: bool,
    refuse_writes: bool,
    /// Creates take the client's id, and a repeat answers the node that is there (`clientIds`).
    client_ids: bool,
    /// The next this many writes are done, but their answer never arrives.
    lose_answers: u32,
    /// The next this many writes are done, and answered with something that isn't JSON.
    garble_answers: u32,
    /// Every refresh is answered 401.
    rejects_session: bool,
    notebooks: Vec<Value>,
    sections: Vec<Value>,
    pages: Vec<Value>,
    tasks: Vec<Value>,
    /// (seq, kind, id)
    log: Vec<(u64, String, String)>,
    seq: u64,
    next_id: u64,
    seen: Vec<String>,
}

impl Db {
    fn list(&mut self, kind: &str) -> &mut Vec<Value> {
        match kind {
            "notebook" => &mut self.notebooks,
            "section" => &mut self.sections,
            "page" => &mut self.pages,
            _ => &mut self.tasks,
        }
    }
    fn changed(&mut self, kind: &str, id: &str) {
        self.seq += 1;
        let s = self.seq;
        self.log.push((s, kind.into(), id.into()));
    }
    fn upsert(&mut self, kind: &str, v: Value) {
        let id = v["id"].as_str().unwrap().to_string();
        let l = self.list(kind);
        match l.iter_mut().find(|x| x["id"] == id.as_str()) {
            Some(x) => *x = v,
            None => l.push(v),
        }
        self.changed(kind, &id);
    }
    fn get(&mut self, kind: &str, id: &str) -> Option<&mut Value> {
        self.list(kind).iter_mut().find(|x| x["id"] == id)
    }
    fn remove(&mut self, kind: &str, id: &str) -> bool {
        let l = self.list(kind);
        let n = l.len();
        l.retain(|x| x["id"] != id);
        let gone = l.len() < n;
        if gone {
            self.changed(kind, id);
        }
        gone
    }
    fn new_id(&mut self, body: &Value) -> String {
        let sent = body["id"]
            .as_str()
            .expect("a create carries the client's id");
        assert_eq!(sent.len(), 36);
        if self.client_ids {
            return sent.to_string();
        }
        self.server_id()
    }
    fn server_id(&mut self) -> String {
        self.next_id += 1;
        format!("srv-{}", self.next_id)
    }
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Db>>);

fn notebook(id: &str, name: &str) -> Value {
    json!({ "id": id, "workspaceId": "w1", "name": name, "color": "#112233",
            "visibility": "shared", "createdBy": "u1", "position": 1.0 })
}
fn section(id: &str, nb: &str, name: &str, pos: f64) -> Value {
    json!({ "id": id, "notebookId": nb, "parentId": null, "name": name, "color": "#445566",
            "position": pos })
}
fn page(id: &str, section: &str, title: &str, pos: f64) -> Value {
    json!({ "id": id, "sectionId": section, "title": title, "icon": null, "kind": "canvas",
            "position": pos, "updatedAt": "2026-12-01", "updatedBy": "u1", "locked": false })
}
fn task(id: &str, title: &str, page: Option<&str>) -> Value {
    json!({ "id": id, "workspaceId": "w1", "title": title, "status": "open", "priority": 4,
            "dueDate": null, "dueTime": null, "reminderAt": null, "assigneeId": null,
            "createdBy": "u1", "pageId": page, "parentId": null, "completedAt": null,
            "tagIds": [], "createdAt": "2026-12-01", "updatedAt": "2026-12-01" })
}

fn ok(body: Value) -> Result<Response, String> {
    Ok(Response {
        status: 200,
        body: body.to_string(),
        request_id: None,
    })
}
fn err(status: u16, msg: &str) -> Result<Response, String> {
    Ok(Response {
        status,
        body: json!({ "error": msg }).to_string(),
        request_id: None,
    })
}

impl Fake {
    fn new() -> Fake {
        let f = Fake::default();
        {
            let mut db = f.db();
            db.upsert("notebook", notebook("nb1", "Work"));
            db.upsert("section", section("s1", "nb1", "Inbox", 1.0));
            db.upsert("section", section("s2", "nb1", "Later", 2.0));
            db.upsert("page", page("p1", "s1", "First", 1.0));
            db.upsert("task", task("t1", "Call Bo", Some("p1")));
        }
        f
    }
    fn db(&self) -> std::sync::MutexGuard<'_, Db> {
        self.0.lock().unwrap()
    }
    fn take(&self) -> Vec<String> {
        std::mem::take(&mut self.db().seen)
    }
    fn page(&self, id: &str) -> Option<Value> {
        self.db().get("page", id).cloned()
    }

    fn handle(&self, method: &str, path: &str, body: Value) -> Result<Response, String> {
        let mut db = self.db();
        if db.offline {
            return Err("connection refused".into());
        }
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
        let write = method != "GET" && !path.starts_with("/auth");
        if write && db.refuse_writes {
            return err(403, "Not allowed");
        }
        match (method, parts.as_slice()) {
            ("POST", ["auth", "login"]) => ok(json!({
                "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": if body["email"] == "b@b.c" { "u2" } else { "u1" }, "email": "a@b.c", "name": "Ann", "color": "#123456",
                          "emailVerified": true } })),
            ("POST", ["auth", "refresh"]) if db.rejects_session => err(401, "Unauthorized"),
            ("POST", ["auth", "logout"]) => ok(json!({})),
            ("GET", ["health"]) => ok(json!({ "ok": true,
                "features": if db.no_feed { json!([]) }
                    else if db.client_ids { json!(["changes", "clientIds"]) }
                    else { json!(["changes"]) } })),
            ("GET", ["workspaces", "w1", "tree"]) if !db.gone => ok(json!({
                "notebooks": db.notebooks, "sections": db.sections, "pages": db.pages })),
            ("GET", ["workspaces", "w1", "tasks"]) if !db.gone => ok(json!(db.tasks)),
            ("GET", ["workspaces", "w1", "changes"]) => {
                if db.no_feed || db.gone {
                    return err(404, "Not found");
                }
                let since = query
                    .split('&')
                    .find_map(|kv| kv.strip_prefix("since="))
                    .unwrap();
                if since == "head" {
                    return ok(json!({ "cursor": format!("c.{}", db.seq), "hasMore": false,
                                      "reconcile": false, "changes": [] }));
                }
                let from: u64 = since.trim_start_matches("c.").parse().unwrap();
                let entries: Vec<(u64, String, String)> = db
                    .log
                    .iter()
                    .filter(|(s, _, _)| *s > from)
                    .cloned()
                    .collect();
                let changes: Vec<Value> = entries
                    .into_iter()
                    .map(|(seq, kind, id)| match db.get(&kind, &id).cloned() {
                        Some(data) => json!({ "seq": seq, "kind": kind, "id": id,
                                              "op": "upsert", "data": data }),
                        None => json!({ "seq": seq, "kind": kind, "id": id, "op": "remove" }),
                    })
                    .collect();
                ok(json!({ "cursor": format!("c.{}", db.seq), "hasMore": false,
                           "reconcile": false, "changes": changes }))
            }
            ("POST", ["workspaces", "w1", "notebooks"]) => {
                let id = db.new_id(&body);
                if db.get("notebook", &id).is_some() {
                    let sid = db.sections.iter().find(|s| s["notebookId"] == id.as_str());
                    return ok(json!({ "id": id, "sectionId": sid.unwrap()["id"] }));
                }
                let sid = db.server_id();
                db.upsert(
                    "notebook",
                    notebook(&id, body["name"].as_str().unwrap_or_default()),
                );
                db.upsert("section", section(&sid, &id, "General", 1.0));
                ok(json!({ "id": id, "sectionId": sid }))
            }
            ("POST", ["notebooks", nb, "sections"]) => {
                assert!(body.get("notebookId").is_none(), "the parent is in the URL");
                let id = db.new_id(&body);
                if db.get("section", &id).is_some() {
                    return ok(json!({ "id": id }));
                }
                let nb = nb.to_string();
                db.upsert(
                    "section",
                    section(&id, &nb, body["name"].as_str().unwrap_or_default(), 9.0),
                );
                ok(json!({ "id": id }))
            }
            ("POST", ["sections", s, "pages"]) => {
                assert!(body.get("sectionId").is_none(), "the parent is in the URL");
                if db.get("section", s).is_none() {
                    return err(404, "Not found");
                }
                let id = db.new_id(&body);
                if db.get("page", &id).is_some() {
                    return ok(json!({ "id": id }));
                }
                let s = s.to_string();
                db.upsert(
                    "page",
                    page(&id, &s, body["title"].as_str().unwrap_or_default(), 9.0),
                );
                ok(json!({ "id": id }))
            }
            ("PATCH", [kind @ ("notebooks" | "sections" | "pages"), id]) => {
                let kind = kind.trim_end_matches('s').to_string();
                let Some(mut v) = db.get(&kind, id).cloned() else {
                    return err(404, "Not found");
                };
                for (k, val) in body.as_object().unwrap() {
                    v[k] = val.clone();
                }
                db.upsert(&kind, v);
                ok(json!({ "ok": true }))
            }
            ("POST", ["notebooks", id, "move"]) => {
                let Some(mut v) = db.get("notebook", id).cloned() else {
                    return err(404, "Not found");
                };
                v["position"] = json!(0.0);
                db.upsert("notebook", v);
                ok(json!({ "position": 0.0 }))
            }
            ("POST", ["pages", id, "move"]) => {
                let Some(mut v) = db.get("page", id).cloned() else {
                    return err(404, "Not found");
                };
                if let Some(s) = body["sectionId"].as_str() {
                    v["sectionId"] = json!(s);
                }
                v["position"] = json!(5.0);
                db.upsert("page", v.clone());
                ok(json!({ "sectionId": v["sectionId"], "position": 5.0 }))
            }
            ("DELETE", [kind @ ("notebooks" | "sections" | "pages"), id]) => {
                let kind = kind.trim_end_matches('s').to_string();
                if db.remove(&kind, id) {
                    ok(json!({ "trashId": "tr1", "tasks": 0 }))
                } else {
                    err(404, "Not found")
                }
            }
            ("POST", ["workspaces", "w1", "tasks"]) => {
                let id = body["id"].as_str().unwrap().to_string();
                let t = task(
                    &id,
                    body["title"].as_str().unwrap_or_default(),
                    body["pageId"].as_str(),
                );
                db.upsert("task", t.clone());
                ok(t)
            }
            _ => panic!("unexpected request: {method} {path}"),
        }
    }
}

impl Transport for Fake {
    fn send(&self, req: &Request) -> Result<Response, String> {
        let path = req
            .url
            .trim_start_matches(SERVER)
            .trim_start_matches("/api")
            .to_string();
        self.db().seen.push(format!("{} {path}", req.method));
        let body = req
            .body
            .as_deref()
            .map(|b| serde_json::from_str(b).unwrap())
            .unwrap_or(Value::Null);
        let answer = self.handle(req.method, &path, body);
        let mut db = self.db();
        if req.method != "GET" && !path.starts_with("/auth") && answer.is_ok() {
            if db.lose_answers > 0 {
                db.lose_answers -= 1;
                return Err("connection reset".into());
            }
            if db.garble_answers > 0 {
                db.garble_answers -= 1;
                return Ok(Response {
                    status: 200,
                    body: "<html>proxy</html>".into(),
                    request_id: None,
                });
            }
        }
        answer
    }
}

struct TempDir(PathBuf);
impl TempDir {
    fn new(name: &str) -> TempDir {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        TempDir(std::env::temp_dir().join(format!("nv-feed-{name}-{}-{nanos}", std::process::id())))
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

fn core(fake: &Fake, dir: Option<&TempDir>) -> Arc<Core> {
    let core = Core::with_transport(SERVER, Box::new(fake.clone()), dir.map(|d| d.db()));
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    fake.take();
    core
}

fn page_titles(core: &Core) -> Vec<(String, String, String)> {
    let mut v: Vec<_> = core
        .cached_tree("w1".into())
        .unwrap()
        .pages
        .into_iter()
        .map(|p| (p.id, p.section_id, p.title))
        .collect();
    v.sort();
    v
}

#[derive(Default)]
struct Heard {
    remaps: Mutex<Vec<IdRemap>>,
    offline: Mutex<Vec<bool>>,
}
impl SyncListener for Heard {
    fn on_ids_remapped(&self, remaps: Vec<IdRemap>) {
        self.remaps.lock().unwrap().extend(remaps);
    }
    fn on_offline_changed(&self, offline: bool) {
        self.offline.lock().unwrap().push(offline);
    }
}

#[test]
fn bootstrap_then_incremental_pulls() {
    let dir = TempDir::new("pull");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    assert_eq!(core.last_synced_at("w1".into()), None);

    let s = core.sync_workspace("w1".into()).unwrap();
    assert!(s.resynced && s.tree_changed && s.tasks_changed && !s.offline && !s.legacy);
    assert_eq!(
        fake.take(),
        [
            "GET /health",
            "GET /workspaces/w1/changes?since=head&limit=1",
            "GET /workspaces/w1/tree",
            "GET /workspaces/w1/tasks",
            "GET /workspaces/w1/changes?since=c.5&limit=500",
        ]
    );
    assert_eq!(
        page_titles(&core),
        [("p1".into(), "s1".into(), "First".into())]
    );
    assert_eq!(core.cached_tasks("w1".into()).unwrap().len(), 1);
    assert!(core.last_synced_at("w1".into()).is_some());

    // Someone else adds a page and renames the first.
    {
        let mut db = fake.db();
        db.upsert("page", page("p2", "s2", "Second", 1.0));
        let mut p1 = db.get("page", "p1").unwrap().clone();
        p1["title"] = json!("Renamed");
        db.upsert("page", p1);
    }
    let s = core.sync_workspace("w1".into()).unwrap();
    assert!(!s.resynced && s.tree_changed && !s.tasks_changed);
    assert_eq!(s.pages.len(), 2);
    assert_eq!(
        fake.take(),
        ["GET /workspaces/w1/changes?since=c.5&limit=500"]
    );
    assert_eq!(
        page_titles(&core),
        [
            ("p1".into(), "s1".into(), "Renamed".into()),
            ("p2".into(), "s2".into(), "Second".into())
        ]
    );

    // Removed elsewhere.
    fake.db().remove("page", "p2");
    let s = core.pull_workspace("w1".into()).unwrap();
    assert_eq!(s.removed_pages, ["p2"]);
    assert_eq!(page_titles(&core).len(), 1);
    assert_eq!(core.pending_changes(), PendingChanges::default());
}

#[test]
fn offline_tree_writes_are_queued_and_remapped_on_reconnect() {
    let dir = TempDir::new("offline");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    let heard = Arc::new(Heard::default());
    core.set_sync_listener(heard.clone());
    core.sync_workspace("w1".into()).unwrap();
    fake.take();

    fake.db().offline = true;
    let local = core.queue_create_page("s1".into(), "Draft".into()).unwrap();
    assert_eq!(local.len(), 36, "a local UUID: {local}");
    assert!(core.is_local_node(local.clone()));
    assert!(core.is_offline());
    assert_eq!(*heard.offline.lock().unwrap(), [true]);
    core.queue_rename_page(local.clone(), "Draft 2".into())
        .unwrap();
    core.queue_move_page("p1".into(), Some("s2".into()), None)
        .unwrap();
    // A task on the page made offline waits behind it.
    let t = core
        .create_task("w1".into(), "On draft".into(), Some(local.clone()))
        .unwrap();
    assert_eq!(t.page_id.as_deref(), Some(local.as_str()));

    let mut titles = page_titles(&core);
    titles.retain(|(id, _, _)| id != &local);
    assert_eq!(titles, [("p1".into(), "s2".into(), "First".into())]);
    assert!(page_titles(&core).contains(&(local.clone(), "s1".into(), "Draft 2".into())));
    let p = core.pending_changes();
    assert_eq!((p.tree_changes, p.task_changes, p.total), (3, 1, 4));
    let q = core.queued_tree_changes();
    let ops: Vec<_> = q.iter().map(|c| (c.kind.as_str(), c.op.as_str())).collect();
    assert_eq!(
        ops,
        [("page", "create"), ("page", "update"), ("page", "move")]
    );

    // An offline sync is an answer, not an error.
    let s = core.sync_workspace("w1".into()).unwrap();
    assert!(s.offline);
    assert_eq!(s.waiting, 4);

    fake.db().offline = false;
    fake.take();
    let s = core.sync_workspace("w1".into()).unwrap();
    assert!(!s.offline && s.tree_changed && s.tasks_changed);
    assert_eq!(s.sent, 4);
    assert_eq!(s.waiting, 0);
    assert_eq!(s.remapped.len(), 1);
    let server_id = s.remapped[0].server_id.clone();
    assert_eq!(s.remapped[0].local_id, local);
    assert_eq!(*heard.remaps.lock().unwrap(), s.remapped);
    assert_eq!(*heard.offline.lock().unwrap(), [true, false]);
    assert!(!core.is_offline());
    assert!(!core.is_local_node(local.clone()));

    let seen = fake.take();
    assert_eq!(seen[0], "POST /sections/s1/pages");
    assert_eq!(seen[1], format!("PATCH /pages/{server_id}"));
    assert_eq!(seen[2], "POST /pages/p1/move");
    assert_eq!(seen[3], "POST /workspaces/w1/tasks");
    assert_eq!(fake.page(&server_id).unwrap()["title"], "Draft 2");
    assert_eq!(fake.page("p1").unwrap()["sectionId"], "s2");
    let server_task = fake.db().get("task", &t.id).cloned().unwrap();
    assert_eq!(server_task["pageId"], server_id.as_str());

    // The store has the server's ids only.
    let ids: Vec<_> = page_titles(&core).into_iter().map(|p| p.0).collect();
    assert!(ids.contains(&server_id) && !ids.contains(&local));
    assert_eq!(
        core.cached_task(t.id.clone()).unwrap().page_id.as_deref(),
        Some(server_id.as_str())
    );
    assert_eq!(core.pending_changes().total, 0);
}

#[test]
fn task_writes_send_queued_tree_changes_first() {
    let dir = TempDir::new("order");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();

    fake.db().offline = true;
    let local = core
        .queue_create_page("s1".into(), "Offline".into())
        .unwrap();
    let t = core
        .create_task("w1".into(), "Task".into(), Some(local.clone()))
        .unwrap();
    fake.db().offline = false;
    fake.take();

    // The old call sends the queue: the page goes first, then the task with the page's new id.
    assert_eq!(core.send_task_changes().unwrap(), 0);
    let seen = fake.take();
    assert_eq!(
        seen,
        ["POST /sections/s1/pages", "POST /workspaces/w1/tasks"]
    );
    let server_task = fake.db().get("task", &t.id).cloned().unwrap();
    assert_ne!(server_task["pageId"], local.as_str());
    assert!(server_task["pageId"].as_str().unwrap().starts_with("srv-"));
}

#[test]
fn online_queue_writes_answer_server_ids() {
    let dir = TempDir::new("online");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();

    let nb = core
        .queue_create_notebook("w1".into(), "Home".into(), String::new(), String::new())
        .unwrap();
    assert!(nb.starts_with("srv-"));
    let sec = core
        .queue_create_section(nb.clone(), None, "Ideas".into(), String::new())
        .unwrap();
    assert!(sec.starts_with("srv-"));
    let pg = core.queue_create_page(sec.clone(), "Note".into()).unwrap();
    assert!(pg.starts_with("srv-"));
    core.queue_rename_notebook(nb.clone(), "Home 2".into())
        .unwrap();
    core.queue_rename_section(sec.clone(), "Ideas 2".into())
        .unwrap();
    core.queue_move_notebook(nb.clone(), Some(0)).unwrap();
    assert!(!core.is_offline());
    assert_eq!(core.pending_changes().total, 0);

    let tree = core.cached_tree("w1".into()).unwrap();
    let n = tree.notebooks.iter().find(|n| n.id == nb).unwrap();
    assert_eq!(n.name, "Home 2");
    assert!(tree
        .sections
        .iter()
        .any(|s| s.id == sec && s.name == "Ideas 2"));
    assert!(tree.pages.iter().any(|p| p.id == pg && p.section_id == sec));

    // A sync brings the server's "General" section in.
    let s = core.sync_workspace("w1".into()).unwrap();
    assert!(s.tree_changed);
    let tree = core.cached_tree("w1".into()).unwrap();
    assert!(tree
        .sections
        .iter()
        .any(|s| s.notebook_id == nb && s.name == "General"));

    core.queue_delete_page(pg.clone(), false).unwrap();
    assert!(fake.page(&pg).is_none());
    core.queue_delete_notebook(nb.clone()).unwrap();
    let tree = core.cached_tree("w1".into()).unwrap();
    assert!(!tree.notebooks.iter().any(|n| n.id == nb));
    assert!(!tree.sections.iter().any(|s| s.notebook_id == nb));
}

#[test]
fn a_refused_change_is_told_and_the_tree_put_right() {
    let dir = TempDir::new("refused");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();

    fake.db().refuse_writes = true;
    let e = core
        .queue_create_section("nb1".into(), None, "Nope".into(), String::new())
        .unwrap_err();
    assert!(
        matches!(&e, CoreError::Server { message, .. } if message.contains("Not allowed")),
        "{e:?}"
    );
    let tree = core.cached_tree("w1".into()).unwrap();
    assert!(!tree.sections.iter().any(|s| s.name == "Nope"));
    assert_eq!(core.pending_changes().total, 0);
    assert!(core.sync_error().unwrap().contains("Not allowed"));

    // Refused offline-queued changes come back in the summary.
    fake.db().offline = true;
    core.queue_rename_page("p1".into(), "Mine".into()).unwrap();
    {
        let mut db = fake.db();
        db.offline = false;
    }
    let s = core.sync_workspace("w1".into()).unwrap();
    assert_eq!(s.refused.len(), 1);
    assert!(s.refused[0].starts_with("page p1:"));
    assert!(s.resynced);
    assert_eq!(page_titles(&core)[0].2, "First");
    // The rename is kept where the user can get it back.
    let kept = core.refused_changes();
    assert_eq!(kept.len(), 1);
    assert_eq!(
        (kept[0].kind.as_str(), kept[0].op.as_str()),
        ("page", "update")
    );
    assert!(kept[0].reason.contains("Not allowed"));
    assert_eq!(core.pending_changes().total, 1);
    // Not sent again by itself; sent when asked.
    fake.take();
    let s = core.sync_workspace("w1".into()).unwrap();
    assert_eq!((s.waiting, s.refused.len()), (0, 0));
    assert!(fake.take().iter().all(|r| r.starts_with("GET")));
    fake.db().refuse_writes = false;
    assert_eq!(core.retry_refused_changes().unwrap().sent, 1);
    core.sync_workspace("w1".into()).unwrap();
    assert_eq!(page_titles(&core)[0].2, "Mine");
    assert!(core.refused_changes().is_empty());
}

/// A page made offline, then refused by the server when it is back. Its local id.
fn refused_page(fake: &Fake, core: &Core) -> String {
    core.sync_workspace("w1".into()).unwrap();
    fake.db().offline = true;
    let id = core.queue_create_page("s1".into(), "Mine".into()).unwrap();
    {
        let mut db = fake.db();
        db.offline = false;
        db.refuse_writes = true;
    }
    let s = core.sync_workspace("w1".into()).unwrap();
    assert_eq!(s.refused.len(), 1);
    id
}

fn has_page(core: &Core, id: &str) -> bool {
    page_titles(core).iter().any(|p| p.0 == id)
}

#[test]
fn a_page_made_offline_and_refused_stays_until_the_server_takes_it() {
    let dir = TempDir::new("refused-create");
    let fake = Fake::new();
    fake.db().client_ids = true;
    let c = core(&fake, Some(&dir));
    let id = refused_page(&fake, &c);
    assert!(has_page(&c, &id));
    assert_eq!(c.refused_changes()[0].title, "Mine");
    c.resync_workspace("w1".into()).unwrap();
    assert!(has_page(&c, &id), "also after a full fetch");
    drop(c);
    // Restarted, and allowed again: it goes through without being asked for.
    let c = core(&fake, Some(&dir));
    assert!(has_page(&c, &id));
    fake.db().refuse_writes = false;
    c.sync_workspace("w1".into()).unwrap();
    assert_eq!(fake.page(&id).unwrap()["title"], "Mine");
    assert_eq!(c.pending_changes().total, 0);
    assert!(has_page(&c, &id));
}

#[test]
fn a_refused_page_can_be_given_up_or_deleted() {
    let dir = TempDir::new("discard");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    let id = refused_page(&fake, &core);
    let r = core.refused_changes().remove(0);
    assert!(!core.discard_refused_change("task".into(), r.seq).unwrap());
    assert!(core.discard_refused_change(r.kind.clone(), r.seq).unwrap());
    assert!(!core.discard_refused_change(r.kind, r.seq).unwrap());
    assert!(!has_page(&core, &id));
    assert_eq!(core.pending_changes().total, 0);

    fake.db().refuse_writes = false;
    let id = refused_page(&fake, &core);
    fake.take();
    core.queue_delete_page(id.clone(), false).unwrap();
    assert!(!has_page(&core, &id));
    assert_eq!(core.pending_changes().total, 0);
    assert!(fake.take().is_empty(), "the server never had it");
}

#[test]
fn creates_whose_answer_is_lost_or_unreadable_make_one_node_each() {
    for garble in [false, true] {
        let dir = TempDir::new("lost-answer");
        let fake = Fake::new();
        fake.db().client_ids = true;
        let core = core(&fake, Some(&dir));
        core.sync_workspace("w1".into()).unwrap();
        fake.db().offline = true;
        let nb = core
            .queue_create_notebook("w1".into(), "Trip".into(), String::new(), "shared".into())
            .unwrap();
        let sec = core
            .queue_create_section(nb.clone(), None, "Plans".into(), String::new())
            .unwrap();
        let pg = core.queue_create_page(sec.clone(), "Day 1".into()).unwrap();
        fake.db().offline = false;
        // Each create is done once without this device hearing of it.
        for _ in 0..3 {
            {
                let mut db = fake.db();
                if garble {
                    db.garble_answers = 1;
                } else {
                    db.lose_answers = 1;
                }
            }
            core.sync_workspace("w1".into()).unwrap();
        }
        core.sync_workspace("w1".into()).unwrap();
        assert_eq!(core.pending_changes().total, 0);
        assert!(core.refused_changes().is_empty());
        {
            let db = fake.db();
            assert_eq!(db.notebooks.len(), 2, "garble: {garble}");
            // s1, s2, the new notebook's General, and Plans.
            assert_eq!(db.sections.len(), 4);
            assert_eq!(db.pages.len(), 2);
        }
        assert!(fake.page(&pg).is_some());
        assert_eq!(page_titles(&core).len(), 2);
        assert_eq!(core.cached_tree("w1".into()).unwrap().sections.len(), 4);
    }
}

#[test]
fn a_change_with_an_unreadable_answer_waits_and_is_told() {
    let dir = TempDir::new("garbled");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();
    fake.db().garble_answers = 1;
    core.queue_rename_page("p1".into(), "Mine".into()).unwrap();
    assert_eq!(core.pending_changes().total, 1);
    assert!(core.refused_changes().is_empty());
    assert!(core.sync_error().unwrap().contains("not confirmed"));
    assert_eq!(page_titles(&core)[0].2, "Mine");
    core.sync_workspace("w1".into()).unwrap();
    assert_eq!(core.pending_changes().total, 0);
    assert_eq!(fake.page("p1").unwrap()["title"], "Mine");
}

#[test]
fn a_server_without_the_feed_is_refetched_in_full() {
    let dir = TempDir::new("legacy");
    let fake = Fake::new();
    fake.db().no_feed = true;
    let core = core(&fake, Some(&dir));
    let s = core.sync_workspace("w1".into()).unwrap();
    assert!(s.legacy && s.resynced && s.tree_changed);
    assert_eq!(
        fake.take(),
        [
            "GET /health",
            "GET /workspaces/w1/tree",
            "GET /workspaces/w1/tasks"
        ]
    );
    assert_eq!(page_titles(&core).len(), 1);
}

#[test]
fn a_workspace_that_is_gone_is_forgotten() {
    let dir = TempDir::new("gone");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();
    assert!(core.cached_tree("w1".into()).is_some());
    fake.db().gone = true;
    let s = core.sync_workspace("w1".into()).unwrap();
    assert!(s.forgotten && s.tree_changed);
    assert!(core.cached_tree("w1".into()).is_none());
}

#[test]
fn without_a_store_writes_go_straight_to_the_server() {
    let fake = Fake::new();
    let core = core(&fake, None);
    assert_eq!(
        core.sync_workspace("w1".into()).unwrap(),
        SyncSummary::default()
    );
    assert_eq!(core.pending_changes(), PendingChanges::default());
    let id = core
        .queue_create_page("s1".into(), "Direct".into())
        .unwrap();
    assert!(id.starts_with("srv-"));
    assert_eq!(fake.take(), ["POST /sections/s1/pages"]);
    assert!(core.flush_page_edits(id, 100).unwrap());

    fake.db().offline = true;
    assert!(matches!(
        core.queue_rename_page("p1".into(), "x".into()),
        Err(CoreError::Network { .. })
    ));
}

#[test]
fn signing_out_sends_what_it_can_and_keeps_the_rest_for_the_same_account() {
    let dir = TempDir::new("signout-unsent");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();
    assert_eq!(core.clone().prepare_sign_out(2000).total, 0);

    // Online again by the time of signing out: everything is sent first.
    fake.db().offline = true;
    core.queue_rename_page("p1".into(), "Renamed".into())
        .unwrap();
    fake.db().offline = false;
    assert_eq!(core.clone().prepare_sign_out(2000).total, 0);
    assert_eq!(fake.page("p1").unwrap()["title"], "Renamed");

    // Offline: the changes can't be sent, and are kept.
    fake.db().offline = true;
    let local = core.queue_create_page("s1".into(), "Draft".into()).unwrap();
    let t = core
        .create_task("w1".into(), "On draft".into(), Some(local.clone()))
        .unwrap();
    assert_eq!(core.clone().prepare_sign_out(2000).total, 2);
    core.sign_out();
    assert_eq!(core.pending_changes().total, 0);

    // Another account on the same device neither sees nor sends them.
    fake.db().offline = false;
    core.sign_in("b@b.c".into(), "pw".into()).unwrap();
    assert_eq!(core.pending_changes().total, 0);
    fake.take();
    core.sync_workspace("w1".into()).unwrap();
    assert!(fake.take().iter().all(|r| !r.starts_with("POST")));
    core.sign_out();

    // The same account signs in again: they are sent, once.
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    assert_eq!(core.pending_changes().total, 2);
    let s = core.sync_workspace("w1".into()).unwrap();
    assert_eq!((s.sent, s.waiting), (2, 0));
    let server_id = s.remapped[0].server_id.clone();
    assert_eq!(fake.page(&server_id).unwrap()["title"], "Draft");
    let task = fake.db().get("task", &t.id).cloned().unwrap();
    assert_eq!(task["pageId"], server_id.as_str());
    assert!(page_titles(&core).iter().any(|(id, ..)| *id == server_id));
    core.sign_out();
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    assert_eq!(core.pending_changes().total, 0);
}

/// A session the server no longer accepts isn't a sign-out: nothing on the device goes.
#[test]
fn a_rejected_session_keeps_unsent_changes() {
    let dir = TempDir::new("rejected");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();
    fake.db().offline = true;
    core.queue_rename_page("p1".into(), "Mine".into()).unwrap();
    fake.db().offline = false;
    fake.db().rejects_session = true;
    let end = core.clone().resume_session("ref".into());
    assert!(matches!(end, ResumeOutcome::SignedOut), "{end:?}");
    assert_eq!(core.pending_changes().total, 1);
    fake.db().rejects_session = false;
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    core.sync_workspace("w1".into()).unwrap();
    assert_eq!(fake.page("p1").unwrap()["title"], "Mine");
}

#[test]
fn deleting_a_page_can_keep_its_open_tasks_online_and_queued() {
    let dir = TempDir::new("keep-open-tasks");
    let fake = Fake::new();
    {
        let mut db = fake.db();
        db.upsert("page", page("p2", "s1", "Second", 2.0));
        db.upsert("task", task("t2", "Write up", Some("p1")));
        let mut done = task("t3", "Done already", Some("p1"));
        done["status"] = json!("done");
        db.upsert("task", done);
        let mut sub = task("t4", "A subtask", Some("p1"));
        sub["parentId"] = json!("t1");
        db.upsert("task", sub);
        db.upsert("task", task("t5", "Elsewhere", Some("p2")));
        db.upsert("task", task("t6", "No page", None));
    }
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();
    core.tasks("w1".into()).unwrap();

    // What the question counts: open top-level tasks on the page (t1, t2), as stored.
    assert_eq!(core.open_tasks_on_page("p1".into()), 2);
    assert_eq!(core.open_tasks_on_page("p2".into()), 1);
    assert_eq!(core.open_tasks_on_page("nowhere".into()), 0);

    // Online: sent at once, with the choice.
    fake.take();
    core.queue_delete_page("p2".into(), true).unwrap();
    assert!(fake
        .take()
        .contains(&"DELETE /pages/p2?keepOpenTasks=1".to_string()));

    // Offline: queued with the choice, and sent with it on reconnect.
    fake.db().offline = true;
    core.queue_delete_page("p1".into(), true).unwrap();
    assert_eq!(core.pending_changes().total, 1);
    assert!(!core
        .cached_tree("w1".into())
        .unwrap()
        .pages
        .iter()
        .any(|p| p.id == "p1"));
    fake.db().offline = false;
    fake.take();
    core.sync_workspace("w1".into()).unwrap();
    assert!(fake
        .take()
        .contains(&"DELETE /pages/p1?keepOpenTasks=1".to_string()));
    assert_eq!(core.pending_changes().total, 0);
    assert!(fake.page("p1").is_none());
}

#[test]
fn deleting_a_section_or_a_page_without_the_choice_sends_a_plain_delete() {
    let dir = TempDir::new("plain-delete");
    let fake = Fake::new();
    let core = core(&fake, Some(&dir));
    core.sync_workspace("w1".into()).unwrap();
    fake.take();
    core.queue_delete_page("p1".into(), false).unwrap();
    core.queue_delete_section("s2".into()).unwrap();
    let sent = fake.take();
    assert!(sent.contains(&"DELETE /pages/p1".to_string()), "{sent:?}");
    assert!(
        sent.contains(&"DELETE /sections/s2".to_string()),
        "{sent:?}"
    );
}
