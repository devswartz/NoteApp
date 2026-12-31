//! Who a task names (`task_people.rs`) through the Core against a scripted transport: the
//! members of the task's workspace, then the people who can open its page; what is asked of the
//! server and when; what answers without the network; and that an id the server names nobody
//! for stays unnamed.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

/// A scripted answer: a status and body, or no answer at all.
type Reply = Result<(u16, Value), String>;

#[derive(Clone, Default)]
struct Script {
    replies: Arc<Mutex<VecDeque<Reply>>>,
    seen: Arc<Mutex<Vec<String>>>,
}
impl Script {
    fn reply(&self, status: u16, body: Value) -> &Self {
        self.replies.lock().unwrap().push_back(Ok((status, body)));
        self
    }
    /// No answer, once.
    fn fail(&self) -> &Self {
        self.replies
            .lock()
            .unwrap()
            .push_back(Err("connection refused".into()));
        self
    }
    /// The requests since the last call, as "METHOD /path".
    fn take(&self) -> Vec<String> {
        self.seen.lock().unwrap().drain(..).collect()
    }
}
impl Transport for Script {
    fn send(&self, req: &Request) -> Result<Response, String> {
        let path = req.url.split("/api").nth(1).unwrap_or(&req.url);
        self.seen
            .lock()
            .unwrap()
            .push(format!("{} {path}", req.method));
        let (status, body) = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| panic!("unscripted: {} {}", req.method, req.url))?;
        Ok(Response {
            status,
            body: body.to_string(),
            request_id: None,
        })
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
            std::env::temp_dir().join(format!("nv-people-{name}-{}-{nanos}", std::process::id())),
        )
    }
    fn db(&self) -> String {
        self.0.join("store.db").to_string_lossy().into_owned()
    }
    /// Everything the store wrote, as text (the database and its write-ahead log).
    fn on_disk(&self) -> String {
        let mut all = String::new();
        for entry in std::fs::read_dir(&self.0).unwrap() {
            let bytes = std::fs::read(entry.unwrap().path()).unwrap_or_default();
            all.push_str(&String::from_utf8_lossy(&bytes));
        }
        all
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn session(id: &str, name: &str) -> Value {
    json!({ "accessToken": "acc", "expiresIn": 900, "refreshToken": "ref",
            "user": { "id": id, "email": "me@example.test", "name": name, "color": "#123456", "emailVerified": true } })
}

fn ws(id: &str) -> Value {
    json!({ "id": id, "name": format!("Space {id}"), "role": "member", "createdAt": "2026-11-01" })
}

/// The members of w1: the viewer (u1) and a teammate (u2).
fn members() -> Value {
    json!({ "members": [
        { "id": "u1", "email": "ann@example.test", "name": "Ann Lee", "color": "#123456", "role": "owner" },
        { "id": "u2", "email": "sam@example.test", "name": "Samuel Jones", "color": "#654321", "role": "member" }
    ], "invites": [] })
}

/// Who can open p1: the two members and an outside person the page is shared with (u7).
fn people() -> Value {
    json!([
        { "id": "u1", "name": "Ann Lee", "color": "#123456", "member": true, "canEdit": true },
        { "id": "u7", "name": "Guest Gil", "color": "#0ea5e9", "member": false, "canEdit": false },
        { "id": "u2", "name": "Samuel Jones", "color": "#654321", "member": true, "canEdit": true }
    ])
}

/// Signed in as u1, a member of w1 (not of w9), with a store when `dir` is given.
fn core(s: &Script, dir: Option<&TempDir>) -> Arc<Core> {
    s.reply(200, session("u1", "Ann Lee"));
    let core = Core::with_transport(
        "http://localhost:4417",
        Box::new(s.clone()),
        dir.map(TempDir::db),
    );
    core.sign_in("me@example.test".into(), "pw".into()).unwrap();
    if dir.is_some() {
        s.reply(200, json!([ws("w1")]));
        core.workspaces().unwrap();
    }
    // One try per request, as the apps set it while the device is offline: a failed fetch in
    // these tests is one scripted failure, not three.
    core.set_network_reachable(false);
    s.take();
    core
}

/// The app started again on the same device without the network: what the store alone names.
fn stored(dir: &TempDir, page: &str, who: &[&str]) -> Vec<String> {
    let s = Script::default();
    let core = Core::with_transport("http://localhost:4417", Box::new(s.clone()), Some(dir.db()));
    core.resume_offline("ref".into(), me());
    let found = core.cached_task_people("w1".into(), Some(page.into()), ids(who));
    assert!(s.take().is_empty());
    found.into_iter().map(|p| p.name).collect()
}

fn me() -> User {
    User {
        id: "u1".into(),
        email: "me@example.test".into(),
        name: "Ann Lee".into(),
        color: "#123456".into(),
        email_verified: true,
    }
}

fn ids(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn names(people: &[TaskPerson]) -> Vec<&str> {
    people.iter().map(|p| p.name.as_str()).collect()
}

const MEMBERS: &str = "GET /workspaces/w1/members";
const PEOPLE: &str = "GET /pages/p1/people";

#[test]
fn members_of_the_tasks_workspace_then_the_people_of_its_page() {
    let s = Script::default();
    let dir = TempDir::new("order");
    let core = core(&s, Some(&dir));

    // A teammate is named by the member list alone: the page is not asked about.
    s.reply(200, members());
    let found = core.task_people("w1".into(), Some("p1".into()), ids(&["u2"]));
    assert_eq!(names(&found), ["Samuel Jones"]);
    assert_eq!(found[0].color, "#654321");
    assert_eq!(s.take(), [MEMBERS]);

    // The viewer is found the same way, with nothing asked while the list is fresh.
    assert_eq!(
        core.task_person("w1".into(), Some("p1".into()), "u1".into())
            .map(|p| p.name),
        Some("Ann Lee".into())
    );
    assert!(s.take().is_empty());

    // Someone the page is shared with is not a member: the page's people name them. A former
    // member (u9) is in neither list and stays unnamed.
    s.reply(200, people());
    let found = core.task_people(
        "w1".into(),
        Some("p1".into()),
        ids(&["u7", "u9", "u2", "u7", ""]),
    );
    assert_eq!(
        names(&found),
        ["Guest Gil", "Samuel Jones"],
        "in the order asked, each once"
    );
    assert_eq!(s.take(), [PEOPLE]);

    // Fresh lists answer the next calls; the unnamed id asks for nothing more.
    assert_eq!(
        core.task_person("w1".into(), Some("p1".into()), "u9".into()),
        None
    );
    assert_eq!(
        names(&core.cached_task_people("w1".into(), Some("p1".into()), ids(&["u7", "u9"]))),
        ["Guest Gil"]
    );
    assert!(s.take().is_empty());

    // The guest's name was learnt from that page only: on a task elsewhere they are not named.
    assert_eq!(
        core.cached_task_person("w1".into(), Some("p2".into()), "u7".into()),
        None
    );
    assert_eq!(
        core.cached_task_person("w1".into(), None, "u7".into()),
        None
    );
}

#[test]
fn a_task_on_no_page_asks_for_the_members_only() {
    let s = Script::default();
    let core = core(&s, None);
    s.reply(200, members());
    let found = core.task_people("w1".into(), None, ids(&["u9", "u2"]));
    assert_eq!(names(&found), ["Samuel Jones"]);
    assert_eq!(s.take(), [MEMBERS]);
    // An empty page id is no page (bindings that pass "" for none).
    assert_eq!(
        core.task_person("w1".into(), Some("".into()), "u9".into()),
        None
    );
    assert!(s.take().is_empty());
    // Nobody to name: nothing is asked at all.
    core.set_task_people_fresh_for(Duration::ZERO);
    assert!(core
        .task_people("w1".into(), Some("p1".into()), ids(&["", ""]))
        .is_empty());
    assert!(s.take().is_empty());
}

#[test]
fn a_page_guest_is_given_only_the_people_of_the_page() {
    let s = Script::default();
    let dir = TempDir::new("guest");
    // u7 holds a page share in w9 and is a member of w1 only.
    s.reply(200, session("u7", "Guest Gil"));
    let core = Core::with_transport("http://localhost:4417", Box::new(s.clone()), Some(dir.db()));
    core.sign_in("me@example.test".into(), "pw".into()).unwrap();
    s.reply(200, json!([ws("w1")]));
    core.workspaces().unwrap();
    core.set_network_reachable(false);
    s.take();

    // The member list is for members: it is not asked for. The page's people name the owner, a
    // view-only member and the guest; a member who cannot open the page (u3) is not among them.
    s.reply(200, people());
    let found = core.task_people(
        "w9".into(),
        Some("p1".into()),
        ids(&["u1", "u2", "u3", "u7"]),
    );
    assert_eq!(names(&found), ["Ann Lee", "Samuel Jones", "Guest Gil"]);
    assert_eq!(s.take(), [PEOPLE]);
    assert_eq!(
        core.task_person("w9".into(), Some("p1".into()), "u3".into()),
        None,
        "no name is given for someone the page does not list"
    );
    assert!(s.take().is_empty(), "and nothing more is asked");
}

#[test]
fn a_refused_member_list_is_not_asked_for_again() {
    // Without a store the workspace list is not known: the member list is tried, and refused.
    let s = Script::default();
    let core = core(&s, None);
    s.reply(403, json!({ "error": "Not a member" }))
        .reply(200, people());
    let found = core.task_people("w9".into(), Some("p1".into()), ids(&["u2", "u3"]));
    assert_eq!(names(&found), ["Samuel Jones"]);
    assert_eq!(s.take(), ["GET /workspaces/w9/members", PEOPLE]);
    assert_eq!(
        core.task_person("w9".into(), Some("p1".into()), "u3".into()),
        None
    );
    assert!(s.take().is_empty());
}

#[test]
fn lists_are_asked_for_again_when_stale_and_replace_what_was_kept() {
    let s = Script::default();
    let dir = TempDir::new("stale");
    let core = core(&s, Some(&dir));
    s.reply(200, members()).reply(200, people());
    core.task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7"]));
    s.take();

    core.set_task_people_fresh_for(Duration::ZERO);
    // Sam has left the workspace and the page is no longer shared with Gil.
    s.reply(200, json!({ "members": [
        { "id": "u1", "email": "ann@example.test", "name": "Ann Lee", "color": "#123456", "role": "owner" }
    ], "invites": [] }))
    .reply(200, json!([{ "id": "u1", "name": "Ann Lee", "color": "#123456", "member": true, "canEdit": true }]));
    let found = core.task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7", "u1"]));
    assert_eq!(names(&found), ["Ann Lee"]);
    assert_eq!(s.take(), [MEMBERS, PEOPLE]);
    assert_eq!(
        core.cached_task_person("w1".into(), Some("p1".into()), "u2".into()),
        None
    );
    assert_eq!(
        stored(&dir, "p1", &["u1", "u2", "u7"]),
        ["Ann Lee"],
        "the stored lists were replaced"
    );
}

#[test]
fn a_page_that_can_no_longer_be_opened_forgets_its_people() {
    let s = Script::default();
    let dir = TempDir::new("gone");
    let core = core(&s, Some(&dir));
    s.reply(200, members()).reply(200, people());
    core.task_people("w1".into(), Some("p1".into()), ids(&["u7"]));
    assert_eq!(stored(&dir, "p1", &["u7"]), ["Guest Gil"]);
    s.take();

    core.set_task_people_fresh_for(Duration::ZERO);
    s.reply(200, members())
        .reply(404, json!({ "error": "Not found" }));
    assert_eq!(
        core.task_person("w1".into(), Some("p1".into()), "u7".into()),
        None
    );
    assert_eq!(s.take(), [MEMBERS, PEOPLE]);
    assert!(stored(&dir, "p1", &["u7"]).is_empty());
}

#[test]
fn without_the_network_the_stored_lists_answer() {
    let s = Script::default();
    let dir = TempDir::new("offline");
    {
        let core = core(&s, Some(&dir));
        s.reply(200, members()).reply(200, people());
        core.task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7"]));
    }

    // The app starts again without the network (the kept sign-in, no request).
    let s = Script::default();
    let core = Core::with_transport("http://localhost:4417", Box::new(s.clone()), Some(dir.db()));
    core.resume_offline("ref".into(), me());
    core.set_network_reachable(false);

    // Drawn at once from the device.
    assert_eq!(
        names(&core.cached_task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7", "u9"]))),
        ["Samuel Jones", "Guest Gil"]
    );
    assert!(s.take().is_empty());

    // The loading call tries each list once (each try starts by renewing the kept sign-in, which
    // gets no answer), keeps what it had, and does not fail.
    s.fail().fail();
    let found = core.task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7", "u9"]));
    assert_eq!(names(&found), ["Samuel Jones", "Guest Gil"]);
    assert_eq!(s.take(), ["POST /auth/refresh", "POST /auth/refresh"]);

    // A page of tasks costs that one try: the next ones ask nothing for a while.
    for _ in 0..5 {
        core.task_people("w1".into(), Some("p1".into()), ids(&["u9"]));
    }
    assert!(s.take().is_empty());

    // A server error says nothing about the list either: it stays.
    let s2 = Script::default();
    let again = Core::with_transport(
        "http://localhost:4417",
        Box::new(s2.clone()),
        Some(dir.db()),
    );
    s2.reply(200, session("u1", "Ann Lee"));
    again
        .sign_in("me@example.test".into(), "pw".into())
        .unwrap();
    again.set_network_reachable(false);
    s2.take();
    s2.reply(500, json!({ "error": "boom" }));
    assert_eq!(
        again
            .task_person("w1".into(), None, "u2".into())
            .map(|p| p.name),
        Some("Samuel Jones".into())
    );
    assert_eq!(s2.take(), [MEMBERS]);
}

#[test]
fn with_nothing_stored_only_the_signed_in_user_has_a_name() {
    let s = Script::default();
    let dir = TempDir::new("first");
    let core = core(&s, Some(&dir));
    s.fail().fail();
    let found = core.task_people("w1".into(), Some("p1".into()), ids(&["u2", "u1"]));
    assert_eq!(names(&found), ["Ann Lee"], "from the sign-in; nobody else");
    assert_eq!(s.take(), [MEMBERS, PEOPLE]);
}

#[test]
fn only_id_name_and_colour_are_kept_on_the_device() {
    let s = Script::default();
    let dir = TempDir::new("disk");
    let core = core(&s, Some(&dir));
    s.reply(200, members()).reply(200, people());
    core.task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7"]));
    let disk = dir.on_disk();
    assert!(disk.contains("Samuel Jones") && disk.contains("Guest Gil"));
    assert!(
        !disk.contains("sam@example.test") && !disk.contains("ann@example.test"),
        "no email is stored"
    );
}

#[test]
fn signing_out_forgets_everyone() {
    let s = Script::default();
    let dir = TempDir::new("out");
    let core = core(&s, Some(&dir));
    s.reply(200, members()).reply(200, people());
    core.task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7"]));
    s.take();

    s.reply(200, json!({ "ok": true }));
    core.sign_out();
    assert!(core
        .cached_task_people("w1".into(), Some("p1".into()), ids(&["u1", "u2", "u7"]))
        .is_empty());

    // Someone else signs in on this device: nothing of the last account's lists answers.
    s.take();
    s.reply(200, session("u5", "Eve Other"));
    core.sign_in("eve@example.test".into(), "pw".into())
        .unwrap();
    assert_eq!(
        names(&core.cached_task_people("w1".into(), Some("p1".into()), ids(&["u2", "u7", "u5"]))),
        ["Eve Other"]
    );
}

#[test]
fn the_member_call_feeds_the_lookup() {
    let s = Script::default();
    let core = core(&s, None);
    s.reply(200, members());
    core.members("w1".into()).unwrap();
    s.take();
    let found = core.task_people("w1".into(), None, ids(&["u2"]));
    assert_eq!(names(&found), ["Samuel Jones"]);
    assert!(s.take().is_empty(), "the list was just read");
}
