//! The rescue of the old apps' unsynced page edits (final-release-plan §6.1 R2, §6.2):
//! `apply_rescued_updates` queues the Yjs updates planted the way y-indexeddb keeps them
//! (`noteapp-page-<id>`: the page as it was, then the offline edit), `flush_page_edits` sends them
//! to the stand-in collab server, and a second run is a no-op. Pages that are gone, in the Trash,
//! locked or not this account's are skipped; an unknown page or no network says "try later".

#[path = "../../nv-sync/tests/support/mod.rs"]
mod support;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use nv_model::yrs::{ReadTxn, StateVector, Transact, WriteTxn, XmlFragment, XmlTextPrelim};
use serde_json::json;
use support::TestServer;

struct TempDir(PathBuf);
impl TempDir {
    fn new(name: &str) -> TempDir {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        TempDir(
            std::env::temp_dir().join(format!("nv-rescue-{name}-{}-{nanos}", std::process::id())),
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

fn b64(bytes: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                out.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The HTTP side: sign-in, w1's tree (page-1, a locked page, a page in the Trash) and the page
/// documents (page-1 is the collab room's; others are refused or unknown).
#[derive(Clone)]
struct Http {
    room: Arc<nv_sync::SyncDoc>,
    down: Arc<AtomicBool>,
}
impl Transport for Http {
    fn send(&self, req: &Request) -> Result<Response, String> {
        if self.down.load(Ordering::SeqCst) {
            return Err("could not resolve host".into());
        }
        let path = req.url.split("/api").nth(1).unwrap_or("").to_string();
        let (status, body) = match path.as_str() {
            "/auth/login" => (
                200,
                json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
                "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } }),
            ),
            "/workspaces/w1/tree" => (
                200,
                json!({ "notebooks": [], "sections": [], "pages": [
                { "id": "page-1", "sectionId": "s1", "title": "Page", "icon": null, "kind": "canvas",
                  "position": 1.0, "updatedAt": "2026-11-01T00:00:00Z", "updatedBy": null, "locked": false },
                { "id": "page-locked", "sectionId": "s1", "title": "Locked", "icon": null, "kind": "canvas",
                  "position": 2.0, "updatedAt": "2026-11-01T00:00:00Z", "updatedBy": null, "locked": true } ],
                "trashedPages": [ { "id": "page-trashed", "title": "Old" } ] }),
            ),
            "/pages/page-1/doc" | "/pages/page-elsewhere/doc" => {
                let state = self
                    .room
                    .doc()
                    .transact()
                    .encode_state_as_update_v1(&StateVector::default());
                (200, json!({ "ydoc": b64(&state) }))
            }
            "/pages/page-hidden/doc" => (403, json!({ "error": "No access" })),
            _ => (404, json!({ "error": "Page not found" })),
        };
        Ok(Response {
            status,
            body: body.to_string(),
            request_id: None,
        })
    }
}

/// What the old app's IndexedDB held for page-1: the page as last synced, then an edit made
/// offline that never reached the server (two y-indexeddb rows).
fn planted(server: &TestServer, field: &str, text: &str) -> Vec<Vec<u8>> {
    let synced = server
        .room
        .doc()
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    let doc = nv_model::doc_from_update(&synced).unwrap();
    let before = doc.transact().state_vector();
    {
        let mut txn = doc.transact_mut();
        let frag = txn.get_or_insert_xml_fragment(field);
        frag.push_back(&mut txn, XmlTextPrelim::new(text));
    }
    let edit = doc.transact().encode_state_as_update_v1(&before);
    vec![synced, edit]
}

fn signed_in(server: &TestServer, dir: &TempDir) -> (Arc<Core>, Http) {
    let http = Http {
        room: Arc::new(server.room.clone()),
        down: Arc::default(),
    };
    let core = Core::with_transport(&server.base, Box::new(http.clone()), Some(dir.db()));
    core.set_reconnect_delays(Duration::from_millis(20), Duration::from_millis(100));
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    core.tree("w1".into()).unwrap();
    (core, http)
}

#[test]
fn planted_offline_edits_are_queued_sent_and_merged_once() {
    let server = TestServer::start(&["acc"]);
    let dir = TempDir::new("send");
    let (core, _http) = signed_in(&server, &dir);
    let updates = planted(&server, "box:offline", "typed on the old app");

    assert_eq!(
        core.apply_rescued_updates("page-1".into(), updates.clone())
            .unwrap(),
        RescueOutcome::Queued
    );
    assert_eq!(core.unsent_pages(), ["page-1"]);
    assert!(core.flush_page_edits("page-1".into(), 10_000).unwrap());
    assert_eq!(server.text("box:offline"), "typed on the old app");
    assert_eq!(server.text("box:main"), "Hello", "the rest is untouched");
    assert!(core.unsent_pages().is_empty());

    // A second run (the old copy wasn't deleted yet) queues nothing new and changes nothing.
    let again = core
        .apply_rescued_updates("page-1".into(), updates)
        .unwrap();
    assert!(
        matches!(again, RescueOutcome::AlreadySynced | RescueOutcome::Queued),
        "{again:?}"
    );
    assert!(core.flush_page_edits("page-1".into(), 10_000).unwrap());
    assert_eq!(server.text("box:offline"), "typed on the old app");
}

#[test]
fn updates_the_device_already_has_are_a_no_op() {
    let server = TestServer::start(&["acc"]);
    let dir = TempDir::new("noop");
    let (core, _http) = signed_in(&server, &dir);
    // The page's stored copy (downloaded as the app does after a sync).
    let r = core.prefetch_pages("w1".into(), vec![], 0).unwrap();
    assert_eq!(r.fetched, 1);

    // Only what the server has: nothing to send.
    let synced = planted(&server, "box:x", "unused").remove(0);
    assert_eq!(
        core.apply_rescued_updates("page-1".into(), vec![synced])
            .unwrap(),
        RescueOutcome::AlreadySynced
    );
    assert!(core.unsent_pages().is_empty());

    // An offline edit: queued once, and the stored copy shows it, so a second run is a no-op.
    let updates = planted(&server, "box:offline", "kept");
    assert_eq!(
        core.apply_rescued_updates("page-1".into(), updates.clone())
            .unwrap(),
        RescueOutcome::Queued
    );
    assert_eq!(
        core.apply_rescued_updates("page-1".into(), updates)
            .unwrap(),
        RescueOutcome::AlreadySynced
    );
    assert_eq!(core.unsent_pages(), ["page-1"]);
    assert!(core.flush_page_edits("page-1".into(), 10_000).unwrap());
    assert_eq!(server.text("box:offline"), "kept");
}

#[test]
fn pages_that_are_not_ours_or_unknown_are_skipped_or_left_for_later() {
    let server = TestServer::start(&["acc"]);
    let dir = TempDir::new("skip");
    let (core, http) = signed_in(&server, &dir);
    let updates = planted(&server, "box:offline", "x");
    let apply = |id: &str| {
        core.apply_rescued_updates(id.into(), updates.clone())
            .unwrap()
    };

    assert_eq!(apply("page-locked"), RescueOutcome::Locked);
    assert_eq!(apply("page-trashed"), RescueOutcome::Gone);
    assert_eq!(apply("page-hidden"), RescueOutcome::Gone, "403");
    assert_eq!(apply("page-deleted"), RescueOutcome::Gone, "404");
    // The server still has it but no stored tree shows it yet: sync first, try later.
    assert_eq!(apply("page-elsewhere"), RescueOutcome::RetryLater);
    http.down.store(true, Ordering::SeqCst);
    assert_eq!(apply("page-deleted"), RescueOutcome::RetryLater, "offline");
    // A known page is queued offline too, without asking the server.
    assert_eq!(apply("page-1"), RescueOutcome::Queued);
    assert_eq!(
        core.apply_rescued_updates("page-1".into(), vec![b"not yjs".to_vec()])
            .unwrap(),
        RescueOutcome::Invalid
    );
    assert_eq!(
        core.apply_rescued_updates("page-1".into(), vec![]).unwrap(),
        RescueOutcome::Invalid
    );
    assert_eq!(core.unsent_pages(), ["page-1"], "nothing else was queued");
}

#[test]
fn without_a_store_it_waits() {
    let core = Core::new("http://127.0.0.1:9".into());
    assert_eq!(
        core.apply_rescued_updates("page-1".into(), vec![vec![0, 0]])
            .unwrap(),
        RescueOutcome::RetryLater
    );
}
