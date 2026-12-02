# M7 server: the change feed (branch `feat/m7-change-log`, cut from `main`)

Status: **built, tested, not merged, not deployed.** This is step 3 of `docs/rewrite/CHANGELOG-SYNC.md`
section 5 ("change feed: migration, triggers, `GET /changes`"), cut down to the smallest piece the native
clients need for local-first tree and task data: **notebooks, sections, pages (meta only) and tasks**.
Everything is additive; today's web, Tauri and Capacitor apps never call it and behave exactly as before.

Not in this branch (each is a separate later step of CHANGELOG-SYNC.md): the page update log (durable Yjs
receipts, step 1), the `?feed=1` push nudge on `/api/events` (step 4), `POST /task-ops` (step 5), and the
comment/tag/team/member/view kinds.

## Design

- **Table `changes`** (migration `025-change-feed.sql`): one row per record that changed since the migration,
  `(workspace_id, kind, entity_id) → seq, gone, audience, changed_at`, updated in place. It is a "last
  modified" index, not a history: fifty edits between two pulls are one entry. It holds **no titles and no
  content**, so nothing in it needs redacting.
- **Position counter `feed_meta`**: a single row (`seq`, `floor`, `epoch`) for the whole server. Each change
  takes `seq + 1` in the same transaction as the write. SQLite has one writer, so positions are handed out in
  commit order: a cursor can never skip a change that commits later. Gaps are normal (the counter is global
  and some trigger runs write nothing); clients must not read meaning into them.
- **Written by SQLite triggers**, not by route code, so every write path is covered: REST routes, the AI
  connector, OneNote import, trash/restore/purge, account deletion, server-side doc edits, and foreign-key
  side effects (a purged page's tasks become standalone via `ON DELETE SET NULL` → task entry). Triggers:
  - `notebooks`, `sections`, `tasks`: insert / any update / delete.
  - `pages`: insert / update of `title, icon, kind, section_id, position, deleted_at, locked_by, updated_at,
    updated_by` / delete. A content save sets `updated_at`, so a page shows up once per save (at most every
    1–5 s per active page), never per keystroke.
  - `task_tags` insert/delete → the task's entry (tag deleted → its tasks' entries).
  - `pages.locked_by` changed → touches that page's tasks so they re-enter the feed (redacted for the owner,
    gone for anyone else).
  - **`access`** (one entry per workspace, `entity_id = '*'`): a notebook's visibility flipped, a notebook
    share or page share added/removed, a member removed, a section or page moved between notebooks where
    either is private. These change who may see what without changing the records themselves, so clients
    reading past one get `reconcile: true` and refetch.
  - Workspace deleted → its feed rows are deleted.
  - Safety rule: when a trigger can't find the record's workspace (a child row deleted by a cascade after its
    parent), it writes nothing. It never raises, so it can't fail a write.
- **Deletes**: soft deletes (Trash: `deleted_at` set) and hard deletes both write `gone = 1`; restore writes
  `gone = 0` again. A cascade (purging a notebook) only writes the parent's tombstone (children can't find
  their workspace any more), which is why "remove of a notebook/section removes everything in it" is part of
  the contract. In practice the children were already removed when they went to the Trash.
- **Permissions are judged at read time**, exactly as `GET /tree` and `GET /tasks` judge them, running as the
  request's sign-in (so `viewTasks` redacts tasks on the caller's locked pages unless this sign-in unlocked).
- **Retention**: live-record entries stay as long as the record exists. Tombstones are pruned after
  `TOMBSTONE_DAYS` = 90 by the 6-hourly housekeeping (`pruneChanges` in `server/index.ts`), which raises
  `feed_meta.floor` to the highest pruned seq. Since seq grows with time, any cursor younger than 90 days
  is above the floor.
- **No backfill.** Records untouched since the migration have no entry; clients get them from the full fetch.
- **Flag**: `CHANGE_FEED=0` makes the endpoint 404 and drops `changes` from `/api/health` `features`. Default
  on. The triggers always write (cheap; avoids a gap when the flag is turned on).

## API

### `GET /api/health` (no auth)

Additive field: `{ ok, version, features: ["changes"] }`. Clients check `features` before using the feed and
fall back to today's REST refetches against a server without it (self-hosted, or `CHANGE_FEED=0`).

### `GET /api/workspaces/:id/changes?since=<cursor|head>&limit=<n>`

Auth: bearer token, workspace role **viewer** or above. `limit` default 500, clamped to 1..1000.

`since=head` returns the current head and no changes; take it **before** a full fetch (bootstrap below).

```jsonc
// 200
{
  "cursor": "3f9a0c12d4e5b6a7.1042",   // opaque; pass as `since` next time
  "hasMore": false,                    // true: call again at once with `cursor`
  "reconcile": false,                  // true: who-sees-what changed in this range; refetch tree + tasks in full
  "changes": [
    { "seq": 1031, "kind": "task",     "id": "…", "op": "upsert", "data": { /* Task, as GET /workspaces/:id/tasks */ } },
    { "seq": 1033, "kind": "page",     "id": "…", "op": "upsert", "data": { /* PageMeta, as GET /tree pages[] */ } },
    { "seq": 1035, "kind": "section",  "id": "…", "op": "upsert", "data": { /* Section, as GET /tree sections[] */ } },
    { "seq": 1036, "kind": "notebook", "id": "…", "op": "upsert", "data": { /* Notebook, as GET /tree notebooks[] */ } },
    { "seq": 1040, "kind": "task",     "id": "…", "op": "remove" }
  ]
}
```

Types: `ChangesPage`, `ChangeEntry`, `ChangeKind` in `shared/types.ts`.

Errors:

| Status | `code` | Meaning | Client does |
|---|---|---|---|
| 400 | `cursor_invalid` | `since` missing or not a cursor | bug: start over with `head` |
| 404 | – | not a member (any more), or the workspace is gone; also when `CHANGE_FEED=0` | forget the workspace locally (or check `features`) |
| 410 | `cursor_too_old` | older than the tombstone window (90 days) | full resync |
| 410 | `epoch_changed` | from another database, or ahead of the head (DB restored from a backup) | full resync |

Semantics:

- Entries are in ascending `seq`; each record appears at most once per page, as it is **now**.
- `upsert`: the record exactly as `GET /tree` / `GET /tasks` would show it to the caller now (tasks on the
  caller's locked page redacted: `title: "Locked task"`, `locked: true`, unless this sign-in has unlocked).
  Upserts are idempotent; replaying a range is harmless.
- `remove`: deleted, in the Trash, or (tasks only) no longer visible to the caller. Removing a notebook or
  section removes everything stored under it.
- Records the caller can't see and that weren't deleted (someone else's private notebook, a page someone else
  locked) are **skipped**. Tasks the caller can't see come as `remove` — the same thing the live events have
  always sent members as `task-deleted`.
- Paging: the cursor advances past everything scanned, including entries filtered out for this caller, so a
  page may be shorter than `limit` or even empty while `hasMore` is true. **Loop on `hasMore`, not on length.**
- `reconcile` is about the range just returned; after refetching, carry on from the returned `cursor`.
- Not ordered by dependency: a task can arrive before its page, a page before its section.
- Completed tasks: unlike `GET /tasks` (which caps completed ones at 30 days), a task completed long ago that
  changes still comes through. Clients keep what they get.

## What the client (nv-api / nv-store / nv-sync) must do

1. **Discover**: `GET /api/health` at launch; use the feed only if `features` contains `"changes"`.
2. **Bootstrap** a workspace: `since=head` → keep that cursor → do today's full fetches (`/tree`, `/tasks`) →
   then pull from the kept cursor. Anything changed between the head read and the fetches is replayed
   (harmless). This is the durable fix for "no gap before the first hello".
3. **Pull** (on start, foreground, reconnect, pull-to-refresh, and a timer — there is no push nudge yet):
   loop `changes(since)` while `hasMore`; apply each page **and** store the new cursor in one store
   transaction, so a crash can't leave the cursor ahead of the data.
4. **Apply**: `upsert` → replace the stored row (`nodes`/`tasks`); `remove` → delete it, and for a
   notebook/section its descendants. A page entry never carries content; the page doc still syncs over
   `/collab` (Yjs state vectors) as today. If a page entry arrives with `locked: true`, apply the existing
   locked-page rule (drop its stored document).
5. **Resync** on `reconcile: true`, 410, or after a long absence: refetch tree + tasks in full, replace the
   workspace's rows, keep the cursor taken *before* the refetch (`since=head` first).
6. **404**: forget the workspace locally.
7. **Lock/unlock of this sign-in** (`/locked-notes/unlock`, `/lock`) changes how the owner's locked tasks read
   without any entry: refetch tasks of locked pages after unlock/relock, as the web does today. And never
   store unredacted tasks of locked pages (nv-store already keeps them off the disk).

Suggested nv-store addition: `feed(workspace_id PRIMARY KEY, cursor TEXT, synced_at INTEGER)` (CHANGELOG-SYNC
4.2). nv-api: `changes(workspace_id, since, limit) -> ChangesPage`, `ApiError::CursorGone` for 410,
`features()`.

## Risks

- **A trigger bug breaks writes.** Mitigated: triggers only insert/upsert into tables they own and skip when
  a lookup fails; the whole existing server test suite runs with them on (`npm test`), plus
  `tests/changes.test.ts`. They can't be switched off at runtime; rollback would be a new migration dropping
  them. Try the migration on a copy of the production DB first and time it (it's DDL plus one row: instant).
- **Write amplification**: two small extra writes per changed record (counter + upsert). The hottest path is
  the page save (`persistNow`, every 1–5 s per active page). Not measured on the homelab disk yet.
- **Global counter**: one hot row, but SQLite serialises writers anyway. Not a concern at today's scale.
- **Task removes leak ids**: a member receives `remove` with the id of a task they can't see (e.g. edits to a
  task in someone's private notebook), exactly as `task-deleted` events do today. No titles. Stricter
  handling (tombstones only for tasks the caller might have seen) needs per-user state; left for later.
- **DB restored from backup**: positions get reused. A client whose cursor is ahead of the restored head gets
  `epoch_changed`; one whose cursor is behind it could miss entries. After a restore, rotate the epoch:
  `UPDATE feed_meta SET epoch = lower(hex(randomblob(8)))` (forces everyone to resync). Worth adding to the
  restore runbook.
- **Page-share-only users** (not workspace members) can't use the feed (404). They keep today's
  `shared-pages` event and refetch (CHANGELOG-SYNC open question 3).

## Open questions (for the manager / Devon)

1. Migration number **025** was taken as the next free one on `main`; renumber if another branch reserved it.
2. The feed is **on by default** (`CHANGE_FEED=0` turns it off). CHANGELOG-SYNC.md proposed off-by-default with
   a per-user allow-list; I chose on because it is read-only and unused by shipped clients. Flip if preferred.
3. Triggers vs explicit `touch()` calls (CHANGELOG-SYNC open question 1): built with triggers as recommended.
4. Tombstone window 90 days (CHANGELOG-SYNC open question 6) — kept.
5. The core's nv-sync on `rewrite/native` has no feed client yet; I couldn't confirm anything beyond the
   CHANGELOG-SYNC design (no code to match), so the contract above is the design's, narrowed to four kinds.
   Kinds for comments/tags/teams/members/views can be added later with the same pattern (new triggers +
   a fetcher per kind) without changing the wire format.

## Tests

- `tests/changes.test.ts` (new, 12 tests): head/bootstrap; data equals `GET /tree` / `GET /tasks`;
  coalescing; trash / restore / purge; notebook trash cascades to removes; task create/edit/tag/tag-deleted/
  delete; direct DB writes caught; paging with small limits; private notebooks skipped, their tasks removed,
  no titles leak, visibility flip → `reconcile`; locked page and redacted task for the owner, nothing for
  others; outsider 404, removed member 404 and `reconcile` for the rest; bad / foreign / future / too-old
  cursors and tombstone pruning; workspace deletion; `CHANGE_FEED=0`.
- `tests/authz-audit.test.ts`: the new route is in the audit table (anon 401, stranger 404, viewer/member 200).
- `tests/locked-pages.test.ts`: the GET sweep now reads the feed from position 0, so every entry ever
  written for the workspace is checked for locked titles and content.
- `tests/health.test.ts`: `features`.
