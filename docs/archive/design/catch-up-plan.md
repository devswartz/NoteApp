# Catch up: implementation plan

Status: **plan only.** Nothing is built.
Date: 2026-12-08.

Based on the reviewed and corrected proposal in
`docs/design/catch-up-review.md` (branch `design/catch-up-review`,
commit 7080e380). Section numbers like "C5" or "M4" point there.

Checked against `origin/main` at 4f482197 and
`origin/rewrite/native`.

---

## Summary

- **What ships:** three follow levels per notebook, one bell panel with
  **For you | Catch up**, one merged return toast, then page
  highlights, then *All activity* push.
- **Phases:** 7 small phases. Each one ships on its own (§5).
- **Estimate:** about **16–19 worker sessions** in total. The panel
  everywhere (the main value) is about **9–11** of them.
- **Needs Devon's OK:** one bundled migration, **036** (§1).
  The answers to the five open questions (§8). Each release, as usual.
- **First thing to ship:** a security fix that needs no migration.
  `GET /notifications` must re-check page access when it reads (§2.4).

---

## 0. Decisions this plan assumes

These come from the corrected proposal. §8 asks Devon to confirm them.

- **Levels:** *All activity* / *Catch-up only* (the default) / *Muted*.
- **Personal items always come through,** at every level and in muted
  notebooks: @mentions, replies to your threads, assignments, shares and
  access requests. They go to *For you*, and @mentions push, as today.
- **No unread dots** in the tree.
- **One panel** behind the bell. The badge counts *For you* only.
- **One return toast.** It merges mentions and catch-up.
- **Highlights only if they're clean:** block tint, never per-character
  colour, and nothing that looks noisy next to the reference
  screenshots.
- **Postgres-ready:** repositories, UUIDv7 ids, timestamp cursors, no
  new triggers.

---

## 1. Data model and migration

### 1.1 One bundled migration: `036-catch-up.sql`

**Why 036:**
- main is at 034.
- The parked `feat/core-auth` already has `035-core-identity.sql`.
- The runner (`server/db.ts`) applies every unapplied file in number
  order and allows gaps. So 036 can ship before 035. When core-auth
  lands later, its 035 still runs, because 035 doesn't depend on 036.
- The runner refuses two files with the same number. So we must not
  take 035.

**What it bundles:**
1. The four catch-up tables (below).
2. `activity.page_id`, for C15.
3. `notification_settings.push_mentions`. That's the waiting follow-up
   from `docs/design/mention-push.md`, so it doesn't need its own slot.
4. `notification_settings.push_followed`, the master switch for
   *All activity* pushes.

**Rules it follows:**
- It only adds things. No new triggers. No SQLite-only types.
- Ids are TEXT holding UUIDv7 (`newId()` already returns UUIDv7).
- Times are ISO text now and become `timestamptz` later.
- Every row carries `workspace_id`, which becomes `org_id` (C14).
- Deletes cascade from users, workspaces, notebooks and pages.

### 1.2 Tables

```sql
-- Follow level per notebook, or per page for single-page shares.
-- A missing row = 'catchup' (the default). Exactly one of notebook_id/page_id.
CREATE TABLE follow_levels (
  id TEXT PRIMARY KEY,                 -- UUIDv7
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  notebook_id TEXT REFERENCES notebooks(id) ON DELETE CASCADE,
  page_id TEXT REFERENCES pages(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('all','catchup','muted')),
  updated_at TEXT NOT NULL,
  CHECK ((notebook_id IS NULL) <> (page_id IS NULL))
);
CREATE UNIQUE INDEX follow_levels_nb ON follow_levels(user_id, notebook_id) WHERE notebook_id IS NOT NULL;
CREATE UNIQUE INDEX follow_levels_pg ON follow_levels(user_id, page_id) WHERE page_id IS NOT NULL;
CREATE INDEX follow_levels_all ON follow_levels(notebook_id, level);   -- push fan-out

-- "Caught up to" per notebook (or shared page). A missing row = the
-- release moment / the grant moment (see 1.3).
CREATE TABLE catchup_cursors (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL,              -- notebook id or page id
  caught_up_at TEXT NOT NULL,          -- ISO time
  caught_up_id TEXT NOT NULL DEFAULT '', -- UUIDv7 tie-break (C14)
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, scope_id)
);

-- Short-lived per-page seen state. Rows exist only for pages changed
-- since the cursor and then opened (C2). marker = compressed Yjs state
-- vector + delete set (C3); NULL = "read, but no highlight".
CREATE TABLE page_seen (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL,
  marker BLOB,
  PRIMARY KEY (user_id, page_id)
);
CREATE INDEX page_seen_age ON page_seen(user_id, seen_at);

-- Which Yjs clientID is which user, per page (C4). One row per editing
-- session per page.
CREATE TABLE page_clients (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,          -- Yjs clientID (uint32)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (page_id, client_id)
);
CREATE INDEX page_clients_user ON page_clients(page_id, user_id);

ALTER TABLE activity ADD COLUMN page_id TEXT;   -- comments and tasks on a page (C15)
CREATE INDEX activity_page ON activity(page_id, created_at) WHERE page_id IS NOT NULL;
CREATE INDEX activity_nb_time ON activity(notebook_id, created_at);

ALTER TABLE notification_settings ADD COLUMN push_mentions INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_settings ADD COLUMN push_followed INTEGER NOT NULL DEFAULT 1;
```

**Notes:**
- `page_clients` has no time-based pruning. It goes when the page goes.
  A compaction job keeps the newest 200 clients per page and user;
  older clients' items count as "not yours", which is safe.
- In `page_seen`, `marker` is a BLOB now and becomes `bytea`, like
  `pages.ydoc`.
- There's no `activity.id` cursor anywhere. Reads use
  `created_at` > `caught_up_at`. Ties are broken by the
  `(created_at, id)` order of the source row (C14).
- The backfill of `activity.page_id` for old comment rows is done in
  code by a one-off data migration (`dataMigrations.ts`), not in SQL.
  It's optional, because cursors start at the release moment (C11).

### 1.3 Defaults (C11)

- **No backfill rows.** A missing `follow_levels` row means
  *Catch-up only*.
- A missing cursor means: the later of `CATCHUP_EPOCH` (the release
  moment, a config value), the grant time, and the join time. The grant
  and member rows already hold their `created_at`. So existing users
  see no backlog, and a new grant starts clean.
- **Window cap: 30 days.** The effective cursor is never older than
  now − 30 days. Older changes drop off with "Older changes aren't
  shown". This bounds the query and lets `page_seen` rows be pruned.
- Notebooks only you can see are left out (nothing to catch up on).

### 1.4 Bounding `page_seen` (M6)

- A row is written only for a page that has changes since the cursor
  and was open in the foreground for 3 s or more (C10).
- The cursor passing `seen_at` deletes the row (same transaction as
  "Mark all read").
- The 30-day window deletes older rows (housekeeping, hourly).
- **Cap of 500 markers per user.** Over the cap, the oldest *markers*
  are set to NULL. The row stays, so the page still counts as read; it
  just loses its highlight.
- **Size cap of 32 KB per compressed marker.** Over it, store NULL:
  no highlight for that page (logged, so P0 numbers can be checked).
- Worst case: 1,000 users × 500 × 32 KB ≈ 16 GB. That's the ceiling,
  not the expected size. Expected: markers are a few hundred bytes
  (a state vector is about 10 bytes per client, and the delete set is
  run-length encoded). P0 measures it.

---

## 2. Server work

All new SQL goes in **`server/data/catchup/repo.ts`** (Kysely,
through the scopes). Table types go in `server/data/schema.ts`.

### 2.1 Activity aggregation (C5, C15)

**Fix the `edited` coalescing** in `server/routes/activity.ts`
(`onPageSaved`):
- Today, an `edited` row is extended only while it's the newest row in
  the workspace. Two people editing at once write a row on every save.
- New rule: extend the latest `edited` row for the same
  (page, actor) if it's less than 15 min old, whatever came in
  between.
- `created_at` stays "last edit". No new column for the session
  start: the panel only needs "who and when".
- Write `page_id` on `edited`, `renamed`, `commented` and task rows that
  sit on a page.
- This touches `routes/activity.ts`, which is a **domain 13c** owner
  file in the Postgres port. Plan: the P1 worker claims 13c (comments
  and activity) in `postgres-migration-progress.md` and ports it in the
  same PR. See §7.

**Page sessions are built when read, not stored:**
- Per page and author, `edited` rows with gaps of 15 min or less form one
  session: "Ann edited Roadmap · 10:02–10:40".
- The paragraph count ("4 paragraphs") is worked out lazily (§2.3).

**`page_clients` recording** (in `server/collab.ts`):
- When a socket's update carries a clientID not yet seen for that room,
  insert `(page, client, socket's user)` with `ON CONFLICT DO NOTHING`.
- Keep an in-memory set per room, so it's one write per session, not per
  update.
- Decoding the clientID: read it from the update's struct header with
  `Y.decodeUpdate` only for the first update of each socket. That's cheap.

### 2.2 Cursors and follow levels

Routes (new ones use `{items, next_cursor}` and RFC 9457 errors, per
the Postgres plan's cheap-now items):

| Route | What it does | Scope |
|---|---|---|
| `GET /api/follow` | Your levels for every notebook and shared page you can see | account |
| `PUT /api/follow/:scopeId` `{level}` | Set a level. Checks access first | account |
| `GET /api/catchup` | The Catch up list (§2.3) | account |
| `POST /api/catchup/read` `{scope: 'all' \| notebookId \| pageId, upTo}` | "Mark all read": moves cursors to `upTo` (the `generated_at` the list was built at, so nothing that came in since is skipped) and deletes `page_seen` rows behind them | account |
| `POST /api/catchup/seen` `{items: [{pageId, seenAt, marker?}]}` | Batched page-seen writes, up to 50 per call. Latest `seenAt` wins. Offline queues replay here | account |
| `GET /api/pages/:id/seen` | Your marker for one page, plus your own client ids for it (for highlights) | account → org |

**Write rules:**
- "Latest wins" is done in SQL:
  `ON CONFLICT DO UPDATE ... WHERE excluded.seen_at > page_seen.seen_at`.
  Cursors work the same way. So offline replays can't move anything
  backwards.
- A seen write for a page with no changes since the cursor is accepted
  and dropped (no row).

### 2.3 The Catch up query (C6, C9)

**Input:** the user, their effective cursors, their levels.

**Steps, all in one account-scoped read:**
1. **Followed scopes:** notebooks the user can see (`NOTEBOOK_VISIBLE`),
   not muted, shared with at least one other person. Plus single-page
   shares (`PAGE_VISIBLE` with a page share), not muted.
2. **Activity since each cursor:** from `activity`, `comments` and
   `tasks`, joined to pages with `PAGE_VISIBLE` and tasks with
   `TASK_VISIBLE`. The predicates are the existing ones in
   `server/access.ts`, re-exported by `data/access/repo.ts`.
3. **Leave out:**
   - your own actions (`actor_id = you`);
   - Trash: pages, sections and notebooks (use `PAGE_VISIBLE`, not only
     `NOTEBOOK_VISIBLE`; this fixes review m8 for catch-up);
   - pages locked by someone else;
   - pages where `page_seen.seen_at` is later than the newest change.
4. **Locked pages you locked:** shown with no snippet until this sign-in
   unlocks, like `lockedView`.
5. **Single-page shares:** title only, in a *Shared with me* group. No
   notebook name, no sibling pages, no moves (M5).
6. **Group** by notebook, then page. Per page: actors, newest time,
   counts per kind, and one snippet.
7. **Cap:** 20 pages per load, then "+N more pages" (`next_cursor`).

**Snippets:**
- Comments, replies, resolves and tasks: real text from their rows,
  60 characters.
- Edits: count and first changed line, worked out **lazily** by
  `GET /api/catchup/pages/:id/edits`, only when a row is expanded.
  - Uses the room's in-memory doc if it's open, otherwise one decode of
    `pages.ydoc`.
  - Diffs against the user's marker if there is one, otherwise against
    the nearest `page_versions` row before the cursor (coarse, so it
    says "edited" with no count if neither exists).
  - Cached in memory per `(page, marker hash, ydoc updated_at)`,
    LRU, 500 entries.

**Response shape (also used by the Rust core):**

```ts
{ generated_at, items: [{ notebook: {id, name} | null /* Shared with me */,
    pages: [{ id, title, actors: [{id, name}], latest_at,
              counts: { comments, replies, resolved, edits, tasks_added, tasks_done },
              snippet: string | null, locked: boolean }] }],
  total_pages, next_cursor }
```

- `GET /api/catchup/count` returns the quiet tab count and the toast
  numbers. It's cheap: counts only, with the same filters.

### 2.4 Fix: `GET /notifications` re-checks access (pre-existing, M4)

**The bug:** the bell checks access when a row is written. On read it
only hides locked pages. So after a grant is revoked or a page goes to
Trash, the old notification still shows its title and comment text.

**The fix** (`server/routes/notifications.ts`, done first, as P1a):
- For each row with a `pageId` in `data`: drop it unless the reader
  still passes `pageAccess` (the async twin in
  `data/access/repo.ts`) and the page isn't in Trash.
- Rows with a `taskId`: drop unless `taskVisibleNoLocked`.
- Rows with a `workspaceId` and no page or task: drop unless the user
  is still a member, except for invite and access-request kinds.
- Batch it: collect the distinct page and task ids from the page of
  results, check them with one query each, not one per row.
- The `unread` count gets the same filter. Today it loads **every**
  unread row to count it. Change it to load the unread ids with their
  page and task ids, capped at 500, and show "99+" past 99.
- Lock rule kept as it is (`lockedView`).
- Moves these three routes to a repository
  (`server/data/notifications/repo.ts`). That's a small first part of
  **domain 11** in the Postgres port (record it in the progress file).
- Tests: §6.2.

### 2.5 Push fan-out with collapsing (C5)

Only for **All activity**. Phase 6, last.

**Trigger:** a *new* page session. That's when `onPageSaved` creates
an `edited` row instead of extending one. Also: a new comment thread, or
a task added or completed on a followed page.

**Steps:**
1. Find followers: `follow_levels` rows with `level = 'all'` for the
   page's notebook (or the page itself), minus the actor.
2. For each, re-check access (`pageAccess`, not locked by someone else,
   not in Trash) **at send time**.
3. Skip if `push_followed = 0`, or during the user's quiet hours
   (reuse `reminders/quiet.ts`, which today only applies to reminders).
4. **Collapse:** the idempotency key is
   `follow:<userId>:<pageId>:<30-min bucket>` in the existing
   `notification_log`. So one push per page per user per 30 min at most.
5. Send through `reminders/deliver.ts` with a collapse id per page:
   APNs `thread-id` + `apns-collapse-id`, FCM `collapse_key`, Web Push
   `tag`, WNS `tag`. A later push in a new bucket *replaces* the
   earlier one on the device: "Ann and 2 others edited Roadmap".
6. **Never** write a `notifications` row. The 20-a-minute cap stays for
   personal items only, so a burst of edits can't push real mentions out.

**Text:** title only, no content (lock screens are public).
"Ann edited Roadmap" / "Ann and 2 others edited Roadmap" /
"3 new comments on Roadmap".

### 2.6 Rate limits

There's no shared limiter on main (only OAuth's `takeOAuth`). Add a small
generic token bucket in `server/platform/ratelimit.ts` (in memory, no app
imports), keyed by user.

| What | Limit | Over the limit |
|---|---|---|
| `GET /api/catchup` | 30 a minute | 429 with `Retry-After` |
| `GET /api/catchup/count` | 60 a minute | 429 |
| `GET /api/catchup/pages/:id/edits` | 60 a minute | 429 |
| `POST /api/catchup/seen` | 60 calls a minute, 50 items each | 429; the client keeps its queue |
| `POST /api/catchup/read` | 30 a minute | 429 |
| `PUT /api/follow/:id` | 30 a minute | 429 |
| Follow pushes | 1 per page per 30 min, and 12 an hour per user | Dropped (logged as `skipped`) |

- In-memory buckets are per instance. That's fine on one instance. On
  Postgres with several instances, a user could get N× the limit. That's
  acceptable for these limits; note it in the Postgres phase list.

---

## 3. Web UI

### 3.1 The bell panel with tabs

- The bell opens the same slim panel as today, sliding over the page.
  It never pushes the page aside or takes over the UI.
- Two tabs at the top: **For you** | **Catch up**.
  - *For you* is today's list, unchanged.
  - *Catch up* shows a quiet grey count in the tab label (no red).
- The **badge counts *For you* only.** It means what it means today.
- Shortcut (`Ctrl/⌘+Shift+U`) opens the panel on *Catch up*.
- "Mark all read" sits at the top of each tab and works on that tab
  only.
- A reply to your thread stays in *For you*. It also shows on the
  page row in *Catch up* as "2 replies", without counting twice.

### 3.2 The Catch up list

- Grouped by notebook (small caps header), then page.
- Each page row:
  - **Page title**, then "Ann, Sam · 2 h ago".
  - One line of counts: "3 comments · edited · 2 tasks done".
  - The snippet in grey, one line, cut with an ellipsis.
- Clicking a row opens the page (with highlights once P4 ships) and
  removes the row after the 3-second seen rule.
- Hover shows ×: mark this page read. On a notebook header: "Mark
  notebook read".
- The edits line expands on click ("edited 4 paragraphs: 'Budget moved
  to Q2…'"), via the lazy endpoint.
- Empty state: "You're all caught up." One line, no illustration.
- Offline: "Catch up needs a connection" above the last fetched list.
- Polls `GET /api/catchup/count` on focus and every 5 min, plus the
  existing `activity` socket event (debounced to 30 s), not on every
  event.

### 3.3 Follow level in the notebook menu

- Notebook ⋯ menu → **Follow ▸** with three radio items:
  - *All activity* — "Catch up, plus a notification when someone edits"
  - *Catch-up only* — "Changes collect quietly in Catch up" (default)
  - *Muted* — "Nothing from this notebook, except things for you"
- Under them: **Catch up on this notebook** (opens the panel, filtered).
- For a single shared page: the same **Follow ▸** in the page menu.
- No icon in the tree for the level. A muted notebook looks the same as
  the others (no dots, per Devon).

### 3.4 Highlights on the page (P4)

**The approach (C3, C4, C10):**
1. On open, the client fetches `GET /api/pages/:id/seen`: your marker
   (state vector + delete set) and your own client ids.
2. After the doc syncs, it walks the Y.XmlFragment of each text box.
   For each block (paragraph, list item, heading, task line), it checks
   its items:
   - an item is **new** if its `(client, clock)` is not covered by the
     marker's state vector and its client isn't one of yours;
   - a **removal** is an id range in the doc's current delete set and
     not in the marker's delete set, from someone else.
3. Blocks with new items get a faint tint (a ProseMirror node
   decoration). Removals get a small "–" marker in the left margin at
   the tombstone's position (resolved with `Y.createRelativePositionFromTypeIndex`).
4. A small floating **"Next change ↓ 3 of 7"** pill (bottom right of the
   canvas) jumps across text boxes in reading order, and counts down
   as each tinted block scrolls into view.
5. The tint stays for the whole visit. On leave (or after 3 s, then
   again on leave), the client posts the new marker. The next visit
   starts clean.
6. Live edits by others while you're on the page show as the normal
   collab cursor, not as tint.

**Why it's edit-proof:** Yjs item ids never move, and tombstones keep
their place even with `gc: true`. So no `gc: false` and no storage
change.

**Its limits:**
- **Moves** look like a delete plus an insert: the moved block is
  tinted and its old spot gets a "–".
- **Formatting-only changes** (bold, colour) create format items. They
  tint the block. That's probably right, but it's noisy if someone
  restyles a whole page. Rule: if more than 60% of a page's blocks would
  be tinted, show no tint and a top banner instead: "Much of this page
  changed since your last visit · Version history".
- **Deleted whole boxes** on canvas pages: no tombstone to place.
  Shown as a line in the banner ("2 boxes removed").
- **Ink**, when it returns: not covered.
- **gc'd deletes:** with `gc: true`, deleted content keeps only a
  length. So we can show *that* something was removed, never *what*.
- **Old clients' items** past the 200-per-user `page_clients` cap
  count as "not yours" and may tint your own very old edits. Rare.
- **Cost:** one pass over the doc's items on open, O(items). Fine for
  normal pages; P0 measures the largest `ydoc`.

**Fallback if highlights get too costly** (decided after P0 or a P4
spike, without a new migration):
- **Fallback A: block hashes.** At seen time, store a list of 64-bit
  hashes of each block's text and its formatting (8 bytes per block) in
  the same `marker` column, with a version byte. On open, tint blocks
  whose hash isn't in the list. No Yjs internals, and the same code is
  trivial in Rust. You lose removal markers, and your own edits *are*
  tinted (no client mapping). It's a clean, cheap middle ground.
- **Fallback B: no tint.** A one-line banner, "Ann edited this page ·
  4 paragraphs · See changes", opening Version history at the version
  before your last visit. Uses only what exists today.
- The marker's first byte is a format version (1 = Yjs, 2 = hashes),
  so switching doesn't need a migration.

### 3.5 Settings

In Settings → Notifications, a new **Catch up** group:
- "Notify me about @mentions" (`push_mentions`, the waiting follow-up).
- "Notify me for notebooks set to All activity" (`push_followed`).
- "Show a summary when I come back" (the merged toast), stored per
  device in local storage, like the current mention toast.
- "Highlight changes on pages" on/off, per device.
- A list "Followed notebooks" with each level, to change them in one
  place.

### 3.6 The merged return toast (C8)

- Replaces today's mention toast (`noteapp.mentionsSeen.<userId>`).
- After 8 h or more away, at most once per return, per device:
  "2 mentions · 14 changes in 3 notebooks". Clicking opens the panel on
  the tab with something in it (*For you* first).
- Never two toasts. If there are only mentions, it reads as today.

---

## 4. Native (Apple, Windows, Android)

All through the Rust core, so the three apps only draw.

### 4.1 Rust core

- **`nv-api`:** types and calls for the routes in §2.2 and §2.3.
- **`nv-core::catch_up`:** extend today's mention catch-up into:
  - `catch_up_list()`, `catch_up_count()`, `page_edits(page)`;
  - `set_follow_level()`, `follow_levels()`;
  - `mark_read(scope, up_to)`, `page_seen(page)` (queued);
  - `return_summary()` for the merged toast (replaces
    `MentionCatchUp`; the old call stays for one release).
- **`nv-store`:** new tables, local only:
  - `catchup_cache` (the last list, for offline);
  - `seen_queue` (`page_id, seen_at, marker`), replayed in batches of
    50 to `POST /api/catchup/seen` when online. Latest wins on the server.
  - `read_queue` for "Mark all read" made offline.
  - `local_seen` (page → marker), so highlights work offline from the
    cached `page_docs`.
- **Offline rules (C12):**
  - The panel shows the cached list with "Catch up needs a connection".
  - Seen markers and cursors made offline sync later. A cursor made
    offline sends its own `upTo`, so changes that arrived meanwhile
    aren't swallowed.
  - Follow-level changes made offline go to the existing write queue.
- **`nv-editor` (P5):** `changed_blocks(doc, marker, own_clients) ->
  Vec<BlockChange>` with block anchors as `StickyIndex` (helpers
  already exist in `bind.rs`). The same function is the reference
  implementation for the web (§6.1).

### 4.2 The three apps

Each one adds, matched to the web side by side (`feedback-native-look`):
1. The two tabs in the existing bell panel/sheet.
2. The Catch up list.
3. **Follow ▸** in the notebook context menu.
4. The merged return toast (replacing the mention toast).
5. The settings rows.
6. P5: the block tint, the removal marker and the "Next change" pill.
7. P6: push collapse ids, already supported by the mention-push code.

### 4.3 Staging order

| Step | What | Why this order |
|---|---|---|
| 1 | Rust core + `nv-store` tables, with tests against a local server | Everything else uses it |
| 2 | **Apple** (iOS and Mac) panel, menu, toast, settings | Most used; TestFlight 1.99.x is already allowed |
| 3 | **Windows** | Same desktop layout as Mac |
| 4 | **Android** | Last, with the fewest users |
| 5 | Highlights, the same order, after web highlights have been stable for one release | The diff is shared; only drawing differs |

Each step is its own build. Native ships on the rewrite branch's
cadence, not tied to the server release.

---

## 5. Phases

Each phase ships on its own and leaves the app working.
Estimates are in worker sessions (one worker, one sitting).

| Phase | What ships | Sessions | Needs Devon's OK |
|---|---|---|---|
| **P0** Measure | Largest `ydoc`, marker size on 50 real pages, saves per minute, `activity` rows per day. Fold into the Postgres P0 if it's still open | 0.5 | No |
| **P1a** Notifications access fix | §2.4, plus tests. No migration. Ports `routes/notifications.ts` to a repository | 1 | The release |
| **P1** Server core | Migration 036, the repo, coalescing fix + `page_id` (porting domain 13c), `page_clients`, cursors, follow API, Catch up query, count, rate limits, the `push_mentions` setting | 3–4 | **Migration 036**, the release |
| **P2** Web panel | Tabs, Catch up list, Follow ▸ menu, merged toast, settings | 2 | The release |
| **P3** Native panel | Core 1, Apple 1, Windows 0.5, Android 1 | 3–3.5 | TestFlight builds (already allowed for 1.99.x); the store releases later |
| **P4** Web highlights | Seen markers on web, the TS diff, tint, removals, "Next change", the 60% banner rule | 2–3 | The release; look checked against the reference screenshots |
| **P5** Native highlights | `nv-editor` diff, then three renderers | 3 | As P3 |
| **P6** *All activity* push | Fan-out, collapsing, quiet hours, settings switch | 1.5 | The release |

**Total:** about **16–18.5** sessions; call it **16–19** to leave
room for what P0 finds. The panel on every platform (P0–P3) is
**9.5–11**.

**Ordering:**
- P1a can ship tomorrow. It's independent.
- P2 needs P1. P3 needs P1 (it can run alongside P2).
- P4 needs P2 (seen writes). P5 needs P4's test vectors.
- P6 needs P1 only, but goes last on purpose: it's the noisiest part
  and should come after people have used the quiet default.
- If P0 shows big markers, P4 starts with Fallback A instead.

**Migration approval:** only P1 adds schema. Ask Devon for 036 with the
SQL in §1.2 in front of them before P1 merges. If core-auth's 035 is
renumbered meanwhile, recheck the number.

---

## 6. Risks and how each is tested

### 6.1 Equivalence tests

| Risk | Test |
|---|---|
| The web (TS) and the Rust diff disagree on which blocks changed | Shared test vectors in `shared/test-vectors/catchup/*.json`: a starting doc, a marker, a list of edits by several clients, the expected changed blocks and removals. Run by both `vitest` and `cargo test`. Includes concurrent edits, deletes, moves, formatting, and own-client exclusion |
| The highlights disagree with the panel ("edited" in the panel, no tint on the page, or the reverse) | A server test builds edits, writes a marker, and checks that `page_edits` count = the number of blocks the TS diff returns |
| The repository behaves differently from the old SQL (coalescing port, notifications port) | The port recipe's rule: same rows, same order, checked by the existing route tests plus new ones run before and after the port |
| SQLite and Postgres disagree later | New queries use only portable SQL and the predicate helpers, so they run on the Postgres test lane when it exists. Listed in "For the Postgres phase" |
| Offline replay moves a cursor backwards | Unit tests on the "latest wins" upserts; an `nv-store` test that replays an old queue after a newer server write |

### 6.2 Access tests

One matrix test (`tests/catchup-access.test.ts`), run for **both**
`GET /api/catchup` and `GET /notifications`. Each case: create the
activity, change access, read.

- Notebook grant revoked → nothing from that notebook.
- Page moved to Trash; section in Trash; notebook in Trash → gone.
- Page locked by someone else → gone. Locked by you, this sign-in not
  unlocked → listed, no snippet, no body.
- Private task, team-only task audience → not shown to others.
- Single-page share → title only. No notebook name, no sibling pages,
  no moves.
- Page moved into a notebook you can't see → drops out.
- Removed from the workspace → nothing from it, except your own invites
  and access requests in *For you*.
- Muted notebook → nothing in Catch up, but a mention there still
  reaches *For you* and pushes.
- Push fan-out: access revoked between the edit and the push → no push.

### 6.3 Load of per-user markers

| Risk | Test |
|---|---|
| `page_seen` grows without bound | A housekeeping test: cursor moves delete rows, the 30-day window prunes, the 500 cap nulls the oldest markers. A synthetic load test: 1,000 users × 2,000 pages × random opens for 30 simulated days; assert rows ≤ users × 500 and table size under a budget set from P0 |
| Seen writes overload SQLite's single writer | Batching: at most 1 write per page visit, batches of 50. The load test measures writes per second at 1,000 active users and compares it to the save rate from P0 |
| The Catch up query is slow | `EXPLAIN QUERY PLAN` checks in a test that the new indexes are used. A bench with 100k `activity` rows and 200 notebooks: p95 under 150 ms |
| Big markers | P0 measurement, then the 32 KB cap (logged when hit) |
| Snippet diffs are expensive | Lazy, cached, capped at 20 pages per load; a bench on the largest P0 `ydoc` |

### 6.4 Other risks

- **Push noise** (P6): collapse keys plus 30-min buckets, tested with a
  fake deliver that records sends; a burst of 100 saves → 1 push.
- **Mentions lost to the 20-a-minute cap**: follow pushes never write
  `notifications` rows; a test fires 100 edits plus 1 mention and checks
  the mention arrives.
- **Highlights look noisy**: the 60% banner rule; Devon checks
  screenshots before P4 ships; settings switch per device.
- **Toast nagging**: once per return after 8 h; a test with fake timers.

---

## 7. Fit with the Postgres migration

Plan: `docs/design/postgres-migration.md` (branch
`design/postgres-and-template`). Progress:
`docs/design/postgres-migration-progress.md` on main.

- **Repositories from day one.** All new SQL in
  `server/data/catchup/repo.ts` and `server/data/notifications/repo.ts`.
  No new `db.prepare` in routes.
- **Scopes:**
  - follow levels, cursors, `page_seen`, the Catch up read:
    `withAccountScope(userId)` (they cross the user's workspaces);
  - `page_clients` writes from collab: `withOrgScope(workspaceId)`;
  - push fan-out and housekeeping: `withSystemScope('catchup-push')`
    and `withSystemScope('housekeeping')`.
- **Domains it touches:**
  - **13c (comments, activity):** not started. P1 claims it and ports
    `routes/activity.ts` and `routes/comments.ts` as part of the
    coalescing fix. That adds about 1 session to P1 (included above)
    but avoids two workers editing the same file.
  - **11 (notifications):** P1a ports just `routes/notifications.ts`.
    The rest of domain 11 (`reminders/*`, `notifications.ts`) stays
    for its own PR. Push fan-out (P6) uses `deliver.ts` as it is.
  - **5 (pages, collab):** `page_clients` adds one write in
    `collab.ts`. It goes through the new repo, called outside any
    synchronous transaction.
- **No new triggers.** Cleanup is cascades plus housekeeping, so the
  ~43-trigger port doesn't grow.
- **Cursors are timestamps** plus a UUIDv7 tie-break, never
  `activity.id` (AUTOINCREMENT) or `feed_meta.seq` (which becomes
  `xid8`). They mean the same thing on both engines.
- **Ids:** UUIDv7 (`newId()`). `activity` keeps its integer id; only
  its order changes meaning on Postgres, and we don't use it.
- **RLS:** every new row has `workspace_id` (→ `org_id`). Account
  reads use `current_account()` plus `current_orgs()`. Outsider page
  shares are keyed by the page's org, so the outsider's `follow_levels`
  and `catchup_cursors` row lives in the page's org and is readable by
  account (state this in the RLS policy list).
- **Outbox:** when ADR-066/072's outbox lands (P3 of the Postgres plan),
  session building and push fan-out can read `notivelo.page.edited`
  events instead of `activity`. The repo's function signatures don't
  change.
- **"For the Postgres phase" list gets:** the in-memory rate limits
  (per instance), the in-memory snippet cache, `marker` BLOB →
  `bytea`, and the partial unique indexes on `follow_levels` (which
  Postgres supports as they are).

---

## 8. The five open questions, for Devon

**1. In a muted notebook, do @mentions and assignments still reach
you?**
→ *Recommend yes.* Muting hides the notebook's general changes, not
things meant for you (Slack works this way). Otherwise muting can
silently swallow a question.

**2. Ship three levels (All activity / Catch-up only / Muted) and drop
"Mentions & tags"?** Following a task tag could come later as a
separate toggle on the tag.
→ *Recommend yes.* Mentions already always push, and pages have no tags.

**3. One panel with two tabs (For you | Catch up) behind the bell, with
the badge counting only For you?**
→ *Recommend yes.* No second inbox, no second unread state, and the
badge keeps its meaning.

**4. With no tree dots, may the default level show one merged return
toast** ("2 mentions · 14 changes in 3 notebooks"), at most once per
return after 8 h away?
→ *Recommend yes.* Otherwise *Catch-up only* is almost invisible. It
replaces the mention toast, so it's never two toasts.

**5. Ship order: the panel everywhere first, then web highlights, then
native highlights** (block tint, one diff in the Rust core)?
→ *Recommend yes.* The panel carries most of the value. Highlights are
the costly part, and their size gets measured first (P0). If they turn
out costly, use Fallback A (block hashes) or B (a banner into Version
history).

**Also for Devon (not from the review):**
- **Migration 036** with the SQL in §1.2. *Recommend approving* when
  P1 is ready. It's additive only, and it also carries the waiting
  `push_mentions` column.
- **30-day window** for Catch up. *Recommend yes:* it keeps the panel
  short and the tables small.
- **Ship P1a (the bell's access fix) now**, on its own. *Recommend yes:*
  it's a privacy fix and needs no migration.
