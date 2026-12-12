//! Catch up through the Core against a scripted transport: the calls it sends, "not supported"
//! on a server without Catch up (404), the offline copy of the list and the offline queues.

#![allow(clippy::type_complexity)]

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
    replies: Arc<Mutex<VecDeque<(u16, Value)>>>,
    seen: Arc<Mutex<Vec<(String, String, Option<String>)>>>,
    offline: Arc<AtomicBool>,
}
impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back((status, body));
        self
    }
    fn take(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .drain(..)
            .map(|(m, u, _)| format!("{m} {}", u.split("/api").nth(1).unwrap_or(&u)))
            .collect()
    }
    fn last_body(&self) -> Value {
        let b = self.seen.lock().unwrap().last().unwrap().2.clone();
        serde_json::from_str(&b.unwrap_or_else(|| "null".into())).unwrap()
    }
}
impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        if self.offline.load(Ordering::SeqCst) {
            return Err("connection refused".into());
        }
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
        TempDir(std::env::temp_dir().join(format!("nv-catchup-{}-{nanos}", std::process::id())))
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

fn list() -> Value {
    json!({ "enabled": true, "generated_at": "2026-12-09T15:31:29.797Z",
            "items": [{ "notebook": { "id": "nb1", "name": "Projects", "workspace_id": "w1" },
                        "pages": [{ "id": "p1", "title": "Roadmap", "actors": [{ "id": "u2", "name": "Sam" }],
                                    "latest_at": "2026-12-09T15:00:00.000Z",
                                    "counts": { "comments": 1, "edits": 1 }, "snippet": "Ship it", "locked": false },
                                  { "id": "p2", "title": "Notes", "actors": [{ "id": "u2", "name": "Sam" }],
                                    "latest_at": "2026-12-09T14:00:00.000Z", "counts": { "edits": 1 }, "snippet": null }] }],
            "total_pages": 2, "next_cursor": null })
}

#[test]
fn a_server_without_catch_up_hides_everything() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);
    s.reply(404, json!({ "error": "Not found" }));
    let f = core.catch_up_feed(None, None).unwrap();
    assert!(!f.supported && f.groups.is_empty());
    s.reply(404, json!({ "error": "Not found" }));
    assert!(!core.catch_up_count().unwrap().supported);
    s.reply(404, json!({ "error": "Not found" }));
    assert!(!core.follow_levels().unwrap().supported);
    s.reply(404, json!({ "error": "Not found" }));
    assert_eq!(core.follow_level("nb1".into()).unwrap(), None);
    s.reply(
        200,
        json!({ "timeZone": "UTC", "emailEnabled": true, "defaultReminderTime": "09:00",
                "digestEnabled": false, "digestTime": "08:00" }),
    );
    assert!(!core.catch_up_settings().unwrap().supported);
}

#[test]
fn list_count_follow_and_settings() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);
    s.reply(200, list());
    let f = core.catch_up_feed(None, None).unwrap();
    assert_eq!(s.take(), ["GET /catchup?limit=20"]);
    assert_eq!(f.groups[0].pages[0].summary, "1 comment · edited");

    s.reply(200, json!({ "enabled": true, "toast": true, "generated_at": "x", "pages": 2, "changes": 3, "notebooks": 1 }));
    let c = core.catch_up_count().unwrap();
    assert_eq!((c.supported, c.pages, c.changes), (true, 2, 3));

    s.reply(200, json!({ "ok": true, "scopes": 1 }));
    core.catch_up_mark_read("nb1".into(), f.generated_at.clone())
        .unwrap();
    assert_eq!(s.take(), ["GET /catchup/count", "POST /catchup/read"]);
    s.reply(200, json!({ "ok": true, "scopes": 1 }));
    core.catch_up_mark_read("all".into(), "2026-12-09T15:31:29.797Z".into())
        .unwrap();
    assert_eq!(
        s.last_body(),
        json!({ "scope": "all", "upTo": "2026-12-09T15:31:29.797Z" })
    );
    s.take();

    s.reply(200, json!({ "items": [{ "scope": "notebook", "id": "nb1", "name": "Projects", "workspace_id": "w1", "level": "catchup" },
                                   { "scope": "page", "id": "p9", "name": "Shared", "workspace_id": "w2", "level": "muted" }],
                         "next_cursor": null }));
    let l = core.follow_levels().unwrap();
    assert!(l.supported);
    assert_eq!(l.items[0].level, FollowLevel::CatchUp);
    assert!(l.items[1].is_page && l.items[1].level == FollowLevel::Muted);
    s.reply(200, json!({ "scope": "notebook", "id": "nb1", "name": "Projects", "workspace_id": "w1", "level": "all" }));
    let e = core
        .set_follow_level("nb1".into(), FollowLevel::All)
        .unwrap();
    assert_eq!(e.level, FollowLevel::All);
    assert_eq!(s.last_body(), json!({ "level": "all" }));
    assert_eq!(s.take(), ["GET /follow", "PUT /follow/nb1"]);

    s.reply(
        200,
        json!({ "timeZone": "UTC", "emailEnabled": true, "defaultReminderTime": "09:00",
                "digestEnabled": false, "digestTime": "08:00",
                "catchUp": true, "catchUpToast": false, "pushMentions": true, "pushFollowed": true }),
    );
    let st = core
        .update_catch_up_settings(CatchUpSettingsChange {
            toast: Some(false),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(s.last_body(), json!({ "catchUpToast": false }));
    assert!(st.supported && st.catch_up && !st.toast);
}

#[test]
fn offline_list_and_queues() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);
    s.reply(200, list());
    core.catch_up_feed(None, None).unwrap();
    s.take();

    s.offline.store(true, Ordering::SeqCst);
    core.catch_up_page_seen("p1".into());
    core.catch_up_mark_read("p2".into(), "2026-12-09T15:31:29.797Z".into())
        .unwrap();
    let f = core.catch_up_feed(None, None).unwrap();
    assert!(f.offline);
    // Both rows were taken out of the kept copy.
    assert!(f.groups.is_empty());
    assert!(matches!(
        core.catch_up_count(),
        Err(CoreError::Network { .. })
    ));

    s.offline.store(false, Ordering::SeqCst);
    s.reply(200, json!({ "accepted": 1, "stored": 1 }));
    s.reply(200, json!({ "ok": true, "scopes": 1 }));
    s.reply(200, json!({ "enabled": true, "toast": true, "generated_at": "x", "pages": 0, "changes": 0, "notebooks": 0 }));
    core.catch_up_count().unwrap();
    assert_eq!(
        s.take(),
        [
            "POST /catchup/seen",
            "POST /catchup/read",
            "GET /catchup/count"
        ]
    );
    // Sent: nothing left to replay.
    s.reply(200, json!({ "enabled": true, "toast": true, "generated_at": "x", "pages": 0, "changes": 0, "notebooks": 0 }));
    core.catch_up_count().unwrap();
    assert_eq!(s.take(), ["GET /catchup/count"]);
}

#[test]
fn return_toast_merges_and_waits_eight_hours() {
    let (s, dir) = (Script::default(), TempDir::new());
    let core = core(&s, &dir);
    let mention = json!({ "items": [{ "id": "n1", "kind": "mention", "title": "Ann mentioned you in “Roadmap”",
                                      "link": "/w/w1/p/p1", "data": { "pageId": "p1" },
                                      "createdAt": "2026-12-09T10:00:00Z", "readAt": null }], "unread": 1 });
    let count = json!({ "enabled": true, "toast": true, "generated_at": "x", "pages": 5, "changes": 14, "notebooks": 3 });

    // Short absence: mentions only, as today; Catch up isn't asked.
    s.reply(200, mention.clone());
    let r = core.catch_up_return_summary(60, None).unwrap().unwrap();
    assert_eq!(r.text, "You were mentioned in “Roadmap”");
    assert_eq!(r.open_tab, BellTab::ForYou);
    assert_eq!(s.take(), ["GET /notifications?limit=50"]);

    // Eight hours away: merged.
    s.reply(200, mention);
    s.reply(200, count.clone());
    let r = core
        .catch_up_return_summary(8 * 3600, None)
        .unwrap()
        .unwrap();
    assert_eq!(r.text, "1 mention · 14 changes in 3 notebooks");

    // No mentions: Catch up alone opens the Catch up tab.
    s.reply(200, json!({ "items": [], "unread": 0 }));
    s.reply(200, count);
    let r = core
        .catch_up_return_summary(9 * 3600, None)
        .unwrap()
        .unwrap();
    assert_eq!(
        (r.text.as_str(), r.open_tab),
        ("14 changes in 3 notebooks", BellTab::CatchUp)
    );

    // Toast off (or Catch up off): nothing.
    s.reply(200, json!({ "items": [], "unread": 0 }));
    s.reply(200, json!({ "enabled": true, "toast": false, "generated_at": "x", "pages": 5, "changes": 14, "notebooks": 3 }));
    assert!(core
        .catch_up_return_summary(9 * 3600, None)
        .unwrap()
        .is_none());
}
