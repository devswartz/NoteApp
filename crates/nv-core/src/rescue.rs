//! The one-time rescue of the old apps' unsynced page edits (final-release-plan §6.1 R2, §6.2).
//!
//! The old web-view apps (Capacitor on iOS, Tauri on Mac and Windows) kept every page they had
//! open as Yjs updates in IndexedDB (y-indexeddb, `noteapp-page-<pageId>`). Edits made offline
//! that never reconnected before the update to the native app sit only there. The apps read
//! those databases once (a hidden web view under the old origin) and hand each page's updates to
//! `apply_rescued_updates`, which queues them like a normal offline edit: kept in the store's
//! outbox and sent the next time the page is live (`flush_page_edits`, or opening it). Yjs
//! merges, so whatever the server already has is a no-op.

use nv_api::ApiError;
use nv_model::yrs::updates::decoder::Decode;
use nv_model::yrs::updates::encoder::Encode;
use nv_model::yrs::{ReadTxn, StateVector, Transact, Update};

use crate::{Core, CoreError};

/// What `apply_rescued_updates` did with one page's rescued updates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum RescueOutcome {
    /// Kept in the outbox and sent when the page is next live (`flush_page_edits`). The old copy
    /// can be deleted.
    Queued,
    /// This device's stored copy of the page already has everything in it (the server has it,
    /// or it is queued already). The old copy can be deleted.
    AlreadySynced,
    /// The page is gone or no longer this account's: deleted, in the Trash, or the server
    /// refuses it (403/404). Skipped; the old copy can be deleted.
    Gone,
    /// The page is locked (the old apps never kept locked pages, so this is a leftover). Skipped;
    /// the old copy can be deleted.
    Locked,
    /// The bytes are not Yjs updates. Skipped; the old copy can be deleted.
    Invalid,
    /// Not decided yet: the server couldn't be reached, or the page is the account's but no
    /// stored tree shows it yet (sync first). Keep the old copy and try again later.
    RetryLater,
}

impl RescueOutcome {
    /// Whether the old copy may be deleted now (everything but `RetryLater`).
    pub fn settled(self) -> bool {
        self != RescueOutcome::RetryLater
    }
}

#[uniffi::export]
impl Core {
    /// Apply one page's rescued Yjs updates (v1, as y-indexeddb keeps them, oldest first) from
    /// the old app, queued offline-first like a normal edit. Call after a sync, so the stored
    /// trees are current; then `flush_page_edits` for each `Queued` page (or let the next sync's
    /// `queued_pages` do it). Asks the server only about a page no stored tree shows. Without a
    /// store, `RetryLater`. `SignedOut` when the session is over.
    pub fn apply_rescued_updates(
        &self,
        page_id: String,
        updates: Vec<Vec<u8>>,
    ) -> Result<RescueOutcome, CoreError> {
        let Some(store) = self.store.clone() else {
            return Ok(RescueOutcome::RetryLater);
        };
        let valid: Vec<Update> = updates
            .iter()
            .filter_map(|u| Update::decode_v1(u).ok())
            .collect();
        if valid.is_empty() || page_id.is_empty() {
            return Ok(RescueOutcome::Invalid);
        }
        let rescued = Update::merge_updates(valid).encode_v1();

        if store
            .workspace_of("page", &page_id)
            .ok()
            .flatten()
            .is_none()
        {
            if store
                .workspace_of("trashed_page", &page_id)
                .ok()
                .flatten()
                .is_some()
                || crate::feed::is_local_in(&store, &page_id)
            {
                return Ok(RescueOutcome::Gone);
            }
            // Not in any stored tree: ask the server whether it is still ours.
            return match self.api.page_doc(&page_id) {
                Ok(_) => Ok(RescueOutcome::RetryLater),
                Err(ApiError::SignedOut) => Err(CoreError::SignedOut),
                Err(ApiError::Http {
                    status: 403 | 404 | 410,
                    ..
                }) => Ok(RescueOutcome::Gone),
                Err(_) => Ok(RescueOutcome::RetryLater),
            };
        }
        if store.is_locked(&page_id).unwrap_or(true) {
            return Ok(RescueOutcome::Locked);
        }

        // Already in this device's copy? Then the server has it, or the outbox does.
        let stored = store.page_doc(&page_id).ok().flatten();
        let merged = stored.as_ref().and_then(|s| with_rescued(&s.doc, &rescued));
        if let Some(Merged::Unchanged) = merged {
            return Ok(RescueOutcome::AlreadySynced);
        }
        match store.queue_updates(&page_id, std::slice::from_ref(&rescued)) {
            Ok(Some(_)) => {}
            // Refused (locked meanwhile) or the store failed: keep the old copy for now.
            _ => return Ok(RescueOutcome::RetryLater),
        }
        // The stored copy shows the rescued edits too (offline reading, and a second run is a
        // no-op).
        if let Some(Merged::Changed(doc)) = merged {
            let _ = store.put_page_doc(&page_id, &doc);
        }
        Ok(RescueOutcome::Queued)
    }
}

enum Merged {
    /// The rescued updates add nothing to the stored copy.
    Unchanged,
    /// The stored copy with the rescued updates in it.
    Changed(Vec<u8>),
}

/// The stored document with the rescued update applied. None when the stored copy can't be
/// read, or the rescued update depends on something the stored copy lacks (it stays pending):
/// then it is queued without touching the stored copy.
fn with_rescued(stored: &[u8], rescued: &[u8]) -> Option<Merged> {
    let doc = nv_model::new_doc();
    doc.transact_mut()
        .apply_update(Update::decode_v1(stored).ok()?)
        .ok()?;
    let before = doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    doc.transact_mut()
        .apply_update(Update::decode_v1(rescued).ok()?)
        .ok()?;
    let txn = doc.transact();
    if txn.has_missing_updates() {
        return None;
    }
    let after = txn.encode_state_as_update_v1(&StateVector::default());
    Some(if after == before {
        Merged::Unchanged
    } else {
        Merged::Changed(after)
    })
}
