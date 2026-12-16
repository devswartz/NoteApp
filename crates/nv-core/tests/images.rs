//! Moving pictures on a live page (`LivePage::move_image`, docs/design/images.md phase B).
//! Stand-in collab server as in tests/page_undo.rs.

#[path = "../../nv-sync/tests/support/mod.rs"]
mod support;

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use nv_core::*;
use nv_editor::bind::{fragment_blocks, Clock};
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
        false
    }
    fn title(&self, _: String) -> Option<String> {
        None
    }
    fn set_title(&self, _: String, _: String) {}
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

/// The kinds of box `id`'s top-level blocks, e.g. "paragraph image paragraph".
fn kinds(live: &LivePage, id: &str) -> String {
    let doc = nv_model::doc_from_update(&live.document()).unwrap();
    fragment_blocks(&doc, &format!("box:{id}"))
        .iter()
        .map(|n| n.kind.clone())
        .collect::<Vec<_>>()
        .join(" ")
}

fn geom(live: &LivePage, id: &str) -> (f64, f64, f64) {
    let b = live.info().boxes.into_iter().find(|b| b.id == id).unwrap();
    (b.x, b.y, b.w)
}

fn has_box(live: &LivePage, id: &str) -> bool {
    live.info().boxes.iter().any(|b| b.id == id)
}

const IMG: &str =
    r#"{"src":"/uploads/0123456789abcdef0123456789abcdef.png","width":160,"height":90}"#;

/// Box a holds "Before", a picture and "After"; box b holds "Other". Sessions on both.
struct Fixture {
    _server: TestServer,
    _core: Arc<Core>,
    live: Arc<LivePage>,
    sa: Arc<EditorSession>,
    sb: Arc<EditorSession>,
}

fn fixture() -> Fixture {
    let server = TestServer::start(&["acc"]);
    let (core, live) = open_page(&server);
    live.create_box_with_id("a".into(), 0.0, 0.0, 400.0, 1.0)
        .unwrap();
    live.create_box_with_id("b".into(), 500.0, 0.0, 300.0, 2.0)
        .unwrap();
    let clock = Clock::manual();
    let open = |id: &str| {
        EditorSession::open_live_with_clock(
            &live,
            format!("box:{id}"),
            Arc::new(NoTasks),
            clock.clone(),
        )
        .unwrap()
    };
    let (sa, sb) = (open("a"), open("b"));
    sa.insert_text("Before".into());
    assert!(sa.command("insertImage".into(), IMG.into()).unwrap());
    sa.insert_text("After".into());
    sb.insert_text("Other".into());
    clock.advance(1000);
    assert_eq!(kinds(&live, "a"), "paragraph image paragraph");
    Fixture {
        _server: server,
        _core: core,
        live,
        sa,
        sb,
    }
}

#[test]
fn float_a_picture_onto_the_canvas_and_put_it_back_one_undo_step_each() {
    let f = fixture();
    let live = &f.live;
    assert!(live.picture_box_ids().is_empty());
    assert_eq!(f.sa.block_index_at(0, false), Some(0));
    assert_eq!(f.sa.block_index_at(0, true), Some(1));

    // Float: a new picture box at the drop point, as wide as the picture.
    let id = live
        .move_image(
            "a".into(),
            1,
            ImageTarget::Canvas {
                x: 40.0,
                y: 300.0,
                w: 160.0,
            },
        )
        .unwrap();
    assert_eq!(kinds(live, "a"), "paragraph paragraph");
    assert_eq!(kinds(live, &id), "image");
    assert_eq!(geom(live, &id), (40.0, 300.0, 160.0));
    assert_eq!(live.picture_box_ids(), vec![id.clone()]);

    // Dropping the picture box elsewhere on the canvas only moves it.
    assert_eq!(
        live.move_image(
            id.clone(),
            0,
            ImageTarget::Canvas {
                x: 80.0,
                y: 320.0,
                w: 160.0
            }
        )
        .unwrap(),
        id
    );
    assert_eq!(geom(live, &id), (80.0, 320.0, 160.0));
    assert!(live.undo().unwrap());
    assert_eq!(geom(live, &id), (40.0, 300.0, 160.0));

    // Put back into b's text, at the end: the empty picture box goes in the same step.
    assert_eq!(
        live.move_image(
            id.clone(),
            0,
            ImageTarget::InBox {
                box_id: "b".into(),
                index: 1
            }
        )
        .unwrap(),
        "b"
    );
    assert_eq!(kinds(live, "b"), "paragraph image");
    assert!(!has_box(live, &id));

    // One undo each, newest first.
    assert!(live.undo().unwrap());
    assert!(has_box(live, &id));
    assert_eq!(kinds(live, &id), "image");
    assert_eq!(kinds(live, "b"), "paragraph");
    assert!(live.undo().unwrap());
    assert!(!has_box(live, &id));
    assert_eq!(kinds(live, "a"), "paragraph image paragraph");
    // Redo floats it again.
    assert!(live.redo().unwrap());
    assert_eq!(kinds(live, "a"), "paragraph paragraph");
    assert!(has_box(live, &id));
}

#[test]
fn move_a_picture_between_lines_and_between_boxes() {
    let f = fixture();
    let live = &f.live;
    // To the top of its own box.
    assert_eq!(
        live.move_image(
            "a".into(),
            1,
            ImageTarget::InBox {
                box_id: "a".into(),
                index: 0
            }
        )
        .unwrap(),
        "a"
    );
    assert_eq!(kinds(live, "a"), "image paragraph paragraph");
    // To the end of its own box (the index counts the picture still in place).
    live.move_image(
        "a".into(),
        0,
        ImageTarget::InBox {
            box_id: "a".into(),
            index: 3,
        },
    )
    .unwrap();
    assert_eq!(kinds(live, "a"), "paragraph paragraph image");
    // Into b, before its first line. b is a text box with a line, so it stays.
    live.move_image(
        "a".into(),
        2,
        ImageTarget::InBox {
            box_id: "b".into(),
            index: 0,
        },
    )
    .unwrap();
    assert_eq!(kinds(live, "a"), "paragraph paragraph");
    assert_eq!(kinds(live, "b"), "image paragraph");
    assert!(has_box(live, "a"));
    // The sessions see the change: b's view has the picture, a's has not.
    assert!(f.sb.text_for_view().contains("Other"));
    assert!(live.undo().unwrap());
    assert_eq!(kinds(live, "b"), "paragraph");
    assert_eq!(kinds(live, "a"), "paragraph paragraph image");
}

#[test]
fn not_a_picture_or_no_such_box_changes_nothing() {
    let f = fixture();
    let live = &f.live;
    assert!(matches!(
        live.move_image(
            "a".into(),
            0,
            ImageTarget::Canvas {
                x: 0.0,
                y: 0.0,
                w: 160.0
            }
        ),
        Err(BoxError::Invalid { .. })
    ));
    assert!(matches!(
        live.move_image(
            "zz".into(),
            1,
            ImageTarget::Canvas {
                x: 0.0,
                y: 0.0,
                w: 160.0
            }
        ),
        Err(BoxError::NoSuchBox { .. })
    ));
    assert!(matches!(
        live.move_image(
            "a".into(),
            1,
            ImageTarget::InBox {
                box_id: "zz".into(),
                index: 0
            }
        ),
        Err(BoxError::NoSuchBox { .. })
    ));
    assert!(matches!(
        live.move_image(
            "a".into(),
            1,
            ImageTarget::Canvas {
                x: f64::NAN,
                y: 0.0,
                w: 160.0
            }
        ),
        Err(BoxError::Invalid { .. })
    ));
    assert_eq!(kinds(live, "a"), "paragraph image paragraph");
    assert_eq!(live.info().boxes.len(), 2);
}
