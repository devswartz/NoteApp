# Account-wide change feed (`GET /api/changes`)

Status: **built, tested, draft PR, not deployed.** Replaces the per-workspace draft in PR #199 (`feat/m7-change-log`,
never released), following docs/design/unified-workspaces.md section 5: **one cursor per account**, across every
workspace the user is in, judged by grants and audiences. Code: `server/feed.ts`, `server/routes/feed.ts`,
`server/accountTree.ts`, migration `034-account-feed.sql`. Tests: `tests/feed.test.ts`, `tests/authz-audit.test.ts`.

## What a client does

1. **Discover**: `GET /api/health` → `features` contains `"feed"`. Without it (older or self-hosted server, or
   `CHANGE_FEED=0`), keep doing full refetches (`GET /tree` + `GET /tasks`).
2. **Bootstrap**: `GET /changes?since=head` → keep `cursor`; then `GET /tree` and `GET /tasks`; store both with
   that cursor in one transaction. Anything that changed between the head read and the fetches is replayed (harmless).
3. **Pull** (launch, foreground, reconnect, pull-to-refresh, a timer; on the `tree`/`task`/`grants` live events):
   loop `GET /changes?since=<cursor>&limit=500` while `hasMore`; apply each page **and** store its cursor in one
   transaction.
4. **Apply** each entry, in order:
   - `upsert`: replace the stored record (`data` is exactly what `GET /tree` / `GET /tasks` shows this sign-in).
   - `remove` of a **workspace**: forget everything stored for it. Of a **notebook** or **section**: it and
     everything stored under it (subsections, pages). Of a **page** or **task**: that record.
   - Unknown kinds or ops: ignore (newer server).
5. **Resync** (step 2 again) on **410** (`cursor_too_old`: older than 90 days; `epoch_changed`: the server's data
   was replaced) or 400 `cursor_invalid`.
6. Unlocking or relocking locked notes changes how the caller's own locked tasks read without any entry (it is
   sign-in state, not data): refetch tasks then, as today.

## API

`GET /api/changes?since=<cursor|head>&limit=<1..1000, default 500>` — bearer token, any signed-in user.

```jsonc
{
  "cursor": "3f9a0c12d4e5b6a7.1042",  // opaque; pass as `since` next time
  "hasMore": false,                   // true: call again at once with `cursor` (loop on this, not on length)
  "changes": [
    { "seq": 1031, "kind": "workspace", "id": "…", "workspaceId": "…", "op": "upsert", "data": { /* id, name, role, createdAt, isDefault */ } },
    { "seq": 1033, "kind": "notebook",  "id": "…", "workspaceId": "…", "op": "upsert", "data": { /* TreeNotebook: with myRole, onlyMe */ } },
    { "seq": 1035, "kind": "section",   "id": "…", "workspaceId": "…", "op": "upsert", "data": { /* Section */ } },
    { "seq": 1036, "kind": "page",      "id": "…", "workspaceId": "…", "op": "upsert", "data": { /* PageMeta (no content) */ } },
    { "seq": 1037, "kind": "task",      "id": "…", "workspaceId": "…", "op": "upsert", "data": { /* Task, as GET /tasks */ } },
    { "seq": 1040, "kind": "notebook",  "id": "…", "workspaceId": "…", "op": "remove" }
  ]
}
```

Types: `FeedPage`, `FeedEntry`, `FeedKind`, `FeedWorkspace` in `shared/types.ts`.

| Status | `code` | Meaning | Client does |
|---|---|---|---|
| 400 | `cursor_invalid` | `since` missing or not a cursor | start over (bootstrap) |
| 401 | – | not signed in | sign in |
| 404 | – | `CHANGE_FEED=0` | full refetches (check `features`) |
| 410 | `cursor_too_old` | older than the retention window (90 days) | bootstrap |
| 410 | `epoch_changed` | from another database, or ahead of the head (restore from backup) | bootstrap |

Semantics:

- Entries are in ascending `seq`; each record at most once per page, as it is **now**. Upserts are idempotent.
- Not ordered by dependency: a page can come before its section.
- A page may hold more than `limit` entries (one write touching many records is never split; a scope expands to
  everything in it) or none while `hasMore` is true.
- `workspaceId` on every entry: where the record lives (sections and pages don't carry it in `data`).
- Page entries never carry content; documents keep syncing over `/collab`. `data.locked: true` is the caller's own
  locked page (apply the locked-page rule). Tasks on it come redacted unless this sign-in unlocked them.
- Tasks follow `GET /tasks`: one completed more than 30 days ago comes as a `remove`. (A task that merely ages past 30
  days without a write stays on the client until its next change or resync; harmless.)
- Not in the feed: `UnifiedTree.trashedPages` and admins' `otherNotebooks` (fetch with `GET /tree` when shown),
  comments, tags/teams/templates lists, Flow.

## How access is judged

Permissions are judged when the feed is read, with the **same queries** as `GET /tree` (`server/accountTree.ts`, now
shared by both) and `GET /tasks` (`TASK_VISIBLE` + `viewTasks`), limited to the caller's workspaces: grants (user,
team incl. subteams, workspace), workspace role caps, Trash, someone else's lock, page shares, task audiences.

Migration 034 adds two tables, written only by SQLite triggers (so every write path is covered: REST, the AI
connector, OneNote import, Trash and purge, account deletion, FK cascades). Neither holds titles or content.

- **`feed_changes`** — "this record changed": one row per (kind, record, workspace), updated in place. Every member of
  the workspace reads it; the record goes to whoever sees it now and is **skipped** for everyone else, so a private
  notebook's ids never reach people who can't open it. Tasks also keep `revoke_seq` (a change that may have hidden the
  task: page, audience, team, assignee, creator, Trash, workspace, a lock on its page) and tombstones; those go out as
  removes, ids only (as the live `task-deleted` events always have).
- **`feed_access`** — "this user's view of this scope may have changed": written for exactly the users concerned, and
  read only by them. They get everything in the scope again: upserts for what they see now, **removes** for what they
  lost. That is how a revocation becomes a remove without telling anyone else the records exist.

| Change | Who gets a scope row | Scope |
|---|---|---|
| grant added / removed (user, team, workspace) | the people it names (team: members and subteam members; workspace: all members) | notebook |
| team member added / removed, team deleted or moved | that member (all members) | notebooks granted to the team or its parent; the team's standalone tasks |
| notebook to / from Trash, deleted | its readers | notebook |
| section to / from Trash, moved to another notebook, deleted | readers of the old and new notebook | section and subsections |
| page to / from Trash, moved, locked / unlocked, deleted | readers of the old and new notebook, its page-share holders | page and its tasks |
| page share given / taken | the holder | page and its tasks |
| joined a workspace | the member | everything in it (upserts only) |
| left, removed, workspace deleted | the member(s) | the workspace: one `remove` |
| role changed, default workspace changed | the member | the workspace entry |

Notebook rows are also touched (for everyone who can see them) when grants, memberships or team memberships change,
since `myRole` and `onlyMe` depend on them.

What a member can learn that they couldn't before: the **ids** (never titles or content) of tasks in their workspaces
that were deleted or hidden from them, as today's live events already tell them; and, for someone whose access to a
notebook changed, the ids of its trashed sections and pages (which its Trash view shows anyway). Pages someone else
locked are left out of notebook and section scopes.

## Positions, retention, restore

- One counter for the server (`feed_meta.seq`), bumped in the write's transaction; SQLite has one writer, so positions
  follow commit order and a cursor never skips a later commit. Cursor = `<epoch>.<seq>`.
- Retention: the 6-hourly housekeeping (`pruneFeed`, `server/index.ts`) notes the head in `feed_marks`, then forgets
  everything at or below the head of 90 days ago (task tombstones, revoke marks, scope rows) and raises
  `feed_meta.floor` to it: older cursors get `410 cursor_too_old`. Rows of records or workspaces that no longer exist
  go at once (they can't produce entries). The table is a last-modified index, so it stays the size of the data.
- **After restoring the database from a backup**, rotate the epoch so every client resyncs instead of trusting
  positions that are handed out again: `UPDATE feed_meta SET epoch = lower(hex(randomblob(8)));` (add to the restore
  runbook).
- `CHANGE_FEED=0` turns the endpoint (404) and the `"feed"` feature off; the triggers keep writing.

## Migration 034

Additive and idempotent (`IF NOT EXISTS` everywhere; nothing existing is altered; no backfill: records untouched
since the migration come from the client's bootstrap fetch). Applied in one transaction by the migration runner, so
a crash leaves all or nothing. DDL plus one row: instant on any size of database. Rollback: an older server ignores
the tables; the triggers keep filling them harmlessly (a later migration can drop them).

Cost per write: one counter update plus one small upsert per touched record (the hottest path is a page save, every
1–5 s per open page). Access changes write one row per concerned user.

**Releasing it needs Devon's OK and a backup first** (it adds a migration).

## Risks and open points

- A trigger bug breaks writes: the whole server suite runs with the triggers on (`npm test`), plus the equivalence
  test. They can't be switched off at runtime; rollback is a migration dropping them.
- Page-share holders outside a workspace aren't covered (as `GET /tree`): they keep `GET /shared-pages`.
- Old native builds that look for `"changes"` (the #199 per-workspace feed) keep doing full refetches: this server
  never advertises `"changes"` and has no `/workspaces/:id/changes`.
