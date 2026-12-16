//! Saved task views and backlinks against a scripted transport.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_api::{
    legacy_view_query, BatchAction, Client, NewSavedView, Request, Response, SavedTaskView,
    SavedViewPatch, TaskView, Transport, ViewScope,
};
use serde_json::{json, Value};

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<Result<Response, String>>>>,
    seen: Arc<Mutex<Vec<Request>>>,
}

impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back(Ok(Response {
            status,
            body: body.to_string(),
            request_id: None,
        }));
        self
    }
    fn last(&self) -> (String, String, Value) {
        let r = self.seen.lock().unwrap().last().unwrap().clone();
        (
            r.method.to_string(),
            r.url.trim_start_matches("http://localhost:4417/api").into(),
            r.body
                .map(|b| serde_json::from_str(&b).unwrap())
                .unwrap_or(Value::Null),
        )
    }
}

impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        self.seen.lock().unwrap().push(req.clone());
        self.replies
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| panic!("an unscripted request: {} {}", req.method, req.url))
    }
}

fn client() -> (Client, Script) {
    let s = Script::default();
    s.reply(
        200,
        json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
    );
    let c = Client::with_transport("http://localhost:4417", Box::new(s.clone()));
    c.login("a@b.c", "pw").unwrap();
    (c, s)
}

fn view() -> Value {
    json!({ "id": "v1", "workspaceId": "w1", "ownerId": "u1", "shared": false, "name": "Due soon",
            "query": { "filters": { "due": "week" }, "sort": "due", "group": "none" },
            "position": 1, "createdAt": "2026-11-25T00:00:00Z" })
}

#[test]
fn saved_views_round_trip() {
    let (c, s) = client();
    s.reply(200, json!([view()]));
    let v = c.task_views("w 1").unwrap();
    assert_eq!(v[0].name, "Due soon");
    assert_eq!(v[0].query["filters"]["due"], "week");
    assert_eq!(s.last().0, "GET");
    assert_eq!(s.last().1, "/workspaces/w%201/task-views");

    s.reply(200, view());
    let q = json!({ "filters": {}, "sort": "due", "group": "none" });
    c.create_task_view("w1", "Due soon", &q, true).unwrap();
    let (m, p, b) = s.last();
    assert_eq!(
        (m.as_str(), p.as_str()),
        ("POST", "/workspaces/w1/task-views")
    );
    assert_eq!(b, json!({ "name": "Due soon", "query": q, "shared": true }));

    s.reply(200, view());
    c.update_task_view("v1", Some("New"), None, Some(false), Some(2.0))
        .unwrap();
    let (m, p, b) = s.last();
    assert_eq!((m.as_str(), p.as_str()), ("PATCH", "/task-views/v1"));
    assert_eq!(
        b,
        json!({ "name": "New", "shared": false, "position": 2.0 })
    );

    s.reply(200, json!({ "ok": true }));
    c.delete_task_view("v1").unwrap();
    assert_eq!(s.last().0, "DELETE");
}

#[test]
fn backlinks_are_read() {
    let (c, s) = client();
    s.reply(
        200,
        json!([{ "id": "p2", "title": "Other", "icon": null, "sectionName": "Notes",
                 "notebookName": "Work", "updatedAt": "2026-11-25T00:00:00Z" }]),
    );
    let b = c.backlinks("p1").unwrap();
    assert_eq!(
        (b[0].id.as_str(), b[0].section_name.as_str()),
        ("p2", "Notes")
    );
    assert_eq!(s.last().1, "/pages/p1/backlinks");
}

fn saved() -> Value {
    json!({ "id": "v1", "ownerId": "u1", "sharedWorkspaceId": null, "workspaces": "all",
            "presentation": "calendar", "calendarMode": "week", "name": "Due soon",
            "query": { "filters": { "due": "week" }, "sort": "due", "group": "none" },
            "position": 1, "createdAt": "2026-12-12T00:00:00Z", "updatedAt": "2026-12-12T00:00:00Z",
            "canEdit": true })
}

#[test]
fn account_saved_views_round_trip() {
    let (c, s) = client();
    let mut gone = saved();
    gone["id"] = json!("v2");
    gone["workspaces"] = json!([]);
    let mut shared = saved();
    shared["id"] = json!("v3");
    shared["sharedWorkspaceId"] = json!("w2");
    shared["workspaces"] = json!(["w2"]);
    s.reply(200, json!([saved(), gone, shared]));
    let v = c.saved_views().unwrap();
    assert_eq!(s.last().1, "/saved-views");
    assert_eq!(v[0].workspaces, ViewScope::All);
    assert_eq!(v[0].calendar_mode.as_deref(), Some("week"));
    assert_eq!(v[1].workspaces, ViewScope::Picked(vec![]));
    assert_eq!(v[2].shared_workspace_id.as_deref(), Some("w2"));
    assert_eq!(v[2].workspaces, ViewScope::Picked(vec!["w2".into()]));
    // It serialises back the same way.
    assert_eq!(serde_json::to_value(&v[0]).unwrap()["workspaces"], "all");

    s.reply(200, saved());
    let q = json!({ "filters": {}, "sort": "due", "group": "none" });
    c.create_saved_view(&NewSavedView {
        id: Some("client-1".into()),
        name: "Due soon".into(),
        query: q.clone(),
        workspaces: ViewScope::Picked(vec!["w1".into(), "w2".into()]),
        presentation: "calendar".into(),
        calendar_mode: Some("month".into()),
        position: None,
    })
    .unwrap();
    let (m, p, b) = s.last();
    assert_eq!((m.as_str(), p.as_str()), ("POST", "/saved-views"));
    assert_eq!(
        b,
        json!({ "id": "client-1", "name": "Due soon", "query": q, "workspaces": ["w1", "w2"],
                "presentation": "calendar", "calendarMode": "month" })
    );

    s.reply(200, saved());
    c.update_saved_view(
        "v 1",
        &SavedViewPatch {
            workspaces: Some(ViewScope::All),
            calendar_mode: Some(None),
            shared_workspace_id: Some(Some("w2".into())),
            position: Some(3.0),
            ..Default::default()
        },
    )
    .unwrap();
    let (m, p, b) = s.last();
    assert_eq!((m.as_str(), p.as_str()), ("PATCH", "/saved-views/v%201"));
    assert_eq!(
        b,
        json!({ "workspaces": "all", "calendarMode": null, "sharedWorkspaceId": "w2", "position": 3.0 })
    );

    s.reply(200, json!({ "ok": true }));
    c.delete_saved_view("v1").unwrap();
    assert_eq!(
        (s.last().0.as_str(), s.last().1.as_str()),
        ("DELETE", "/saved-views/v1")
    );
}

#[test]
fn old_views_read_as_account_views() {
    let mut v: TaskView = serde_json::from_value(view()).unwrap();
    v.query["filters"]["workspaces"] = json!(["w1", "w3"]);
    v.query["layout"] = json!("calendar");
    let a = SavedTaskView::from_task_view(v.clone(), "u1", "member");
    assert_eq!(
        a.workspaces,
        ViewScope::Picked(vec!["w1".into(), "w3".into()])
    );
    assert_eq!(a.presentation, "calendar");
    assert_eq!(
        a.query,
        json!({ "filters": { "due": "week" }, "sort": "due", "group": "none" })
    );
    assert!(a.can_edit && a.shared_workspace_id.is_none());

    // No filters.workspaces: that workspace alone. [] : all.
    let mut legacy = v.clone();
    legacy.query = json!({ "filters": {}, "sort": "due", "group": "none" });
    let a = SavedTaskView::from_task_view(legacy, "u1", "member");
    assert_eq!(a.workspaces, ViewScope::Picked(vec!["w1".into()]));
    let mut all = v.clone();
    all.query["filters"]["workspaces"] = json!([]);
    assert_eq!(
        SavedTaskView::from_task_view(all, "u1", "member").workspaces,
        ViewScope::All
    );

    // Shared: anchored to its workspace; editable by owners and admins there.
    let mut shared = v;
    shared.shared = true;
    shared.owner_id = "u2".into();
    let a = SavedTaskView::from_task_view(shared.clone(), "u1", "member");
    assert_eq!(a.shared_workspace_id.as_deref(), Some("w1"));
    assert_eq!(a.workspaces, ViewScope::Picked(vec!["w1".into()]));
    assert!(!a.can_edit);
    assert!(SavedTaskView::from_task_view(shared, "u1", "admin").can_edit);

    // And back: the scope and presentation go into the query.
    let q = legacy_view_query(
        &json!({ "filters": { "due": "week" }, "sort": "due", "group": "none" }),
        &ViewScope::All,
        "list",
    );
    assert_eq!(
        q,
        json!({ "filters": { "due": "week", "workspaces": [] }, "sort": "due", "group": "none", "layout": "list" })
    );
}

#[test]
fn partial_batches_list_what_they_skip() {
    let (c, s) = client();
    s.reply(
        200,
        json!({ "action": "set", "tasks": [],
                "skipped": [{ "id": "t2", "reason": "view-only", "message": "You have view-only access" }] }),
    );
    let r = c
        .batch_tasks_partial(
            &["t1".to_string(), "t2".to_string()],
            BatchAction::Set,
            Some(&json!({ "priority": 1 })),
        )
        .unwrap();
    let (m, p, b) = s.last();
    assert_eq!((m.as_str(), p.as_str()), ("POST", "/tasks/batch"));
    assert_eq!(
        b,
        json!({ "ids": ["t1", "t2"], "action": "set", "partial": true, "patch": { "priority": 1 } })
    );
    assert_eq!(r.skipped[0].id, "t2");
    assert_eq!(r.skipped[0].reason, "view-only");
    assert_eq!(c.events_url(), "ws://localhost:4417/api/events");
}
