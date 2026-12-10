# Unified workspaces: native Core API (phase 4)

Branch `rewrite/unified-workspaces` (from `rewrite/native`), core stream, 2026-12-07.
Design: `docs/design/unified-workspaces.md` and `docs/design/unified-workspaces-server-notes.md` (on `main`). This
file is the contract the native apps (phase 5: Apple, Windows, Android) build against. Everything below is
**additive**: no existing call, record or field changed or went away, so today's apps keep building and working.

Names: Rust `snake_case` methods appear as `camelCase` in Swift and Kotlin (`sync_all` → `syncAll()`) and
`PascalCase` in C# (`SyncAll()`). Record fields likewise (`my_role` → `myRole` / `MyRole`). Enum cases: Swift
`.view`, Kotlin `GrantRole.VIEW`, C# `GrantRole.View`. All calls are on `Core` and block (call off the main
thread), except the `cached_*` reads and `unified_workspaces_supported`, which are local and instant.

Product rules the API follows (Devon, 2026-12-07): new notebooks are private to their creator (apps open a Share
step after create); standalone tasks are seen by creator + assignee, optionally widened to a Team; admins see
other notebooks' names only; the word stays "Teams"; Flow stays workspace-wide; no workspace switching anywhere.

## 1. Server detection and fallback

| Call | Returns |
|---|---|
| `unified_workspaces_supported() -> bool` | Whether the server lists `"unified"` in `GET /api/health` `features`. Asked once per Core and remembered; offline (not yet known) it answers `false` without remembering. `recheck_server_features()` (existing) forgets it, together with the change-feed flag. |

Every new call below works against both kinds of server:

| Server | What the core does |
|---|---|
| With `"unified"` (production since v1.5.25) | Account-wide endpoints: `GET /tree`, `GET /tasks?workspace=`, `GET /tasks/completed?workspace=`, `GET /search?workspace=`, the notebook grants API, `PATCH /me {defaultWorkspaceId}`, `POST /notebooks/:id/take-over`, `GET /workspaces/:id/notebooks/all`. |
| Without it (older or self-hosted) | Loops the per-workspace endpoints over every workspace (`GET /workspaces`, then `/workspaces/:id/tree`, `/tasks`, `/tasks/completed`, `/search` per workspace) and merges the answers into the same records. Roles are derived the old way (see `TreeNotebook.my_role`). Grants are mapped onto the old notebook visibility + shares (see section 5). Calls that have no old equivalent (`take_over_notebook`, `admin_notebooks`, `set_default_workspace`) return the server's error (a 404). |

## 2. Sync all workspaces at once (offline store)

| Call | Does |
|---|---|
| `sync_all() -> Result<AccountSyncSummary, CoreError>` | Replaces the per-workspace `sync_workspace` loop. Sends every queued tree and task change (all workspaces, oldest first, as `push_changes`), refreshes the workspace list, then brings **every** workspace's tree and tasks up to date in the store. With `"unified"` and no change feed: one `GET /tree` + one `GET /tasks` for the whole account (split per workspace into the store). With a change feed: each workspace is pulled from its feed. Without `"unified"`: per-workspace refetch. Offline is not an error (`summary.offline`). Workspaces the account left are forgotten (stored data deleted). A Core without a store returns an empty summary. |
| `resync_all() -> Result<AccountSyncSummary, CoreError>` | The same, but every workspace is refetched in full ("refresh everything"; also after unlocking or relocking locked pages). |
| `cached_account_tree() -> Option<AccountTree>` | The combined tree as stored on this device (local, instant). None until a sync or `account_tree()` stored a workspace list. Includes changes made offline (`queue_*` calls) before they are sent. |
| `account_tree() -> Result<AccountTree, CoreError>` | The combined tree from the server (`GET /tree`, or the per-workspace loop), stored. Offline (`Network`): the stored copy when there is one. `sync_all` already does this; use `account_tree` for a quick refresh of the sidebar alone. |

The store keeps rows per workspace (as before), so the offline write queue (`queue_create_*`, `queue_rename_*`,
`queue_move_*`, `queue_delete_*`, task writes) already works across workspaces: each queued change carries its
own workspace id, and `sync_all` / `push_changes` send them all. The store's schema goes to version 5 (a table for
the account-wide extras: roles, "only me", default workspace, admins' other notebooks); older databases upgrade in
place, nothing is refetched.

### Records

```text
AccountSyncSummary {
  summary: SyncSummary              // the existing record, merged over all workspaces
                                    //   (tree_changed, tasks_changed, pages, locked_pages, removed_pages,
                                    //    resynced, forgotten, legacy, offline, sent, waiting, refused,
                                    //    remapped, queued_pages)
  unified: bool                     // the server has "unified" (account-wide calls were used)
  workspace_ids: [String]           // workspaces brought up to date, in workspace order
  forgotten_workspace_ids: [String] // workspaces left / deleted: their stored data is gone
  failed_workspace_ids: [String]    // workspaces whose pull the server refused this time (kept as stored)
}

AccountTree {
  unified: bool                     // my_role / only_me come from the server (false: derived the old way)
  default_workspace_id: String?     // where new standalone tasks and notebooks land when nothing else decides
  workspaces: [TreeWorkspace]       // in the server's workspace order (created_at)
  sections: [Section]               // every notebook's sections (existing record; sort by position)
  pages: [PageMeta]                 // every section's pages (existing record; sort by position)
}

TreeWorkspace {
  id, name: String
  role: String                      // owner, admin, member or viewer
  created_at: String
  is_default: bool
  notebooks: [TreeNotebook]         // sorted by position
  other_notebooks: [OtherNotebook]  // owners/admins only: notebooks they can't open (names, never content); else empty
}

TreeNotebook {
  id, workspace_id, name, color: String
  visibility: String                // stored compatibility flag (shared / private), for old screens only
  created_by: String
  position: f64
  my_role: GrantRole                // effective role: View (read only), Edit, Manage (share, delete)
  only_me: bool                     // nobody else in the workspace can open it (the lock-style icon)
}

OtherNotebook { id, workspace_id, name, color, created_by: String, created_by_name: String? }

enum GrantRole { View, Edit, Manage }
```

`TreeNotebook.my_role` without `"unified"`, or for a notebook not yet seen by a unified sync (made offline): viewer
→ View; the creator → Manage; shared notebook: owner/admin → Manage, member → Edit; private notebook shared with you
→ Edit. `only_me` then is "private and made by you".

## 3. Tasks across workspaces

| Call | Does |
|---|---|
| `account_tasks(workspace_ids: [String]) -> Result<[AccountTask], CoreError>` | One task list (open + done in the last 30 days, as `tasks`). `workspace_ids` empty = every workspace; else only those (the workspace chips). Queued task changes are sent first and those still waiting are laid over the list; stored per workspace. Offline: the stored copy. |
| `cached_account_tasks(workspace_ids: [String]) -> Option<[AccountTask]>` | The same from the store (local, instant): workspace order, then each workspace's stored order. None when no asked workspace has stored tasks. |
| `account_completed_tasks(workspace_ids: [String], before: String? = nil, limit: UInt32? = nil) -> Result<[AccountTask], CoreError>` | Done tasks, newest first (`GET /tasks/completed`; `before` = the last one's `completed_at`, `limit` 1–200, default 100). Online only, not stored. |
| `create_task_with_audience(workspace_id: String, task: NewTaskInput, audience: TaskAudience) -> Result<Task, CoreError>` | `create_task_with` plus who sees a **standalone** task: `Private` (creator + assignee; the new UI's default), `Team` (needs `task.team_id`; the Team and its subteams), `Workspace` (everyone). Ignored by the server for tasks on a page (they follow the page). Queued offline like `create_task_with`. `create_task_with` / `create_task` (unchanged) send no audience, which the server takes as `Workspace` (today's behaviour). |
| `set_task_audience(task_id: String, audience: TaskAudience, team_id: String?) -> Result<TaskDetail, CoreError>` | Change a standalone task's audience (`team_id` is sent with `Team`; none leaves the task's team as it is). Queued offline like other task edits. |
| `cached_task_audience(task_id: String) -> Option<TaskAudience>` | A stored task's audience (missing from older servers: `Workspace`). |

```text
AccountTask {
  task: TaskDetail                  // existing record (has workspace_id, team_id, …)
  workspace_name: String            // for the small workspace label when several workspaces show
  audience: TaskAudience            // Workspace when the server doesn't say
}

enum TaskAudience { Workspace, Team, Private }
```

Standalone task creation goes to the single selected workspace chip, else `AccountTree.default_workspace_id`.

## 4. Search across workspaces

| Call | Does |
|---|---|
| `search_all(query: String, workspace_ids: [String], limit: UInt32? = nil) -> Result<AccountSearchResults, CoreError>` | `search` over several workspaces (`workspace_ids` empty = all). Online only. Blank query: empty, no request. Fallback: per-workspace searches, concatenated in workspace order, each list cut to `limit` (default 20). |

```text
AccountSearchResults { pages: [AccountPageHit], tasks: [TaskSearchHit] }   // TaskSearchHit is the existing record
AccountPageHit { hit: PageSearchHit, workspace_id: String, workspace_name: String }
```

## 5. Notebook grants (Share dialog)

| Call | Does |
|---|---|
| `notebook_grants(notebook_id) -> Result<NotebookGrants, CoreError>` | Who has access (Manage holders only: others get 403 `not_manager`; no access 404). |
| `set_notebook_grants(notebook_id, grants: [NotebookGrant]) -> Result<NotebookGrants, CoreError>` | Replace the whole list (`name` is ignored on the way in). |
| `add_notebook_grant(notebook_id, principal_kind: GrantPrincipalKind, principal_id: String, role: GrantRole) -> Result<NotebookGrants, CoreError>` | Add one grant, or change its role if that person/Team/workspace already has one. |
| `remove_notebook_grant(notebook_id, principal_kind: GrantPrincipalKind, principal_id: String) -> Result<NotebookGrants, CoreError>` | Remove one (404 when there is no such grant). |
| `take_over_notebook(notebook_id) -> Result<NotebookGrants, CoreError>` | Owner/admin takes Manage on a notebook nobody can manage any more (409 `has_manager` otherwise). Unified servers only. |
| `admin_notebooks(workspace_id) -> Result<[AdminNotebook], CoreError>` | Owners/admins: every notebook of the workspace with owner and grants, never content (Settings > Workspaces > Notebooks). |
| `share_candidates(workspace_id) -> Result<ShareCandidates, CoreError>` | Who can be picked in the Share dialog: the workspace's people and Teams (two requests: members + teams), plus the workspace itself for the "Everyone in <workspace>" row. |
| `set_default_workspace(workspace_id) -> Result<(), CoreError>` | `PATCH /me {defaultWorkspaceId}` (Settings > Workspaces "Default"). The stored tree is updated. Unified servers only. |

Each grant change refreshes that workspace's stored tree (and the account extras) so `cached_account_tree` shows the
new `my_role` / `only_me`. Errors to show as messages: `last_manager` (400: someone must keep Manage),
`has_locked_page` (400), `not_manager` (403).

```text
enum GrantPrincipalKind { User, Team, Workspace }   // Workspace: principal_id = the workspace id ("Everyone in …")

NotebookGrant { principal_kind: GrantPrincipalKind, principal_id: String, role: GrantRole, name: String? }
NotebookGrants { notebook_id, workspace_id, created_by, visibility: String, grants: [NotebookGrant] }
AdminNotebook { id, name, color, created_by: String, mine: bool, in_trash: bool, grants: [NotebookGrant] }
ShareCandidates { workspace_id, workspace_name: String, people: [WorkspaceMember], teams: [TaskTeam] }
```

**Fallback without `"unified"`** (old visibility + shares model): `notebook_grants` reads `GET /notebooks/:id/shares`
and reports the creator as Manage, each shared person as Edit, and a `Workspace` grant (Edit) when the notebook is
shared. Writes are mapped back: a `Workspace` grant ⇔ visibility shared; person grants ⇔ the share list (roles are
not kept: everyone is Edit); a `Team` grant is refused with `CoreError::Server { status: 400, code:
"unified_required" }`.

## 6. Creating notebooks (no new call)

New UI: create with `visibility` **`"private"`** (`create_notebook(ws, name, color, "private")` or
`queue_create_notebook(ws, name, color, "private")`), then open the Share step (`share_candidates` +
`add_notebook_grant` / `set_notebook_grants`). Omitting visibility (or "" / "shared") still means "everyone in the
workspace" on the server, for old clients. "New notebook" sits under each workspace's header, so the workspace is
the one clicked. A notebook made offline can't be shared until `on_ids_remapped` gives its server id
(`is_local_node`).

## 7. How apps migrate (phase 5)

| Stop using (old, per current workspace) | Use instead |
|---|---|
| A "current workspace" + switcher; `sync_workspace(ws)` / `pull_workspace` / `resync_workspace` for it | `sync_all()` / `resync_all()` on launch, foreground, reconnect, pull-to-refresh, timer |
| `cached_tree(ws)` / `tree(ws)` for the sidebar | `cached_account_tree()` / `account_tree()`: one header per `workspaces[i]`, `notebooks` under it, "only you" icon from `only_me`, owners/admins may show `other_notebooks` greyed (never openable) |
| `cached_tasks(ws)` / `tasks(ws)` / `cached_task_details(ws)` / `task_details(ws)` for the task views | `cached_account_tasks(ids)` / `account_tasks(ids)`, workspace chips → `ids` |
| `completed_tasks`-style paging per workspace | `account_completed_tasks(ids, before, limit)` |
| `search(ws, q, limit)` | `search_all(q, ids, limit)` |
| `notebook_shares` / `set_notebook_shares` / `set_notebook_visibility` (Share dialog) | `notebook_grants` / `set_notebook_grants` / `add_notebook_grant` / `remove_notebook_grant`, people and Teams from `share_candidates` |
| `create_notebook(..., visibility: nil)` | `create_notebook(..., visibility: "private")`, then Share |
| `create_task` / `create_task_with` for **standalone** tasks | `create_task_with_audience(ws, input, .private)` (or `.team` with `team_id`, `.workspace`) |
| Showing Share / Delete notebook / page sharing to everyone | Only when `my_role == .manage`; hide editing when `.view` |

Still per workspace (unchanged calls, pick the workspace from the notebook/page/task in hand): tags, teams, members,
templates, trash, activity, quiet hours, export, Flow, `last_synced_at(ws)`, the `queue_*` writes (they take the
notebook's/section's workspace id as before). Events: on `grants`, `tree` or `workspaces` events (or
`SyncSummary.tree_changed`) reload from `cached_account_tree()`. The old calls stay until every app has switched;
they are not deprecated in the bindings yet.
