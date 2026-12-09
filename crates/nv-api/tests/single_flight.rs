//! Refresh is single flight: the core (v1.5) revokes the whole grant when a refresh token is
//! presented twice, so parallel requests, the sync/live socket and a restore at launch must never
//! spend the same refresh token, and N callers with a lapsed token make exactly one refresh.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nv_api::{Client, Request, Response, Transport};
use serde_json::json;

/// A server with refresh-token rotation and reuse detection: presenting a spent refresh token
/// revokes the grant (every later refresh is refused).
#[derive(Clone)]
struct Server(Arc<State>);

struct State {
    refreshes: AtomicUsize,
    /// (current access token, current refresh token, generation, revoked)
    tokens: Mutex<(String, String, u32, bool)>,
}

impl Server {
    fn new() -> Self {
        Server(Arc::new(State {
            refreshes: AtomicUsize::new(0),
            tokens: Mutex::new(("acc0".into(), "ref0".into(), 0, false)),
        }))
    }
    fn refreshes(&self) -> usize {
        self.0.refreshes.load(Ordering::SeqCst)
    }
    fn revoked(&self) -> bool {
        self.0.tokens.lock().unwrap().3
    }
    /// The server forgets the current access token (as if it had expired), the refresh stays.
    fn reject_access(&self) {
        self.0.tokens.lock().unwrap().0 = "expired".into();
    }
}

fn reply(status: u16, body: serde_json::Value) -> Result<Response, String> {
    Ok(Response {
        status,
        body: body.to_string(),
        request_id: None,
    })
}

fn session(access: &str, refresh: &str, expires_in: u64) -> serde_json::Value {
    json!({ "accessToken": access, "expiresIn": expires_in, "refreshToken": refresh,
            "user": { "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true } })
}

impl Transport for Server {
    fn send(&self, req: &Request) -> Result<Response, String> {
        let path = req.url.split("/api").nth(1).unwrap_or("").to_string();
        if path == "/auth/refresh" {
            self.0.refreshes.fetch_add(1, Ordering::SeqCst);
            // Slow enough that every thread piles up behind (or next to) this refresh.
            std::thread::sleep(Duration::from_millis(50));
            let body: serde_json::Value =
                serde_json::from_str(req.body.as_deref().unwrap()).unwrap();
            let presented = body["refreshToken"].as_str().unwrap().to_string();
            let mut t = self.0.tokens.lock().unwrap();
            if t.3 || presented != t.1 {
                t.3 = true; // reuse (or already revoked): the grant is gone
                return reply(401, json!({ "error": "invalid_grant" }));
            }
            t.2 += 1;
            t.0 = format!("acc{}", t.2);
            t.1 = format!("ref{}", t.2);
            return reply(200, session(&t.0, &t.1, 900));
        }
        let t = self.0.tokens.lock().unwrap();
        if req.bearer.as_deref() != Some(t.0.as_str()) {
            return reply(401, json!({ "error": "Not signed in" }));
        }
        reply(
            200,
            json!({ "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true }),
        )
    }
}

fn user() -> nv_api::User {
    serde_json::from_value(json!({ "id": "u1", "email": "a@b.c", "name": "Ann", "color": "#123456", "emailVerified": true })).unwrap()
}

const N: usize = 16;

#[test]
fn parallel_requests_with_no_valid_access_token_refresh_once() {
    let srv = Server::new();
    let c = Client::with_transport("http://localhost:4417/", Box::new(srv.clone()));
    // A kept sign-in at launch: a refresh token and no access token yet.
    c.resume_unchecked("ref0", user());
    std::thread::scope(|s| {
        let hs: Vec<_> = (0..N).map(|_| s.spawn(|| c.me())).collect();
        for h in hs {
            h.join().unwrap().expect("every request succeeds");
        }
    });
    assert_eq!(srv.refreshes(), 1, "exactly one refresh");
    assert!(!srv.revoked());
    assert_eq!(c.session_refresh_token().as_deref(), Some("ref1"));
}

#[test]
fn parallel_401s_refresh_once() {
    let srv = Server::new();
    let c = Client::with_transport("http://localhost:4417/", Box::new(srv.clone()));
    c.resume_unchecked("ref0", user());
    c.me().unwrap();
    assert_eq!(srv.refreshes(), 1);
    // The access token is still "fresh" on the device but the server refuses it: every request
    // gets a 401 and asks for a replacement at once.
    srv.reject_access();
    std::thread::scope(|s| {
        let hs: Vec<_> = (0..N).map(|_| s.spawn(|| c.me())).collect();
        for h in hs {
            h.join().unwrap().expect("every request succeeds");
        }
    });
    assert_eq!(srv.refreshes(), 2, "one refresh for all the 401s");
    assert!(!srv.revoked());
}

#[test]
fn socket_reauth_and_requests_share_one_refresh() {
    let srv = Server::new();
    let c = Client::with_transport("http://localhost:4417/", Box::new(srv.clone()));
    c.resume_unchecked("ref0", user());
    c.me().unwrap();
    let held = c.access_token().unwrap();
    srv.reject_access();
    // Live sockets closed with 4401 ask for a replacement of the token they held, while
    // requests get 401s.
    std::thread::scope(|s| {
        let mut hs = Vec::new();
        for i in 0..N {
            let held = held.clone();
            let c = &c;
            hs.push(s.spawn(move || {
                if i % 2 == 0 {
                    c.access_token_replacing(&held).map(|_| ())
                } else {
                    c.me().map(|_| ())
                }
            }));
        }
        for h in hs {
            h.join().unwrap().expect("ok");
        }
    });
    assert_eq!(srv.refreshes(), 2);
    assert!(!srv.revoked());
}

#[test]
fn restore_with_a_stale_stored_token_never_spends_it_again() {
    let srv = Server::new();
    let c = Client::with_transport("http://localhost:4417/", Box::new(srv.clone()));
    c.resume_unchecked("ref0", user());
    c.me().unwrap(); // rotates ref0 → ref1 in memory
    assert_eq!(srv.refreshes(), 1);
    // The app restores from a keychain value read before that rotation landed.
    let s = c.restore("ref0").expect("the held token is used");
    assert_eq!(s.refresh_token, "ref2");
    assert!(!srv.revoked(), "ref0 was not presented again");
    // And a restore racing requests on another thread.
    srv.reject_access();
    std::thread::scope(|s| {
        let a = s.spawn(|| c.me().map(|_| ()));
        let b = s.spawn(|| c.restore("ref1").map(|_| ()));
        a.join().unwrap().unwrap();
        b.join().unwrap().unwrap();
    });
    assert!(!srv.revoked());
}
