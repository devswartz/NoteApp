//! Inbox, share link and account deletion against a scripted transport.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_api::{
    AccountDeletionPreview, ApiError, Client, Request, Response, Transport, DELETE_AT_CORE,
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

#[test]
fn inbox_list_paging_and_read() {
    let (c, s) = client();
    s.reply(
        200,
        json!({ "unread": 2, "items": [
            { "id": "n1", "kind": "mention", "workspaceId": "w1", "actorId": "u2", "title": "Sam mentioned you",
              "body": "hi", "link": "/w/w1/p/p1", "data": { "pageId": "p1" },
              "createdAt": "2026-11-24T10:00:00.000Z", "readAt": null } ] }),
    );
    let l = c
        .notifications(Some(10), Some("2026-11-25T00:00:00.000Z"))
        .unwrap();
    assert_eq!(
        s.last().1,
        "/notifications?limit=10&before=2026-11-25T00%3A00%3A00.000Z"
    );
    assert_eq!(l.unread, 2);
    assert_eq!(l.items[0].kind, "mention");
    assert_eq!(l.items[0].data.as_ref().unwrap()["pageId"], "p1");

    s.reply(200, json!({ "items": [], "unread": 0 }));
    c.notifications(None, None).unwrap();
    assert_eq!(s.last().1, "/notifications");

    s.reply(200, json!({ "ok": true }));
    c.mark_notification_read("n 1").unwrap();
    assert_eq!(s.last().0, "POST");
    assert_eq!(s.last().1, "/notifications/n%201/read");
    s.reply(200, json!({ "ok": true }));
    c.mark_all_notifications_read().unwrap();
    assert_eq!(s.last().1, "/notifications/read-all");
    s.reply(200, json!({ "ok": true }));
    c.dismiss_notification("n 1").unwrap();
    assert_eq!(s.last().0, "POST");
    assert_eq!(s.last().1, "/notifications/n%201/dismiss");
    s.reply(200, json!({ "ok": true }));
    c.clear_read_notifications().unwrap();
    assert_eq!(s.last().1, "/notifications/clear-read");
}

#[test]
fn share_link_get_create_delete() {
    let (c, s) = client();
    s.reply(200, json!({ "url": null }));
    assert_eq!(c.page_link("p1").unwrap(), None);
    assert_eq!(
        (s.last().0.as_str(), s.last().1.as_str()),
        ("GET", "/pages/p1/link")
    );
    s.reply(200, json!({ "url": "https://x.test/s/tok" }));
    assert_eq!(c.create_page_link("p1").unwrap(), "https://x.test/s/tok");
    assert_eq!(s.last().0, "PUT");
    s.reply(200, json!({ "url": null }));
    c.delete_page_link("p1").unwrap();
    assert_eq!(s.last().0, "DELETE");
    s.reply(
        409,
        json!({ "error": "Locked pages can’t be shared by link" }),
    );
    match c.create_page_link("p1") {
        Err(ApiError::Http { status: 409, .. }) => {}
        e => panic!("{e:?}"),
    }
}

#[test]
fn account_deletion_preview_and_delete() {
    let (c, s) = client();
    s.reply(
        200,
        json!({ "deletedWorkspaces": [{ "id": "w1", "name": "Mine" }],
                "transferredWorkspaces": [{ "id": "w2", "name": "Team", "newOwnerName": "Sam" }],
                "sharedOwnership": [], "leftWorkspaces": [{ "id": "w3", "name": "Other" }],
                "privateNotebooks": 3 }),
    );
    let p = c.account_deletion_preview().unwrap();
    assert_eq!(s.last().1, "/auth/account/deletion-preview");
    assert_eq!(p.transferred_workspaces[0].new_owner_name, "Sam");
    assert_eq!(p.private_notebooks, 3);

    // A wrong password: 401 gets one refresh and a retry, then the coded refusal.
    s.reply(401, json!({ "error": "Incorrect password" }));
    s.reply(
        200,
        json!({ "accessToken": "acc2", "expiresIn": 900, "refreshToken": "ref2",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
    );
    s.reply(401, json!({ "error": "Incorrect password" }));
    match c.delete_account("nope") {
        Err(ApiError::Http {
            status: 401, code, ..
        }) => {
            assert_eq!(code.as_deref(), Some("wrong_password"))
        }
        e => panic!("{e:?}"),
    }
    assert_eq!(
        s.last(),
        (
            "DELETE".into(),
            "/auth/account".into(),
            json!({ "password": "nope" })
        )
    );

    s.reply(200, json!({ "ok": true }));
    c.delete_account("pw").unwrap();
    assert_eq!(s.last().2, json!({ "password": "pw" }));
}

#[test]
fn deletion_preview_without_the_new_fields_is_a_password_account() {
    // A server from before the shared deletion: neither field.
    let (c, s) = client();
    s.reply(
        200,
        json!({ "deletedWorkspaces": [], "transferredWorkspaces": [], "sharedOwnership": [],
                "leftWorkspaces": [], "privateNotebooks": 0 }),
    );
    let p = c.account_deletion_preview().unwrap();
    assert_eq!(p.delete_confirm, None);
    assert_eq!(p.shared_delete_url, None);
    assert!(!p.is_shared());
    assert_eq!(p.usable_shared_delete_url(), None);
    assert!(p.blocked_workspaces.is_empty());
    assert!(p.closing_workspaces.is_empty());

    // Today's servers don't say whether others are in a deleted workspace.
    s.reply(
        200,
        json!({ "deletedWorkspaces": [{ "id": "w1", "name": "Mine" }], "privateNotebooks": 1 }),
    );
    let p = c.account_deletion_preview().unwrap();
    assert_eq!(p.deleted_workspaces[0].has_others, None);

    // A password account on a new server; a URL sent by mistake is not used.
    s.reply(
        200,
        json!({ "privateNotebooks": 1, "deleteConfirm": "password",
                "sharedDeleteUrl": "https://id.example.test/account/delete?app=notivelo" }),
    );
    let p = c.account_deletion_preview().unwrap();
    assert_eq!(p.delete_confirm.as_deref(), Some("password"));
    assert!(!p.is_shared());
    assert_eq!(p.usable_shared_delete_url(), None);

    // Fields this build doesn't know, and nulls, don't break the parsing.
    s.reply(
        200,
        json!({ "blockedWorkspaces": [{ "id": "w9", "name": "Org" }], "deleteConfirm": null,
                "sharedDeleteUrl": null, "reauthMaxAgeS": 300 }),
    );
    let p = c.account_deletion_preview().unwrap();
    assert!(!p.is_shared());
    assert_eq!(p.blocked_workspaces[0].name, "Org");
}

#[test]
fn deletion_preview_tells_the_workspace_lists_apart() {
    // Alone in a workspace or not, in every mode; the refused and the closing ones when shared.
    let (c, s) = client();
    s.reply(
        200,
        json!({ "deletedWorkspaces": [{ "id": "w1", "name": "Team", "hasOthers": true },
                                      { "id": "w2", "name": "Mine", "hasOthers": false },
                                      { "id": "w3", "name": "Old" }],
                "blockedWorkspaces": [{ "id": "w4", "name": "Choir" }],
                "closingWorkspaces": [{ "id": "w5", "name": "Drafts" }],
                "deleteConfirm": "shared",
                "sharedDeleteUrl": "https://id.example.test/account/delete" }),
    );
    let p = c.account_deletion_preview().unwrap();
    let others: Vec<_> = p.deleted_workspaces.iter().map(|w| w.has_others).collect();
    assert_eq!(others, [Some(true), Some(false), None]);
    assert_eq!(p.blocked_workspaces[0].name, "Choir");
    assert_eq!(p.closing_workspaces[0].name, "Drafts");

    // Shared with nothing refused: the list is there and empty.
    s.reply(
        200,
        json!({ "blockedWorkspaces": [], "deleteConfirm": "shared",
                "sharedDeleteUrl": "https://id.example.test/account/delete" }),
    );
    let p = c.account_deletion_preview().unwrap();
    assert!(p.blocked_workspaces.is_empty() && p.closing_workspaces.is_empty());
}

#[test]
fn deletion_preview_of_a_shared_account_carries_the_servers_url() {
    let (c, s) = client();
    let url = "https://id.example.test/account/delete?app=notivelo&return_to=https%3A%2F%2Fapp.example.test%2F";
    s.reply(
        200,
        json!({ "deletedWorkspaces": [{ "id": "w1", "name": "Mine" }], "privateNotebooks": 2,
                "deleteConfirm": "shared", "sharedDeleteUrl": url }),
    );
    let p = c.account_deletion_preview().unwrap();
    assert!(p.is_shared());
    assert_eq!(p.deleted_workspaces[0].name, "Mine");
    // Used exactly as sent: nothing added, removed or re-encoded.
    assert_eq!(p.usable_shared_delete_url(), Some(url));
}

#[test]
fn a_shared_account_without_a_usable_url_has_none() {
    let shared = |url: Value| -> AccountDeletionPreview {
        serde_json::from_value(json!({ "deleteConfirm": "shared", "sharedDeleteUrl": url }))
            .unwrap()
    };
    for bad in [
        json!(null),
        json!(""),
        json!("http://id.example.test/account/delete"),
        json!("notivelo://account/delete"),
        json!("javascript:alert(1)"),
        json!("file:///etc/passwd"),
        json!("/account/delete?app=notivelo"),
        json!("https://"),
        json!("https:///account/delete"),
        json!("https://user:pw@id.example.test/account/delete"),
        json!("https://id.example.test/account/delete?a=b c"),
        json!("https://id.example.test/acc\nount"),
        json!(" https://id.example.test/account/delete"),
    ] {
        let p = shared(bad.clone());
        assert!(p.is_shared(), "{bad}");
        assert_eq!(p.usable_shared_delete_url(), None, "{bad}");
    }
    // Still shared when the field is missing altogether: never the password form.
    let p: AccountDeletionPreview =
        serde_json::from_value(json!({ "deleteConfirm": "shared" })).unwrap();
    assert!(p.is_shared());
    assert_eq!(p.usable_shared_delete_url(), None);

    for good in [
        "https://id.example.test/account/delete?app=notivelo",
        "HTTPS://id.example.test:8443/account/delete",
        "https://id.example.test",
    ] {
        assert_eq!(shared(json!(good)).usable_shared_delete_url(), Some(good));
    }
}

#[test]
fn deleting_a_shared_account_is_refused_with_its_own_code() {
    let (c, s) = client();
    s.reply(
        409,
        json!({ "error": "This account is your Notivelo account. Deleting it deletes the whole account.",
                "code": "delete_at_core", "deleteConfirm": "shared",
                "sharedDeleteUrl": "https://id.example.test/account/delete?app=notivelo" }),
    );
    match c.delete_account("pw") {
        Err(ApiError::Http {
            status: 409,
            code,
            message,
            ..
        }) => {
            assert_eq!(code.as_deref(), Some(DELETE_AT_CORE));
            assert!(message.starts_with("This account is your Notivelo account"));
        }
        e => panic!("{e:?}"),
    }
    // One request after the sign-in: no refresh and no retry.
    assert_eq!(s.last().0, "DELETE");
    assert_eq!(s.seen.lock().unwrap().len(), 2);
}
