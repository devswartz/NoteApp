//! Unified workspaces through the Core API against a small in-memory server with two
//! workspaces: `sync_all` with the account-wide endpoints (one `/tree`, one `/tasks`) and the
//! per-workspace fallback, the combined tree with roles, the cross-workspace task list and
//! search, task audience (also queued offline, next to an offline tree write in the other
//! workspace), and notebook grants on both kinds of server.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

const SERVER: &str = "http://localhost:4417";

#[derive(Default)]
struct Db {
    unified: bool,
    offline: bool,
    notebooks: Vec<Value>,
    sections: Vec<Value>,
    pages: Vec<Value>,
    tasks: Vec<Value>,
    /// Old model: notebook id → (visibility, shared user ids).
    shares: Vec<(String, String, Vec<String>)>,
    grants: Vec<Value>,
    next: u64,
    seen: Vec<String>,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Db>>);

fn notebook(id: &str, ws: &str, vis: &str, by: &str) -> Value {
    json!({ "id": id, "workspaceId": ws, "name": id.to_uppercase(), "color": "#112233",
            "visibility": vis, "createdBy": by, "position": 1.0 })
}
fn section(id: &str, nb: &str) -> Value {
    json!({ "id": id, "notebookId": nb, "parentId": null, "name": id, "color": "", "position": 1.0 })
}
fn page(id: &str, s: &str) -> Value {
    json!({ "id": id, "sectionId": s, "title": id, "icon": null, "kind": "canvas",
            "position": 1.0, "updatedAt": "2026-12-01", "updatedBy": "u1" })
}
fn task(id: &str, ws: &str, audience: Option<&str>) -> Value {
    let mut t = json!({ "id": id, "workspaceId": ws, "title": id, "status": "open", "priority": 4,
            "createdBy": "u1", "pageId": null, "parentId": null, "tagIds": [],
            "createdAt": "2026-12-01", "updatedAt": "2026-12-01" });
    if let Some(a) = audience {
        t["audience"] = json!(a);
    }
    t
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
fn query_ws(query: &str) -> Vec<String> {
    query
        .split('&')
        .find_map(|kv| kv.strip_prefix("workspace="))
        .map(|v| v.split(',').map(String::from).collect())
        .unwrap_or_default()
}

const WORKSPACES: [(&str, &str, &str); 2] = [("w1", "Personal", "owner"), ("w2", "Work", "member")];

impl Fake {
    fn new(unified: bool) -> Fake {
        let f = Fake::default();
        {
            let mut db = f.db();
            db.unified = unified;
            db.notebooks = vec![
                notebook("n1", "w1", "private", "u1"),
                notebook("n2", "w2", "shared", "u2"),
            ];
            db.sections = vec![section("s1", "n1"), section("s2", "n2")];
            db.pages = vec![page("p1", "s1"), page("p2", "s2")];
            db.tasks = vec![task("t1", "w1", None), task("t2", "w2", Some("private"))];
            db.shares = vec![
                ("n1".into(), "private".into(), vec![]),
                ("n2".into(), "shared".into(), vec![]),
            ];
            db.grants = vec![
                json!({ "principalKind": "user", "principalId": "u1", "role": "manage", "name": "Ann" }),
            ];
        }
        f
    }
    fn db(&self) -> std::sync::MutexGuard<'_, Db> {
        self.0.lock().unwrap()
    }
    fn take(&self) -> Vec<String> {
        std::mem::take(&mut self.db().seen)
    }

    fn ws_of_notebook(db: &Db, nb: &str) -> String {
        db.notebooks
            .iter()
            .find(|n| n["id"] == nb)
            .map(|n| n["workspaceId"].as_str().unwrap().to_string())
            .unwrap_or_default()
    }

    fn tree_of(db: &Db, ws: &str) -> Value {
        let nbs: Vec<Value> = db
            .notebooks
            .iter()
            .filter(|n| n["workspaceId"] == ws)
            .cloned()
            .collect();
        let ids: Vec<&str> = nbs.iter().map(|n| n["id"].as_str().unwrap()).collect();
        let secs: Vec<Value> = db
            .sections
            .iter()
            .filter(|s| ids.contains(&s["notebookId"].as_str().unwrap()))
            .cloned()
            .collect();
        let sids: Vec<&str> = secs.iter().map(|s| s["id"].as_str().unwrap()).collect();
        let pages: Vec<Value> = db
            .pages
            .iter()
            .filter(|p| sids.contains(&p["sectionId"].as_str().unwrap()))
            .cloned()
            .collect();
        json!({ "notebooks": nbs, "sections": secs, "pages": pages })
    }

    fn handle(&self, method: &str, path: &str, body: Value) -> Result<Response, String> {
        let mut db = self.db();
        if db.offline {
            return Err("connection refused".into());
        }
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
        let unified_only = |db: &Db| !db.unified;
        match (method, parts.as_slice()) {
            ("POST", ["auth", "login"]) => ok(json!({
                "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456",
                          "emailVerified": true } })),
            ("GET", ["health"]) => ok(json!({ "ok": true,
                "features": if db.unified { json!(["unified"]) } else { json!([]) } })),
            ("GET", ["workspaces"]) => ok(json!(WORKSPACES
                .iter()
                .map(|(id, name, role)| json!({ "id": id, "name": name, "role": role, "createdAt": "2026" }))
                .collect::<Vec<_>>())),
            ("GET", ["workspaces", ws, "tree"]) => ok(Self::tree_of(&db, ws)),
            ("GET", ["workspaces", ws, "tasks"]) => ok(json!(db
                .tasks
                .iter()
                .filter(|t| t["workspaceId"] == *ws)
                .collect::<Vec<_>>())),
            ("GET", ["workspaces", ws, "search"]) => ok(json!({
                "pages": [{ "id": format!("p-{ws}"), "title": "Hit", "snippet": "a «b»",
                            "notebookName": "N", "sectionName": "S", "path": "N › S" }],
                "tasks": [] })),
            ("GET", ["tree"]) if !unified_only(&db) => {
                let workspaces: Vec<Value> = WORKSPACES
                    .iter()
                    .map(|(id, name, role)| {
                        let nbs: Vec<Value> = db
                            .notebooks
                            .iter()
                            .filter(|n| n["workspaceId"] == *id)
                            .map(|n| {
                                let mut n = n.clone();
                                let mine = n["createdBy"] == "u1";
                                n["myRole"] = json!(if mine { "manage" } else { "view" });
                                n["onlyMe"] = json!(mine);
                                n
                            })
                            .collect();
                        let mut w = json!({ "id": id, "name": name, "role": role, "createdAt": "2026",
                                            "isDefault": *id == "w2", "notebooks": nbs });
                        if *role == "owner" {
                            w["otherNotebooks"] = json!([{ "id": "nx", "name": "Secret", "color": "#000",
                                                          "createdBy": "u3", "createdByName": "Cy" }]);
                        }
                        w
                    })
                    .collect();
                ok(json!({ "defaultWorkspaceId": "w2", "workspaces": workspaces,
                           "sections": db.sections, "pages": db.pages, "trashedPages": [] }))
            }
            ("GET", ["tasks"]) if !unified_only(&db) => {
                let ws = query_ws(query);
                ok(json!(db
                    .tasks
                    .iter()
                    .filter(|t| ws.is_empty() || ws.iter().any(|w| t["workspaceId"] == w.as_str()))
                    .collect::<Vec<_>>()))
            }
            ("GET", ["search"]) if !unified_only(&db) => ok(json!({
                "pages": [{ "id": "p1", "title": "Hit", "snippet": "", "notebookName": "N",
                            "sectionName": "S", "path": "N › S", "workspaceId": "w1" }],
                "tasks": [task("t2", "w2", Some("private"))] })),
            ("POST", ["workspaces", ws, "tasks"]) => {
                let id = body["id"].as_str().unwrap().to_string();
                let t = task(&id, ws, body["audience"].as_str());
                db.tasks.push(t.clone());
                ok(t)
            }
            ("POST", ["workspaces", ws, "notebooks"]) => {
                db.next += 1;
                let id = format!("srv-{}", db.next);
                let vis = body["visibility"].as_str().unwrap_or("shared").to_string();
                db.notebooks.push(notebook(&id, ws, &vis, "u1"));
                db.sections.push(section(&format!("{id}-s"), &id));
                ok(json!({ "id": id, "sectionId": format!("{id}-s") }))
            }
            ("GET", ["notebooks", _nb, "grants"]) if !unified_only(&db) => ok(json!({
                "notebookId": "n1", "workspaceId": "w1", "createdBy": "u1",
                "visibility": "private", "grants": db.grants })),
            ("POST", ["notebooks", _nb, "grants"]) if !unified_only(&db) => {
                let mut g = body.clone();
                g["name"] = json!("Bo");
                db.grants.push(g);
                ok(json!({ "notebookId": "n1", "workspaceId": "w1", "createdBy": "u1",
                           "visibility": "private", "grants": db.grants }))
            }
            ("GET", ["notebooks", nb, "shares"]) => {
                let (_, vis, users) = db.shares.iter().find(|s| s.0 == *nb).unwrap().clone();
                let by = db
                    .notebooks
                    .iter()
                    .find(|n| n["id"] == *nb)
                    .map(|n| n["createdBy"].clone())
                    .unwrap();
                ok(json!({ "visibility": vis, "createdBy": by, "userIds": users }))
            }
            ("PUT", ["notebooks", nb, "shares"]) => {
                let ids: Vec<String> = serde_json::from_value(body["userIds"].clone()).unwrap();
                db.shares.iter_mut().find(|s| s.0 == *nb).unwrap().2 = ids.clone();
                ok(json!({ "userIds": ids }))
            }
            ("PATCH", ["notebooks", nb]) => {
                let vis = body["visibility"].as_str().unwrap().to_string();
                db.shares.iter_mut().find(|s| s.0 == *nb).unwrap().1 = vis.clone();
                let ws = Self::ws_of_notebook(&db, nb);
                assert!(!ws.is_empty());
                if let Some(n) = db.notebooks.iter_mut().find(|n| n["id"] == *nb) {
                    n["visibility"] = json!(vis);
                }
                ok(json!({ "ok": true }))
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
        self.db().seen.push(format!("{} {path}", req.method));
        let body = req
            .body
            .as_deref()
            .map(|b| serde_json::from_str(b).unwrap())
            .unwrap_or(Value::Null);
        self.handle(req.method, &path, body)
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
            std::env::temp_dir().join(format!("nv-unified-{name}-{}-{nanos}", std::process::id())),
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

#[test]
fn sync_all_uses_one_tree_and_one_task_list_on_a_unified_server() {
    let fake = Fake::new(true);
    let dir = TempDir::new("unified");
    let core = core(&fake, &dir);
    assert!(core.cached_account_tree().is_none());

    let s = core.sync_all().unwrap();
    assert!(s.unified && !s.summary.offline);
    assert_eq!(s.workspace_ids, ["w1", "w2"]);
    assert!(s.summary.tree_changed && s.summary.tasks_changed);
    let seen = fake.take();
    // /health (features), then the account's tree and tasks: no per-workspace requests.
    assert!(seen.iter().all(|r| !r.contains("/workspaces")), "{seen:?}");
    assert!(seen.contains(&"GET /tree".to_string()));
    assert!(seen.contains(&"GET /tasks".to_string()));

    let t = core.cached_account_tree().unwrap();
    assert!(t.unified);
    assert_eq!(t.default_workspace_id.as_deref(), Some("w2"));
    assert_eq!(t.workspaces.len(), 2);
    let (w1, w2) = (&t.workspaces[0], &t.workspaces[1]);
    assert_eq!((w1.name.as_str(), w2.is_default), ("Personal", true));
    assert_eq!(w1.notebooks[0].my_role, GrantRole::Manage);
    assert!(w1.notebooks[0].only_me);
    assert_eq!(w1.other_notebooks[0].name, "Secret");
    assert_eq!(w2.notebooks[0].my_role, GrantRole::View);
    assert!(w2.other_notebooks.is_empty());
    assert_eq!(t.sections.len(), 2);
    assert_eq!(t.pages.len(), 2);
    // The per-workspace reads see the same stored rows (old screens keep working).
    assert_eq!(core.cached_tree("w2".into()).unwrap().pages[0].id, "p2");

    let tasks = core.cached_account_tasks(vec![]).unwrap();
    let got: Vec<_> = tasks
        .iter()
        .map(|t| (t.task.id.as_str(), t.workspace_name.as_str(), t.audience))
        .collect();
    assert_eq!(
        got,
        [
            ("t1", "Personal", TaskAudience::Workspace),
            ("t2", "Work", TaskAudience::Private)
        ]
    );
    let only_w2 = core.account_tasks(vec!["w2".into()]).unwrap();
    assert_eq!(only_w2.len(), 1);
    assert!(fake.take().contains(&"GET /tasks?workspace=w2".to_string()));

    // Offline: a standalone private task in Work and a notebook in Personal, both queued.
    fake.db().offline = true;
    let input = NewTaskInput {
        title: "Plan".into(),
        ..Default::default()
    };
    let made = core
        .create_task_with_audience("w2".into(), input, TaskAudience::Private)
        .unwrap();
    let local_nb = core
        .queue_create_notebook("w1".into(), "Ideas".into(), "".into(), "private".into())
        .unwrap();
    assert_eq!(
        core.cached_task_audience(made.id.clone()),
        Some(TaskAudience::Private)
    );
    let t = core.cached_account_tree().unwrap();
    let ideas = t.workspaces[0]
        .notebooks
        .iter()
        .find(|n| n.id == local_nb)
        .expect("the offline notebook shows at once");
    assert_eq!(ideas.my_role, GrantRole::Manage);
    assert!(core.sync_all().unwrap().summary.offline);
    assert_eq!(core.cached_account_tasks(vec![]).unwrap().len(), 3);

    // Back online: both go out (the task with its audience), then everything is fetched.
    fake.db().offline = false;
    fake.take();
    let s = core.sync_all().unwrap();
    assert_eq!(s.summary.sent, 2);
    assert_eq!(s.summary.remapped.len(), 1);
    let posted = fake
        .db()
        .tasks
        .iter()
        .find(|t| t["id"] == made.id.as_str())
        .cloned()
        .unwrap();
    assert_eq!(posted["audience"], "private");
    let t = core.cached_account_tree().unwrap();
    assert_eq!(t.workspaces[0].notebooks.len(), 2);
    assert_eq!(core.pending_changes().total, 0);

    // Search across workspaces carries each page's workspace.
    let r = core.search_all("b".into(), vec![], None).unwrap();
    assert_eq!(r.pages[0].workspace_id, "w1");
    assert_eq!(r.pages[0].workspace_name, "Personal");
    assert_eq!(r.tasks[0].task.id, "t2");

    // Grants.
    let g = core
        .add_notebook_grant(
            "n1".into(),
            GrantPrincipalKind::User,
            "u2".into(),
            GrantRole::Edit,
        )
        .unwrap();
    assert_eq!(g.grants.len(), 2);
    assert_eq!(g.grants[1].role, GrantRole::Edit);
    assert_eq!(g.grants[1].name.as_deref(), Some("Bo"));
}

#[test]
fn sync_all_loops_the_workspaces_on_an_older_server() {
    let fake = Fake::new(false);
    let dir = TempDir::new("legacy");
    let core = core(&fake, &dir);
    assert!(!core.unified_workspaces_supported());

    let s = core.sync_all().unwrap();
    assert!(!s.unified);
    assert_eq!(s.workspace_ids, ["w1", "w2"]);
    let seen = fake.take();
    for r in [
        "GET /workspaces",
        "GET /workspaces/w1/tree",
        "GET /workspaces/w2/tree",
        "GET /workspaces/w1/tasks",
        "GET /workspaces/w2/tasks",
    ] {
        assert!(seen.contains(&r.to_string()), "{r} in {seen:?}");
    }
    assert!(!seen.contains(&"GET /tree".to_string()));

    let t = core.cached_account_tree().unwrap();
    assert!(!t.unified);
    // Derived roles: my private notebook → Manage; a shared one as a member → Edit.
    assert_eq!(t.workspaces[0].notebooks[0].my_role, GrantRole::Manage);
    assert!(t.workspaces[0].notebooks[0].only_me);
    assert_eq!(t.workspaces[1].notebooks[0].my_role, GrantRole::Edit);
    assert_eq!(core.account_tasks(vec![]).unwrap().len(), 2);

    // Search: one request per workspace, merged.
    let r = core.search_all("b".into(), vec![], None).unwrap();
    let ws: Vec<_> = r.pages.iter().map(|p| p.workspace_id.as_str()).collect();
    assert_eq!(ws, ["w1", "w2"]);

    // Grants map onto visibility + shares.
    let g = core.notebook_grants("n1".into()).unwrap();
    assert_eq!(g.grants.len(), 1);
    assert_eq!(g.grants[0].role, GrantRole::Manage);
    let g = core
        .add_notebook_grant(
            "n1".into(),
            GrantPrincipalKind::Workspace,
            "w1".into(),
            GrantRole::Edit,
        )
        .unwrap();
    assert_eq!(g.visibility, "shared");
    let g = core
        .add_notebook_grant(
            "n1".into(),
            GrantPrincipalKind::User,
            "u2".into(),
            GrantRole::View,
        )
        .unwrap();
    assert!(g
        .grants
        .iter()
        .any(|x| x.principal_id == "u2" && x.role == GrantRole::Edit));
    let g = core
        .remove_notebook_grant("n1".into(), GrantPrincipalKind::Workspace, "w1".into())
        .unwrap();
    assert_eq!(g.visibility, "private");
    assert!(matches!(
        core.add_notebook_grant(
            "n1".into(),
            GrantPrincipalKind::Team,
            "t1".into(),
            GrantRole::View
        ),
        Err(CoreError::Server { code: Some(c), .. }) if c == "unified_required"
    ));
}
