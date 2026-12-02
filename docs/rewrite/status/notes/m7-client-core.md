# M7 client core: local-first sync against the change feed

Status: **built and tested in Rust (nv-store, nv-sync); not wired into nv-core or the apps yet.**
Server side: `docs/rewrite/status/notes/m7-server.md` on `feat/m7-change-log` (migration
`025-change-feed.sql`, `GET /api/workspaces/:id/changes`). Everything here is additive: no existing
public function changed its signature or behaviour.

## What is in the crates

### nv-store (schema 4)

New tables (upgrade step `upgrade_to_4`; older databases are upgraded in place):

- `feed(workspace_id PK, cursor, synced_at)`: the per-workspace cursor.
- `tree_ops(seq, workspace_id, kind, node_id, op JSON, queued_at)`: notebook / section / page
  changes made offline.

New API (`crates/nv-store/src/feed.rs`):

| Call | What |
|---|---|
| `ChangesPage`, `ChangeEntry`, `ChangeKind`, `ChangeOp` | the feed's wire types (serde, camelCase; unknown kinds/ops parse as `Other` and are ignored) |
| `feed_cursor(ws)`, `feed_synced_at(ws)`, `reset_feed(ws)` | the cursor |
| `apply_changes(ws, &ChangesPage) -> Applied` | applies one page **and** stores its cursor in one transaction |
| `resync_workspace(ws, &Tree, &[Task], cursor)` | full replace of tree + tasks + cursor, one transaction |
| `forget_workspace(ws)` | 404 from the feed: deletes the workspace's rows, docs, queued edits/ops, cursor |
| `put_notebook`, `put_section(ws, ..)`, `put_page_meta(ws, ..)`, `remove_node(kind, id)` | single-node writes, for optimistic local apply and push answers |
| `NodeKind`, `TreeOp {Create{body}, Update{patch}, Move{body}, Delete}`, `QueuedTreeOp` | queued tree changes; bodies are the REST request bodies |
| `queue_tree_op`, `tree_ops`, `unqueue_tree_op` | the tree-op queue (a change to a locked page is refused) |
| `remap_id(local, server)` | a node created offline got the server's id: rewrites nodes, children, queued tree/task ops, tasks, page doc and outbox |

Apply rules: upsert replaces the row (keeps its list position; new rows go last); a page upsert with
`locked: true` drops its doc, queued edits and queued task ops and redacts its tasks (same as
`mark_page_locked`); a page upsert also removes a `trashed_page` row (restored). Remove of a notebook
or section removes sub-sections, pages and their stored docs (queued page edits stay, as `put_tree`
does). **An entry for a record with a queued local change is skipped** (`Applied::pending`): local
wins until sent; the send makes a newer entry.

### nv-sync (`crates/nv-sync/src/feed.rs`)

- `trait FeedServer` (the HTTP calls; the Core implements it on `nv_api::Client`): `has_feed`,
  `changes(ws, since, limit)`, `tree(ws)`, `tasks(ws)`, `send_task_op(ws, task_id, &TaskOp)`,
  `send_tree_op(&QueuedTreeOp) -> SentNode`. Errors are `FeedError`: `Offline` (network, 5xx, 429),
  `CursorGone(code)` (410), `CursorInvalid` (400 `cursor_invalid`), `NotFound` (404), `Refused`
  (other 4xx on a write), `SignedOut`, `Other`.
- `FeedSync::new(Arc<Store>, server)` (`with_limit`, `with_max_pages`), one sync at a time:
  - `sync(ws)`: **push** (tree ops, then task ops, oldest first; stops at `Offline` and returns
    `Err(Offline)`; drops refused ones, deletes a refused create locally, and resyncs that
    workspace), then **pull**: no cursor → bootstrap (`since=head` → `/tree` + `/tasks` →
    `resync_workspace` with the head cursor) → loop `changes` while `hasMore`.
    `reconcile`, 410 and 400 → bootstrap again (max 2 per sync); 404 → `forget_workspace`.
    No feed on the server → full refetch every time (`SyncReport::legacy`).
  - `pull(ws)` (no push), `resync(ws)` (forced full refetch), `push()` (all workspaces),
    `queue_tree_op(..)`, `recheck_features()`.
  - `SyncReport`: `push` (sent, refused, waiting, remapped ids), `applied` (counts,
    `tree_changed`, `tasks_changed`, `pages`, `locked_pages`, `removed_pages`), `resynced`,
    `forgotten`, `legacy`, `queued_pages` (pages with queued Yjs edits; see below), and
    `tree_changed()` / `tasks_changed()` helpers.

Tests: `crates/nv-sync/tests/feed.rs` (12, a fake server with coalesced entries, global positions,
epoch, floor, `reconcile` on access changes, server-chosen ids, offline/refuse/not-member switches):
bootstrap order (head before the fetch), incremental pull, `hasMore` paging, section/notebook
cascade + doc drop, locked page entry, 410 too-old and epoch change, reconcile, 404 forget, offline
tree + task edits pushed on reconnect with id remapping across later ops, queued change beating the
feed until sent, refused change → resync, server without the feed, queued page edits reported. Store
tests (3 new) for cursor persistence across reopen, unknown kinds, trash restore, clear, locked-page
refusal and remap. `cargo test --workspace`, `cargo fmt --check`, `cargo clippy --workspace
--all-targets -D warnings` pass locally.

## What nv-core (uniffi) must do next

1. **nv-api**: add `features()` (`GET /api/health` `features`), `changes(ws, since, limit) ->
   ChangesPage` (reuse `nv_store::ChangesPage` or move the types into nv-api and re-export from
   nv-store; the serde shape is the same), and map 410 to a distinct error (`ApiError::Http` with
   `code` `cursor_too_old` / `epoch_changed` already carries it).
2. **Implement `FeedServer` on the Core's client**: map `ApiError::Network` and 5xx/429 →
   `Offline`, 410 → `CursorGone(code)`, 400 `cursor_invalid` → `CursorInvalid`, 404 → `NotFound`
   (for a task delete, 404 → `Ok(SentTask::Deleted)` as `send_op` does today), `SignedOut`, other 4xx
   → `Refused`. `send_tree_op` maps `(kind, op)` to the existing tree calls (create notebook /
   section / page, rename, move, delete) and returns the created/updated node.
3. **One owner for the task queue.** `nv-core/src/tasks.rs` `send_queued` already replays `task_ops`
   under `tasks.order`. Either route it through `FeedSync::push` (preferred: one ordered push of
   tree then task ops, with id remapping) under the same lock, or keep it and never call
   `FeedSync::push` concurrently. Two senders would double-send (creates are idempotent by id,
   PATCHes mostly are, but ordering would break).
4. **Expose to the apps** (uniffi, additive):
   - `sync_workspace(ws) -> SyncSummary { tree_changed, tasks_changed, pages, locked_pages,
     removed_pages, resynced, forgotten, waiting, refused: Vec<String>, offline: bool }` — call on
     launch, foreground, reconnect, pull-to-refresh and a timer (there is no push nudge yet; 30–60 s
     while foregrounded is a reasonable start). `offline` instead of an error for `Err(Offline)`.
   - `resync_workspace(ws)` for "refresh everything", and after unlock/relock of locked pages
     (server note item 7: those change task redaction without a feed entry).
   - Tree writes offline: `create_notebook/section/page`, `rename_*`, `move_*`, `delete_*` that, when
     offline (or ops are queued), apply locally (`put_*` / `remove_node`) with a local UUID and
     `queue_tree_op`, exactly like `task_write` does for tasks. Screens read from the store.
   - An event/callback `on_ids_remapped(Vec<(local, server)>)` so an app holding a local page id
     (an open page, a selection) can switch to the server id.
   - Locked pages arriving in `locked_pages` must be closed if open (their doc was dropped).
5. **Page edits queued offline**: `SyncReport::queued_pages` lists pages whose Yjs edits are in the
   outbox. For each one not open, the Core should start a short `LiveDoc` with
   `Options::restored = store.queued_updates(page)` and close it once `unconfirmed() == 0` (or on
   4403/404: `forget_page`). A page created offline must be remapped before this (push runs first).
6. Overlay: after a `resync` while ops are still queued (only possible when push stopped offline
   mid-way and a later `pull`/`resync` was called explicitly), call `overlay_queued(ws)` as today.

## Open questions

1. **Server-side ids for tree creates.** The server picks notebook/section/page ids (tasks accept the
   client's). Offline creates therefore use a local UUID and `remap_id` after the push. If the server
   accepted a client id (as for tasks), remapping would go away and retries would be idempotent; today
   a create that reaches the server but whose answer is lost is **duplicated** on retry. Recommend a
   server change: accept an optional `id` (UUID) on POST notebook/section/page, return the existing
   record on a same-user retry. Worth doing before shipping offline tree creates.
2. **Conflict policy** is last-writer-wins per record at the server (as REST today), with the local
   queued change shadowing the feed until sent. Field-level merge (e.g. title vs move of the same
   page) is not attempted. OK for M7?
3. **Removed pages**: a feed `remove` can't tell Trash from purge, so the stored doc is dropped and no
   `trashed_page` row is added (the Trash list is only fresh after a full fetch). Queued Yjs edits for
   such a page stay until the live sync settles them.
4. **Task ordering vs tree ordering**: push sends all tree ops before all task ops. A sequence like
   "delete task, then delete its page" is fine; "create task on page, then move page" is fine. A
   strict global order would need one combined queue; not needed for the current UI.
5. **`POST /task-ops`** (CHANGELOG-SYNC step 5) is not on the server yet; task ops go over today's
   REST calls via `FeedServer::send_task_op`. When it lands only the Core's `FeedServer` impl changes.
6. **Timer cadence / battery**: no push nudge yet (`?feed=1` on `/api/events`, step 4). Until then the
   apps poll; the Core could also trigger `sync_workspace` on any `/api/events` message it already
   receives.
7. Feed types live in nv-store because nv-api was out of this change's scope; moving them to nv-api
   (with a re-export) is a mechanical follow-up for whoever owns nv-api.
