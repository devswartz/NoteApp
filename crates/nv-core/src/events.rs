//! The server's live events (`/api/events`, server/events.ts) as far as the native apps need
//! them today: saved task views (docs/rewrite/tasks-workspaces-calendar.md §2.2, §5 "Realtime on
//! native"). The server sends `{type:'saved-views'}` to a view's owner (or to the members of its
//! workspace for a shared view) and the older `{type:'task-views', workspaceId}`; both, and a
//! `resync` (the server couldn't replay what was missed), tell the `SavedViewsListener` to
//! reload `saved_views`.
//!
//! - `start_server_events` opens the socket on its own thread and keeps it open (reconnecting
//!   with the live pages' delays; a 4401 refreshes the token, a 4403 or a sign-out stops it).
//!   Events that come close together are told once (`DEBOUNCE`). After a reconnect the listener
//!   is told once too, because events may have been missed meanwhile.
//! - `handle_server_event` takes one message from any other events socket (or a test) and does
//!   the same.
//! - The core's own view writes (`create_saved_view`, …) tell the listener as well, so every
//!   window of the app updates.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use nv_api::ApiError;
use nv_sync::live::Stream;
use nv_sync::tungstenite::protocol::frame::coding::CloseCode;
use nv_sync::tungstenite::{Message as WsMessage, WebSocket};
use nv_sync::{open_socket, ConnectError};
use serde_json::Value;

use crate::Core;

/// Told when the saved task views changed on the server (or through this core): reload them
/// with `saved_views`. Called on the events thread (or the calling thread for the core's own
/// writes and `handle_server_event`): hop to the main thread to update UI.
#[uniffi::export(with_foreign)]
pub trait SavedViewsListener: Send + Sync {
    fn on_saved_views_changed(&self);
}

/// Events closer together than this are told once.
const DEBOUNCE: Duration = Duration::from_millis(250);
/// How long a read waits before the thread looks at its stop flag again.
const POLL: Duration = Duration::from_millis(200);

/// What a message from the events socket means for the apps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EventKind {
    /// Saved views changed (or might have: `resync`).
    Views,
    Other,
}

pub(crate) fn event_kind(message: &str) -> EventKind {
    let Ok(v) = serde_json::from_str::<Value>(message) else {
        return EventKind::Other;
    };
    match v["type"].as_str() {
        Some("saved-views" | "task-views" | "resync") => EventKind::Views,
        _ => EventKind::Other,
    }
}

impl Core {
    /// Tell the views listener (if any).
    pub(crate) fn views_changed(&self) {
        let l = self
            .feed
            .views_listener
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(l) = l {
            l.on_saved_views_changed();
        }
    }

    fn events_stopped(stop: &AtomicBool) -> bool {
        stop.load(Ordering::SeqCst)
    }
}

fn set_read_timeout(s: &WebSocket<Stream>, t: Option<Duration>) {
    let tcp = match s.get_ref() {
        Stream::Plain(t) => t,
        Stream::Tls(t) => t.get_ref(),
    };
    tcp.set_read_timeout(t).ok();
}

fn would_block(e: &nv_sync::tungstenite::Error) -> bool {
    matches!(e, nv_sync::tungstenite::Error::Io(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut))
}

/// How a connection ended.
enum Ended {
    /// Stopped by `stop_server_events` (or the core went away).
    Stopped,
    /// Closed by the server with this code, or dropped (1006).
    Closed(u16),
}

/// Read one connection until it ends, telling the listener about view events.
fn read_events(core: &Weak<Core>, stop: &AtomicBool, mut socket: WebSocket<Stream>) -> Ended {
    set_read_timeout(&socket, Some(POLL));
    let mut pending: Option<Instant> = None;
    loop {
        if Core::events_stopped(stop) {
            let _ = socket.close(None);
            let _ = socket.flush();
            return Ended::Stopped;
        }
        if pending.is_some_and(|at| at.elapsed() >= DEBOUNCE) {
            pending = None;
            match core.upgrade() {
                Some(c) => c.views_changed(),
                None => return Ended::Stopped,
            }
        }
        match socket.read() {
            Ok(WsMessage::Text(t)) => {
                if event_kind(t.as_str()) == EventKind::Views {
                    pending.get_or_insert_with(Instant::now);
                }
            }
            Ok(WsMessage::Close(frame)) => {
                let _ = socket.flush();
                return Ended::Closed(
                    frame
                        .map(|f| u16::from(f.code))
                        .unwrap_or(u16::from(CloseCode::Status)),
                );
            }
            Ok(_) => {}
            Err(e) if would_block(&e) => {}
            Err(_) => return Ended::Closed(u16::from(CloseCode::Abnormal)),
        }
    }
}

/// Wait `d`, waking early when stopped. True when stopped.
fn pause(stop: &AtomicBool, d: Duration) -> bool {
    let until = Instant::now() + d;
    while Instant::now() < until {
        if Core::events_stopped(stop) {
            return true;
        }
        std::thread::sleep(POLL.min(until.saturating_duration_since(Instant::now())));
    }
    Core::events_stopped(stop)
}

/// The events thread: connect, read, reconnect until stopped, signed out or refused (4403).
fn run_events(core: Weak<Core>, stop: Arc<AtomicBool>) {
    let mut failures: u32 = 0;
    let mut connected_before = false;
    let mut rejected: Option<String> = None;
    loop {
        if Core::events_stopped(&stop) {
            return;
        }
        let Some(c) = core.upgrade() else { return };
        let api = c.api.clone();
        let backoff = c.backoff();
        drop(c);
        let token = match rejected.take() {
            Some(old) => api.access_token_replacing(&old),
            None => api.access_token(),
        };
        let token = match token {
            Ok(t) => t,
            Err(ApiError::SignedOut) => return,
            Err(_) => {
                if pause(&stop, backoff.delay(failures)) {
                    return;
                }
                failures = failures.saturating_add(1);
                continue;
            }
        };
        match open_socket(&api.events_url(), &token) {
            Ok(socket) => {
                failures = 0;
                if connected_before {
                    // Events may have been missed while it was down.
                    match core.upgrade() {
                        Some(c) => c.views_changed(),
                        None => return,
                    }
                }
                connected_before = true;
                match read_events(&core, &stop, socket) {
                    Ended::Stopped => return,
                    // Access token lapsed: a fresh one, then again at once.
                    Ended::Closed(4401) => {
                        rejected = Some(token);
                        continue;
                    }
                    // Not allowed (email not verified): don't keep knocking.
                    Ended::Closed(4403) => return,
                    Ended::Closed(_) => {}
                }
            }
            Err(ConnectError::Refused(401)) => {
                rejected = Some(token);
            }
            Err(ConnectError::Refused(403)) | Err(ConnectError::Url(_)) => return,
            Err(_) => {}
        }
        if pause(&stop, backoff.delay(failures)) {
            return;
        }
        failures = failures.saturating_add(1);
    }
}

#[uniffi::export]
impl Core {
    /// Hear when saved task views change (`SavedViewsListener`); none stops telling.
    pub fn set_saved_views_listener(&self, listener: Option<Arc<dyn SavedViewsListener>>) {
        *self
            .feed
            .views_listener
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = listener;
    }

    /// One message from the server's events socket (JSON, as server/events.ts sends it). A
    /// `saved-views`, `task-views` or `resync` message tells the `SavedViewsListener` and
    /// answers true; anything else answers false.
    pub fn handle_server_event(&self, message_json: String) -> bool {
        if event_kind(&message_json) != EventKind::Views {
            return false;
        }
        self.views_changed();
        true
    }

    /// Open the server's events socket on a background thread and keep it open (see the module
    /// doc), telling the `SavedViewsListener` about view changes. Call after sign-in; again
    /// after a `stop_server_events` or a sign-out. A second call while it runs does nothing.
    pub fn start_server_events(self: Arc<Self>) {
        let mut slot = self.feed.events.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(stop) = slot.as_ref() {
            if !stop.load(Ordering::SeqCst) {
                return;
            }
        }
        let stop = Arc::new(AtomicBool::new(false));
        *slot = Some(stop.clone());
        let core = Arc::downgrade(&self);
        let _ = std::thread::Builder::new()
            .name("nv-events".into())
            .spawn(move || {
                run_events(core, stop.clone());
                // Ended on its own (signed out, refused): a later start opens it again.
                stop.store(true, Ordering::SeqCst);
            });
    }

    /// Close the events socket (at once; the thread ends on its own).
    pub fn stop_server_events(&self) {
        if let Some(stop) = self
            .feed
            .events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            stop.store(true, Ordering::SeqCst);
        }
    }

    /// Whether the events socket was started and not stopped. It may still be (re)connecting.
    pub fn server_events_running(&self) -> bool {
        self.feed
            .events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|s| !s.load(Ordering::SeqCst))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_events_are_recognised() {
        assert_eq!(event_kind(r#"{"type":"saved-views"}"#), EventKind::Views);
        assert_eq!(
            event_kind(r#"{"type":"task-views","workspaceId":"w1","seq":4}"#),
            EventKind::Views
        );
        assert_eq!(event_kind(r#"{"type":"resync"}"#), EventKind::Views);
        assert_eq!(
            event_kind(r#"{"type":"hello","boot":"b","seq":1}"#),
            EventKind::Other
        );
        assert_eq!(event_kind(r#"{"type":"tasks"}"#), EventKind::Other);
        assert_eq!(event_kind("not json"), EventKind::Other);
    }
}
