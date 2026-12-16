# Tag editor (Settings → Workspaces → Tags)

A light editor for the open workspace's tags. Tags belong to one workspace; the picker on tasks (task-tag-picker.md) still creates them on the fly, this is where you tidy them.

## What it shows
- A row per tag: colour dot, name, task count ("No tasks", "1 task", "N tasks"). The count is every live task carrying the tag, done ones included, Trash and recurring copies not. It comes from the server (`taskCount` on each tag of `GET /workspaces/:id/tags`), so it does not depend on which tasks the client has loaded. It reloads whenever the workspace's tags change.
- Empty: "No tags yet".

## What each role can do (matches the server)
| | viewer | member | admin / owner |
|---|---|---|---|
| see the list and counts | yes | yes | yes |
| **New tag** (`POST /workspaces/:id/tags`) | no | yes | yes |
| rename, recolour (`PATCH /tags/:id`) | no | no | yes |
| delete (`DELETE /tags/:id`) | no | no | yes |

Controls a role cannot use are not drawn.

## Actions
- **New tag**: opens a row with a name field and the nine colours (the default is the next colour in the cycle). Enter adds, Esc or Cancel closes. No task is needed.
- **Rename**: click the name; the field is selected; Enter saves, Esc or leaving the field cancels. A name another tag has (any case; a leading `#` ignored; max 40 characters) shows "A tag named “x” already exists." and does not save. The server also answers 409. Creating an existing name never makes a duplicate (the server returns the existing tag).
- **Recolour**: click the colour dot, pick a swatch; saves at once.
- **Delete**: the trash button. The confirm says "N tasks lose this tag. The tasks stay." (or "1 task…", or "No task has this tag…"); the count is fetched fresh when the confirm opens. Confirming removes the tag from those tasks (`task_tags` cascade; the tasks are re-published so open clients update) and the response says how many (`removedFrom`).

## Server
No new route and no migration. `GET /workspaces/:id/tags` adds `taskCount` to each tag; `DELETE /tags/:id` adds `removedFrom`. Both fields are additive, so older clients ignore them. The same SQL runs on SQLite and Postgres (a join and `COUNT(*)` through the shared db layer), so there is no Postgres twin to write. The authz audit table (`tests/authz-audit.test.ts`) already lists all three routes with the roles above.

## Strings
All text is in the catalogue under `tagEditor.*`.

## Native parity (Apple, Windows, Android)
Each native app's workspace settings needs the same screen and rules:
- Tags list for the open workspace: dot, name, task count from `taskCount` (plural strings: none/one/many); live-updating on the `tags` event.
- Role gating exactly as the table above: viewers read only; members get New tag; owners/admins also rename, recolour, delete.
- New tag: name + colour (the nine web colours), no task; case-insensitive duplicate check before sending, same message; 40-character limit, leading `#` stripped.
- Inline rename with the same duplicate check; colour picker; delete confirm that states the task count (fetch the list fresh before showing it) and uses the singular/plural/none wording.
- After a delete, drop the tag from any task the client holds (the `tags` event plus the task updates already cover it).
- Accessibility labels as on web: "Rename {name}", "Delete {name}", "Colour of {name}", "New tag", "Tag name".
- BDD: `features/tag-editor.feature` is `@web` today; the steps (`tags.*` in `features/vocabulary.json`) are ready for native drivers, which report them pending until implemented. Widen the feature's tags as each platform lands.
