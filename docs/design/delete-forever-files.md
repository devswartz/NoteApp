# "Delete forever" also removes the page's files

Status: design for the change in this branch. Owner: server (Trash, file storage).

Today a page that is deleted forever leaves its uploaded files behind: the `files` rows stay (made private to the
uploader) and so do the stored objects. Decision (Devon): **"Delete forever" also removes the page's files, unless a
file is used anywhere else, and only for new deletions.** Nothing here cleans up files orphaned earlier.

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
| 2 | Another page's plain text (a URL typed or pasted as text) and title | `pages.text`, `pages.title` | text | text search |
| 3 | A page in the Trash (not part of this deletion) | same rows as 1 and 2 (trashed pages are ordinary rows) | same | same |
| 4 | Saved versions / history of another page | `page_versions.ydoc`, `page_versions.title` | Yjs update, text | byte / text search |
| 5 | A page that is open and has edits not saved yet (a paste seconds ago) | memory only: the collab room's document (`server/collab.ts`) | Yjs document | byte search of the room's state |
| 6 | Tasks: title, description, the notes of a task without a line on a page, the line kept for a trashed task | `tasks.title`, `tasks.description`, `tasks.notes` (ProseMirror JSON), `tasks.trash_anchor` | text / JSON | text search |
| 7 | Task notes written under a task's line on a page | the page's document (place 1) | Yjs update | byte search |
| 8 | Templates | `templates.content`, `templates.tasks` (JSON), `templates.name` | JSON / text. A template normally points at its own copies (`files.template_id`), which are never candidates | text search |
| 9 | Comments | `comments.body`, `comment_threads.quote` | text | text search |
| 10 | Shared pages (public link, page shares, invites) | no content of their own: they show the page (places 1 and 4) | – | covered by 1 and 4 |
| 11 | Notifications and activity | `notifications.title/body/link/data`, `activity.summary` | text / JSON | text search |
| 12 | Flow graphs | `flow_nodes.name/description/metadata/links`, `flow_edges.label/description/metadata`, `flow_graphs.name/description`, `flow_groups.name/description`, `flow_layout.style`, `flow_revisions.summary` | text / JSON | text search |
| 13 | Flow history | `flow_revisions.snapshot` | gzipped JSON | unpacked and searched in the server |
| 14 | Webhook payloads waiting for delivery, Core events | `webhook_deliveries.payload`, `core_webhook_events.payload` | JSON | text search |
| 15 | Other free text: saved task views, access requests, names of workspaces, notebooks, sections, tags, teams | `saved_task_views.name/query`, `access_requests.message`, `*.name` | text | text search |
| 16 | "What I have seen" markers | `page_seen.marker` | binary | byte search |
| 17 | The `files` row itself: attached to a page that stays, or a template's copy | `files.page_id`, `files.template_id` | foreign key | such a file is never a candidate |

All of these are searched **in every workspace**, with no access filter: a file pasted into a page of another
workspace is kept.

A test (`tests/delete-forever-files.test.ts`, "every text column is searched or listed as skipped") reads the schema
and fails when a text or binary column is neither searched nor on the explicit skip list (ids, hashes, tokens,
timestamps, the search index, which is a copy of `pages.text`). A new column therefore forces a decision.

Not checkable from this server, so not protected (see §7): content outside this database (the Docs, Sheets and Slides
apps, other sites, a browser's clipboard, an offline device that has not synced yet).

## 2. Which files a deletion looks at (candidates)

Only files that belong to what is being deleted:

- files attached to a deleted page (`files.page_id` is one of the pages), and
- files with no page any more (`page_id IS NULL`) whose id appears in the deleted content: the deleted pages'
  documents, text, saved versions, comments, and the tasks deleted with them. This is what lets a shared file go when
  its **last** page goes: the first deletion keeps it (and, as today, clears its page), the second one finds it again
  through the content.

Never candidates: a file attached to a page that stays, a template's copy (`template_id`), and a pre-042 file whose
bytes are still on the server's disk and not in the object store (`sha256 IS NULL`: no crash-safe way to remove it;
they stay as today).

## 3. The deletion

Inside the purge transaction (`server/data/trash/core.ts`, `detachPagesTasks`), in this order:

1. (before) collect the candidates;
2. today's steps: tasks, search index, `UPDATE files SET workspace_id = NULL`, delete the page / section / notebook.
   The cascades remove the deleted pages' own versions, comments and shares, so what is left in the database is
   exactly "everything else";
3. for each candidate, search every place of §1 (database, then open collab rooms other than the deleted pages');
4. `DELETE FROM files` for the candidates nobody references.

The decision and the row deletion are one transaction. Deleting a `files` row lowers `file_blobs.refs` through the
existing trigger **in the same transaction**; an object is only removed by the storage sweep, which runs after commit
(`sweepSoon`), hourly and at start-up, and only for blobs with `refs <= 0` (another `files` row with the same content,
for example a template's copy, keeps the object). So:

- the transaction rolls back → nothing changed, row and object stay;
- crash after commit, before the object is removed → the `file_blobs` row with `refs = 0` is the durable record; the
  sweep at start-up removes the object;
- object removal fails → the `file_blobs` row stays, the next sweep retries.

One change to the sweep itself (`server/storage/files.ts`): it used to delete the `file_blobs` row first and the object
second (putting the row back on failure), so a crash between the two lost track of the object. It now removes the
object first and the row second; a crash in between repeats a harmless delete.

A file uploaded less than an hour ago is pinned (existing rule): its object goes at the first sweep after the pin.

The uploader's storage usage (`file_usage`) drops with the row, through the existing trigger.

## 4. Races

- SQLite: a transaction runs without yielding, so nothing can interleave. A paste that reached the server before the
  purge is in the room's memory (place 5) or in the database; either keeps the file.
- Postgres: the search reads committed data. A reference committed, or sitting in an open room, before the search
  reaches it keeps the file. A reference that arrives after the search and before the commit (milliseconds) is the
  same case as a paste after the deletion: the picture is broken in the new place. Not closed (see §7).
- Restore before deletion: a restored page is not in the Trash, so it cannot be purged; its files are untouched.
  A restore that commits while a purge of another page runs is simply "another page" (place 1 / 3).
- Two pages sharing a file, deleted one after the other in either order: the file survives the first deletion and goes
  with the second. Deleted at the same moment on Postgres: either the same result, or both transactions see the other
  page still present and the file is kept for good (an orphan: the safe side).
- Empty Trash deletes entry by entry, each in its own transaction; a failure in the middle leaves the earlier ones
  done and consistent.

## 5. Triggers and settings

| Trigger | Files removed? |
|---|---|
| "Delete forever" on a page, section or notebook (`DELETE /api/trash/:kind/:id`) | yes |
| "Empty Trash" (`DELETE /api/workspaces/:id/trash`) | yes |
| The daily job that purges Trash after 60 days (`purgeExpired`) | only when `TRASH_EXPIRY_DELETES_FILES=1` (default off: the pages go, their files stay, as today) |
| "Delete forever" on a task trashed on its own | no (unchanged; not part of the approval) |
| Deleting a workspace, erasing an account, org retention | unchanged: they have their own code and do not go through the Trash purge |

Settings (documented in `docs/DEPLOY_CONTRACT.md`), read at each deletion:

- `PURGE_DELETES_FILES`: kill switch. Default on. `0` restores the behaviour before this change: rows and objects stay.
- `TRASH_EXPIRY_DELETES_FILES`: default off. `1` makes the daily 60-day purge remove files by the same rule. It has no
  effect while the kill switch is `0`.
- `PURGE_FILES_WARN`: default `20`. Every deletion that looked at files writes one `info` line with counts
  (`trash: files removed`, fields `trigger`, `kind`, `pages`, `candidates`, `removed`, `kept`); when `removed` reaches
  the threshold the line is a `warn` (`trash: many files removed`). Counts only: no ids, names or user data. An Empty
  Trash or one run of the daily job counts as one deletion (the sum over its entries). The deletion is not stopped.
  20 matches the floor below which the backup side does not alert, so every deletion the backup could miss is at
  least a warning in our log.

## 6. Cost

Per candidate the search reads the content columns of the whole database once (`instr`, the same search
`canReadFile` already runs). A deletion without files costs nothing extra. A deletion with many files in a large
database is slow in proportion (files × content size), and on SQLite it blocks the server while it runs. If that
becomes a problem the search can move to a single pass; the kill switch is the immediate remedy.

## 7. What is not covered (risks left)

- A reference outside this database: a URL copied to another site or app, a browser clipboard, an offline device that
  pastes or syncs later, an editor's undo of a removed picture that no saved version holds. The picture is then broken.
- The Postgres window in §4.
- A file URL typed as plain text in an **older saved version** of another page, split over several edits: the version
  is searched as bytes and a split id is not found. Current content is safe (`pages.text`); pictures and attachments
  are attribute values and are never split.
- When row-level security is switched on for Postgres, this search must run with a system scope, or it would not see
  other workspaces. The code carries a note.
- Wrongly kept (harmless): files whose last use was a template, a task, a comment or a Flow graph that is deleted
  later; files of a task deleted forever on its own; pre-042 disk files; the simultaneous case in §4.
