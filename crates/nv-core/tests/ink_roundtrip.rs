//! R7 (docs/rewrite/final-release-plan.md §6): a native app's saves keep the parts of a page it
//! does not draw. A page holding web ink (the `ink` map, including entries that aren't stroke
//! blobs) and a PDF printout (the `printouts` map) is edited the ways the native apps edit a page
//! (typing in a box, new box, move, resize, delete, page colour, Markdown import, page undo and
//! redo, and an offline edit made on the stored bytes and sent later), against the stand-in collab
//! server (crates/nv-sync/tests/support). The ink and printout entries on the server must come
//! out exactly as they went in, byte for byte.

#[path = "../../nv-sync/tests/support/mod.rs"]
mod support;

use std::collections::VecDeque;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use nv_core::*;
use nv_model::yrs::types::ToJson;
use nv_model::yrs::updates::decoder::Decode;
use nv_model::yrs::{
    Any, Doc, Map, MapPrelim, Out, ReadTxn, StateVector, Transact, Update, WriteTxn,
};
use support::{wait_for, TestServer};

#[derive(Clone, Default)]
struct Script(Arc<Mutex<VecDeque<serde_json::Value>>>);
impl nv_api::Transport for Script {
    fn send(&self, req: &nv_api::Request) -> Result<nv_api::Response, String> {
        let body = self
            .0
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| format!("unscripted: {} {}", req.method, req.url))?;
        Ok(nv_api::Response {
            status: 200,
            body: body.to_string(),
            request_id: None,
        })
    }
}

#[derive(Default)]
struct Events {
    synced: Mutex<u32>,
}
impl LivePageListener for Events {
    fn on_status(&self, s: LiveStatus) {
        if s == LiveStatus::Synced {
            *self.synced.lock().unwrap() += 1;
        }
    }
    fn on_change(&self, _: PageInfo) {}
}

struct NoTasks;
impl TaskCallbacks for NoTasks {
    fn new_id(&self) -> String {
        "t".into()
    }
    fn create(&self, _: String, _: String, _: bool) {}
    fn delete(&self, _: String) {}
    fn restore(&self, _: String) -> bool {
        true
    }
    fn title(&self, _: String) -> Option<String> {
        None
    }
    fn set_title(&self, _: String, _: String) {}
}

fn corpus_page(name: &str) -> Vec<u8> {
    fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/corpus/cases")
            .join(name)
            .join("page.bin"),
    )
    .unwrap()
}

fn apply(doc: &Doc, update: &[u8]) {
    doc.transact_mut()
        .apply_update(Update::decode_v1(update).unwrap())
        .unwrap();
}

fn full(doc: &Doc) -> Vec<u8> {
    doc.transact()
        .encode_state_as_update_v1(&StateVector::default())
}

/// Every entry of the `ink` map as stored, blobs or not (the corpus page has a string and an
/// empty blob too: native saves must not clean those up either).
fn ink_raw(update: &[u8]) -> Vec<(String, String)> {
    let doc = nv_model::doc_from_update(update).unwrap();
    let txn = doc.transact();
    let Some(ink) = txn.get_map("ink") else {
        return Vec::new();
    };
    let mut out: Vec<(String, String)> = ink
        .iter(&txn)
        .map(|(k, v)| {
            let v = match v {
                Out::Any(Any::Buffer(b)) => format!("bytes{:?}", &b[..]),
                other => format!("{:?}", other.to_json(&txn)),
            };
            (k.to_string(), v)
        })
        .collect();
    out.sort();
    out
}

/// The `printouts` map as JSON (compared as values, so key order doesn't matter).
fn printouts_raw(update: &[u8]) -> serde_json::Value {
    let doc = nv_model::doc_from_update(update).unwrap();
    let txn = doc.transact();
    txn.get_map("printouts")
        .map(|m| {
            let mut s = String::new();
            m.to_json(&txn).to_json(&mut s);
            serde_json::from_str(&s).unwrap()
        })
        .unwrap_or_default()
}

/// The corpus page with ink plus one PDF printout page, as the web writes them.
fn seed(doc: &Doc) {
    apply(doc, &corpus_page("settings-and-ink"));
    let mut txn = doc.transact_mut();
    let map = txn.get_or_insert_map("printouts");
    let entry = MapPrelim::from([
        ("set".to_string(), Any::from("set1")),
        (
            "file".to_string(),
            Any::from("/uploads/0123456789abcdef0123456789abcdef.pdf"),
        ),
        ("name".to_string(), Any::from("form.pdf")),
        ("page".to_string(), Any::from(1.0)),
        ("pages".to_string(), Any::from(1.0)),
        (
            "src".to_string(),
            Any::from("/uploads/fedcba9876543210fedcba9876543210.png"),
        ),
        ("x".to_string(), Any::from(0.0)),
        ("y".to_string(), Any::from(400.0)),
        ("w".to_string(), Any::from(816.0)),
        ("h".to_string(), Any::from(1056.0)),
        ("pw".to_string(), Any::from(612.0)),
        ("ph".to_string(), Any::from(792.0)),
        ("locked".to_string(), Any::from(true)),
    ]);
    map.insert(&mut txn, "p1", entry);
}

#[test]
fn native_saves_keep_ink_and_printouts() {
    let server = TestServer::start(&["acc"]);
    seed(server.room.doc());
    let ink0 = ink_raw(&full(server.room.doc()));
    let pr0 = printouts_raw(&full(server.room.doc()));
    assert_eq!(ink0.len(), 4, "corpus ink entries: {ink0:?}");
    assert_eq!(pr0["p1"]["name"], "form.pdf", "{pr0}");
    assert_eq!(nv_model::printouts(server.room.doc()).len(), 1);

    let script = Script::default();
    script.0.lock().unwrap().push_back(serde_json::json!({
        "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
        "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true }
    }));
    let core = Core::with_transport(&server.base, Box::new(script), None);
    core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    let ev = Arc::new(Events::default());
    let live = core.open_live_page("page-1".into(), ev.clone()).unwrap();
    wait_for("sync", || *ev.synced.lock().unwrap() == 1);
    assert!(live.info().has_ink);

    // Typing in the page's box (the corpus box is `b`).
    let s = EditorSession::open_live(live.clone(), "box:b".into(), Arc::new(NoTasks)).unwrap();
    for c in "Signed: ".chars() {
        s.insert_text(c.to_string());
    }
    // Box calls and page settings.
    let id = live.create_box(40.0, 60.0, 360.0, 5.0).unwrap();
    let s2 =
        EditorSession::open_live(live.clone(), format!("box:{id}"), Arc::new(NoTasks)).unwrap();
    s2.insert_text("New box".into());
    drop(s2);
    live.move_box(id.clone(), 120.0, 300.0).unwrap();
    live.resize_box(id.clone(), 420.0).unwrap();
    live.set_page_settings(Some("yellow".into()), Some("lines".into()))
        .unwrap();
    live.import_markdown_file("# Notes\n\n- one\n- two\n".into(), false, None)
        .unwrap();
    // Page undo and redo (they cover boxes and ink: only this app's own steps move).
    assert!(live.undo().unwrap());
    assert!(live.redo().unwrap());
    live.delete_box_with_content(id).unwrap();
    wait_for("the receipt", || live.unsent_updates() == 0);
    wait_for("the typing on the server", || {
        server.text("box:b").contains("Signed: ")
    });

    let after = full(server.room.doc());
    assert_eq!(ink_raw(&after), ink0, "a native save changed the ink");
    assert_eq!(
        printouts_raw(&after),
        pr0,
        "a native save changed the printouts"
    );
    assert_eq!(nv_model::printouts(server.room.doc()).len(), 1);
    assert_eq!(ink_raw(&live.document()), ink0);
    drop(s);
    live.close();

    // Offline: an edit made on the stored bytes (no live page), sent later as an update.
    let stored = full(server.room.doc());
    let off = EditorSession::open(stored, "box:b".into(), Arc::new(NoTasks)).unwrap();
    let sv = off.state_vector();
    off.insert_text("Offline ".into());
    apply(server.room.doc(), &off.encode_update_since(sv).unwrap());
    let after = full(server.room.doc());
    assert!(server.text("box:b").contains("Offline "));
    assert_eq!(ink_raw(&after), ink0, "an offline save changed the ink");
    assert_eq!(
        printouts_raw(&after),
        pr0,
        "an offline save changed the printouts"
    );
}
