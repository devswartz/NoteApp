# Account-wide change feed in the core (branch `rewrite/change-feed-client`)

Server: PR #238 (`feat/change-feed`), contract in `docs/design/account-feed.md` there. Replaces the
per-workspace feed of #199 (closed, never released).

## What changed

- **No API change for the apps.** `sync_all()` / `resync_all()` keep their signatures and
  `AccountSyncSummary`. When `GET /api/health` lists both `"unified"` and `"feed"`, `sync_all` pushes,
  then pulls `GET /api/changes` with one cursor for the account: the first sync (and `resync_all`, a
  refused queued change, or a 410 / 400 `cursor_invalid`) bootstraps with `since=head` + `GET /tree` +
  `GET /tasks`; every later sync is just the feed. Otherwise it does exactly what it did before
  (one `/tree` + `/tasks` on unified servers, the per-workspace loop on older ones).
- `nv-store`: `FeedPage` / `FeedEntry` / `FeedKind`, `apply_account_changes` (page + cursor in one
  transaction; workspace `remove` forgets everything stored for it; workspace `upsert` stores the
  workspace and `isDefault`; notebook entries keep `myRole` / `onlyMe` in the workspace extras;
  queued local changes still win), `account_cursor`, `set_account_cursor`, `reset_account_feed`,
  `account_synced_at`. Kept in `meta`: no schema change. `clear()` drops them.
- `nv-sync`: `FeedServer::has_account_feed` / `account_changes` (default: not supported, so other
  implementations are unaffected), `FeedSync::uses_account_feed`, `FeedSync::pull_account`,
  `AccountReport`.
- `nv-core`: `ApiFeed` implements the two calls; `run_sync_all` uses them; `last_synced_at(ws)` also
  counts the account pull.
- `forgotten_workspace_ids` now also comes from the feed (left / removed / deleted workspaces).

The old per-workspace calls (`syncWorkspace`, `"changes"`) are untouched; the new server never
advertises `"changes"`, so those stay on full refetches.

## Tests

`crates/nv-core/tests/account_feed.rs` (bootstrap once then feed only, upserts/removes across
workspaces, revoked notebook, workspace left, role/default change, paging over `hasMore`, 410 →
resync, fallback without `"feed"`), and `nv-store` `account_feed_applies_across_workspaces_and_keeps_queued_changes`.
