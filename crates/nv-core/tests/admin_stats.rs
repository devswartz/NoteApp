//! Admin stats through the Core against a scripted transport: what is asked, how the server's
//! answer is flattened, and a 403 from /admin/me meaning "not an admin".

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<(u16, Value)>>>,
    seen: Arc<Mutex<Vec<String>>>,
}
impl Script {
    fn reply(&self, status: u16, body: Value) {
        self.replies.lock().unwrap().push_back((status, body));
    }
    fn last(&self) -> String {
        self.seen.lock().unwrap().last().unwrap().clone()
    }
}
impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        let path = req.url.split("/api").nth(1).unwrap_or(&req.url).to_string();
        self.seen
            .lock()
            .unwrap()
            .push(format!("{} {path}", req.method));
        let (status, body) = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| format!("unscripted: {} {}", req.method, req.url))?;
        Ok(Response {
            status,
            body: body.to_string(),
            request_id: None,
        })
    }
}

fn core() -> (Arc<Core>, Script) {
    let s = Script::default();
    let core = Core::with_transport("http://localhost:4417", Box::new(s.clone()), None);
    s.reply(
        200,
        json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
    );
    core.restore_session("ref".into()).unwrap();
    (core, s)
}

#[test]
fn admin_check() {
    let (c, s) = core();
    s.reply(200, json!({ "admin": true }));
    assert!(c.is_server_admin().unwrap());
    assert_eq!(s.last(), "GET /admin/me");
    s.reply(403, json!({ "error": "Admins only" }));
    assert!(!c.is_server_admin().unwrap());
    s.reply(500, json!({ "error": "boom" }));
    assert!(matches!(
        c.is_server_admin().unwrap_err(),
        CoreError::Server { status: 500, .. }
    ));
}

#[test]
fn admin_stats_flattened() {
    let (c, s) = core();
    s.reply(
        200,
        json!({
            "version": "1.5.13", "uptimeS": 3725,
            "memoryMb": { "rss": 120, "heapUsed": 45 },
            "db": { "bytes": 2048000, "users": 7, "workspaces": 3, "notebooks": 9, "pages": 120,
                    "tasksOpen": 14, "tasksDone": 30, "activeSessions": 5 },
            "sockets": {
                "collab": { "openPages": 2, "connections": 3,
                    "sync": { "updates": 100, "updateBytes": 5000, "applyMsTotal": 12.5, "applyMsMax": 1.2,
                              "saves": 8, "saveMsTotal": 4.4, "saveMsMax": 0.9, "docBytesMax": 9000,
                              "positionMigrationsCleared": 0 } },
                "events": { "users": 4, "sockets": 6 } },
            "requests": { "since": "2026-12-01T10:00:00.000Z", "total": 900, "healthChecks": 300,
                "byStatus": { "5xx": 1, "2xx": 850, "4xx": 40, "3xx": 9 },
                "latencyMs": { "p50": 3, "p95": 20, "p99": 80, "samples": 900 } }
        }),
    );
    let st = c.server_admin_stats().unwrap();
    assert_eq!(s.last(), "GET /admin/stats");
    assert_eq!(
        (st.version.as_str(), st.uptime_seconds, st.memory_rss_mb),
        ("1.5.13", 3725, 120)
    );
    assert_eq!(
        (st.users, st.pages, st.tasks_open, st.active_sessions),
        (7, 120, 14, 5)
    );
    assert_eq!(
        (
            st.collab_connections,
            st.event_sockets,
            st.sync_apply_ms_total
        ),
        (3, 6, 12.5)
    );
    assert_eq!(
        st.requests_by_status
            .iter()
            .map(|r| (r.status.as_str(), r.count))
            .collect::<Vec<_>>(),
        [("2xx", 850), ("3xx", 9), ("4xx", 40), ("5xx", 1)]
    );
    assert_eq!((st.latency_p95_ms, st.latency_samples), (20, 900));

    // A server missing parts still reads.
    s.reply(200, json!({ "version": "1.0.0", "db": { "users": 1 } }));
    let old = c.server_admin_stats().unwrap();
    assert_eq!((old.users, old.requests_by_status.len()), (1, 0));

    s.reply(403, json!({ "error": "Admins only" }));
    assert!(matches!(
        c.server_admin_stats().unwrap_err(),
        CoreError::Server { status: 403, .. }
    ));
}
