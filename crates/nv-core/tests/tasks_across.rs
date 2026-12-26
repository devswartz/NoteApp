//! Tasks across workspaces through the Core API (docs/rewrite/tasks-workspaces-calendar.md §7
//! stream 3) against a small in-memory server with three workspaces (owner, member, viewer):
//! saved views on the account API (`saved-views`) and on the per-workspace fallback, the views
//! listener and server events, merged filter lists, quick add into a named workspace, bulk
//! changes that report what they skipped, and per-task permission.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

const SERVER: &str = "http://localhost:4417";

#[derive(Default)]
struct Db {
    features: Vec<&'static str>,
    offline: bool,
    /// The account API's views (shared/types.ts SavedTaskView).
    views: Vec<Value>,
    /// The old API's views per workspace (TaskView).
    legacy: Vec<(String, Value)>,
    tasks: Vec<Value>,
    /// Task ids the server says are view-only (a view-only note) in a partial batch.
    view_only: Vec<String>,
    seen: Vec<(String, String, Value)>,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Db>>);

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

const WORKSPACES: [(&str, &str, &str); 3] = [
    ("w1", "Personal", "owner"),
    ("w2", "Work", "member"),
    ("w3", "Club", "viewer"),
];

fn task(id: &str, ws: &str) -> Value {
    json!({ "id": id, "workspaceId": ws, "title": id, "status": "open", "priority": 4,
            "createdBy": "u1", "pageId": null, "parentId": null, "tagIds": [],
            "createdAt": "2026-12-01", "updatedAt": "2026-12-01" })
}

fn view(id: &str, shared: Option<&str>, workspaces: Value, presentation: &str) -> Value {
    json!({ "id": id, "ownerId": "u1", "sharedWorkspaceId": shared, "workspaces": workspaces,
            "presentation": presentation, "calendarMode": null, "name": id,
            "query": { "filters": {}, "sort": "due", "group": "none" }, "position": 1,
            "createdAt": "2026-12-01", "updatedAt": "2026-12-01", "canEdit": shared.is_none() })
}

impl Fake {
    fn new(features: Vec<&'static str>) -> Fake {
        let f = Fake::default();
        {
            let mut db = f.db();
            db.features = features;
            db.tasks = vec![task("a", "w1"), task("b", "w2"), task("c", "w3")];
        }
        f
    }
    fn db(&self) -> std::sync::MutexGuard<'_, Db> {
        self.0.lock().unwrap()
    }
    fn take(&self) -> Vec<(String, String, Value)> {
        std::mem::take(&mut self.db().seen)
    }
    /// The requests seen, as "METHOD /path".
    fn paths(&self) -> Vec<String> {
        self.take()
            .into_iter()
            .map(|(m, p, _)| format!("{m} {p}"))
            .collect()
    }

    fn handle(&self, method: &str, path: &str, body: Value) -> Result<Response, String> {
        let mut db = self.db();
        if db.offline {
            return Err("connection refused".into());
        }
        let account = db.features.contains(&"saved-views");
        let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
        match (method, parts.as_slice()) {
            ("POST", ["auth", "login"]) => ok(json!({
                "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456",
                          "emailVerified": true } })),
            ("GET", ["health"]) => ok(json!({ "ok": true, "features": db.features })),
            ("GET", ["workspaces"]) => ok(json!(WORKSPACES
                .iter()
                .map(|(id, name, role)| json!({ "id": id, "name": name, "role": role, "createdAt": "2026" }))
                .collect::<Vec<_>>())),
            ("GET", ["workspaces", ws, "tasks"]) => ok(json!(db
                .tasks
                .iter()
                .filter(|t| t["workspaceId"] == *ws)
                .collect::<Vec<_>>())),
            ("POST", ["workspaces", ws, "tasks"]) => {
                let mut t = task(body["id"].as_str().unwrap_or("new"), ws);
                for (k, v) in body.as_object().unwrap() {
                    t[k] = v.clone();
                }
                db.tasks.push(t.clone());
                ok(t)
            }
            ("GET", ["workspaces", ws, "members"]) => ok(json!({ "members": (match *ws {
                "w1" => json!([{ "id": "u1", "name": "Ann", "email": "ann@x.y", "color": "#111", "role": "owner" }]),
                _ => json!([
                    { "id": "u1", "name": "Ann", "email": "ann@x.y", "color": "#111", "role": "member" },
                    { "id": "u2", "name": "Bob Stone", "email": "bob@x.y", "color": "#222", "role": "member" }
                ]),
            }) })),
            ("GET", ["workspaces", ws, "tags"]) => ok(match *ws {
                "w1" => json!([{ "id": "tg1", "name": "Waiting", "color": "#aaa" },
                               { "id": "tg2", "name": "Home", "color": "#bbb" }]),
                _ => json!([{ "id": "tg3", "name": "home", "color": "#ccc" }]),
            }),
            ("POST", ["workspaces", ws, "tags"]) => {
                ok(json!({ "id": format!("new-{ws}"), "name": body["name"], "color": "#ddd" }))
            }
            ("GET", ["workspaces", ws, "teams"]) => ok(match *ws {
                "w1" => json!([{ "id": "e1", "name": "Eng", "memberIds": ["u1"] }]),
                "w2" => json!([{ "id": "e2", "name": "eng", "memberIds": ["u2"] },
                               { "id": "e2a", "name": "Web", "parentId": "e2" }]),
                _ => json!([]),
            }),
            // The account API.
            ("GET", ["saved-views"]) if account => ok(json!(db.views)),
            ("POST", ["saved-views"]) if account => {
                let id = body["id"].as_str().unwrap_or("made").to_string();
                let mut v = view(&id, None, body["workspaces"].clone(), body["presentation"].as_str().unwrap());
                v["name"] = body["name"].clone();
                v["query"] = body["query"].clone();
                v["calendarMode"] = body["calendarMode"].clone();
                db.views.push(v.clone());
                ok(v)
            }
            ("PATCH", ["saved-views", id]) if account => {
                let Some(v) = db.views.iter_mut().find(|v| v["id"] == *id) else {
                    return err(404, "View not found");
                };
                for (k, val) in body.as_object().unwrap() {
                    v[k] = val.clone();
                }
                ok(v.clone())
            }
            ("DELETE", ["saved-views", id]) if account => {
                db.views.retain(|v| v["id"] != *id);
                ok(json!({ "ok": true }))
            }
            // The old per-workspace API.
            ("GET", ["workspaces", ws, "task-views"]) => ok(json!(db
                .legacy
                .iter()
                .filter(|(w, _)| w == ws)
                .map(|(_, v)| v.clone())
                .collect::<Vec<_>>())),
            ("POST", ["workspaces", ws, "task-views"]) => {
                let v = json!({ "id": "lnew", "workspaceId": ws, "ownerId": "u1",
                                "shared": body["shared"], "name": body["name"], "query": body["query"],
                                "position": 5, "createdAt": "2026-12-02" });
                db.legacy.push((ws.to_string(), v.clone()));
                ok(v)
            }
            ("PATCH", ["task-views", id]) => {
                let Some((_, v)) = db.legacy.iter_mut().find(|(_, v)| v["id"] == *id) else {
                    return err(404, "View not found");
                };
                for (k, val) in body.as_object().unwrap() {
                    v[k] = val.clone();
                }
                ok(v.clone())
            }
            ("POST", ["tasks", "batch"]) if account && body["partial"] == true => {
                let ids: Vec<String> = serde_json::from_value(body["ids"].clone()).unwrap();
                let mut tasks = Vec::new();
                let mut skipped = Vec::new();
                for id in ids {
                    if db.view_only.contains(&id) {
                        skipped.push(json!({ "id": id, "reason": "view-only",
                                             "message": "You have view-only access to the note this task is in" }));
                        continue;
                    }
                    let t = db.tasks.iter_mut().find(|t| t["id"] == id.as_str()).unwrap();
                    match body["action"].as_str().unwrap() {
                        "complete" => t["status"] = json!("done"),
                        "set" => {
                            for (k, v) in body["patch"].as_object().unwrap() {
                                t[k] = v.clone();
                            }
                        }
                        _ => {}
                    }
                    tasks.push(t.clone());
                }
                ok(json!({ "action": body["action"], "tasks": tasks, "skipped": skipped }))
            }
            // To a workspace, off any page (server/data/tasks/placement.ts `resolveDest`).
            ("POST", ["tasks", "move"]) => {
                let ids: Vec<String> = serde_json::from_value(body["ids"].clone()).unwrap();
                let Some(ws) = body["to"]["workspaceId"].as_str() else {
                    return err(400, "Give one of pageId, parentTaskId or workspaceId");
                };
                let mut tasks = Vec::new();
                for t in db.tasks.iter_mut() {
                    if ids.iter().any(|id| t["id"] == id.as_str()) {
                        t["workspaceId"] = json!(ws);
                        t["pageId"] = Value::Null;
                        tasks.push(t.clone());
                    }
                }
                ok(json!({ "tasks": tasks, "changes": [] }))
            }
            _ => err(404, "Not found"),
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
        let body = req
            .body
            .as_deref()
            .map(|b| serde_json::from_str(b).unwrap())
            .unwrap_or(Value::Null);
        self.db()
            .seen
            .push((req.method.to_string(), path.clone(), body.clone()));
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
            std::env::temp_dir().join(format!("nv-across-{name}-{}-{nanos}", std::process::id())),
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
    core.workspaces().unwrap();
    for (ws, _, _) in WORKSPACES {
        core.tasks(ws.into()).unwrap();
    }
    fake.take();
    core
}

#[derive(Default)]
struct Heard(AtomicU32);
impl SavedViewsListener for Heard {
    fn on_saved_views_changed(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

/// The last request to `method path`, with its body.
fn last_body(seen: &[(String, String, Value)], method: &str, path: &str) -> Value {
    seen.iter()
        .rev()
        .find(|(m, p, _)| m == method && p == path)
        .map(|(_, _, b)| b.clone())
        .unwrap_or_else(|| panic!("no {method} {path} in {seen:?}"))
}

const Q: &str = r#"{"filters":{"status":"open"},"sort":"due","group":"none"}"#;

#[test]
fn saved_views_on_the_account_api() {
    let fake = Fake::new(vec!["saved-views", "tasks2"]);
    fake.db().views = vec![
        view("v1", None, json!("all"), "calendar"),
        view("v2", Some("w2"), json!(["w2"]), "list"),
        view("v3", None, json!([]), "list"),
    ];
    let dir = TempDir::new("account");
    let core = core(&fake, &dir);
    let heard = Arc::new(Heard::default());
    core.set_saved_views_listener(Some(heard.clone()));
    assert!(core.saved_views_supported());

    // Shared views only when their workspace is in the filter; all of them for "all".
    let ids = |l: Vec<SavedViewInfo>| l.into_iter().map(|v| v.id).collect::<Vec<_>>();
    assert_eq!(
        ids(core.saved_views(vec!["w1".into()]).unwrap()),
        ["v1", "v3"]
    );
    assert_eq!(ids(core.saved_views(vec![]).unwrap()), ["v1", "v2", "v3"]);
    let all = core.cached_saved_views(vec!["w2".into()]).unwrap();
    assert_eq!(ids(all.clone()), ["v1", "v2", "v3"]);
    assert!(all[0].all_workspaces && all[0].presentation == SavedViewPresentation::Calendar);
    assert_eq!(all[1].shared_workspace_id.as_deref(), Some("w2"));
    assert!(!all[1].can_edit);
    assert!(all[2].scope_gone && all[2].workspace_ids.is_empty());
    assert!(fake.paths().contains(&"GET /saved-views".to_string()));

    // Create: the scope and presentation are fields, the app's id makes it idempotent.
    let made = core
        .create_saved_view(
            "Open".into(),
            Q.into(),
            vec!["w1".into(), "w2".into()],
            SavedViewPresentation::List,
            None,
            Some("client-view-1".into()),
        )
        .unwrap();
    let seen = fake.take();
    assert_eq!(
        last_body(&seen, "POST", "/saved-views"),
        json!({ "id": "client-view-1", "name": "Open", "presentation": "list",
                "workspaces": ["w1", "w2"], "query": serde_json::from_str::<Value>(Q).unwrap() })
    );
    assert_eq!(made.workspace_ids, ["w1", "w2"]);
    assert_eq!(heard.0.load(Ordering::SeqCst), 1);
    assert!(core.cached_saved_view("client-view-1".into()).is_some());

    // "All workspaces" is "all" on the wire, never [] (a 400).
    core.create_saved_view(
        "Everything".into(),
        Q.into(),
        vec![],
        SavedViewPresentation::Calendar,
        Some(SavedViewCalendarMode::Week),
        None,
    )
    .unwrap();
    let b = last_body(&fake.take(), "POST", "/saved-views");
    assert_eq!(
        (b["workspaces"].clone(), b["calendarMode"].clone()),
        (json!("all"), json!("week"))
    );

    // Update sends only what changes.
    let v = core
        .update_saved_view(
            "v1".into(),
            SavedViewChanges {
                presentation: Some(SavedViewPresentation::List),
                calendar_mode: Some(SavedViewCalendarMode::Month),
                workspace_ids: Some(vec!["w2".into()]),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        last_body(&fake.take(), "PATCH", "/saved-views/v1"),
        json!({ "presentation": "list", "calendarMode": "month", "workspaces": ["w2"] })
    );
    assert_eq!(v.calendar_mode, Some(SavedViewCalendarMode::Month));
    core.update_saved_view(
        "v2".into(),
        SavedViewChanges {
            unshare: true,
            clear_calendar_mode: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        last_body(&fake.take(), "PATCH", "/saved-views/v2"),
        json!({ "calendarMode": null, "sharedWorkspaceId": null })
    );
    core.update_saved_view(
        "v3".into(),
        SavedViewChanges {
            share_in_workspace: Some("w1".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        last_body(&fake.take(), "PATCH", "/saved-views/v3"),
        json!({ "sharedWorkspaceId": "w1" })
    );

    core.delete_saved_view("v1".into()).unwrap();
    assert!(fake.paths().contains(&"DELETE /saved-views/v1".to_string()));
    assert!(core.cached_saved_view("v1".into()).is_none());
    let before = heard.0.load(Ordering::SeqCst);
    assert_eq!(before, 6);

    // Server events: saved-views (and the old task-views, and resync) tell the listener.
    assert!(core.handle_server_event(r#"{"type":"saved-views","seq":3}"#.into()));
    assert!(core.handle_server_event(r#"{"type":"task-views","workspaceId":"w1"}"#.into()));
    assert!(!core.handle_server_event(r#"{"type":"hello","boot":"b","seq":1}"#.into()));
    assert!(!core.handle_server_event(r#"{"type":"tasks","workspaceId":"w1"}"#.into()));
    assert_eq!(heard.0.load(Ordering::SeqCst), before + 2);
    core.set_saved_views_listener(None);
    assert!(core.handle_server_event(r#"{"type":"saved-views"}"#.into()));
    assert_eq!(heard.0.load(Ordering::SeqCst), before + 2);

    // Offline: the stored list (v2 is personal now, v3 shared in w1).
    fake.db().offline = true;
    assert_eq!(
        ids(core.saved_views(vec!["w1".into()]).unwrap()),
        ["v2", "v3", "client-view-1", "made"]
    );
    assert_eq!(
        ids(core.saved_views(vec!["w2".into()]).unwrap()),
        ["v2", "client-view-1", "made"]
    );
}

#[test]
fn saved_views_fall_back_to_workspace_views() {
    let fake = Fake::new(vec!["tasks2"]);
    let personal = json!({ "id": "lv1", "workspaceId": "w1", "ownerId": "u1", "shared": false, "name": "Mine",
        "query": { "filters": { "workspaces": [], "status": "open" }, "sort": "due", "group": "none", "layout": "calendar" },
        "position": 2, "createdAt": "2026-12-01" });
    let mut again = personal.clone();
    again["workspaceId"] = json!("w2");
    fake.db().legacy = vec![
        ("w1".into(), personal),
        ("w2".into(), again),
        (
            "w2".into(),
            json!({ "id": "lv2", "workspaceId": "w2", "ownerId": "u2", "shared": true, "name": "Team",
                    "query": { "filters": {}, "sort": "due", "group": "none" }, "position": 1, "createdAt": "2026-12-01" }),
        ),
    ];
    let dir = TempDir::new("legacy");
    let core = core(&fake, &dir);
    assert!(!core.saved_views_supported());

    let list = core.saved_views(vec![]).unwrap();
    let seen = fake.paths();
    assert!(!seen.contains(&"GET /saved-views".to_string()), "{seen:?}");
    assert!(seen.contains(&"GET /workspaces/w3/task-views".to_string()));
    // Merged by id, in position order; the scope and presentation come out of the query.
    assert_eq!(
        list.iter().map(|v| v.id.as_str()).collect::<Vec<_>>(),
        ["lv2", "lv1"]
    );
    let mine = &list[1];
    assert!(mine.all_workspaces && mine.presentation == SavedViewPresentation::Calendar);
    let q: Value = serde_json::from_str(&mine.query_json).unwrap();
    assert_eq!(
        q,
        json!({ "filters": { "status": "open" }, "sort": "due", "group": "none" })
    );
    let team = &list[0];
    assert_eq!(team.shared_workspace_id.as_deref(), Some("w2"));
    assert_eq!(team.workspace_ids, ["w2"]);
    assert!(!team.can_edit, "a member can't change a shared view");
    assert_eq!(core.saved_views(vec!["w1".into()]).unwrap().len(), 1);

    // Create: kept in its first pick, the scope and presentation written into the query.
    core.create_saved_view(
        "Work cal".into(),
        Q.into(),
        vec!["w2".into()],
        SavedViewPresentation::Calendar,
        None,
        None,
    )
    .unwrap();
    let b = last_body(&fake.take(), "POST", "/workspaces/w2/task-views");
    assert_eq!(b["shared"], false);
    assert_eq!(
        b["query"]["filters"],
        json!({ "status": "open", "workspaces": ["w2"] })
    );
    assert_eq!(b["query"]["layout"], "calendar");

    // A rename sends no query; a new scope rewrites it with what the view had.
    core.update_saved_view(
        "lv1".into(),
        SavedViewChanges {
            name: Some("Renamed".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        last_body(&fake.take(), "PATCH", "/task-views/lv1"),
        json!({ "name": "Renamed" })
    );
    core.update_saved_view(
        "lv1".into(),
        SavedViewChanges {
            workspace_ids: Some(vec!["w1".into()]),
            ..Default::default()
        },
    )
    .unwrap();
    let b = last_body(&fake.take(), "PATCH", "/task-views/lv1");
    assert_eq!(
        b["query"],
        json!({ "filters": { "status": "open", "workspaces": ["w1"] }, "sort": "due", "group": "none", "layout": "calendar" })
    );
}

#[test]
fn facets_merge_across_the_selected_workspaces() {
    let fake = Fake::new(vec!["saved-views"]);
    let dir = TempDir::new("facets");
    let core = core(&fake, &dir);
    let f = core.task_facets(vec!["w2".into(), "w1".into()]).unwrap();
    assert!(!f.offline);
    // Tags by name, case-insensitive; the colour of the first workspace in the user's order.
    let home = f.tags.iter().find(|t| t.name == "Home").unwrap();
    assert_eq!(
        (home.ids.clone(), home.color.as_str()),
        (vec!["tg2".to_string(), "tg3".into()], "#bbb")
    );
    let eng = f.teams.iter().find(|t| t.name == "Eng").unwrap();
    assert_eq!(eng.ids, ["e1", "e2"]);
    assert_eq!(eng.subteam_ids, ["e2a"]);
    // People by user id.
    assert_eq!(f.members.len(), 2);
    let ann = f.members.iter().find(|m| m.id == "u1").unwrap();
    assert_eq!(ann.workspace_ids, ["w1", "w2"]);
    assert_eq!(
        expand_facet_ids(f.clone(), vec!["tg3".into(), "e2".into()]),
        ["tg2", "tg3", "e1", "e2"]
    );

    // Offline: the stored lists.
    fake.db().offline = true;
    let f2 = core.task_facets(vec!["w1".into(), "w2".into()]).unwrap();
    assert!(f2.offline);
    assert_eq!(f2.tags, f.tags);
    assert!(core.task_facets(vec!["w3".into()]).is_err());
    assert!(core.cached_task_facets(vec![]).is_some());
}

#[test]
fn quick_add_goes_into_the_named_workspace() {
    let fake = Fake::new(vec!["saved-views"]);
    let dir = TempDir::new("quickadd");
    let core = core(&fake, &dir);

    // Viewer workspaces are never offered.
    let t = core.quick_add_targets(vec![]).unwrap();
    let ids = |t: &QuickAddTargets| {
        t.workspaces
            .iter()
            .map(|w| w.id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&t), ["w1", "w2"]);
    assert_eq!(t.default_workspace_id.as_deref(), Some("w1"));
    let t = core
        .quick_add_targets(vec!["w2".into(), "w3".into()])
        .unwrap();
    assert_eq!(
        (ids(&t), t.default_workspace_id.as_deref()),
        (vec!["w2".to_string()], Some("w2"))
    );
    let t = core.quick_add_targets(vec!["w3".into()]).unwrap();
    assert_eq!(ids(&t), ["w1", "w2"]);

    let out = core
        .quick_add_task(
            "w2".into(),
            "Call the bank tomorrow p1 @bob #waiting +eng".into(),
            "2026-12-12".into(),
            Some(QuickAddGroup {
                tag_names: Some(vec!["Home".into(), "Nope".into()]),
                ..Default::default()
            }),
        )
        .unwrap();
    assert!(out.unresolved.is_empty(), "{:?}", out.unresolved);
    let seen = fake.take();
    // #waiting doesn't exist in w2: made there; Home exists there as "home".
    assert_eq!(
        last_body(&seen, "POST", "/workspaces/w2/tags")["name"],
        "waiting"
    );
    let b = last_body(&seen, "POST", "/workspaces/w2/tasks");
    assert_eq!(b["title"], "Call the bank");
    assert_eq!(b["dueDate"], "2026-12-13");
    assert_eq!(b["priority"], 1);
    assert_eq!(b["assigneeId"], "u2");
    assert_eq!(b["teamId"], "e2");
    assert_eq!(b["tagIds"], json!(["new-w2", "tg3"]));
    assert_eq!(out.workspace_id, "w2");
    // Remembered for next time.
    let t = core.quick_add_targets(vec![]).unwrap();
    assert_eq!(t.default_workspace_id.as_deref(), Some("w2"));

    // Names that mean nobody there are reported, not applied.
    let out = core
        .quick_add_task(
            "w1".into(),
            "Plan @zed +design".into(),
            "2026-12-12".into(),
            None,
        )
        .unwrap();
    assert_eq!(out.unresolved, ["@zed", "+design"]);
    let b = last_body(&fake.take(), "POST", "/workspaces/w1/tasks");
    assert!(b.get("assigneeId").is_none_or(Value::is_null));
}

#[test]
fn bulk_changes_report_what_they_skip() {
    let fake = Fake::new(vec!["saved-views", "tasks2"]);
    fake.db().view_only = vec!["b".into()];
    let dir = TempDir::new("bulk");
    let core = core(&fake, &dir);

    // The role in each task's own workspace.
    let p = core.task_permissions(vec!["a".into(), "b".into(), "c".into()]);
    assert_eq!(
        p.iter()
            .map(|p| (p.role.as_str(), p.can_edit))
            .collect::<Vec<_>>(),
        [("owner", true), ("member", true), ("viewer", false)]
    );
    assert_eq!(core.workspace_role("w3".into()).as_deref(), Some("viewer"));

    // c is a viewer's (skipped here), b a view-only note's (skipped by the server).
    let o = core
        .bulk_tasks_across(
            vec!["a".into(), "b".into(), "c".into()],
            TaskBulkAction::Complete,
        )
        .unwrap();
    let b = last_body(&fake.take(), "POST", "/tasks/batch");
    assert_eq!(
        b,
        json!({ "ids": ["a", "b"], "action": "complete", "partial": true })
    );
    assert_eq!(
        o.skipped
            .iter()
            .map(|s| (s.task_id.as_str(), s.reason))
            .collect::<Vec<_>>(),
        [
            ("c", TaskBulkSkipReason::ViewOnly),
            ("b", TaskBulkSkipReason::ViewOnly)
        ]
    );
    assert_eq!(
        o.result
            .tasks
            .iter()
            .map(|t| t.id.as_str())
            .collect::<Vec<_>>(),
        ["a"]
    );
    assert!(o.result.tasks[0].done);
    match &o.result.undo {
        TaskUndo::Patches { tasks } => {
            assert_eq!(
                tasks.iter().map(|t| t.task_id.as_str()).collect::<Vec<_>>(),
                ["a"]
            )
        }
        u => panic!("{u:?}"),
    }
    assert!(core.cached_task("a".into()).unwrap().done);

    // Tags by name, existing ones only: w2 has no "Waiting".
    fake.db().view_only.clear();
    let o = core
        .bulk_tag_tasks_across(
            vec!["a".into(), "b".into(), "zz".into()],
            "waiting".into(),
            true,
        )
        .unwrap();
    let b = last_body(&fake.take(), "POST", "/tasks/batch");
    assert_eq!(b["ids"], json!(["a"]));
    assert_eq!(b["patch"], json!({ "tagIds": ["tg1"] }));
    assert_eq!(
        o.skipped
            .iter()
            .map(|s| (s.task_id.as_str(), s.reason))
            .collect::<Vec<_>>(),
        [
            ("zz", TaskBulkSkipReason::NotFound),
            ("b", TaskBulkSkipReason::NoSuchTag)
        ]
    );

    // Teams by name: one change per workspace's team.
    let o = core
        .bulk_team_tasks_across(vec!["a".into(), "b".into()], Some("ENG".into()))
        .unwrap();
    let batches: Vec<Value> = fake
        .take()
        .into_iter()
        .filter(|(m, p, _)| m == "POST" && p == "/tasks/batch")
        .map(|(_, _, b)| b)
        .collect();
    assert_eq!(batches.len(), 2);
    assert!(batches
        .iter()
        .any(|b| b["ids"] == json!(["a"]) && b["patch"] == json!({ "teamId": "e1" })));
    assert!(batches
        .iter()
        .any(|b| b["ids"] == json!(["b"]) && b["patch"] == json!({ "teamId": "e2" })));
    assert!(o.skipped.is_empty());
    assert_eq!(o.result.tasks.len(), 2);

    // Bulk assign: Bob is not in w1.
    let c = core
        .bulk_assign_candidates(vec!["a".into(), "b".into()])
        .unwrap();
    let bob = c.iter().find(|p| p.id == "u2").unwrap();
    assert_eq!(bob.missing_workspace_ids, ["w1"]);
    assert!(c
        .iter()
        .find(|p| p.id == "u1")
        .unwrap()
        .missing_workspace_ids
        .is_empty());
}

#[test]
fn the_events_socket_starts_and_stops() {
    let fake = Fake::new(vec![]);
    let dir = TempDir::new("events");
    let core = core(&fake, &dir);
    assert!(!core.server_events_running());
    core.clone().start_server_events();
    core.clone().start_server_events();
    assert!(core.server_events_running());
    core.stop_server_events();
    assert!(!core.server_events_running());
    core.clone().start_server_events();
    core.sign_out();
    assert!(!core.server_events_running());
}

#[test]
fn tasks_move_to_another_workspace_and_back() {
    let fake = Fake::new(vec!["tasks2"]);
    let dir = TempDir::new("to-workspace");
    let core = core(&fake, &dir);
    let ids = |ws: &str| -> Vec<String> {
        let list = core.cached_tasks(ws.into()).unwrap();
        list.into_iter().map(|t| t.id).collect()
    };

    // b is in Work already: only a is sent.
    let r = core
        .move_tasks_to_workspace(vec!["a".into(), "b".into()], "w2".into())
        .unwrap();
    assert_eq!(
        last_body(&fake.take(), "POST", "/tasks/move"),
        json!({ "ids": ["a"], "to": { "workspaceId": "w2" } })
    );
    assert!(!r.queued);
    assert_eq!(
        r.tasks
            .iter()
            .map(|t| (t.id.as_str(), t.workspace_id.as_str()))
            .collect::<Vec<_>>(),
        [("a", "w2")]
    );
    assert!(ids("w1").is_empty(), "it left its old workspace");
    assert_eq!(ids("w2"), ["b", "a"]);

    // Undo: back to the workspace it was in (it had no line to go back to).
    core.undo_tasks(r.undo).unwrap();
    assert_eq!(
        last_body(&fake.take(), "POST", "/tasks/move"),
        json!({ "ids": ["a"], "to": { "workspaceId": "w1" } })
    );
    assert_eq!(ids("w1"), ["a"]);
    assert_eq!(ids("w2"), ["b"]);

    // Nothing to move: no request, nothing to undo.
    let r = core
        .move_tasks_to_workspace(vec!["b".into()], "w2".into())
        .unwrap();
    assert!(r.tasks.is_empty());
    assert_eq!(r.undo, TaskUndo::Nothing);
    assert!(!fake.paths().iter().any(|p| p == "POST /tasks/move"));

    // Offline: kept, and shown in the other workspace at once.
    fake.db().offline = true;
    let r = core
        .move_tasks_to_workspace(vec!["a".into()], "w2".into())
        .unwrap();
    assert!(r.queued);
    assert!(ids("w1").is_empty());
    assert_eq!(ids("w2"), ["b", "a"]);
}
