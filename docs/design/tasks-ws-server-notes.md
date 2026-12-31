# Tasks across workspaces: server implementation notes

Server, DB and MCP part of `docs/rewrite/tasks-workspaces-calendar.md` (branch `rewrite/tasks-ws-design`), built on
`tasks-ws/server` (draft PR #307). The API follows §2 of that document. This file records the decisions taken on its open
questions, and the places where the design left a choice open.

## Decisions applied
- **Shared views**: always listed for every member, whichever workspaces the Tasks filter has ticked (changed
  2026-12-30; before, only while their workspace was ticked). `GET /saved-views` returns every shared view of every
  workspace the caller is in, with `sharedWorkspaceId`, so clients can group them.
- **Picked workspaces all deleted**: the view is kept. `workspaces` comes back as `[]` (scope empty), and clients ask
  the user to pick again. `PATCH { workspaces: [...] }` fixes it.
- **Bulk tagging** uses existing tags only. The server never creates tags in bulk. Clients resolve a tag name to each
  task's own workspace and send per-task updates, as the web does today.
- **Migration 038** (drop `task_views`) is not part of this work. `task_views` stays read-only after 037.

## Choices made where §2 was open
- **Migration number 037**: free on every origin branch when this work was cut (2026-12-12).
- **`POST /saved-views` `workspaces`**:
  - Defaults to `'all'` when omitted. When `workspaces` is omitted and `query.filters.workspaces` is a list, that list
    is used.
  - Ids of workspaces the caller is not in are dropped. If none remain (an empty list included), the server answers
    400. Send `'all'` for all workspaces.
- **`PATCH /saved-views/:id`**:
  - On a shared view, `workspaces` may only be `[sharedWorkspaceId]`. Any other value is a 400.
  - `sharedWorkspaceId: <other ws>` moves a shared view to another workspace. Only the view's owner may do this, and
    they must be an admin there.
  - `sharedWorkspaceId: null` is for the view's owner only (403 for others), and the scope becomes
    `[the former shared workspace]`.
  - `position` is a number.
  - `calendarMode` is kept when `presentation` switches back to `list`.
- **Limits**: 500 personal views per user (§2.2). Shared views don't count towards that; instead a workspace can have
  200 shared views (the old per-workspace limit). This deviates from "500 per owner": an admin who shares many views
  in many workspaces would otherwise hit their personal limit, and the authorization audit does exactly that.
- **Old API, `PATCH /task-views/:id` response `workspaceId`**: there is no workspace in the URL, so the server picks one:
  - the shared workspace, for a shared view;
  - otherwise the first picked workspace;
  - otherwise the caller's oldest workspace.

  Old web ignores this field.
- **Old API, unsharing (`shared: false`)**: still needs owner/admin in that workspace, as before 037. The view becomes
  its owner's personal view of that workspace.
- **Old API, query merge**: the server replaces `filters` (except `workspaces`), `sort`, `group`, `showCompleted` and
  `order` with what the client sends. Leaving `showCompleted` or `order` out removes it. `base` is kept when omitted,
  and `layout` is ignored.
- **Old API, `filters.workspaces`**: in compatibility responses it is `[sharedWorkspaceId]` for a shared view, `[]`
  for scope `all`, and otherwise the picks the owner is still in.
- **Events**:
  - `{type:'saved-views'}` is always sent to named users: the owner, or every member of the shared workspace. When a
    view is shared or unshared, both audiences get it.
  - The old `task-views` event goes to each workspace whose old list changed. For a personal view it goes only to the
    owner; for a shared view, to every member (as before).
- **Migration backfill extras**:
  - Non-string entries in `filters.workspaces` are ignored.
  - The join rows are only (re)filled for copies whose `updated_at = created_at` (never changed since the backfill), so
    a re-run cannot undo a user's later edit.
  - The PG twin stores `query` through `jsonb`. Its key order and spacing can differ from SQLite's text, but the
    parsed JSON is the same.
- **Export/import**:
  - Exported views are those of the exported workspace's old list: the exporter's views that cover it, plus its shared
    views.
  - Import rewrites `order` task ids to the imported tasks and drops ids it doesn't know.
  - Import keeps at most 200 views and does not check the 500-view limit.
- **Scopes**: the new calls run under `withAccountScope`, the shared-view writes included. On SQLite this changes
  nothing; Postgres RLS will need a look at these when it arrives.

## §4 on the server
- **Permissions are checked per task**, by the role in the task's own workspace plus grants. This was already true for
  `/tasks/batch`, `PATCH /tasks/:id` and moves.
- **New: `POST /tasks/batch { …, partial: true }`**:
  - Works for `complete`, `reopen`, `set` and `delete`. Other actions get a 400.
  - Each task is checked the way the action would check it.
  - The tasks the caller cannot change are skipped and listed in `skipped: [{ id, reason, message }]`:
    - `view-only`: a 403 (viewer role, or a view-only note);
    - `not-found`: gone or not visible;
    - `invalid`: the change doesn't apply to that task (for example a tag or team of another workspace, an assignee
      who isn't a member there, or a completed occurrence).
  - The remaining tasks change all or nothing, as before.
  - Without `partial`, the request is all or nothing, as today, so old clients see no change.

## MCP (§6)
- **`list_task_views`** (read) returns `{ views: [{ id, name, shared_workspace_id, workspaces, presentation }] }`.
- **`list_tasks` takes `view_id`**:
  - It applies the view's scope (narrowed by `workspace_id` or `page_id`, which must lie inside it), its base and its
    filters, through `shared/taskViewMatch.ts`.
  - The matcher is a server-side copy of `src/lib/taskViews.ts` (`isMine`, `inBase`, the filter predicates). The web
    can switch to it later.
  - Tags and teams match by name. A team with includeSubteams also matches tasks whose team's parent has that name.
  - A section filter includes the sections inside it. Tasks on a page the user can't see, or on a locked page, are in no
    notebook or section.
  - Today, Upcoming and My tasks ignore a stored assignee filter, as on the web. "Today" and "finished today" use the
    user's time zone (notification settings).
  - At most 2000 candidate tasks are checked. The result says so (`note`) when there were more.
- **`list_tasks` `status`** no longer defaults in the schema. Without a view it is still `open`; with a view it is the
  view's own status.
- **Plugin**: `plugins/notivelo/skills/notivelo/SKILL.md` explains both tools. Its version (1.2.0) was not bumped.
