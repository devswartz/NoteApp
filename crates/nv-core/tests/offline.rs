//! Offline-first sign-in (docs/rewrite/status/offline-audit.md, final-release-plan §6.1 R3/R4):
//!
//! - a rotated refresh token reaches the app's `TokenListener` before the new access token is
//!   used by anyone (one thread or many);
//! - an offline cold start shows the stored data at once: `resume_offline` and the cached reads
//!   never touch the network, and `resume_session` runs afterwards;
//! - only a definitive rejection (our server's 401 on /auth/refresh) signs out: network errors,
//!   timeouts, 5xx, captive portals, a proxy's 403 or 401 page, and a 401 on an ordinary request
//!   after a refresh that worked all keep the sign-in.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nv_api::{Request, Response, Transport};
use nv_core::*;
use serde_json::{json, Value};

const SERVER: &str = "http://localhost:4417";

/// What the next request does.
#[derive(Clone, Debug, PartialEq)]
enum Mode {
    Online,
    /// The transport fails (no network, DNS, TLS, timeout).
    Down,
    /// Every request answers this status with this body.
    Answer(u16, String),
    /// Only /auth/refresh answers this; other requests work.
    RefreshAnswers(u16, String),
    /// Ordinary requests answer 401 even with a fresh token; refresh works.
    RequestsRefused,
}

struct State {
    mode: Mutex<Mode>,
    /// (access, refresh, generation)
    tokens: Mutex<(String, String, u32)>,
    /// The app's keychain: what the `TokenListener` was told, in order.
    keychain: Arc<Mutex<Vec<String>>>,
    /// Requests that used an access token whose refresh token wasn't in the keychain yet.
    unsaved_use: AtomicUsize,
    calls: AtomicUsize,
    /// Sleep in /auth/refresh, so parallel callers pile up.
    slow_refresh: AtomicBool,
}

#[derive(Clone)]
struct Fake(Arc<State>);

impl Fake {
    fn new() -> Fake {
        Fake(Arc::new(State {
            mode: Mutex::new(Mode::Online),
            tokens: Mutex::new(("acc0".into(), "ref0".into(), 0)),
            keychain: Default::default(),
            unsaved_use: AtomicUsize::new(0),
            calls: AtomicUsize::new(0),
            slow_refresh: AtomicBool::new(false),
        }))
    }
    fn set(&self, m: Mode) {
        *self.0.mode.lock().unwrap() = m;
    }
    fn expire_access(&self) {
        self.0.tokens.lock().unwrap().0 = "expired".into();
    }
    fn calls(&self) -> usize {
        self.0.calls.load(Ordering::SeqCst)
    }
    fn keychain_last(&self) -> Option<String> {
        self.0.keychain.lock().unwrap().last().cloned()
    }
}

fn reply(status: u16, body: Value) -> Result<Response, String> {
    Ok(Response {
        status,
        body: body.to_string(),
        request_id: None,
    })
}

fn user_json() -> Value {
    json!({ "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true })
}

impl Transport for Fake {
    fn send(&self, req: &Request) -> Result<Response, String> {
        self.0.calls.fetch_add(1, Ordering::SeqCst);
        let path = req.url.split("/api").nth(1).unwrap_or("").to_string();
        let mode = self.0.mode.lock().unwrap().clone();
        match &mode {
            Mode::Down => return Err("could not resolve host".into()),
            Mode::Answer(s, b) => {
                return Ok(Response {
                    status: *s,
                    body: b.clone(),
                    request_id: None,
                })
            }
            Mode::RefreshAnswers(s, b) if path == "/auth/refresh" => {
                return Ok(Response {
                    status: *s,
                    body: b.clone(),
                    request_id: None,
                })
            }
            _ => {}
        }
        if path == "/auth/login" || path == "/auth/refresh" {
            if path == "/auth/refresh" {
                if self.0.slow_refresh.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(40));
                }
                let body: Value = serde_json::from_str(req.body.as_deref().unwrap()).unwrap();
                if body["refreshToken"] != self.0.tokens.lock().unwrap().1.as_str() {
                    return reply(
                        401,
                        json!({ "error": "Session expired, please sign in again" }),
                    );
                }
            }
            let mut t = self.0.tokens.lock().unwrap();
            t.2 += 1;
            t.0 = format!("acc{}", t.2);
            t.1 = format!("ref{}", t.2);
            return reply(
                200,
                json!({ "accessToken": t.0, "refreshToken": t.1, "expiresIn": 900, "user": user_json() }),
            );
        }
        // An ordinary request: its access token must belong to a refresh token already kept.
        let bearer = req.bearer.clone().unwrap_or_default();
        if let Some(n) = bearer.strip_prefix("acc") {
            let wanted = format!("ref{n}");
            // Generation 1 comes from sign-in; its token is told to the listener too.
            if self.keychain_last().as_deref() != Some(wanted.as_str()) {
                self.0.unsaved_use.fetch_add(1, Ordering::SeqCst);
            }
        }
        if mode == Mode::RequestsRefused || bearer != self.0.tokens.lock().unwrap().0 {
            return reply(401, json!({ "error": "Not signed in" }));
        }
        match path.as_str() {
            "/workspaces" => reply(
                200,
                json!([{ "id": "w1", "name": "Home", "role": "owner", "createdAt": "2026-12-01T00:00:00Z" }]),
            ),
            "/me" => reply(200, user_json()),
            _ => reply(404, json!({ "error": "Not found" })),
        }
    }
}

struct Keeper(Arc<Mutex<Vec<String>>>);
impl TokenListener for Keeper {
    fn on_token_rotated(&self, refresh_token: String) {
        // A keychain write takes a moment; the session must not be usable meanwhile.
        std::thread::sleep(Duration::from_millis(5));
        self.0.lock().unwrap().push(refresh_token);
    }
}

/// A keeper that also looks, while it is told, whether the core already uses the new session
/// (it must not: the token is kept first). Test-only peek; apps never call the core from here.
struct Watcher {
    keychain: Arc<Mutex<Vec<String>>>,
    core: Mutex<std::sync::Weak<Core>>,
    installed_early: AtomicUsize,
}
impl TokenListener for Watcher {
    fn on_token_rotated(&self, refresh_token: String) {
        if let Some(core) = self.core.lock().unwrap().upgrade() {
            if core.refresh_token().as_deref() == Some(refresh_token.as_str()) {
                self.installed_early.fetch_add(1, Ordering::SeqCst);
            }
        }
        self.keychain.lock().unwrap().push(refresh_token);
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
            std::env::temp_dir().join(format!("nv-offline-{name}-{}-{nanos}", std::process::id())),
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

fn signed_in(fake: &Fake, dir: Option<&TempDir>) -> (Arc<Core>, SignedIn) {
    let core = Core::with_transport(SERVER, Box::new(fake.clone()), dir.map(|d| d.db()));
    core.set_token_listener(Arc::new(Keeper(fake.0.keychain.clone())));
    let s = core.sign_in("a@b.c".into(), "pw".into()).unwrap();
    (core, s)
}

fn ann() -> User {
    User {
        id: "u1".into(),
        email: "a@b.c".into(),
        name: "Ann".into(),
        color: "#123456".into(),
        email_verified: true,
    }
}

#[test]
fn a_rotated_token_is_kept_before_the_new_access_token_is_used() {
    let fake = Fake::new();
    let (core, s) = signed_in(&fake, None);
    assert_eq!(fake.keychain_last(), Some(s.refresh_token.clone()));

    // The access token lapses: the 401 refreshes, and the retry carries the new access token.
    fake.expire_access();
    core.workspaces().unwrap();
    assert_eq!(fake.keychain_last().as_deref(), Some("ref2"));
    assert_eq!(fake.0.unsaved_use.load(Ordering::SeqCst), 0);

    // Many threads at once (live pages, the sync, the UI): one refresh, and nobody uses its
    // access token before the keychain has its refresh token.
    fake.0.slow_refresh.store(true, Ordering::SeqCst);
    fake.expire_access();
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let c = core.clone();
            std::thread::spawn(move || c.workspaces().unwrap())
        })
        .collect();
    for t in threads {
        t.join().unwrap();
    }
    assert_eq!(fake.0.unsaved_use.load(Ordering::SeqCst), 0);
    assert_eq!(fake.keychain_last().as_deref(), Some("ref3"));
    assert_eq!(core.refresh_token().as_deref(), Some("ref3"));

    // Deterministically: when the listener hears a token, the core doesn't hold it yet.
    let w = Arc::new(Watcher {
        keychain: fake.0.keychain.clone(),
        core: Mutex::new(Arc::downgrade(&core)),
        installed_early: AtomicUsize::new(0),
    });
    core.set_token_listener(w.clone());
    fake.expire_access();
    core.workspaces().unwrap();
    assert_eq!(fake.keychain_last().as_deref(), Some("ref4"));
    assert_eq!(w.installed_early.load(Ordering::SeqCst), 0);
    core.set_token_listener(Arc::new(Keeper(fake.0.keychain.clone())));

    // `resume_session` too: the newest token is kept before it returns.
    match core.resume_session("ref4".into()) {
        ResumeOutcome::Restored { signed_in } => {
            assert_eq!(signed_in.refresh_token, "ref5");
            assert_eq!(fake.keychain_last().as_deref(), Some("ref5"));
        }
        o => panic!("{o:?}"),
    }
}

#[test]
fn an_offline_cold_start_shows_the_store_at_once() {
    let dir = TempDir::new("cold");
    let fake = Fake::new();
    let kept = {
        let (core, s) = signed_in(&fake, Some(&dir));
        core.workspaces().unwrap(); // stored on the device
        s.refresh_token
    };

    // Next launch, no network (and a network that would stall).
    fake.set(Mode::Down);
    let before = fake.calls();
    let core = Core::with_transport(SERVER, Box::new(fake.clone()), Some(dir.db()));
    core.set_token_listener(Arc::new(Keeper(fake.0.keychain.clone())));
    let t = Instant::now();
    core.resume_offline(kept.clone(), ann());
    let ws = core.cached_workspaces().unwrap();
    assert!(t.elapsed() < Duration::from_millis(500));
    assert_eq!(ws[0].name, "Home");
    assert_eq!(core.user().unwrap().id, "u1");
    assert_eq!(fake.calls(), before, "nothing before the stored data shows");

    // The check runs afterwards (in the app: in the background) and keeps the sign-in.
    core.set_network_reachable(false);
    assert!(matches!(
        core.resume_session(kept.clone()),
        ResumeOutcome::Offline { .. }
    ));
    assert_eq!(core.refresh_token(), Some(kept.clone()));
    // A local-first read still answers from the store.
    assert_eq!(core.workspaces().unwrap()[0].id, "w1");

    // The network is back: the same token resumes.
    fake.set(Mode::Online);
    core.set_network_reachable(true);
    assert!(matches!(
        core.resume_session(kept),
        ResumeOutcome::Restored { .. }
    ));
}

#[test]
fn only_our_servers_401_on_refresh_signs_out() {
    let html = "<html>Sign in to the Wi-Fi</html>".to_string();
    let cases: Vec<(Mode, &str)> = vec![
        (Mode::Down, "offline"),
        (Mode::RefreshAnswers(503, String::new()), "offline"),
        (
            Mode::RefreshAnswers(502, "<html>Bad gateway</html>".into()),
            "offline",
        ),
        (
            Mode::RefreshAnswers(429, json!({"error": "slow down"}).to_string()),
            "offline",
        ),
        (Mode::RefreshAnswers(200, html.clone()), "offline"),
        (Mode::RefreshAnswers(401, html), "failed"),
        (
            Mode::RefreshAnswers(403, json!({"error": "blocked"}).to_string()),
            "failed",
        ),
    ];
    for (mode, want) in cases {
        let fake = Fake::new();
        let (core, s) = signed_in(&fake, None);
        fake.set(mode.clone());
        let got = match core.resume_session(s.refresh_token.clone()) {
            ResumeOutcome::Offline { .. } => "offline",
            ResumeOutcome::Failed { .. } => "failed",
            ResumeOutcome::SignedOut => "signed out",
            ResumeOutcome::Restored { .. } => "restored",
        };
        assert_eq!(got, want, "{mode:?}");
        assert_eq!(
            core.refresh_token(),
            Some(s.refresh_token.clone()),
            "{mode:?}"
        );
        // Calls that need a refresh fail as not-reached, never as signed out.
        fake.expire_access();
        let e = core.workspaces().unwrap_err();
        assert_ne!(e, CoreError::SignedOut, "{mode:?}");
        assert_eq!(
            core.refresh_token(),
            Some(s.refresh_token.clone()),
            "{mode:?}"
        );
        // And it all works again when the network does.
        fake.set(Mode::Online);
        assert!(core.workspaces().is_ok(), "{mode:?}");
    }

    // Our server's 401 on /auth/refresh is definitive.
    let fake = Fake::new();
    let (core, s) = signed_in(&fake, None);
    fake.set(Mode::RefreshAnswers(
        401,
        json!({"error": "Session expired, please sign in again"}).to_string(),
    ));
    assert_eq!(
        core.resume_session(s.refresh_token),
        ResumeOutcome::SignedOut
    );
    assert_eq!(core.refresh_token(), None);
}

#[test]
fn a_401_on_a_request_after_a_working_refresh_is_not_a_sign_out() {
    let fake = Fake::new();
    let (core, s) = signed_in(&fake, None);
    fake.set(Mode::RequestsRefused);
    let e = core.workspaces().unwrap_err();
    assert!(matches!(e, CoreError::Server { status: 401, .. }), "{e:?}");
    if let Err(e) = core.sync_workspace("w1".into()) {
        assert_ne!(e, CoreError::SignedOut);
    }
    assert!(core.refresh_token().is_some());
    assert_ne!(core.refresh_token(), Some(s.refresh_token));
}

#[test]
fn a_whole_proxy_answering_403_or_500_keeps_the_sign_in() {
    for status in [403u16, 500] {
        let fake = Fake::new();
        let (core, s) = signed_in(&fake, None);
        fake.set(Mode::Answer(status, "<html>nope</html>".into()));
        assert!(!matches!(
            core.resume_session(s.refresh_token.clone()),
            ResumeOutcome::SignedOut
        ));
        assert_eq!(core.refresh_token(), Some(s.refresh_token));
    }
}
