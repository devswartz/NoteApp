# "Delete forever" also removes the page's files

Status: design for the change in this branch. Owner: server (Trash, file storage).
Code: `server/data/files/purge.ts`, `server/data/trash/core.ts`, `server/storage/files.ts` (sweep).
Tests: `tests/delete-forever-files.test.ts`.

Before this change a page that was deleted forever left its uploaded files behind: the `files` rows stayed (made
private to the uploader) and so did the stored objects. Decision (Devon): **"Delete forever" also removes the page's
files, unless a file is used anywhere else, and only for new deletions.** Nothing here cleans up files orphaned
earlier.

The rule everywhere below: **wrongly keeping a file is fine, wrongly deleting one is not.** Whenever the code cannot
tell, it keeps the file.

## 1. Where a file can be referenced

A file is always referenced by its id: 32 hex characters, in the path `/uploads/<id><ext>` (`shared/fileLinks.ts`).
Documents store the unsigned path. There is no separate "attachment id": the id inside the URL is the only handle, and
a page copy, a pasted image or a moved task reuses the same id (only templates copy the file to a new id). So a
reference is "the 32 characters of the id appear in some stored content".

| # | Place | Stored in | Form | Checked by |
|---|---|---|---|---|
| 1 | Another page's content (paste, duplicated page, moved task line, any workspace) | `pages.ydoc` | Yjs update (binary); the URL is an attribute value, stored as contiguous UTF-8 | byte search |
| 2 | Another page's plain text (a URL typed or pasted as text), title, icon | `pages.text`, `pages.title`, `pages.icon` | text | text search |
| 3 | A page in the Trash (not part of this deletion) | same rows as 1 and 2 (trashed pages are ordinary rows) | same | same |
| 4 | Saved versions / history of another page | `page_versions.ydoc`, `page_versions.title` | Yjs update, text | byte / text search |
| 5 | A page that is open and has edits not saved yet (a paste seconds ago), or whose save failed | memory only: the collab room (`server/collab.ts`): its document, its plain text, an update it still holds | Yjs document | byte search of the room's state (`liveDocStates`) |
| 6 | Tasks: title, description, the notes of a task without a line on a page, the line kept for a trashed task, recurrence | `tasks.title`, `tasks.description`, `tasks.notes` (ProseMirror JSON), `tasks.trash_anchor`, `tasks.recurrence` | text / JSON | text search |
| 7 | Task notes written under a task's line on a page | the page's document (place 1) | Yjs update | byte search |
| 8 | Templates | `templates.content`, `templates.tasks` (JSON), `templates.name`, `templates.icon` | JSON / text. A template normally points at its own copies (`files.template_id`), which are never candidates | text search |
| 9 | Comments | `comments.body`, `comment_threads.quote` | text | text search |
| 10 | Shared pages (public link, page shares, invites) | no content of their own: they show the page (places 1 and 4) | – | covered by 1 and 4 |
| 11 | Notifications and activity | `notifications.title/body/link/data`, `activity.summary` | text / JSON | text search |
| 12 | Flow graphs | `flow_nodes.name/description/metadata/links`, `flow_edges.label/description/metadata`, `flow_graphs.name/description`, `flow_groups.name/description`, `flow_layout.style`, `flow_revisions.summary/client_name` | text / JSON | text search |
| 13 | Flow history | `flow_revisions.snapshot` | gzipped JSON | unpacked and searched in the server |
| 14 | Webhook payloads waiting for delivery, Core events, webhook descriptions | `webhook_deliveries.payload`, `core_webhook_events.payload`, `webhook_subscriptions.description/url` | JSON / text | text search |
| 15 | Other free text: saved task views, access requests, names of workspaces, notebooks, sections, tags, teams, people | `saved_task_views.name/query`, `access_requests.message`, `*.name`, `workspaces.icon` | text | text search |
| 16 | "What I have seen" markers | `page_seen.marker` | binary | byte search |
| 17 | The `files` row itself: attached to a page that stays, or a template's copy | `files.page_id`, `files.template_id` | foreign key | such a file is never a candidate |

All of these are searched **in every workspace**, with no access filter: a file pasted into a page of another
workspace, by another person, is kept.

The list lives in code as `REFERENCE_COLUMNS`. Columns that are not searched are in `REFERENCE_SKIP` with a reason
(the files tables themselves, the search index, which is a copy of searched text, sign-in and token tables, enums,
colours), or are skipped by name alone: `id`, `*_id`, `*_at`, `*_hash`, `*_enc`. A test ("every text and binary column
of the schema is either searched or listed as skipped") reads the schema and fails when a text or binary column is in
neither list, so a new column forces a decision. When unsure, the column is searched.

A match is any window of 32 hex characters, also inside a longer run of hex, so an id that sits next to other hex
still counts.

Not checkable from this server, so not protected (see §8): content outside this database (the Docs, Sheets and Slides
apps, other sites, a browser's clipboard, an offline device that has not synced yet).

## 2. Which files a deletion may remove (candidates)

Two groups, read before anything is deleted (`purgeCandidates`):

- **(a)** files attached to a deleted page (`files.page_id` is one of the pages);
- **(b)** files with no page (`page_id IS NULL`) that carry the mark **`files.detached_at`** and whose id appears in
  the content that goes with the deleted pages (documents, text, saved versions, comments, the tasks deleted with
  them).

The mark (migration 048, a nullable column; nothing is deleted or rewritten by the migration) is set by this code
only: when a deletion under this rule looked at a file and kept it (because something else used it, or because the
search failed), the file gets `detached_at`. So the mark means "this file was attached to a page that was deleted
forever after this feature went live". Group (b) is what lets a shared file go with its **last** page: the first
deletion keeps and marks it, the second finds it through the content.

Whose files can go through (b): only a file that was once attached to a page that has since been deleted forever under
this rule. Its uploader may be anybody, and the page that names it now may be in another workspace: that page is the
last place that uses it, which is the approved rule.

Never candidates, whatever links to them:

- a file attached to a page that stays;
- a page-less file **without** the mark. That covers every file orphaned by a deletion before this feature (their
  rows have `page_id NULL` and no mark, and nothing sets the mark for them), files uploaded without a page (workspace
  icons and the like, `/api/uploads`), and files whose page went while the kill switch was off or through the daily
  job with its setting off. **So "new deletions only" holds:** a file orphaned by an old deletion cannot be removed
  merely because its link is in a page deleted now. Tested ("files without a page are never removed because their link
  is in a deleted page");
- a template's copy (`template_id`);
- a pre-042 file whose bytes are on the server's disk and not in the object store (`sha256 IS NULL`).

## 3. The deletion

"Delete forever" (`purgeItem`), in this order. Steps 0 to 2 are the purge transaction; step 3 runs after it has
committed, in a transaction of its own, so the search (up to its time limit) never runs while an entry's row locks are
held:

0. claim the Trash entry (a no-op `UPDATE ... WHERE id = ? AND trash_id = id AND deleted_at IS NOT NULL`, the first
   statement of the transaction; a section or notebook purge then locks its sections, then their pages, before it
   touches a task or a file, so every purge locks top-down and two purges of nested entries cannot deadlock). An entry that was restored
   meanwhile is not claimed: nothing of it is changed, **no candidate is collected and no file is looked at**;
   "Delete forever" answers 404, "Empty Trash" and the daily job skip it. A restore claims the same way, so a restore
   and a purge of one entry never both go on;
1. (before) collect the candidates, from the pages read after the claim and the locks;
2. the steps that existed: tasks, search index, `UPDATE files SET workspace_id = NULL`, delete the page / section /
   notebook. The cascades remove the deleted pages' own versions, comments and shares, and set `files.page_id` to
   NULL, so what is left in the database is exactly "everything else";
3. `deleteUnreferenced`, after the purge transaction, in its own:
   1. keep only candidates that are still page-less (nothing attached them elsewhere meanwhile);
   2. read the **open rooms first** (all except the deleted pages' own), **then the database**, then the open rooms
      **a second time** (§4, §5);
   3. `DELETE FROM files` for the candidates nobody references (`... AND page_id IS NULL`);
4. mark what was kept (`detached_at`).

"Empty Trash" and the daily job delete entry by entry as before (each entry its own transaction), collect the
candidates of each entry, and run step 3 **once at the end** for all of them: one search, however many entries.

The decision and the row deletion are one transaction (step 3's own, not the one that deleted the pages: a crash
between the two leaves the files stored, page-less and private to the uploader, exactly as with the kill switch off;
nothing is lost, and no later deletion removes them). Deleting a `files` row lowers `file_blobs.refs` through the
existing trigger **in the same transaction**. The object is only removed by the storage sweep, after commit
(`sweepSoon` right away, then hourly and at start-up), and only for blobs with `refs <= 0`: another `files` row with
the same content (an identical upload, a template's copy) keeps the object. So:

- the transaction rolls back → nothing changed, row and object stay;
- crash after commit, before the object is removed → the `file_blobs` row with `refs = 0` is the durable record; the
  sweep at start-up removes the object;
- object removal fails → the `file_blobs` row stays, a warning is logged, the next sweep retries (tested with a store
  that refuses deletes).

No `files` record is left for a removed file, so the backup job, which keeps what the database names, stops keeping
it. The uploader's storage usage (`file_usage`) drops with the row, through the existing trigger. A file uploaded less
than an hour ago is pinned (existing rule): its object goes at the first sweep after the pin.

Removal is from live storage, not from backups. A file deleted from the bucket stays restorable from backups for
about 132 days when the backup job runs every night, and longer after failed nights or a hold. Nothing here, in the
app or in its texts, may promise immediate removal from backups.

### The sweep: check, object, row

The sweep used to delete the `file_blobs` row first and the object second, putting the row back on failure: a crash
in between lost track of the object. Now, per blob, **inside the per-hash lock**:

1. **claim**: `UPDATE file_blobs SET pinned_until = NULL WHERE sha256 = ? AND refs <= 0 AND (pinned_until IS NULL OR
   pinned_until < now)`. No row changed → skip. This is the re-check of refs and pin right before the object goes;
2. delete the object (idempotent). Failure → warning, the row stays, retried by the next sweep;
3. `DELETE FROM file_blobs` with the same condition. If it deletes nothing, a reference appeared in between: logged as
   an error (`storage: blob in use after its object was deleted`). The writers below show why that cannot happen
   through the lock.

A crash between 2 and 3 repeats a harmless delete at the next start (tested through a hook that stops the sweep
there).

Every path that inserts or updates a `files` row with a `sha256`, and what happens if it runs during a sweep:

| Writer | Lock | During a sweep of the same content |
|---|---|---|
| Upload (`server/data/files/core.ts`), import (`server/data/export/repo.ts`), OneNote import (`server/data/onenote/repo.ts`): all through `storeBlob` | per-hash lock; pins the blob for 1 h, then `head()` and, if missing, `put()` | Waits for the sweep, then finds the object missing and stores it again; or runs first, and its pin makes the sweep's claim fail. A crash between pin and put leaves a pinned blob with `refs 0` and no object: no `files` row names it, the sweep later deletes nothing and drops the row. Harmless (confirmed). Tested: "the same content uploaded again while its object is being removed is not lost" |
| Staged upload promotion (`promoteStaged`) | same lock and pin | same |
| Storage migration (`server/storage/migrate.ts`) | lock + pin, then `UPDATE files SET sha256` | same |
| Moving a workspace (`moveWorkspace.ts`) | none | changes `workspace_id` only; `refs` does not move. No effect |
| Demo content, BDD fixture | none | rows without `sha256`. No effect |
| **Template copy** (`server/data/templates/core.ts`, `copyFile`): a new `files` row that reuses the source row's `sha256`, no upload | none (it runs inside a database transaction, where the in-process lock can't be held across) | **Was open:** if the source row was deleted (refs 0) and the sweep ran between the copy's read and its insert, the insert would bring `refs` back to 1 for an object that is gone. **Closed:** right before the insert the copy runs `UPDATE file_blobs SET pinned_until = pinned_until WHERE sha256 = ? AND refs > 0` and stops with a 409 if no row matched. On Postgres that statement takes the row lock, so it and the sweep's claim are serialised: either the claim sees `refs > 0` afterwards and skips, or the copy sees `refs <= 0` / no row and stops. On SQLite a transaction does not interleave with the sweep at all |
| Workspace deletion, account erasure, org retention | – | only delete or re-own rows; they add no reference |

Left as it was (not made worse by this change): a `files` insert that commits more than an hour after its `storeBlob`
pin (a request stuck for an hour) is not protected by the pin.

## 4. Order of the search, and rooms

**Rooms first, database second.** A reference can move from a room to the database (a save) but never the other way
without passing through a room. With rooms read first:

- the paste is in a room when the rooms are read → seen there;
- it was saved before that → the save committed before the database read that follows → seen there (Postgres reads
  committed data per statement; the driver sets no other isolation level);
- it is saved and its room closed *after* the room read → we already saw it in the room.

The other order (database, then rooms) could miss it in both, which is why it was changed.

**A room counts as open until its save has committed.** In `server/collab.ts` a room is dropped only after a
successful save (`persist` → `persistNow`); a failed save keeps the room and retries after 5 s. `liveDocStates`
returns, for every room in the map, the document, its plain text and any update the room still holds, so a closing
room with a save in flight or failed is still read.

Tests that force the order: "rooms are read before the database: a paste saved while the search runs is seen" (a hook
between the two reads saves and closes the room there), "a paste in an open room that is saved while the search runs
is seen", "a room whose save failed counts as open until the save has gone through" (SQLite only: the failing save is
made with a trigger), "used on a page somebody has open, not saved yet: stays", and "the deleted page itself still
open in a browser does not keep its files".

## 5. Races and failures

- **SQLite:** a transaction runs without yielding, so nothing interleaves.
- **Postgres:** see §4 for pastes. A reference that reaches the server only after the rooms were read **and** is saved
  after its table was read is missed: the same case as a paste right after the deletion. Not closed (§8).
- **Restore before deletion:** a restored page is not in the Trash, so it cannot be purged; its files are untouched.
  A restore that commits while a purge of another page runs is simply "another page".
- **Restore during the deletion of the same entry** (Postgres, two sessions; or between the entries of "Empty Trash"
  and the daily job): the claim (§3, step 0) decides. The side that claims first goes on; the other waits for the row,
  finds it no longer a Trash entry and changes nothing. A restored entry's files are never candidates, with either
  setting. Tests: `tests/trash-restore-race.test.ts`, `tests/trash-restore-race-pg.test.ts` (two real Postgres
  sessions), and "RESTORE" in `tests/trash-expiry-files.test.ts`.
- **A paste while the tables are read:** a link pasted into an open page after the first room read and saved after
  that page's row was read is caught by the second room read, as long as the room is still open then. Still missed:
  the same paste when its room also closes before the second read (§8).
- **Two pages sharing a file**, deleted one after the other in either order: the file survives the first deletion
  (and is marked) and goes with the second. At the same moment on Postgres: either the same result, or both
  transactions still see the other page and the file is kept for good (an orphan: the safe side). Never half gone.
- **A file attached elsewhere meanwhile:** the delete carries `AND page_id IS NULL`.
- **The search cannot be completed** (a table or room that can't be read, a Flow snapshot that can't be unpacked, more
  than `PURGE_FILES_SEARCH_MS`): the savepoint is rolled back, **every candidate is kept and marked, the page deletion
  still succeeds**, and a warning is logged (`trash: file search failed, files kept`, with the count and
  `reason: timeout | error`). Because they are marked, they can still go with a later deletion of a page that names
  them. Tested for a table error, a room error, a timeout and a bad gzip. The decision is made again later
  ("Decide again" below).
- **The time limit** is one budget per deletion, shared by the collection of kept files (§2, §7) and the search. It is
  checked before every statement, and on Postgres the time left is also the statement timeout of each of these
  statements (set inside the savepoint with `set_config(…, true)`, never above the connection's own, put back when the
  search ends and by the rollback when it fails), so one slow statement ends when the time is up. When the
  **collection** runs out of time (`trash: looking for kept files took too long, files kept`), the deletion goes on
  with the files attached to its pages and the kept files found so far, the search that follows fails at once, and so
  all of them are kept and marked. The kept files the collection had not found by then are marked for the job as
  well, with the deletion's reason (`markToDecide` in `collect`): the pages that may have named them go now, so no
  later deletion would collect them. The job's search then decides each one: still named somewhere, it stays; named
  by nothing, it is removed, as this deletion would have done. (With many kept files that is one job run with more
  than 20 ids, which reads every document.) Tests: `tests/files-search-routes.test.ts`.
- **Empty Trash / daily job stopped half-way** (crash or error between the page deletions and the single file
  decision): the pages deleted so far are gone and their files stay. They carry the `decide_after` mark, set in the
  transaction that removed their pages, and are decided later ("Decide again" below).

### Decide again (migration 050)

A file decision can be lost in three ways: the search fails or runs out of time; the server stops between the commit
that removed the pages and the file decision that follows it; or two deletions at the same moment each keep a file for
a page the other one is removing. Before, such a file stayed stored for good, used or not. Now the decision is owed
and made later.

- **The mark.** `files.decide_after` (a time) and `files.decide_why` (`trash`, `expiry` or `deletion`).
  - "Delete forever", Empty Trash and the daily job set it on their candidate files **in the transaction that removes
    the pages** (`purgeRoot` → `markToDecide`), so a stop right after that commit leaves the files marked. The decision
    that normally follows at once clears it (`deleteUnreferenced`: on an answer, the unused files are deleted and the
    used ones lose the mark; on a failed search the mark stays).
  - The four workspace deletions set it on **every file they keep** (`keepFileDetached`): after a failed search, and
    also when the file was kept because a page elsewhere still names it. The second case costs one more look later and
    covers two workspaces that name the same file being deleted at the same moment by two server processes.
  - Nothing is marked while the kill switch is off, or by the daily job while its setting is off: those files are meant
    to stay (§6).
- **The job** (`decideAgain` in `server/data/files/purge.ts`, run by `server/data/files/decide.ts`: the first run 15
  seconds after the server starts listening, so that it never delays the start, then every hour). It takes the files whose mark is older than the grace time (twice `PURGE_FILES_SEARCH_MS` plus five
  minutes, 6 minutes by default: longer than any decision still in flight can take), runs the search of §3 for all of
  them at once in one transaction, deletes those nothing names (the delete repeats the conditions: still marked, no
  page, an own content-addressed file) and clears the mark on those that are used, which get the `detached_at` mark
  like every kept file. The storage sweep is asked to run when something was removed.
- **Both settings are read when the job runs.** Kill switch off: the job does nothing and the marks wait. Daily-job
  setting off: marks with `decide_why = 'expiry'` are taken off and the files stay untouched, exactly as if the page
  had expired with the setting off. A mark from "Delete forever" or a workspace deletion is never downgraded to
  `expiry`.
- **Not ours to decide.** A marked file that has a page or template again, or a pre-042 disk file: the mark is taken
  off, the file stays.
- **Rooms.** The search counts links in open rooms. A room still open in this process for a page whose row is gone
  (deleted by another process) is left out, or its file could never go.
- **Who opens a file whose decision is owed.** Nobody on its own account: `fileVisible` treats `decide_after` like
  `detached_at`, so the uploader does not get such a file back in the meantime. It opens through a page that shows it,
  like every kept file. Both columns are left out of exports.
- **When the search runs out of time,** the job waits longer before it tries again: after one such run an hour, then
  2, 4, 8 and 16 hours, then 24 hours (`nextDecideDelayMs`). A search that cannot finish holds the database connection
  for its whole time limit, so it must not be repeated every hour. Any run that does not time out puts the wait back
  to an hour. The count is kept in memory: a restart begins again with the run after start.
- **When the search keeps failing.** Each run writes the warning `files: file search failed, decision left for the
  next run`. Once the oldest mark is 24 hours old the line is an **error**, `files: kept files could not be decided
  for 24 hours`, with counts only (`due`, `waiting`, `oldestHours`, `reason`): the line to alert on. A run that did
  something writes `files: decided later` (a warning, `files: many files removed on a later decision`, from
  `PURGE_FILES_WARN` removed files).
- **Two server processes.** Each run does its own complete search inside its own transaction; the deletes are
  conditional and repeatable, and rows are taken in id order (also by `deleteUnreferenced`, `markToDecide` and
  `settleHeldFiles`; the rows inside one multi-row statement are locked in the order the database finds them), so two runs at once neither fail nor deadlock: one
  deletes a row, the other finds it gone. Both can only delete a file that their own search found unused. Tests: two
  runs stepped against each other on one connection, and two real Postgres sessions, ten rounds
  (`tests/files-decide-again.test.ts`).
- **Deploy and rollback.** The migration only adds two nullable columns and a partial index. The previous server
  version names its columns when it writes `files` and never acts on these two, so it runs unchanged on the migrated
  database. During a rollback the marks already set simply wait (the old version has no job) and are decided when the
  new version runs again; in that time the old `fileVisible` does not know the mark, so a file that is marked but not
  yet `detached_at` (a stop between the two commits) opens for its uploader, as it did before this change.
- **Account erasure counts** (the confirmation sent to the core, contract §2.5) are unchanged: a file kept undecided
  is not a new count there. The log lines above are the record.

Tests: `tests/files-decide-again.test.ts` (each route, both settings, stops at each point, the 24-hour line, rooms).

## 6. Triggers and settings

| Trigger | Files removed? |
|---|---|
| "Delete forever" on a page, section or notebook (`DELETE /api/trash/:kind/:id`) | yes |
| "Empty Trash" (`DELETE /api/workspaces/:id/trash`) | yes |
| The daily job that purges Trash after 60 days (`purgeExpired`) | only when `TRASH_EXPIRY_DELETES_FILES=1` (default off: the pages go, their files stay, as before) |
| "Delete forever" on a task trashed on its own | no (unchanged; not part of the approval) |
| Deleting a workspace, erasing an account, org retention | their own code, not the Trash purge, but the same rule for the files of a workspace that goes as a whole (below). They go through the same storage sweep, whose order changed (§3) |

Settings (in `docs/DEPLOY_CONTRACT.md`), read at each deletion, so a restart with the new value is enough.

How the two on/off settings are read, so that a value nobody planned for can never switch deletion **on**:

| Value | Meaning |
|---|---|
| unset, or empty | the default (`PURGE_DELETES_FILES` on, `TRASH_EXPIRY_DELETES_FILES` off) |
| `1`, `true`, `on`, `yes` | on |
| `0`, `false`, `off`, `no` | off |
| anything else (`disabled`, `never`, `none`, `n`, a typo) | **off**, and one warning `trash: setting not understood, treated as off` with the setting's name |

Spaces around the value, upper or lower case and one pair of surrounding quotes (`"0"`, as some env files pass them on)
do not matter. The server writes one line at start, `trash: file deletion settings`, with the values in force
(`deleteForeverRemovesFiles`, `trashExpiryRemovesFiles`, `warnAt`, `searchMs`, `search`): check it after changing a setting.


- `PURGE_DELETES_FILES`: kill switch. Default on. `0` restores the behaviour before this change: rows and objects
  stay, nothing is marked, and the "Decide again" job (§5) does nothing while it is off.
- `TRASH_EXPIRY_DELETES_FILES`: default off. `1` makes the daily 60-day purge remove files by the same rule: one search
  per run, for everything that expired that day. No effect while the kill switch is `0`. Pages that expired while it
  was off keep their files until the uploader's account or the workspace they came from is deleted (§7, "A whole
  workspace goes").
- `PURGE_FILES_WARN`: default `20`. Every deletion that looked at files writes one line with counts only
  (`trash: files removed`: `trigger`, `kind` or `entries`, `pages`, `candidates`, `removed`, `kept`, `searchFailed`,
  `warnAt`); when `removed` reaches the threshold the line is a **warning** (`trash: many files removed`). No ids,
  names or user data. An Empty Trash or one run of the daily job is one deletion. The deletion is not stopped. 20 is
  the floor below which the backup side does not alert, so every deletion the backup could miss is at least a warning
  here.
  The backup job has its own stop: when 20 or more files and over 25 % of the files it knows vanish in one run, it
  holds until a person releases it. A large Empty Trash in a small installation can trip that hold; our warning line
  is then the explanation.
- `PURGE_FILES_SEARCH_MS`: default `30000`. The longest one deletion may spend on its collection and its search
  together before the files are kept instead (§5).
- `PURGE_FILES_SEARCH`: `auto` (default), `filter`, `read` or `old`: how the search reads the database (§7). The result
  is the same on every value. `old` is the search as it was before the setting existed, kept as a switch back and as
  the reference the others are compared with.

## 7. Cost and locks

The search is a **single pass**: every searched table is read once, in key order, and it stops early when every
candidate has been found in use. A deletion without candidate files does no search at all. How a table is read
(`server/data/files/scan.ts`) depends on the database and on the number of ids looked for:

- **Filter** (Postgres, up to 20 ids): the database itself looks for the ids, passed as one parameter, in every searched
  column (`strpos` on text, on documents after `encode(…, 'escape')`, in which a run of hex characters stands for
  itself), and only rows that contain one travel to the server. There the same check as before (`eachFileId`) confirms
  the use, so a longer hex run that merely contains an id is not a use. A NULL column matches nothing. An id that was
  found is left out of the following statements.
- **Read** (SQLite, and Postgres with more ids): the rows travel and are checked in the server, as before. Whole
  documents are read in two steps, keys and sizes first, then the documents in groups of at most 4 MB and 200 rows
  (a larger document travels alone); short text 500 rows at a time.
- Flow history is gzipped, which the database cannot search: it always travels and is unpacked in the server.

The same reading serves the collection for a workspace deletion (§7 below). Both routes give the same answer
(`tests/files-search-routes.test.ts` compares them with the search as it was, on mixed data); `PURGE_FILES_SEARCH`
(§6) forces one. With one id the filter costs the database one pass over the content; each further id adds to it
(measured: about a tenth of the first id's cost each), which is why the filter stops at 20 ids, where it is still
cheaper than reading.

Measured by the test "timing: Empty Trash with 50 files to decide, among 1,000 pages and 1,000 saved versions of
20 KB each" (synthetic data, about 40 MB of documents):

- SQLite, Work PC: the whole Empty Trash (50 entries, 50 files) about 0.19 s; search and row deletes about 0.1 s.
- Postgres: there is no Postgres on the development machine; the same test prints its `[timing]` line in the CI job
  `check (postgres)`. The number is in the pull request.

How long locks are held:

- "Delete forever", "Empty Trash" and the daily job alike: the page deletions commit first (each entry its own
  transaction, which holds the entry's row locks for milliseconds). The search then runs in its own transaction
  holding no row locks until the final `DELETE FROM files` statements (milliseconds). On SQLite the single writer is
  blocked for the search.
- One database connection is held for the length of the search; the time limit bounds it.

### A whole workspace goes

Four deletions remove a workspace with everything in it: the app's account deletion (a workspace nobody else is in),
the core's account erasure (`eraseWorkspacesIn`), "Delete workspace" by its owner, and the closed-org purge 30 days
after `closed_at`. They used to delete every file of the workspace. A page that stays, in any other workspace, may
still show one of them (a picture copied there), so all four now go through `server/data/files/workspaceFiles.ts`:

1. `holdWorkspaceFiles`, before the workspace's `DELETE`: the uploads are taken out of the workspace
   (`workspace_id = NULL`; the column is `ON DELETE CASCADE`). Template copies are not held: they go with their
   template as before. Held with them: the files that came from the workspace and were left stored when their page
   was removed for good (see "Files that remember their workspace" below). Also held: files kept earlier (marked, no page, no workspace), whoever uploaded them, that
   the workspace's pages, their versions, comments or tasks name (`purgeCandidates`, as for a page deleted from the
   Trash), or that its tasks without a page, its templates or its flow graphs (description, groups, nodes,
   relationships, layout, history) name (`namedByWorkspaces`). Such a file may have been kept only for one of these,
   and nothing else would look at it again. A flow history entry that can't be unpacked is skipped here, with a
   warning (entry id and workspace id only): it must not stop the deletion, and a kept file that only this entry
   names is then not held and simply stays;
2. the workspace is deleted (its pages go, which sets the held files' `page_id` to NULL);
3. `settleHeldFiles`, in the same transaction: the search of §3 over everything that is left (the deleted workspace's
   own pages and their open rooms excluded). A file nothing names is deleted. A file that is still named stays, with
   no workspace and the `detached_at` mark, so it goes later with the last page that names it. **When the search
   cannot be completed, every file of the workspace stays** (marked), and the deletion still succeeds; the warning
   line is `<deletion>: file search failed, files kept`. Every file kept here, for either reason, is looked at once
   more by the job (§5, "Decide again").

**Cost of a large workspace.** The collection in step 1 looks through every page of the workspace with its versions,
comments and tasks, but only when at least one kept file exists anywhere; step 3 searches the rest of the database
once. Both run inside the deletion's transaction, on the server's one connection, so their time is the time other
requests wait. Both share one time limit (`PURGE_FILES_SEARCH_MS`, §5); past it every file is kept and marked.

Measured on Postgres by `tests/files-team-cost.test.ts` and `tests/files-collection-cost.test.ts` (made-up data, one
run on a CI runner that runs other test files at the same time; the tests print `COST` lines and check results only,
never the clock). "Small example": 1,000 pages, 2,000 saved versions and 1,000 tasks, about 30 MB of documents of
varied size, among them one page of 500 KB and one version of 5 MB, 200 flow history entries. "Growth": three
workspaces of 5,000 pages with three versions each, over 400 MB of documents (`COST_PAGES=5000`; the normal run uses
300 pages). "Before" is the search as it was (`PURGE_FILES_SEARCH=old`). The numbers are from one run with an example
of about this size and are rough: read them as "a third of a second" or "a few seconds", not to the digit.

| Time the connection is held | Small example, before | Small example, now | Growth, before | Growth, now |
|---|---|---|---|---|
| "Delete forever" of one page with one file | 0.6 s | 0.3 s | 12 s | 1.2 s |
| One run of the job, 20 files waiting | 0.7 s | 0.5 s | 13 s | 3 s |
| Deleting a workspace (a fifth, a third of the pages) that names 20 kept files | 1.2 s | 0.6 s | 18 s | 4 s |
| The same deletion with no kept file anywhere (no collection, no search) | 0.2 s | 0.2 s | 0.9 s | 0.9 s |
| Longest single statement of the search | | 0.2 s | | 1.5 s |

About 0.3 s of each "now" number of the small example is the flow history, which is read and unpacked in the server.
The largest version does not travel at all when the filter is used; when documents are read it travels alone, in
under 0.1 s. On SQLite nothing changes (the read route, in the server's own process): 0.6 to 0.75 s for each of the
three operations at the small example's size on a development PC.

On these numbers one hold passes one second at roughly three to four times the small example's amount of documents for
the job and the workspace deletion, and at roughly fifteen times for "Delete forever". Section 8 describes how the job
could work in short steps then; it is not built.

**Files that remember their workspace** (`files.from_workspace_id`, migration 049). When a page is removed for good
and its files stay stored (the daily job with its setting off, "Delete forever" with the kill switch off or after a
failed search), the files lose their workspace, as before, and now record which one it was
(`detachPagesTasks`, `server/data/trash/core.ts`). Before, such a file could only go with its uploader's account, and
never when that account was gone first or, for a closed org, when nobody's account is deleted at all. The column is
read in one place, `holdWorkspaceFiles`: when that workspace is deleted by any of the four deletions, its left-over
files are decided with the same search as its other files. Rules:

- It gives nobody access. A left-over file is exactly what it was: its details open for its uploader only (unless it
  carries the `detached_at` mark), it is in no workspace export, and it counts for its uploader as before.
- Only a file that is still loose is taken (no workspace, no page, no template). One that has a page again is that
  page's file.
- The column is `ON DELETE SET NULL`: a deletion path that forgets the helper leaves the file stored, it never removes
  a row without the search. A kept file therefore no longer remembers the deleted workspace.
- A left-over file that the workspace's deletion keeps (still shown elsewhere, or the search failed) gets the
  `detached_at` mark like every kept file, so from then on being its uploader no longer opens it (see below).
- The uploader's account deletion works as before (it takes the person's page-less files that nothing shows); the
  column plays no part there.
- Files left before migration 049 are not filled in: they are the rows with no workspace, page, template or
  `from_workspace_id`, and stay as they were (they go with their uploader's account).

Tests: `tests/closed-org-trash-expiry.test.ts`, `tests/delete-forever-files.test.ts` ("files left stored …").

**Who opens a kept file.** A file with the `detached_at` mark has no page and no workspace. It is opened by whoever
can open a page that shows it, or a saved version of such a page (`referencedInVisiblePage`), as before. Being its
uploader is **not** enough any more (`fileVisible`): an unmarked page-less file is still its uploader's alone, a marked
one is shown to nobody on its own, and its details (`GET /files/:id`) to nobody. The reason: without this, a person who
had lost access (removed from the workspace or the notebook) got their upload back the moment its page or workspace
was deleted. The rule applies wherever the mark is set: "Delete forever", Empty Trash and the daily job
(`deleteUnreferenced`), and the four workspace deletions (`keepFileDetached`).

What this does and does not do:

- The uploader of a kept file still sees it on every page they can open that shows it, also in Version history and
  after an undo puts the picture back. They lose it when no page or version they can open shows it; it is then also
  left out of their personal export (`server/userExport.ts` lists the uploads the person can still open).
- When a search failed, files are marked although nothing may use them. Their uploader no longer opens them; the
  job decides them later (§5, "Decide again").
- **Known limit, unchanged from before this change:** the link of a file is the key to it. Somebody who kept a file's
  link, for example a removed member, is shown the file again once they put that link on a page they can open. That
  is the rule that keeps a picture working after it is copied to another notebook or workspace, and it holds for
  every file, marked or not, also while its workspace exists. So this change does not mean a removed member can never
  open the file; it means being the uploader gives nothing. Test: "known limit, as on main: …" in
  `tests/account-deletion-files.test.ts`.
- Other places that read files: a template made from a page copies only files of that workspace (a marked file has
  none, so it is not copied); the workspace export lists files by workspace (a marked file is in none).

After an account deletion the uploader is "Deleted user"; after "Delete workspace" and the closed-org purge the row
keeps the uploader it had (their account still exists). What stays about the person: the file's content and its name,
as with every kept file.

**Order in an account deletion.** The search runs after everything else of the account went, including the
workspaces the core's erasure removes (`eraseWorkspacesIn`, handed in as `inTransaction`): a page in the person's own
closed personal workspace no longer counts as a use. All in the one transaction.

Tests: `tests/account-deletion-files.test.ts` (account deletion, search failure, "Delete workspace"),
`tests/core-account-erasure.test.ts` (core erasure), `tests/core-org-closing.test.ts` (closed-org purge).

## 8. What is not covered (risks left)

Could remove a file that is still wanted:

- A reference outside this database: a URL copied to another site or app, a browser clipboard, an offline device that
  pastes or syncs later, an editor's undo of a removed picture that no saved version holds. The picture is then broken.
- The Postgres window in §5, narrowed by the second room read: a paste that arrives after the first room read, is
  saved after its table was read, and whose room closes before the second room read.
- A file URL typed as plain text in an **older saved version** of another page, split over several edits: the version
  is searched as bytes and a split id is not found. Current content is safe (`pages.text`); pictures and attachments
  are attribute values and are never split.
- A template's own copy of a file (`files.template_id`) goes with its template, and with its workspace, without the
  search. Using a template gives the page copies of its own (new ids), so pages made from it keep their pictures
  (test in `tests/templates.test.ts`, "a page made from a template keeps its picture …"). Only a link to the
  template's own copy that somebody put on a page by hand is broken. Decided to leave as is (2026-12-28).
- When row-level security is switched on for Postgres, this search must run with a system scope, or it would not see
  other workspaces. The code carries a note.
- More than one server process on one database: the room check sees only this process's rooms. Today each environment
  runs one process.

Keeps a file nobody uses (harmless, but they stay stored; no clean-up exists):

- files whose last use was a template, a task, a comment or a Flow graph that is deleted later on its own (they go
  when the workspace of that template, task or graph is deleted, §7);
- files of a task deleted forever on its own;
- pre-042 disk files; files of pages purged by the daily job while its setting is off, or while the kill switch is
  off: they stay until their uploader's account or the workspace they came from is deleted (those left before
  migration 049: only with the uploader's account, and for good when that was gone first);
- two pages sharing a file, deleted forever at the same moment by two server processes (§5): each keeps the file for
  the other's page and clears its mark. Workspace deletions at the same moment are covered ("Decide again");
- a search that keeps failing (a damaged Flow snapshot, a database too large for the time limit): every deletion then
  keeps its files, and the job cannot decide them either. The error line after 24 hours is the signal.

Time on the one connection (§7, "Cost of a large workspace"). The search and the collection are bounded by the time
limit, not by a size: on a database several times the size measured there, one search holds the connection for
seconds. The sign is the warning `files: looking for uses of files held the database connection for long` (with
`ms`), written when one deletion or job run spends more than a second looking. **Two changes are described here,
neither is built:**

- *A workspace deletion does not collect or search at all.* When kept files exist it marks them for the job
  (`decide_why = 'deletion'`), and the job decides them within about an hour. The deletion then costs what it costs
  without kept files; the price is that such a file goes up to an hour later instead of at once, and that every kept
  file is searched for once more after each workspace deletion. "Delete forever" could do the same.
- *The job works in short steps.* Today one run is one transaction: search, then delete. In steps, each step reads one
  slice of one table (by key, with its own small time limit, about 0.2 s) in its own transaction and lets other
  requests use the connection before the next. The rule "a file that is in use is never deleted" then needs more than
  the pass, because between two steps a link can be put into a place the pass has already read. So the pass ends with
  one short closing transaction that (1) reads the open rooms, (2) searches again, with the database's filter,
  everything that changed since the pass began, (3) deletes only the files still not found, in that same transaction.
  "Everything that changed" must be something the database can answer exactly: a change counter or time written in
  the same transaction as the content, for every searched table. A table without one is read whole in the closing
  transaction (the short-text tables are small enough), and if the changed part is too large for the closing step's
  time limit, nothing is deleted and the pass starts again later. Which tables carry a reliable change mark has to be
  checked before this is built; where one is missing, a migration adds it first. Files are kept in every case of doubt,
  as today.
