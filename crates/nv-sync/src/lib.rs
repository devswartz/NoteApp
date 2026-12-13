//! Live page sync (docs/ARCHITECTURE.md 3.5): yrs documents over today's y-websocket protocol
//! (server/collab.ts), with awareness for presence. Nothing changes on the wire, so native and
//! web clients edit the same pages live.
//!
//! `protocol` is the message logic without I/O; `live` runs it over a socket on its own thread.
//! `feed` is the local-first sync of tree and tasks (M7) against the server's change feed.

pub mod feed;
pub mod live;
pub mod protocol;

pub use feed::{
    apply_placed, AccountReport, FeedError, FeedServer, FeedSync, PushReport, SentNode, SentTask,
    SyncReport,
};
pub use live::{
    open_socket, AuthError, Backoff, ConnectError, Hold, Listener, LiveDoc, Options, Outbox,
    Session, Status, HELD_REASON, HOLD_POLL,
};
pub use protocol::{Handled, RemoteHook, RemoteHooks, SyncDoc, SyncError, REMOTE_ORIGIN};
pub use tungstenite;
pub use yrs;
