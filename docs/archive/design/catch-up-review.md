# "Catch up" proposal: review and corrections

Status: review only. Nothing is planned or built. Checked against `origin/main` at 4f482197 (server, web) and
`origin/rewrite/native` at a773fe71 (Rust core, Apple, Android, Windows), 2026-12-08.

## 0. The proposal as reviewed

- **Follow levels per notebook**, set from the notebook's menu: *Every change* (push as things happen), *Mentions &
  tags* (push only for an @mention or a followed tag), *Summary on demand* (the default: nothing pings, changes collect
  quietly), *Muted*.
- **No unread dots in the tree.**
- **Catch-up panel.** Slim, opened from the bell or a shortcut, slides over the page. Grouped by notebook, then page,
  with one-line snippets of new comments, replies (answered questions), edits and tasks. "Mark all read".
- **Highlighted changes.** Opening a page tints what's new since your last visit, with a small "Next change ↓"
  control. The tint goes once seen.
- Already shipped: @mention push (v1.5.49, always on), the bell with its unread badge, and the mention catch-up toast
  on open, on web and native.

## 1. What exists today

| Data | Where | What it gives catch-up | Gaps |
|---|---|---|---|
| Comments, threads | `comment_threads`, `comments` (008); anchored in the page's Yjs doc by a `comment` mark | Who wrote what, when, on which page; resolve state | No per-user read state. No "question" or "answered" concept: a reply is a reply |
| Notifications (the bell) | `notifications` (008): one row per recipient, `read_at`; `server/notifications.ts` | Mentions, replies to threads you're in, assignments, shares, invites, reminders, access requests | 20 a minute per recipient; anything over that is **dropped silently**. 10-minute dedupe per (kind, actor, link). Access is checked **when the row is written**. On read, `GET /notifications` filters only locked pages, not revoked grants or Trash (see §2 M4) |
| Activity feed | `activity` (008), `server/routes/activity.ts` | Who changed what, per workspace: created, renamed, moved, deleted, edited, completed, assigned, commented. Visibility is judged when the feed is read (notebook grants, page shares, task audience, locks) | Page edits coalesce **only while the entry is the newest in the workspace**. Two people editing at once write a row every save. No `page_id` column: comments point at the comment id, tasks at `task_id`. `summary` text is frozen when written (old titles). Edits with no known actor (some server-side edits) are skipped. No retention |
| Account change feed | 034 `feed_changes`, `feed_access`, `GET /api/changes`; native `nv-sync::feed` | "This record changed" plus revocations, per account, with a cursor. Used offline-first by the native apps | A last-modified index, not a history: it can't say what changed or who did it. Its `seq` is correct only because SQLite has one writer; the Postgres plan replaces it with `xid8` |
| Page content | `pages.ydoc` = full `Y.encodeStateAsUpdate`, saved 1–5 s after edits (`collab.ts`, `SAVE_DEBOUNCE_MS`, `SAVE_MAX_WAIT_MS`); `pages.text` = extracted plain text | Current state only | Server docs are `new Y.Doc({ gc: true })`: deleted content is collected, so Yjs's built-in snapshot diff (which needs `gc: false`) is not available |
| Versions | `page_versions` (009), `server/versions.ts`: full Yjs state, at most one per page per 10 min. Keeps all from the last 24 h, then 1 an hour to 7 days, then 1 a day, up to 200 | A coarse "state at time T" | 10-minute resolution, and it thins out with age. No author per change: `author_id` is the last editor before the snapshot |
| Per-user page last-opened | **None.** No `last_opened`, `last_seen` or visit table on the server or in the native store | – | Must be added |
| Which Yjs client is which user | **None.** No `PermanentUserData`, no clientID→user map. `collab.ts` only knows per save who inserted mentions and task references | – | Needed to keep your own edits out of your highlights |
| Mention catch-up toast | Web: `noteapp.mentionsSeen.<userId>` in local storage. Native: `nv-core::catch_up` plus Apple/Android/Windows toasts. Per device | A once-per-return notice for unread mentions | Mentions only |
| Push | `server/mentionPush.ts` through `reminders/deliver.ts`: Web Push, APNs, FCM, WNS. Idempotent per `mention:<id>`. Uses tag/collapse ids per thread or page | Delivery to every device | Only `mention` notifications push. Quiet hours (`reminders/quiet.ts`) apply only to reminders. No per-user push setting yet (the `push_mentions` column waits for a migration slot; 035 clashes with `feat/core-auth`) |
| Native offline | `nv-store` caches `page_docs` (Yjs) and queued updates. The tree and tasks come from the change feed. `nv-editor` already has `StickyIndex` helpers (`bind.rs`) | Highlights could be computed from a cached page | Activity, comments and notifications are online-only on native |
| Tags | `tags`, `task_tags` (014): **task** tags, shared across a workspace | – | Pages have no tags. There are no #hashtags in page text and no "follow a tag" anywhere |

## 2. Issues by severity

### Blockers: the proposal can't be built as written

**B1. "Mentions & tags" is not a real level.**
- @mentions already push for everyone, always (v1.5.49). So this level adds nothing for mentions over *Summary*.
- "Tags" can only mean task tags. Pages have none, and there is no #tag-in-text and no tag following.
- Tags are workspace-wide while follow levels are per notebook. "Follow a tag" doesn't fit a notebook menu.
- What would actually change between *Summary* and *Mentions & tags* is undefined.

**B2. Nothing records "your last visit".**
- There is no per-user, per-page seen state. Versions are 10 minutes apart and thin out, so "since your last visit"
  can't be rebuilt from them with any accuracy.
- Without a seen marker, neither the panel ("new since…") nor the highlights work.

**B3. Highlights need a precise, edit-proof marker, and the obvious ones fail.**
- A timestamp alone can't find text inside a Yjs doc.
- Text offsets or a plain-text diff (`pages.text` now against a version) drift after concurrent edits. They would
  tint the wrong words, and they miss formatting, moves and task changes.
- Yjs snapshot diffs (`Y.snapshot` with y-prosemirror's change view) need `gc: false` on every doc, everywhere. That
  makes docs grow forever and changes the storage format for web, server and yrs. Not worth it.
- Your own edits from another device or session must not be tinted. Nothing maps Yjs clientIDs to users today.

**B4. "Every change" would flood the bell and lose items.**
- If it goes through `notify()`, each save is a bell row and a push. Typing saves every 1–5 s. The 20-a-minute cap
  then **drops** items, including real mentions that arrive in the same minute.
- The 10-minute dedupe hides the second edit but also the roll-up you'd want.
- Mobile push services throttle senders that push a lot, and a buzz per paragraph is not "following".

### Major: it would work badly or leak

**M1. Two inboxes.** The bell already holds "things for you" with a badge and a toast. A second panel with its own
"Mark all read", plus a second toast, gives people two unread states that drift apart. It also isn't clear which one
a reply to your comment belongs to: it's in the bell today, and the proposal lists "replies" in the panel.

**M2. *Summary on demand* has no way to be noticed.**
- No dots, no badge, no push: the only way in is remembering to open the panel.
- In practice, the default level is invisible. That's fine for the noise problem, but then the feature hardly gets
  used.

**M3. The edit unit is undefined.**
- Raw saves (every few seconds) and activity rows (which split when two people edit at once) are both too fine.
- "One-line snippets of edits" needs a text diff. That means a Yjs decode of two states per page, each time the
  panel opens. Unbounded, that is expensive for big pages.

**M4. Privacy is judged at the wrong moment if existing rows are reused.**
- `notifications` checks access when it writes a row. The panel must check when it reads: grants revoked since, pages
  moved to Trash, pages locked by someone else, private tasks, team-only task audiences.
- Snippets are content, so they must follow the locked-page rule: nothing for anyone but the locker, and no body even
  for the locker until this sign-in unlocks (as `lockedView` does in `routes/notifications.ts`).

**M5. Page shares don't fit per-notebook levels.**
- People with a single-page share, including outsiders who aren't workspace members, can't see the notebook or its
  menu. So they have no follow level.
- Their changes must never mention sibling pages, sections or the notebook name. The activity read already does this
  for page shares: edits and renames only, not moves.

**M6. Per-user per-page state can grow without bound.**
- Users × pages ever opened × marker size. With a Yjs snapshot of 1–10 KB, 1,000 users × 2,000 pages is up to about
  20 GB. A write on every page open also adds load on SQLite's single writer.

**M7. Postgres conflicts.**
- The plan (`docs/design/postgres-migration.md` on `design/postgres-and-template`) must port about 43 SQLite
  triggers. It replaces the feed's `seq` with `xid8` and puts an `org_id` RLS key on every row. Domains 11
  (notifications) and 13c (comments, activity) aren't ported to repositories yet.
- Any cursor built on `activity.id` (AUTOINCREMENT) or `feed_meta.seq` changes meaning there. More triggers add to the
  port.
- Per-user rows for page-share outsiders cross orgs, so the scope must be stated.

### Minor

- **m1. "Answered questions"** has no data behind it. A reply is a reply. Use "replies to threads you're in" and
  "resolved".
- **m2. "Goes away once seen"** is undefined: on open, on scroll-past, or on leaving? If the tint fades while you
  read, it's jarring. If it stays forever, it's noise.
- **m3. Deletions** can't be tinted (there's no text left). The proposal doesn't say what happens to them.
- **m4. Defaults for existing members.** The first catch-up mustn't show months of history. The same applies to a
  notebook just granted to you, and to a workspace you just joined.
- **m5. Offline.** The panel needs the server: activity, comments and notifications aren't cached on native. Seen
  markers made offline must sync later.
- **m6. Four editors.** Web (ProseMirror with y-prosemirror) and three native renderers would each draw the tint.
  Doing it four times costs four times as much, and the native look must match the web exactly
  (`feedback-native-look`).
- **m7. Canvas pages and ink.** Changes sit in several text boxes on one page, so "Next change" must jump between
  boxes. Ink is on hold. When it returns, strokes aren't covered by text highlighting.
- **m8. Pre-existing:** the activity read hides notebooks in Trash (`NOTEBOOK_VISIBLE`) but not a single trashed
  page's `edited` and `renamed` entries. The catch-up read must use `PAGE_VISIBLE`.

## 3. Corrections

| # | Issue | Correction |
|---|---|---|
| C1 | B1 | **Three levels, not four:** *All activity*, *Catch-up only* (default), *Muted*. @mentions, replies to your threads, assignments and shares are *personal*: they always reach the bell and push as today, whatever the level (Slack works this way; see Q1). Drop "tags" from follow levels. If wanted later: a "Follow tag" toggle on a task tag (workspace-wide), whose new and completed tasks join catch-up and, optionally, push |
| C2 | B2, M6 | **Two-tier seen state.** (a) `catchup_cursor(user, notebook)`: "caught up to" time. "Mark all read" moves it to now; so do a first visit and a new grant. (b) `page_seen(user, page)`: written **only for pages changed since that cursor**, and deleted when the cursor passes them. So rows exist only for unread-then-opened pages. They are cleared by "Mark all read" and capped (e.g. 500 per user, oldest go first, which means "no highlight"; the page still counts as read). Write on leave, or after about 3 s visible, batched. No write on each keystroke or open |
| C3 | B3 | **Mark with Yjs ids, not offsets.** At "seen", store the page's Yjs **state vector** plus its **delete set** (an encoded `Y.snapshot`, compressed). On the next open, the client tints every item whose id is not covered by that state vector, and puts a small "removed" marker where items are newly in the delete set. Item ids never move, so this stays right after any concurrent edit and needs no `gc: false`: tombstones of deleted text keep their place in the text even with gc on. **Tint whole blocks** (a paragraph or list item that has new content), not characters: cheaper, steadier, and readable in four renderers |
| C4 | B3 | **Leave your own edits out.** The server records `page_clients(page_id, client_id, user_id)` when a socket's update carries a new clientID (it already knows the socket's user). One row per editing session per page, pruned with the page. Items from your own clients are never tinted, and your own edits don't make a page "changed" for you |
| C5 | B4, M3 | **One edit unit: a page session.** Per page, per author: edits with no gap longer than 15 min form one session ("Ann edited Roadmap · 4 paragraphs · 10:02–10:40"). Built when read, from `activity` and `page_clients`, not from raw saves. *All activity* push: the first session in a page pushes once, with a collapse id per page (APNs `thread-id`/collapse, FCM `collapse_key`, Web Push `tag`, WNS tag). Later sessions replace it at most every 30 min, as "Ann and 2 others edited Roadmap". Respect quiet hours. **Never write these to `notifications`**: the 20-a-minute cap stays for personal items only |
| C6 | M3 | **Snippets.** Comments, replies, resolves and tasks: real text, cheap, from their rows. Edits: count plus first changed line, worked out **lazily** when the page row is expanded. Use the room's in-memory doc if it's open, else one decode of `pages.ydoc`. Cache per (page, seen-marker hash). Cap at 20 pages per panel load; beyond that, show "+12 more pages" |
| C7 | M1, M2 | **One inbox, two tabs.** The bell opens one slim panel: **For you** (today's notifications, unchanged) and **Catch up** (followed changes). The badge counts only *For you*. *Catch up* shows a quiet count in its tab. The shortcut opens the panel on *Catch up*. "Mark all read" works per tab. A reply to your thread stays in *For you* and appears on the page row in *Catch up* without counting twice |
| C8 | M2 | **How *Catch-up only* gets noticed without dots.** (1) The existing on-open toast becomes **one** toast that covers both: "2 mentions · 14 changes in 3 notebooks". It shows at most once per return after 8 h or more away, per device, and never as two toasts. (2) The notebook menu gets "Catch up on this notebook" (the panel, filtered). (3) The page itself: highlights plus "Next change ↓" when you open it anyway |
| C9 | M4, M5 | **Judge access when reading, always.** Build catch-up from `activity`, `comments` and `tasks` rows filtered with `PAGE_VISIBLE`, `NOTEBOOK_VISIBLE` and `TASK_VISIBLE` for the reader. Leave out Trash. Leave out pages locked by others; show your own locked pages without snippets until unlocked. A revoked grant or a moved page simply drops out. Single-page shares get a page-level follow (*Catch-up only* by default) and a **Shared with me** group with the page title only. Fix `GET /notifications` to re-check page access as well (pre-existing, §2 M4) |
| C10 | m2 | **"Seen" defined.** A page is seen when it has been open and in the foreground for 3 s or more, on any device; the server keeps the latest. The tint stays for that whole visit, and "Next change ↓ (3 of 7)" counts down as each tinted block scrolls into view. When you leave, the page's marker moves to now, so the next visit starts clean. Live edits by others while you're on the page appear with the normal collab cursor, not as tint |
| C11 | m4 | **Defaults.** Every existing member is on *Catch-up only* in every notebook. All cursors start at the release moment, so no backlog. A new grant or a joined workspace starts at that moment. Notebooks only you can see are left out of catch-up (nothing to catch up on) |
| C12 | m5 | **Offline.** The panel says "Catch up needs a connection" plus the last fetched list (native caches it in `nv-store`). Highlights work offline from the cached `page_docs` and a locally kept seen marker. Seen markers made offline are queued and merged on the server, latest wins |
| C13 | m6 | **One implementation of the diff.** Work out the changed blocks in `nv-editor` (Rust, which already has `StickyIndex`), and ship it to the web as WASM (the ink crate already builds to WASM), or keep a small TS twin with shared test vectors. Each renderer only draws a block tint and the control. Phase it: panel everywhere first, then highlights on web, then native |
| C14 | M7 | **Built for Postgres from the start.** New tables in repositories (`server/data/catchup/repo.ts`), portable SQL, **no new triggers**. Ids: UUIDv7. Times: ISO now, `timestamptz` later. Cursors are **timestamps plus a UUIDv7 tie-break**, never `activity.id` or `feed_meta.seq`. Every row carries `workspace_id`, which becomes `org_id`. Follow and cursor rows are account-scoped reads across orgs (`withAccountScope`; Postgres `current_account()` with an `org_id` column). Outsider page shares are keyed by the page's org. Take the migration number after `feat/core-auth`'s 035. When the outbox (ADR-066/072) lands, session building can read from it instead of `activity` |
| C15 | M3 | **Fix activity coalescing** (needed by C5, and by the existing feed): coalesce `edited` per (page, actor) within the window whether or not other rows came in between, and add a nullable `page_id` to `activity` for comments and tasks on a page |

## 4. Corrected proposal

**Levels** (notebook menu → "Follow"; for a single shared page, that page's menu):
- **All activity**: catch-up, plus a push per page session (collapsed, at most every 30 min per page, quiet hours
  respected).
- **Catch-up only** (default for everyone, existing members included): no pushes; changes collect in *Catch up*.
- **Muted**: not in catch-up, no highlights.
- Always, at every level: @mentions, replies to your threads, assignments, shares and access requests go to the bell
  (*For you*), and @mentions push, as today. Tag following is left out of v1 (Q2).

**Panel:** the bell opens one slim panel that slides over the page, with **For you** | **Catch up**.
- *Catch up* is grouped by notebook, then page. Each page row shows:
  - who and when ("Ann, Sam · 2 h ago");
  - one line per kind: "3 new comments", "2 replies", "resolved 1", "edited 4 paragraphs", "added 2 tasks · completed
    1";
  - the first comment or edit line as a snippet.
- Opening a row opens the page with highlights.
- "Mark all read": per page (swipe or ×), per notebook, or all.
- A *Shared with me* group holds single-page shares. The badge counts *For you* only.

**Return toast:** one toast, existing mentions and catch-up merged, at most once per return after 8 h or more away.

**On the page:**
- Blocks with content new since your last visit get a faint tint; removals get a small marker.
- "Next change ↓ (n of m)" jumps across text boxes.
- The tint stays for the visit. On leave, the page is caught up.
- Your own edits from any device are never tinted.

**Data:**
- New tables: `follow_levels(user_id, workspace_id, notebook_id | page_id, level)`;
  `catchup_cursors(user_id, workspace_id, notebook_id, caught_up_at)`;
  `page_seen(user_id, workspace_id, page_id, seen_at, seen_marker BLOB)`, short-lived and capped;
  `page_clients(page_id, client_id, user_id)`.
- Catch-up is assembled when it's read, from `activity` (with coalescing fixed and `page_id` added), `comments` and
  `tasks`, with access judged at that moment.
- Nothing new goes in `notifications` except what's personal.

**Phases:**
- 1: server, data, the panel on web and native, the merged toast.
- 2: web highlights.
- 3: native highlights through `nv-editor`.
- 4: *All activity* push.
- Measure first (Postgres P0 already plans this): the largest `ydoc`, the size of a seen marker, and saves per minute.

## 5. How others do it

| Product | Catch-up model | Takeaway |
|---|---|---|
| **OneNote** | Unread changes show as **bold** page and section names in the tree. "Mark as read". Changed paragraphs carry author colours (Show recent edits / by author). No push | OneNote's main cue *is* the tree marker Devon ruled out. Without it, our page highlights and the panel have to do that job, so the merged toast (C8) matters more |
| **Notion** | An inbox of things for you, plus updates on pages you follow; following is per page and automatic for pages you create or are mentioned on. Page history shows edits | A single inbox, with personal and followed updates as two views of it. This supports C7 |
| **Google Docs** | Comment notification setting per doc (all / only yours / none). "See new changes" highlights what changed since your last view, author-coloured. Changes go out by email digest, not per keystroke | Highlight since last view, made on request, with per-doc notification levels. This supports C3, C5 and C10 |
| **Slack** | Per channel: all messages / mentions only / nothing, plus mute. Mentions still come through when a channel is muted. Unread channels are bold. Activity tab plus a "Catch up" flow on mobile | Personal mentions override channel levels. This supports C1 and Q1. Slack also relies on bold unread channels, as OneNote does |

## 6. Open questions for Devon

1. **Do @mentions and assignments still reach you in a *Muted* notebook?** *Recommend yes:* muting removes the
   notebook's general changes, not things addressed to you (as in Slack). Otherwise a mute silently swallows a
   question meant for you.
2. **Drop "Mentions & tags" and ship three levels** (*All activity* / *Catch-up only* / *Muted*), with "Follow tag"
   on task tags as a later separate toggle? *Recommend yes:* mentions already always push, and pages have no tags.
3. **One panel with two tabs (*For you* | *Catch up*) behind the bell, badge counting only *For you*?** *Recommend
   yes:* it avoids two inboxes and two unread states, and leaves the bell badge meaning what it means today.
4. **Without tree dots, may the default level show one merged return toast** ("2 mentions · 14 changes in 3
   notebooks"), at most once per return after 8 h away? *Recommend yes:* otherwise *Catch-up only* is effectively
   invisible.
5. **Ship order: the panel everywhere first, then highlights on web, then native** (block-level tint, one diff in
   the Rust core)? *Recommend yes:* the panel carries most of the value. Highlights are the costly part, four
   renderers matched to the native look, and should follow once the seen-marker size is measured.
