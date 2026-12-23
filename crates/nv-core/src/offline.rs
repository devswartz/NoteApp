//! Offline-first support (docs/rewrite/status/offline-audit.md):
//!
//! - **Token rotation.** The server rotates the refresh token on every refresh and revokes the
//!   sign-in when an old one is reused later, so the app must keep the newest at once: a
//!   `TokenListener` hears every new refresh token the moment it arrives, also when a live page
//!   refreshes the session on its own thread.
//! - **Launch without the network.** `resume_offline` takes the kept sign-in without asking the
//!   server, so the app can show its stored notes at once; `resume_session` then checks it in the
//!   background and says *why* it failed: only `SignedOut` means the token is gone.
//! - **The device's network.** `set_network_reachable(false)` makes every request one short try.
//! - **Pages offline.** A live page starts from its stored copy and is saved as it changes
//!   (`client.rs`, `PageSaver`); `prefetch_pages` stores pages never opened on this device.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use nv_api::ApiError;
use nv_model::yrs::updates::decoder::Decode;
use nv_model::yrs::{ReadTxn, StateVector, Transact, Update};
use nv_store::Store;

use crate::{Core, CoreError, SignedIn, User};

/// Hears every new refresh token (see `Core::set_token_listener`).
#[uniffi::export(with_foreign)]
pub trait TokenListener: Send + Sync {
    /// The refresh token changed: keep this one (the old one stops working soon). Called on the
    /// thread that refreshed, possibly a live page's: write it to the keychain and return; don't
    /// call the core from here.
    fn on_token_rotated(&self, refresh_token: String);
}

/// How `resume_session` went.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum ResumeOutcome {
    /// Signed in again; the newest refresh token is in `signed_in` (and was told to the
    /// `TokenListener`).
    Restored { signed_in: SignedIn },
    /// The server rejected the refresh token (401 on /auth/refresh): the sign-in is over. The
    /// only outcome that should delete the kept token.
    SignedOut,
    /// The server couldn't be reached: no network, a timeout, DNS/TLS, a captive portal, or a
    /// 5xx/408/429. Keep the token, work from the store, try again later.
    Offline { message: String },
    /// Some other answer (e.g. a 403 from a proxy or filter). Keep the token too.
    Failed {
        status: Option<u16>,
        message: String,
    },
}

/// What `prefetch_pages` did.
#[derive(Debug, Clone, Default, PartialEq, uniffi::Record)]
pub struct PrefetchReport {
    /// Page documents downloaded and stored now.
    pub fetched: u32,
    /// Pages whose stored copy was already up to date (or that can't be stored: locked, made
    /// offline).
    pub up_to_date: u32,
    /// Pages left for a later run (the page or byte cap was reached, or the network went).
    pub remaining: u32,
    /// Stopped because the server couldn't be reached.
    pub offline: bool,
}

/// At most this many bytes of page documents are downloaded per `prefetch_pages` run.
const PREFETCH_MAX_BYTES: usize = 48 * 1024 * 1024;

/// A live page's stored copy is written at most this often while it changes (and once more
/// shortly after the last change).
const SAVE_EVERY: Duration = Duration::from_millis(1000);

#[uniffi::export]
impl Core {
    /// Hear every new refresh token the moment it arrives (sign-in, restore, every refresh,
    /// including a live page's on its own thread). Replaces the previous listener.
    pub fn set_token_listener(&self, listener: Arc<dyn TokenListener>) {
        let f: nv_api::OnRotated = Arc::new(move |t: &str| listener.on_token_rotated(t.into()));
        self.api.set_on_rotated(Some(f));
    }

    pub fn clear_token_listener(&self) {
        self.api.set_on_rotated(None);
    }

    /// Take a kept sign-in without the network, to open the app from the store at once: the
    /// refresh token from the keychain and the user as last seen on this device. Nothing is
    /// checked here; local-first calls work at once, and the first call that needs the server
    /// refreshes the session. Follow with `resume_session` in the background. A session this
    /// core already holds is kept.
    pub fn resume_offline(&self, refresh_token: String, user: User) {
        let user = nv_api::User {
            id: user.id,
            email: user.email,
            name: user.name,
            color: user.color,
            email_verified: user.email_verified,
        };
        // Before the session is there: nothing of another user kept here is shown, or sent as this one.
        if self.api.session_refresh_token().is_none() {
            if let Some(store) = &self.store {
                let _ = store.set_account(&user.id);
            }
        }
        self.api.resume_unchecked(&refresh_token, user);
    }

    /// `restore_session`, telling a rejected token (`SignedOut`) apart from not reaching the
    /// server (`Offline`) and other answers (`Failed`). Never throws. With a newer token already
    /// held (a live page refreshed meanwhile) that one is used. Times out after about 15 s
    /// (8 s while the network is unreachable).
    pub fn resume_session(&self, refresh_token: String) -> ResumeOutcome {
        // A token already held (`resume_offline`, or a live page refreshed meanwhile) is refreshed
        // under the client's lock, so a rotation racing this one can't make it spend an old token.
        let res = if self.api.session_refresh_token().is_some() {
            self.api.refresh()
        } else {
            self.api.restore(&refresh_token)
        };
        match res {
            Ok(s) => ResumeOutcome::Restored {
                signed_in: self.signed_in(s),
            },
            Err(ApiError::SignedOut) => ResumeOutcome::SignedOut,
            Err(ApiError::Network(message)) => ResumeOutcome::Offline { message },
            // An HTML page where JSON was expected: a captive portal or a proxy.
            Err(ApiError::Decode(message)) => ResumeOutcome::Offline { message },
            Err(ApiError::Http {
                status, message, ..
            }) if status >= 500 || status == 408 || status == 429 => {
                ResumeOutcome::Offline { message }
            }
            Err(ApiError::Http {
                status, message, ..
            }) => ResumeOutcome::Failed {
                status: Some(status),
                message,
            },
        }
    }

    /// Tell the core whether the device has a network path (Apple `NWPathMonitor`, Windows
    /// `NetworkInformation`). While false every request is one try with an 8 s limit (no
    /// retries), and opening a page never waits on the server. True by default.
    pub fn set_network_reachable(&self, reachable: bool) {
        self.api.set_reachable(reachable);
    }

    /// Download and store the documents of a workspace's pages, so they open offline even if
    /// never opened on this device. `first`: page ids to take first (recent and favourite
    /// pages); then the others, most recently changed first. Skips locked pages, pages made
    /// offline, and pages whose stored copy is newer than the tree's `updated_at`. At most
    /// `max_pages` downloads (0: no limit) and about 48 MB per run. Merges with a stored copy
    /// (nothing stored is lost). Stops at the first network error (`offline`). Blocks: run it
    /// in the background after a sync, never on the queue that opens pages.
    pub fn prefetch_pages(
        &self,
        workspace_id: String,
        first: Vec<String>,
        max_pages: u32,
    ) -> Result<PrefetchReport, CoreError> {
        let mut report = PrefetchReport::default();
        let Some(store) = self.store.clone() else {
            return Ok(report);
        };
        let Some(tree) = store.tree(&workspace_id).ok().flatten() else {
            return Ok(report);
        };
        let mut pages: Vec<&nv_api::PageMeta> = tree.pages.iter().filter(|p| !p.locked).collect();
        pages.sort_by(|a, b| {
            let rank = |id: &str| first.iter().position(|f| f == id).unwrap_or(usize::MAX);
            rank(&a.id)
                .cmp(&rank(&b.id))
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        let mut todo = Vec::new();
        for p in pages {
            let stored = store.page_doc(&p.id).ok().flatten();
            let fresh = stored.as_ref().is_some_and(|d| {
                iso_ms(&p.updated_at).is_some_and(|changed| d.stored_at >= changed)
            });
            if fresh || crate::feed::is_local_in(&store, &p.id) {
                report.up_to_date += 1;
            } else {
                todo.push((p.id.clone(), stored.map(|d| d.doc)));
            }
        }
        let mut bytes = 0usize;
        let total = todo.len();
        for (i, (page_id, stored)) in todo.into_iter().enumerate() {
            if (max_pages > 0 && report.fetched >= max_pages) || bytes >= PREFETCH_MAX_BYTES {
                report.remaining = (total - i) as u32;
                break;
            }
            match self.api.page_doc(&page_id) {
                Ok(doc) => {
                    bytes += doc.len();
                    let doc = match stored {
                        Some(s) => merge_updates(&s, &doc).unwrap_or(doc),
                        None => doc,
                    };
                    let _ = store.put_page_doc(&page_id, &doc);
                    report.fetched += 1;
                }
                Err(ApiError::SignedOut) => return Err(CoreError::SignedOut),
                Err(ApiError::Network(_)) => {
                    report.offline = true;
                    report.remaining = (total - i) as u32;
                    break;
                }
                // Gone, locked meanwhile, no access: the next sync's tree says so.
                Err(_) => report.up_to_date += 1,
            }
        }
        Ok(report)
    }
}

/// Two Yjs updates as one (the stored copy and the server's).
pub(crate) fn merge_updates(a: &[u8], b: &[u8]) -> Option<Vec<u8>> {
    let doc = nv_model::new_doc();
    {
        let mut txn = doc.transact_mut();
        txn.apply_update(Update::decode_v1(a).ok()?).ok()?;
        txn.apply_update(Update::decode_v1(b).ok()?).ok()?;
    }
    let txn = doc.transact();
    Some(txn.encode_state_as_update_v1(&StateVector::default()))
}

/// Milliseconds since the epoch of an ISO 8601 UTC time as the server writes it
/// (`2026-12-07T10:20:30.123Z`; fraction and `Z` optional). None when it isn't one.
pub(crate) fn iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (hh, mm, ss) = (num(11..13)?, num(14..16)?, num(17..19)?);
    let mut ms = 0;
    if b.get(19) == Some(&b'.') {
        for (i, c) in b[20..].iter().take(3).enumerate() {
            if !c.is_ascii_digit() {
                break;
            }
            ms += i64::from(c - b'0') * [100, 10, 1][i];
        }
    }
    // Days from 1970-01-01 (Howard Hinnant's days_from_civil).
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 24 + hh) * 60 + mm) * 60_000 + ss * 1000 + ms)
}

/// Keeps a live page's stored copy current: `touch` on every change (remote or local) writes
/// the whole document at most once a second, and once more just after the last change. Never
/// for a page whose access ended (`forbidden`); the store refuses locked pages itself.
pub(crate) struct PageSaver {
    pub(crate) page_id: String,
    pub(crate) doc: nv_model::yrs::Doc,
    pub(crate) store: Arc<Store>,
    pub(crate) forbidden: Arc<AtomicBool>,
    state: Mutex<SaverState>,
}

#[derive(Default)]
struct SaverState {
    last: Option<Instant>,
    /// A trailing save is waiting on its own thread.
    scheduled: bool,
}

impl PageSaver {
    pub(crate) fn new(
        page_id: &str,
        doc: nv_model::yrs::Doc,
        store: Arc<Store>,
        forbidden: Arc<AtomicBool>,
    ) -> Arc<PageSaver> {
        Arc::new(PageSaver {
            page_id: page_id.to_string(),
            doc,
            store,
            forbidden,
            state: Mutex::default(),
        })
    }

    /// The document changed. Must not be called inside a transaction on `doc`.
    pub(crate) fn touch(self: &Arc<Self>) {
        if self.forbidden.load(Ordering::SeqCst) {
            return;
        }
        let wait = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if st.scheduled {
                return;
            }
            let now = Instant::now();
            match st.last {
                Some(t) if now.duration_since(t) < SAVE_EVERY => {
                    st.scheduled = true;
                    Some(SAVE_EVERY - now.duration_since(t))
                }
                _ => {
                    st.last = Some(now);
                    None
                }
            }
        };
        match wait {
            None => self.save_now(),
            Some(wait) => {
                let me = self.clone();
                let spawned = std::thread::Builder::new()
                    .name("nv-core-save".into())
                    .spawn(move || {
                        std::thread::sleep(wait);
                        {
                            let mut st = me.state.lock().unwrap_or_else(|e| e.into_inner());
                            st.scheduled = false;
                            st.last = Some(Instant::now());
                        }
                        me.save_now();
                    });
                if spawned.is_err() {
                    self.state
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .scheduled = false;
                    self.save_now();
                }
            }
        }
    }

    /// Write the document now (unless access ended).
    pub(crate) fn save_now(&self) {
        if self.forbidden.load(Ordering::SeqCst) {
            return;
        }
        let txn = self.doc.transact();
        let update = txn.encode_state_as_update_v1(&StateVector::default());
        drop(txn);
        let _ = self.store.put_page_doc(&self.page_id, &update);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_times_read_as_epoch_milliseconds() {
        assert_eq!(iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_ms("2000-03-01T00:00:00.5Z"), Some(951_868_800_500));
        assert_eq!(iso_ms("2026-12-07T10:20:30.123Z"), Some(1_796_638_830_123));
        assert_eq!(iso_ms("yesterday"), None);
    }
}
