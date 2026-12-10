# Catch up: server API (P1)

Status: **built (P1), not released.** For the web (P2) and native (P3) workers.
Plan: `docs/design/catch-up-plan.md` (branch `design/catch-up-plan`). Code: `server/catchup.ts` (rules),
`server/routes/catchup.ts` (routes), `server/data/catchup/repo.ts` (SQL), migration `036-catch-up.sql`
(SQLite and `server/migrations/pg/`). Tests: `tests/catchup.test.ts`.

All routes are under `/api`, need a signed-in, verified user (as every other route), and run in the caller's
account scope. Errors use the app's usual shape, `{ error, code? }` with an HTTP status (not RFC 9457 yet, to match
the rest of the API). Times are ISO-8601 UTC strings (`2026-12-09T15:31:29.771Z`).

## Concepts

- **Scope**: a notebook you can see that someone else can see too, or a page shared with you on its own (a page
  share, without access to its notebook). Notebooks only you can see never appear.
- **Level** per scope: `all` (Catch up, plus *All activity* pushes once P6 ships), `catchup` (default), `muted`
  (nothing from it in Catch up). Personal items (@mentions, replies to your threads, assignments, shares, access
  requests) always go to the bell's *For you* list (`GET /notifications`), at every level, muted included.
- **Cursor** per scope ("caught up to"): the later of the stored cursor, the release moment (when migration 036 was
  applied), when you joined the workspace / got the grant / got the page share, and now − 30 days. A new grant
  starts clean; nothing older than 30 days is ever listed.
- **Seen** per page: a page lists only what others did after max(cursor, when you last saw it). A page is seen when
  - the client reports it opened (`POST /catchup/seen`, after 3 s in the foreground), or
  - **you edit it** (any client: recorded by the server when the collab room saves), or
  - **you comment or reply on it** (server-side).
  Editing/commenting clears the page's items for you: others' edits and comments up to that moment.
- **What counts** (others only, never your own actions): edits and renames, new comments, replies, resolved threads,
  tasks added to the page, tasks completed on it. Pages in Trash (or in a trashed section/notebook), pages locked by
  someone else, tasks you can't see, and anything from a notebook you lost access to are left out at read time.
- **Off switch**: `catchUp: false` in the notification settings. Then every Catch up route answers "empty, disabled",
  seen writes and Yjs client ids are not stored, and nothing is counted. Clients show no tab count, no toast.
- **Never in the badge**: Catch up is not part of `GET /notifications`' `unread` and must never feed the bell badge or
  the app icon badge. Only *For you* (the bell) counts.

## Settings (existing route, new fields)

`GET /notifications/settings`, `PATCH /notifications/settings` (partial body). New boolean fields, all default `true`:

| Field | Meaning |
|---|---|
| `catchUp` | Catch up on/off (off: nothing collected or shown, no return toast, no tab count) |
| `catchUpToast` | The merged return toast ("2 mentions · 14 changes in 3 notebooks") on/off, on every device |
| `pushMentions` | Push for @mentions (Settings → "Notify me about @mentions"). The bell row is still written |
| `pushFollowed` | Push for scopes set to *All activity* (P6). Only `level = 'all'` ever pushes; this is the master switch |

Non-boolean values → 400.

## Routes

### `GET /catchup` — the list

Query: `cursor` (from `next_cursor`), `limit` (1–20, default 20), `scope` (a notebook id or shared page id: only that
scope, for "Catch up on this notebook").

```jsonc
{
  "enabled": true,                       // false: Catch up is off; items is [] and the client shows nothing
  "generated_at": "2026-12-09T15:31:29.797Z", // pass as upTo to POST /catchup/read
  "items": [                             // groups in the order of their newest page
    {
      "notebook": { "id": "…", "name": "Projects", "workspace_id": "…" }, // null: "Shared with me" (single-page shares)
      "pages": [
        {
          "id": "…", "title": "Roadmap",
          "actors": [{ "id": "…", "name": "Ann" }],
          "latest_at": "…",
          "counts": { "comments": 1, "replies": 0, "resolved": 0, "edits": 1, "renames": 0, "tasks_added": 1, "tasks_done": 0 },
          "snippet": "Ship it",            // newest comment/reply/task text, 60 chars, mentions as @Name; null for edits only
          "locked": false                   // your own locked page: snippet is null until this sign-in unlocks
        }
      ]
    }
  ],
  "total_pages": 1,
  "next_cursor": null                    // "+N more pages": GET /catchup?cursor=…
}
```

Pages are newest first (`latest_at`, then id). `edits` counts editing sessions (one per person per ≤15 min of
editing). A single-page share shows its title only: no notebook name, nothing around it.

### `GET /catchup/count` — tab count and toast numbers

```json
{ "enabled": true, "toast": true, "generated_at": "…", "pages": 3, "changes": 14, "notebooks": 2 }
```

`toast` is the `catchUpToast` setting (false when Catch up is off). Show it as a quiet grey number on the
*Catch up* tab; never add it to the badge. Poll on focus / every 5 min / debounced `activity` socket events.

### `GET /catchup/pages/:id/edits` — "edited 4 paragraphs: '…'" (lazy, on expand)

```json
{ "page_id": "…", "paragraphs": 4, "first_line": "Budget moved to Q2…", "since": "…" }
```

Compares the page now (the live room if open) with its newest stored version from before your cursor/last visit.
No such version: `paragraphs` and `first_line` are null (show just "edited"). 404 without access.

### `POST /catchup/read` — mark read

Body: `{ "scope": "all" | <notebookId> | <shared page id> | <pageId>, "upTo": <generated_at> }`.

- `all`, a notebook, or a shared page: moves those cursors to `upTo` (never backwards) and forgets seen rows behind
  them. Use the list's `generated_at`, so changes that arrived after the list was built stay.
- Any other page id (a page in a notebook you follow): marks just that page read (the row's ×).

`upTo` later than the server's clock is clamped to now; not an ISO UTC time → 400. Unknown/unreadable page → 404.
Answer: `{ "ok": true, "scopes": 2 }`.

### `POST /catchup/seen` — pages opened (batched, offline queue replay)

Body: `{ "items": [{ "pageId": "…", "seenAt": "…", "marker": "<base64>" | null }] }`, 1–50 items.

- Latest wins per page (an older `seenAt` never moves it back), so offline queues can replay in any order.
- A page with nothing new since the cursor is accepted and dropped (no row). A page you can't open is skipped.
- `marker` (P4 highlights; first byte = format version, 1 = Yjs state vector + delete set, 2 = block hashes):
  omitted/null = "seen, no highlight baseline"; over 32 KB = stored as null.
- Answer: `{ "accepted": n, "stored": m }`. Catch up off: `stored` is 0.

Send after the page has been in the foreground for 3 s (and again on leave with the final marker, P4). Editing and
commenting don't need a call: the server marks those.

### `GET /pages/:id/seen` — your seen state for one page (highlights, P4)

```json
{ "page_id": "…", "seen_at": "…" | null, "marker": "<base64>" | null, "own_clients": [123456, 987654] }
```

`own_clients`: your Yjs client ids on this page (newest 200), recorded by the collab server, so highlights can leave
out your own edits. 404 without access.

### `GET /follow` — your levels

```json
{ "items": [{ "scope": "notebook" | "page", "id": "…", "name": "Projects", "workspace_id": "…", "level": "catchup" }], "next_cursor": null }
```

Every scope you have (notebooks first, by name; then single-page shares by title).

### `PUT /follow/:id` — set a level

Body `{ "level": "all" | "catchup" | "muted" }` → the item as in `GET /follow`. `:id` is a notebook id or a shared
page's id from `GET /follow`. Other value → 400; not one of your scopes → 404.

## Rate limits (per user, in memory, per server instance)

| Route | Limit |
|---|---|
| `GET /catchup` | 30/min |
| `GET /catchup/count`, `GET /follow`, `GET /pages/:id/seen` | 60/min (shared) |
| `GET /catchup/pages/:id/edits` | 60/min |
| `POST /catchup/seen` | 60 calls/min, 50 items each |
| `POST /catchup/read` | 30/min |
| `PUT /follow/:id` | 30/min |

Over the limit: 429 with `Retry-After` (seconds). Clients keep their seen queue and retry later.

## Not in P1

- *All activity* push fan-out (P6). `pushFollowed` and `level = 'all'` are stored now; nothing pushes yet.
- Highlights (P4/P5): the marker format; the server stores and returns markers as opaque bytes.
- The return toast is client-side: show it after 8 h away, at most once per return per device, only when
  `GET /catchup/count` says `toast: true` (and merge it with the mention toast: never two toasts).

## Answers to the plan's §8 questions (least obtrusive)

1. **Muted notebooks and personal items:** muting removes the notebook from Catch up (and from *All activity*
   pushes). It never adds anything: @mentions, replies and assignments stay as they are today in *For you*.
2. **Levels:** three only (All activity / Catch-up only / Muted); no "Mentions & tags" level.
3. **One panel:** two tabs behind the bell (For you | Catch up). The badge, and the app icon badge, count *For you*
   only; Catch up has a quiet grey count on its tab, no red.
4. **Return toast:** it replaces the mention toast (never two toasts), at most once per return after 8 h away, and
   is easy to turn off: `catchUpToast` (a "Don't show this again" on the toast itself plus the Settings switch),
   synced across devices. Catch up off means no toast at all.
5. **Ship order:** panel everywhere first, then highlights (block tint only, behind a per-device switch), then
   *All activity* pushes last. Pushes only for scopes the user set to *All activity*, and `pushFollowed` can turn
   them all off.
