//! The account-wide change feed (`GET /api/changes`, server docs/design/account-feed.md) through
//! the Core API, against a small in-memory server: `sync_all` bootstraps once (head, `/tree`,
//! `/tasks`) and then only pulls the feed; upserts, removes, a revoked notebook, a workspace left,
//! a role change, paging, a cursor the server no longer knows (410 → full resync), and the
//! fallback to full refetches on a server that doesn't advertise `"feed"`.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

const SERVER: &str = "http://localhost:4417";

#[derive(Default)]
struct Db {
    feed: bool,
    /// The full state GET /tree and GET /tasks answer from.
    workspaces: Vec<Value>,
    notebooks: Vec<Value>,
    sections: Vec<Value>,
    pages: Vec<Value>,
    tasks: Vec<Value>,
    /// Feed entries, in order; an entry's seq is its index + 1.
    log: Vec<Value>,
    /// Answer the next `/changes` (not head) with 410 cursor_too_old.
    too_old: bool,
    seen: Vec<String>,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Db>>);

fn ws(id: &str, name: &str, role: &str, default: bool) -> Value {
    json!({ "id": id, "name": name, "role": role, "createdAt": "2026", "isDefault": default })
}
fn notebook(id: &str, ws: &str, role: &str) -> Value {
    json!({ "id": id, "workspaceId": ws, "name": id.to_uppercase(), "color": "#112233",
            "visibility": "shared", "createdBy": "u2", "position": 1.0, "myRole": role, "onlyMe": false })
}
fn section(id: &str, nb: &str) -> Value {
    json!({ "id": id, "notebookId": nb, "parentId": null, "name": id, "color": "", "position": 1.0 })
}
fn page(id: &str, s: &str, title: &str) -> Value {
    json!({ "id": id, "sectionId": s, "title": title, "icon": null, "kind": "canvas",
            "position": 1.0, "updatedAt": "2026-12-01", "updatedBy": "u1" })
}
fn task(id: &str, ws: &str, title: &str) -> Value {
    json!({ "id": id, "workspaceId": ws, "title": title, "status": "open", "priority": 4,
            "createdBy": "u1", "pageId": null, "parentId": null, "tagIds": [],
            "createdAt": "2026-12-01", "updatedAt": "2026-12-01" })
}
fn ok(body: Value) -> Result<Response, String> {
    Ok(Response {
        status: 200,
        body: body.to_string(),
        request_id: None,
    })
}
fn err(status: u16, code: &str) -> Result<Response, String> {
    Ok(Response {
        status,
        body: json!({ "error": code, "code": code }).to_string(),
        request_id: None,
    })
}

impl Fake {
    fn new(feed: bool) -> Fake {
        let f = Fake::default();
        {
            let mut db = f.db();
            db.feed = feed;
            db.workspaces = vec![
                ws("w1", "Personal", "owner", true),
                ws("w2", "Work", "member", false),
            ];
            db.notebooks = vec![notebook("n1", "w1", "manage"), notebook("n2", "w2", "edit")];
            db.sections = vec![section("s1", "n1"), section("s2", "n2")];
            db.pages = vec![page("p1", "s1", "One"), page("p2", "s2", "Two")];
            db.tasks = vec![task("t1", "w1", "First"), task("t2", "w2", "Second")];
        }
        f
    }
    fn db(&self) -> std::sync::MutexGuard<'_, Db> {
        self.0.lock().unwrap()
    }
    fn take(&self) -> Vec<String> {
        std::mem::take(&mut self.db().seen)
    }
    /// Log a feed entry (the state is changed by the test separately, as the server would).
    fn entry(&self, kind: &str, id: &str, ws: &str, op: &str, data: Option<Value>) {
        let mut db = self.db();
        let seq = db.log.len() as u64 + 1;
        let mut e = json!({ "seq": seq, "kind": kind, "id": id, "workspaceId": ws, "op": op });
        if let Some(d) = data {
            e["data"] = d;
        }
        db.log.push(e);
    }

    fn handle(&self, method: &str, path: &str) -> Result<Response, String> {
        let mut db = self.db();
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let q = |k: &str| {
            query
                .split('&')
                .find_map(|kv| kv.strip_prefix(&format!("{k}=")))
                .unwrap_or("")
                .to_string()
        };
        match (method, path) {
            ("POST", "/auth/login") => ok(json!({
                "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456",
                          "emailVerified": true } })),
            ("GET", "/health") => ok(json!({ "ok": true,
                "features": if db.feed { json!(["unified", "tasks2", "feed"]) } else { json!(["unified", "tasks2"]) } })),
            ("GET", "/tree") => {
                let workspaces: Vec<Value> = db
                    .workspaces
                    .iter()
                    .map(|w| {
                        let mut w = w.clone();
                        w["notebooks"] = json!(db
                            .notebooks
                            .iter()
                            .filter(|n| n["workspaceId"] == w["id"])
                            .collect::<Vec<_>>());
                        w
                    })
                    .collect();
                let def = db
                    .workspaces
                    .iter()
                    .find(|w| w["isDefault"] == true)
                    .map(|w| w["id"].clone());
                ok(json!({ "defaultWorkspaceId": def, "workspaces": workspaces,
                           "sections": db.sections, "pages": db.pages, "trashedPages": [] }))
            }
            ("GET", "/tasks") => ok(json!(db.tasks)),
            ("GET", "/changes") if db.feed => {
                let since = q("since").replace("%2E", ".");
                let head = db.log.len();
                if since == "head" {
                    return ok(
                        json!({ "cursor": format!("e.{head}"), "hasMore": false, "changes": [] }),
                    );
                }
                if db.too_old {
                    db.too_old = false;
                    return err(410, "cursor_too_old");
                }
                let Some(after) = since
                    .strip_prefix("e.")
                    .and_then(|n| n.parse::<usize>().ok())
                else {
                    return err(400, "cursor_invalid");
                };
                let limit: usize = q("limit").parse().unwrap_or(500);
                let upto = (after + limit).min(head);
                ok(json!({
                    "cursor": format!("e.{upto}"),
                    "hasMore": upto < head,
                    "changes": db.log[after.min(head)..upto],
                }))
            }
            _ => err(404, &format!("unexpected request: {method} {path}")),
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
        self.db().seen.push(format!(
            "{} {}",
            req.method,
            path.split('?').next().unwrap()
        ));
        self.handle(req.method, &path)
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
            std::env::temp_dir().join(format!("nv-acctfeed-{name}-{}-{nanos}", std::process::id())),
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

fn core(fake: &Fake, dir: &TempDir) -> Arc<Core> {
    let core = Core::with_transport(SERVER, Box::new(fake.clone()), Some(dir.db()));
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    fake.take();
    core
}

fn task_titles(core: &Core) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = core
        .cached_account_tasks(vec![])
        .unwrap_or_default()
        .into_iter()
        .map(|t| (t.task.id, t.task.title))
        .collect();
    v.sort();
    v
}

fn notebooks(core: &Core) -> Vec<(String, GrantRole)> {
    let t = core.cached_account_tree().unwrap();
    let mut v: Vec<(String, GrantRole)> = t
        .workspaces
        .iter()
        .flat_map(|w| w.notebooks.iter().map(|n| (n.id.clone(), n.my_role)))
        .collect();
    v.sort_by(|a, b| a.0.cmp(&b.0));
    v
}

#[test]
fn bootstraps_once_then_only_pulls_the_feed() {
    let fake = Fake::new(true);
    let dir = TempDir::new("pull");
    let core = core(&fake, &dir);

    let s = core.sync_all().unwrap();
    assert!(s.summary.resynced && !s.summary.offline);
    assert_eq!(s.workspace_ids, ["w1", "w2"]);
    let seen = fake.take();
    assert!(seen.contains(&"GET /changes".to_string()), "{seen:?}");
    assert!(seen.contains(&"GET /tree".to_string()));
    assert!(seen.contains(&"GET /tasks".to_string()));
    assert_eq!(
        task_titles(&core),
        [
            ("t1".into(), "First".into()),
            ("t2".into(), "Second".into())
        ]
    );

    // Nothing changed: one feed call, no refetch.
    let s = core.sync_all().unwrap();
    assert!(!s.summary.resynced && !s.summary.tree_changed && !s.summary.tasks_changed);
    let seen = fake.take();
    assert!(
        !seen.contains(&"GET /tree".to_string()) && !seen.contains(&"GET /tasks".to_string()),
        "{seen:?}"
    );
    assert_eq!(seen.iter().filter(|r| *r == "GET /changes").count(), 1);

    // Changes in both workspaces.
    fake.entry(
        "task",
        "t1",
        "w1",
        "upsert",
        Some(task("t1", "w1", "First, edited")),
    );
    fake.entry(
        "task",
        "t3",
        "w2",
        "upsert",
        Some(task("t3", "w2", "New at work")),
    );
    fake.entry("task", "t2", "w2", "remove", None);
    fake.entry(
        "page",
        "p1",
        "w1",
        "upsert",
        Some(page("p1", "s1", "One, renamed")),
    );
    fake.entry(
        "notebook",
        "n2",
        "w2",
        "upsert",
        Some(notebook("n2", "w2", "view")),
    );
    let s = core.sync_all().unwrap();
    assert!(s.summary.tree_changed && s.summary.tasks_changed && !s.summary.resynced);
    assert!(s.summary.pages.contains(&"p1".to_string()));
    assert!(!fake.take().contains(&"GET /tree".to_string()));
    assert_eq!(
        task_titles(&core),
        [
            ("t1".into(), "First, edited".into()),
            ("t3".into(), "New at work".into())
        ]
    );
    assert_eq!(
        notebooks(&core),
        [
            ("n1".into(), GrantRole::Manage),
            ("n2".into(), GrantRole::View)
        ]
    );
    let tree = core.cached_account_tree().unwrap();
    assert_eq!(
        tree.pages.iter().find(|p| p.id == "p1").unwrap().title,
        "One, renamed"
    );

    // A revoked notebook: it and what is under it go.
    fake.entry("notebook", "n2", "w2", "remove", None);
    core.sync_all().unwrap();
    let tree = core.cached_account_tree().unwrap();
    assert!(tree.pages.iter().all(|p| p.id != "p2") && tree.sections.iter().all(|s| s.id != "s2"));
    assert_eq!(notebooks(&core), [("n1".into(), GrantRole::Manage)]);

    // Left a workspace: everything stored for it goes, and the summary says so.
    fake.entry("workspace", "w2", "w2", "remove", None);
    let s = core.sync_all().unwrap();
    assert_eq!(s.forgotten_workspace_ids, ["w2"]);
    assert!(s.summary.forgotten);
    assert_eq!(s.workspace_ids, ["w1"]);
    assert_eq!(task_titles(&core), [("t1".into(), "First, edited".into())]);

    // A role change and a new default arrive as a workspace upsert.
    fake.entry(
        "workspace",
        "w1",
        "w1",
        "upsert",
        Some(ws("w1", "Personal (renamed)", "admin", true)),
    );
    core.sync_all().unwrap();
    let tree = core.cached_account_tree().unwrap();
    assert_eq!(tree.workspaces.len(), 1);
    assert_eq!(tree.workspaces[0].name, "Personal (renamed)");
    assert_eq!(tree.workspaces[0].role, "admin");
    assert_eq!(tree.default_workspace_id.as_deref(), Some("w1"));
}

#[test]
fn pages_through_has_more_in_one_sync() {
    let fake = Fake::new(true);
    let dir = TempDir::new("paging");
    let core = core(&fake, &dir);
    core.sync_all().unwrap();
    for i in 0..1200 {
        fake.entry(
            "task",
            &format!("x{i}"),
            "w1",
            "upsert",
            Some(task(&format!("x{i}"), "w1", "bulk")),
        );
    }
    fake.take();
    core.sync_all().unwrap();
    assert!(fake.take().iter().filter(|r| *r == "GET /changes").count() >= 3);
    assert_eq!(task_titles(&core).len(), 1202);
}

#[test]
fn a_cursor_the_server_no_longer_knows_means_a_full_resync() {
    let fake = Fake::new(true);
    let dir = TempDir::new("gone");
    let core = core(&fake, &dir);
    core.sync_all().unwrap();
    // Meanwhile (beyond the retention window) t2 was deleted; the full state no longer has it.
    fake.db().tasks.retain(|t| t["id"] != "t2");
    fake.db().too_old = true;
    fake.take();
    let s = core.sync_all().unwrap();
    assert!(s.summary.resynced);
    let seen = fake.take();
    assert!(
        seen.contains(&"GET /tree".to_string()) && seen.contains(&"GET /tasks".to_string()),
        "{seen:?}"
    );
    assert_eq!(task_titles(&core), [("t1".into(), "First".into())]);
    // Back to plain pulls afterwards.
    core.sync_all().unwrap();
    assert!(!fake.take().contains(&"GET /tree".to_string()));
}

#[test]
fn a_server_without_the_feed_gets_full_refetches() {
    let fake = Fake::new(false);
    let dir = TempDir::new("nofeed");
    let core = core(&fake, &dir);
    for _ in 0..2 {
        let s = core.sync_all().unwrap();
        assert!(s.summary.legacy && s.summary.resynced);
        let seen = fake.take();
        assert!(!seen.contains(&"GET /changes".to_string()), "{seen:?}");
        assert!(
            seen.contains(&"GET /tree".to_string()) && seen.contains(&"GET /tasks".to_string())
        );
    }
    assert_eq!(task_titles(&core).len(), 2);
}

#[test]
fn a_workspace_left_and_joined_again_keeps_its_tree() {
    // The server rewrote a membership (2026-12-15, the core-authority cutover): the feed says
    // the workspace was removed, then sends it and its content again. Its tree must stay
    // readable (it vanished: forget_in drops the stored-tree mark, and the upserts don't set it),
    // and there is nothing to tell.
    let fake = Fake::new(true);
    let dir = TempDir::new("rejoin");
    let core = core(&fake, &dir);
    core.sync_all().unwrap();
    fake.take();
    fake.entry("workspace", "w2", "w2", "remove", None);
    fake.entry(
        "workspace",
        "w2",
        "w2",
        "upsert",
        Some(ws("w2", "Work", "member", false)),
    );
    fake.entry(
        "notebook",
        "n2",
        "w2",
        "upsert",
        Some(notebook("n2", "w2", "edit")),
    );
    fake.entry("section", "s2", "w2", "upsert", Some(section("s2", "n2")));
    fake.entry("page", "p2", "w2", "upsert", Some(page("p2", "s2", "Two")));
    fake.entry(
        "task",
        "t2",
        "w2",
        "upsert",
        Some(task("t2", "w2", "Second")),
    );
    let s = core.sync_all().unwrap();
    assert!(
        s.forgotten_workspace_ids.is_empty(),
        "{:?}",
        s.forgotten_workspace_ids
    );
    assert_eq!(s.workspace_ids, ["w1", "w2"]);
    assert!(core.take_removed_workspaces().is_empty());
    assert!(
        fake.take().contains(&"GET /tree".to_string()),
        "one full fetch"
    );
    assert_eq!(
        notebooks(&core),
        [
            ("n1".into(), GrantRole::Manage),
            ("n2".into(), GrantRole::Edit)
        ]
    );
    let tree = core.cached_account_tree().unwrap();
    assert!(tree.pages.iter().any(|p| p.id == "p2"));
    assert_eq!(task_titles(&core).len(), 2);

    // Settled: the next sync only pulls the feed.
    core.sync_all().unwrap();
    let seen = fake.take();
    assert!(!seen.contains(&"GET /tree".to_string()), "{seen:?}");
}
