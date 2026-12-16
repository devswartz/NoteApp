# Core fix: 4403 on a page made offline (data loss)

Branch `rewrite/core-4403-fix`, cut from `rewrite/native`. Found by the Android offline worker
(`rewrite/offline-android`, docs/rewrite/status/notes/offline-android.md, "Race on reconnect").

## The bug

A page created offline (`queue_create_page`, id still local) and open in the editor reconnected on
its own backoff. If it reached the server before the app synced, the server answered 4403 (it
doesn't know the local id), and the core's `Relay` called `forget_page`: the page's stored copy and
its unsent edits were deleted.

Reproduced first by `tests/live.rs::a_page_made_offline_is_not_connected_and_keeps_its_edits`
(stand-in server answering 4403): it failed before the fix ("timed out waiting for the edit to be
kept": the edit was dropped by the 4403).

## The fix (additive API only)

- **nv-sync**: `LiveDoc::start_held(url, doc, session, listener, options, hold)` with a new
  `Hold` trait (any `Fn() -> bool + Send + Sync` is one). While `hold.held()` is true no connection
  is tried; it reports `Reconnecting { code: None, reason: HELD_REASON }` once and asks again every
  `HOLD_POLL` (500 ms); local edits are kept (outbox) as when offline; `close()` returns at once.
  `start`, `start_connected`, `connect` and `Options` are unchanged.
- **nv-core `open_live_page`**: a page whose id is local when opened (`is_local_node`) is started
  held, for good: after `on_ids_remapped` its local id is stale (it would still get 4403), so the
  app closes it and opens it again under the server's id. The remap already moves the stored copy
  and the queued edits to the server's id. Apps see `LiveStatus::Reconnecting` (code none,
  reason "waiting: the page isn't on the server yet").
- **nv-core `Relay`**: a 4403 on a local node (local when opened, or its create still queued)
  keeps the stored copy and the queued edits, and doesn't set `forbidden`. The status still reaches
  the listener as `Ended { NoAccess }` (no new enum variant, so apps' exhaustive matches are
  unaffected); with the hold this path should no longer be reachable from `open_live_page`.
- `is_local_node` now uses a shared `feed::is_local_in(store, id)`; no signature changes, no new
  fields on uniffi records. `LiveEnd::NoAccess` and `open_live_page` docs updated.

The Android app guard (closing local pages on the network callback) can go once apps use this
core. Not changed: `open_page` (the older blocking open) on a local id still fails at the socket
(403 -> error) before anything is stored or forgotten, so no data loss there; `flush_page_edits`
already refused local pages.

## Caveat (unchanged behaviour)

Edits made on a still-open local page *after* the remap are queued under the old local id (its
`StoreOutbox` keeps the id it was opened with) and are not sent until the app reopens the page;
apps should close and reopen on `on_ids_remapped`, as the Android app does.

## Tests

- nv-core `tests/live.rs`: `a_page_made_offline_is_not_connected_and_keeps_its_edits` (0
  connections, no end, edits and stored copy kept across close and reopen).
- nv-core unit `client::tests::a_4403_on_a_page_made_offline_keeps_its_copy_and_edits`.
- nv-sync `tests/sync.rs`: `a_held_live_doc_keeps_edits_and_connects_only_once_released`,
  `close_returns_promptly_while_held`.
- Locally: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --all-features
  --locked -D warnings`, `cargo test -p nv-core -p nv-sync` all pass. CI: see the report.
