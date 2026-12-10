//! Server admin stats in the Core API: whether the signed-in user runs the server, and the
//! server's health and usage numbers (`server/routes/admin.ts`, `/admin/me` and `/admin/stats`).
//! (`server_admin_stats`; not `admin_stats`, which C# would clash with the record name.)
//! The apps show an "Admin stats" screen only when `is_server_admin` answers true.
//!
//! **Online only**: nothing is stored; offline both throw `CoreError::Network`.

use nv_api as api;

use crate::{Core, CoreError};

/// Requests answered with one class of status since the counters started.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AdminStatusCount {
    /// "2xx", "3xx", "4xx" or "5xx".
    pub status: String,
    pub count: u64,
}

/// One read of the server's numbers. Counts are now; "since start" totals run from when the
/// server process started (`requests_since`).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct AdminStats {
    /// The server's version, e.g. "1.5.13".
    pub version: String,
    pub uptime_seconds: u64,
    /// Process memory in MB (10^6 bytes).
    pub memory_rss_mb: u64,
    pub memory_heap_used_mb: u64,
    /// Database file plus its write-ahead log, in bytes.
    pub db_bytes: u64,
    pub users: u64,
    pub workspaces: u64,
    pub notebooks: u64,
    pub pages: u64,
    pub tasks_open: u64,
    pub tasks_done: u64,
    /// Signed-in devices (live refresh tokens).
    pub active_sessions: u64,
    /// Pages open for live editing, and the connections to them.
    pub collab_open_pages: u64,
    pub collab_connections: u64,
    /// People and sockets on the live events channel.
    pub event_users: u64,
    pub event_sockets: u64,
    /// Live-editing totals since start.
    pub sync_updates: u64,
    pub sync_update_bytes: u64,
    pub sync_apply_ms_total: f64,
    pub sync_apply_ms_max: f64,
    pub sync_saves: u64,
    pub sync_save_ms_total: f64,
    pub sync_save_ms_max: f64,
    pub sync_doc_bytes_max: u64,
    /// ISO instant the request counters started.
    pub requests_since: String,
    /// Requests since start, health checks not included.
    pub requests_total: u64,
    pub health_checks: u64,
    /// In order: 2xx, 3xx, 4xx, 5xx (then any other class the server sends).
    pub requests_by_status: Vec<AdminStatusCount>,
    /// Over the last 1000 requests.
    pub latency_p50_ms: u64,
    pub latency_p95_ms: u64,
    pub latency_p99_ms: u64,
    pub latency_samples: u64,
}

fn stats(s: api::AdminStats) -> AdminStats {
    let c = s.sockets.collab;
    let r = s.requests;
    AdminStats {
        version: s.version,
        uptime_seconds: s.uptime_s,
        memory_rss_mb: s.memory_mb.rss,
        memory_heap_used_mb: s.memory_mb.heap_used,
        db_bytes: s.db.bytes,
        users: s.db.users,
        workspaces: s.db.workspaces,
        notebooks: s.db.notebooks,
        pages: s.db.pages,
        tasks_open: s.db.tasks_open,
        tasks_done: s.db.tasks_done,
        active_sessions: s.db.active_sessions,
        collab_open_pages: c.open_pages,
        collab_connections: c.connections,
        event_users: s.sockets.events.users,
        event_sockets: s.sockets.events.sockets,
        sync_updates: c.sync.updates,
        sync_update_bytes: c.sync.update_bytes,
        sync_apply_ms_total: c.sync.apply_ms_total,
        sync_apply_ms_max: c.sync.apply_ms_max,
        sync_saves: c.sync.saves,
        sync_save_ms_total: c.sync.save_ms_total,
        sync_save_ms_max: c.sync.save_ms_max,
        sync_doc_bytes_max: c.sync.doc_bytes_max,
        requests_since: r.since,
        requests_total: r.total,
        health_checks: r.health_checks,
        // BTreeMap order is already 2xx, 3xx, 4xx, 5xx.
        requests_by_status: r
            .by_status
            .into_iter()
            .map(|(status, count)| AdminStatusCount { status, count })
            .collect(),
        latency_p50_ms: r.latency_ms.p50,
        latency_p95_ms: r.latency_ms.p95,
        latency_p99_ms: r.latency_ms.p99,
        latency_samples: r.latency_ms.samples,
    }
}

#[uniffi::export]
impl Core {
    /// Whether the signed-in user is an admin of this server (the first account, or one listed
    /// in the server's ADMIN_EMAILS). Show "Admin stats" only when true. Network errors throw.
    pub fn is_server_admin(&self) -> Result<bool, CoreError> {
        Ok(self.api.is_server_admin()?)
    }

    /// The server's health and usage numbers (admins only, else `Server` 403). Not stored.
    pub fn server_admin_stats(&self) -> Result<AdminStats, CoreError> {
        Ok(stats(self.api.admin_stats()?))
    }
}
