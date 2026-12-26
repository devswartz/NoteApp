//! Access requests against a scripted transport: what each call sends, and what comes back.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_api::{ApiError, Client, Request, Response, Transport};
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

fn pending() -> Value {
    json!({ "id": "r1", "notebookId": "n1", "notebookName": "Plans", "notebookColor": null,
            "workspaceId": "w1", "workspaceName": "Team", "requesterId": "u1", "requesterName": "Ann Lee",
            "role": "edit", "message": "For the launch", "status": "pending", "decidedBy": null,
            "decidedByName": null, "createdAt": "2026-12-01T10:00:00.000Z", "decidedAt": null,
            "canDecide": false, "mine": true })
}

#[test]
fn asking_names_a_notebook_or_a_page() {
    let (c, s) = client();
    s.reply(200, pending());
    let r = c
        .request_access(Some("n1"), None, Some("edit"), "  For the launch ")
        .unwrap();
    assert_eq!(
        s.last(),
        (
            "POST".into(),
            "/access-requests".into(),
            json!({ "notebookId": "n1", "role": "edit", "message": "For the launch" })
        )
    );
    assert_eq!(
        (r.id.as_str(), r.role.as_deref(), r.mine, r.deduped),
        ("r1", Some("edit"), true, false)
    );
    assert_eq!(r.notebook_color, None);

    // By page, either role, no message: only the page id goes out.
    let mut again = pending();
    again["deduped"] = json!(true);
    again["role"] = Value::Null;
    s.reply(200, again);
    let r = c.request_access(None, Some("p 1"), None, "").unwrap();
    assert_eq!(s.last().2, json!({ "pageId": "p 1" }));
    assert!(r.deduped && r.role.is_none());
}

#[test]
fn refusals_keep_status_code_and_message() {
    let (c, s) = client();
    s.reply(
        429,
        json!({ "error": "Your last request for this notebook was declined. You can ask again tomorrow.", "code": "recently_declined" }),
    );
    match c.request_access(Some("n1"), None, None, "") {
        Err(ApiError::Http {
            status,
            message,
            code,
            ..
        }) => {
            assert_eq!(status, 429);
            assert!(message.contains("ask again tomorrow"));
            assert_eq!(code.as_deref(), Some("recently_declined"));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn list_get_and_decide() {
    let (c, s) = client();
    let mut incoming = pending();
    incoming["id"] = json!("r2");
    incoming["mine"] = json!(false);
    incoming["canDecide"] = json!(true);
    incoming["requesterEmail"] = json!("bo@b.c");
    s.reply(
        200,
        json!({ "incoming": [incoming.clone()], "outgoing": [pending()] }),
    );
    let l = c.access_requests().unwrap();
    assert_eq!(s.last().0, "GET");
    assert_eq!(s.last().1, "/access-requests");
    assert_eq!((l.incoming.len(), l.outgoing.len()), (1, 1));
    assert!(l.incoming[0].can_decide);
    assert_eq!(l.incoming[0].requester_email.as_deref(), Some("bo@b.c"));

    s.reply(200, incoming.clone());
    assert_eq!(c.access_request("r/2").unwrap().id, "r2");
    assert_eq!(s.last().1, "/access-requests/r%2F2");

    let mut approved = incoming.clone();
    approved["status"] = json!("approved");
    approved["role"] = json!("manage");
    approved["decidedByName"] = json!("Ann");
    approved["canDecide"] = json!(false);
    s.reply(200, approved);
    let r = c.approve_access_request("r2", "manage").unwrap();
    assert_eq!(
        s.last(),
        (
            "POST".into(),
            "/access-requests/r2/approve".into(),
            json!({ "role": "manage" })
        )
    );
    assert_eq!(
        (r.status.as_str(), r.decided_by_name.as_deref()),
        ("approved", Some("Ann"))
    );

    let mut declined = incoming;
    declined["status"] = json!("declined");
    s.reply(200, declined);
    assert_eq!(c.decline_access_request("r2").unwrap().status, "declined");
    assert_eq!(
        (s.last().0, s.last().1),
        (
            "POST".to_string(),
            "/access-requests/r2/decline".to_string()
        )
    );

    s.reply(200, json!({ "ok": true }));
    c.withdraw_access_request("r1").unwrap();
    assert_eq!(
        (s.last().0, s.last().1),
        ("DELETE".to_string(), "/access-requests/r1".to_string())
    );
}
