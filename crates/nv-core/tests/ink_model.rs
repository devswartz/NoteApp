//! The ink model on a live page (src/ink_model.rs): edits go through `commit_ink_edit`, the model
//! follows the page (older ink calls, undo, a second copy), and a stale edit is refused.

#[path = "../../nv-sync/tests/support/mod.rs"]
mod support;

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_core::*;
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

fn open_page(server: &TestServer) -> (Arc<Core>, Arc<LivePage>) {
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
    (core, live)
}

fn line(x0: f64, x1: f64, y: f64) -> Vec<f64> {
    (0..=40)
        .flat_map(|i| {
            let x = x0 + (x1 - x0) * i as f64 / 40.0;
            [x, y, 0.5, 1.5, 0.0, 5000.0 + i as f64 * 4.0]
        })
        .collect()
}

#[test]
fn edits_are_committed_and_the_model_follows_the_page() {
    let server = TestServer::start(&["acc", "acc"]);
    let (_c1, a) = open_page(&server);
    let (_c2, b) = open_page(&server);
    let m = a.ink_model();
    assert!(Arc::ptr_eq(&m, &a.ink_model()));

    // add through the model
    let e = m
        .add_from_samples(0, 0x1f2328ff, 2.5, true, false, line(10.0, 110.0, 50.0), 1)
        .unwrap();
    assert!(a.commit_ink_edit(e).unwrap().is_empty());
    assert_eq!(a.ink_strokes().len(), 1);
    assert_eq!(m.strokes().len(), 1);
    wait_for("copy b", || b.ink_strokes().len() == 1);
    assert_eq!(b.ink_model().strokes().len(), 1);
    let id = m.strokes()[0].id.clone();
    assert_eq!(m.draw_list(1, None, false).len(), 1);

    // transform (move) through the model: old id out, new id in, one undo step
    let e = m
        .transform(vec![id.clone()], vec![1.0, 0.0, 0.0, 1.0, 20.0, 0.0], false)
        .unwrap();
    assert_eq!(a.commit_ink_edit(e).unwrap(), vec![id.clone()]);
    assert_eq!(a.ink_strokes().len(), 1);
    assert_ne!(a.ink_strokes()[0].id, id);
    assert_eq!(m.strokes()[0].id, a.ink_strokes()[0].id);

    // live-page undo is followed by the model
    assert!(a.undo().unwrap());
    assert_eq!(a.ink_strokes()[0].id, id);
    assert_eq!(m.strokes()[0].id, id);

    // an older call is followed too
    let moved = a.move_ink_strokes(vec![id.clone()], 5.0, 0.0).unwrap();
    assert_eq!(m.strokes()[0].id, moved[0].new_id);

    // a remote change shows up
    let rid = moved[0].new_id.clone();
    wait_for("b sees the move", || {
        b.ink_strokes().iter().any(|s| s.id == rid)
    });
    b.delete_ink_strokes(vec![rid.clone()]).unwrap();
    wait_for("remote delete", || m.strokes().is_empty());
}

#[test]
fn a_stale_edit_is_refused_and_writes_nothing() {
    let server = TestServer::start(&["acc"]);
    let (_c, a) = open_page(&server);
    let m = a.ink_model();
    let e = m
        .add_from_samples(0, 0x1f2328ff, 2.5, true, false, line(10.0, 110.0, 50.0), 1)
        .unwrap();
    a.commit_ink_edit(e).unwrap();
    let id = m.strokes()[0].id.clone();
    let del = m.delete(vec![id.clone()]);
    // The page changes under the model (the older call), then the stale edit arrives.
    a.delete_ink_strokes(vec![id]).unwrap();
    let err = a.commit_ink_edit(del).unwrap_err();
    assert!(matches!(err, InkError::Invalid { .. }));
    assert!(a.ink_strokes().is_empty());
}
