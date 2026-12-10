//! Server admin calls: whether the signed-in user runs the server, and its health and usage
//! numbers. The truth is the server: `server/routes/admin.ts` (`/admin/me`, `/admin/stats`).
//! Both answer 403 to anyone who isn't an instance admin.

use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

use crate::*;

/// GET /admin/stats as the server sends it. Every part defaults, so an older or newer server
/// with a field missing still reads.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminStats {
    pub version: String,
    pub uptime_s: u64,
    pub memory_mb: AdminMemory,
    pub db: AdminDb,
    pub sockets: AdminSockets,
    pub requests: AdminRequests,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminMemory {
    pub rss: u64,
    pub heap_used: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminDb {
    pub bytes: u64,
    pub users: u64,
    pub workspaces: u64,
    pub notebooks: u64,
    pub pages: u64,
    pub tasks_open: u64,
    pub tasks_done: u64,
    pub active_sessions: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminSockets {
    pub collab: AdminCollab,
    pub events: AdminEvents,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminCollab {
    pub open_pages: u64,
    pub connections: u64,
    pub sync: AdminSync,
}

/// Totals since the server started.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminSync {
    pub updates: u64,
    pub update_bytes: u64,
    pub apply_ms_total: f64,
    pub apply_ms_max: f64,
    pub saves: u64,
    pub save_ms_total: f64,
    pub save_ms_max: f64,
    pub doc_bytes_max: u64,
    pub position_migrations_cleared: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminEvents {
    pub users: u64,
    pub sockets: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminRequests {
    /// ISO instant the counters started.
    pub since: String,
    pub total: u64,
    pub health_checks: u64,
    /// "2xx", "3xx", "4xx", "5xx" to a count.
    pub by_status: BTreeMap<String, u64>,
    pub latency_ms: AdminLatency,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminLatency {
    pub p50: u64,
    pub p95: u64,
    pub p99: u64,
    pub samples: u64,
}

impl Client {
    /// Whether the signed-in user is an admin of this server (GET /admin/me; 403 means no).
    pub fn is_server_admin(&self) -> Result<bool, ApiError> {
        match self.call::<Value>("GET", "/admin/me", None) {
            Ok(v) => Ok(v["admin"].as_bool().unwrap_or(false)),
            Err(ApiError::Http { status: 403, .. }) => Ok(false),
            Err(e) => Err(e),
        }
    }

    /// The server's health and usage numbers (GET /admin/stats; admins only, else 403).
    pub fn admin_stats(&self) -> Result<AdminStats, ApiError> {
        self.call("GET", "/admin/stats", None)
    }
}
