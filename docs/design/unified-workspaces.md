# Unified workspaces: design

Status: **draft for Devon's approval. Nothing is built.** Written 2026-12-07 from `origin/main` (server, web, MCP)
and `origin/rewrite/native` (Rust core, native apps).

## The idea in one paragraph

Workspaces stay, but stop being something you switch between. A workspace becomes a **people
directory and a boundary for sharing** (Personal, Work, a second organisation). What you can see is decided per
**notebook**, by grants to people or to **groups** (today's "teams", renamed). The app shows every notebook you can see,
grouped by workspace, and one task list across all workspaces with a workspace filter. Joining a workspace gives you
its directory and the right to create notebooks, **not** its notebooks.

---

## 1. Permission model

### What workspace membership gives

| Workspace role | Gets |
|---|---|
| **Owner** | Everything an admin can, plus delete the workspace and change owners |
| **Admin** | Manage members, invites and groups; see the *names* and access lists of all notebooks (not their content); take over a notebook nobody can manage |
| **Member** | The people directory (names, groups), create notebooks and standalone tasks, be assigned tasks, workspace tags and templates |
| **Viewer** | The directory; can be granted notebooks but is capped at View everywhere (as today) |

No role gives a notebook's content by itself. Locked pages are unchanged: they exist only for whoever locked them.

### Notebook grants

A notebook has a list of grants. Each grant is to **a person**, **a group**, or (opt-in only) **everyone in the
workspace**, with one role:

| Grant role | Can |
|---|---|
| **View** | Read pages and see the tasks on them (no ticking or editing) |
| **Edit** | Write pages, add/rename/move sections and pages, tasks on its pages |
| **Manage** | Edit + share (notebook and single pages), rename/delete the notebook, change grants |

- **Effective role** = the highest of: your direct grant, grants to any group you are in (a grant to a group also
  covers its subgroups' members), the "everyone" grant. Then capped by the workspace role (Viewer → View).
- **Inheritance**: sections and pages inherit the notebook's role. No section-level grants (keeps it simple; a
  separate notebook does that job). **Page shares** (`page_shares`) stay as the one exception: they add access to a
  single page, also for people outside the workspace. **Share links** (`/s/…`, `page_links`) are untouched.
- **New notebook default**: only its creator (Manage). The create dialog has an "Share with…" step prefilled with the
  last audience you used in that workspace (see question 1).
- A notebook always keeps at least one Manage holder. If the last one leaves the workspace, owners/admins get Manage.

### Groups (today's teams become them)

`teams` already fits: per workspace, one level of subgroups (Work → Engineering → CNC), members, managed by
owners/admins, already used as a task's team. We keep the table and the task "team" field and call them **Groups**
in the UI. A group member must be a workspace member; leaving the workspace leaves its groups.

### Standalone tasks (no page)

Today every member sees them. They get an **audience**: everyone in the workspace, a group, or just creator +
assignee (today's `private_owner_only`). Tasks on a page follow the page, as now. Creator and assignee always see
their tasks (except on someone else's locked page, as now).

---

## 2. Schema and data migration (migration 029 on main)

| Change | Notes |
|---|---|
| `notebook_grants (notebook_id, principal_kind 'user'\|'group'\|'workspace', principal_id, role 'view'\|'edit'\|'manage', created_by, created_at)`, PK on the first three, index on `(principal_kind, principal_id)` | The new truth for notebook access |
| `tasks.audience TEXT NOT NULL DEFAULT 'workspace' CHECK IN ('workspace','group','private')` | `'group'` uses the existing `team_id`; `private_owner_only = 1` → `'private'` |
| `workspace_invites.grants TEXT` (JSON: groups and notebooks to give on accept) | So an invite can say "join Work, in group Machine shop" |
| `users.default_workspace_id` | Where new standalone tasks and notebooks land |
| `notebooks.visibility` kept, **derived** | Server keeps it `private` when only the creator has a grant, else `shared`, for old clients |
| `notebook_shares` kept read-only for one release, dropped later | Rollback safety |
| `teams` unchanged | Renamed in UI only |

**Data migration** (one transaction, idempotent, keeps every current access):

1. Shared notebook (`visibility = 'shared'`): a **user** grant for every current member: creator, owners and admins →
   Manage; members → Edit; viewers → View. Not an "everyone" grant, so future members get nothing.
2. Private notebook: creator → Manage; each `notebook_shares` user → Edit (their workspace role still caps it).
3. Tasks: `audience = 'private'` where `private_owner_only = 1`, else `'workspace'` (as today).
4. `default_workspace_id` = the user's personal workspace.
5. A test checks, for every user, that before and after the migration they see the same notebooks, pages and tasks with
   the same edit rights (except in the two places listed next).

Two small tightenings, both deliberate: on shared notebooks only Manage (creator, owners, admins) can delete the
notebook or share its pages; today any member can.

`assertWorkspaceMayGrow` (locks.ts) goes away: adding a member no longer reveals anything. "Private to its owner"
for a locked page's notebook becomes "only the locker has a grant".

---

## 3. API changes (backward compatible)

All access checks already go through `server/access.ts` (`notebookAccess`, `pageAccess`, `NOTEBOOK_VISIBLE`,
`PAGE_VISIBLE`, `TASK_VISIBLE`). They are rewritten on top of grants; routes barely change.

**New (additive)**

| Endpoint | Purpose |
|---|---|
| `GET /tree` | All notebooks the user can see, each with `workspaceId` and `myRole`, grouped by workspace |
| `GET /tasks`, `GET /tasks/completed` | One task list, `?workspace=a,b` filter |
| `GET /search` | Search across workspaces (`?workspace=` optional) |
| `GET/PUT /notebooks/:id/grants` | Read/replace grants (Manage only) |
| `GET /changes?since=` | Account-wide change feed (see 5) |
| `GET /workspaces/:id/notebooks/all` | Admin list: names, owners, grants, no content |
| Event `grants` | Someone's access changed: clients refetch the tree |

**Kept, meaning adapted for old clients**

| Old call | Behaviour |
|---|---|
| `GET /workspaces/:id/tree`, `/tasks`, `/search` | Same shape, filtered by grants (identical results right after migration) |
| `POST /workspaces/:id/notebooks {visibility}` | `private` → creator only; `shared` → creator + "everyone" grant (what old clients mean by it) |
| `PATCH /notebooks/:id {visibility}` | Adds or removes the "everyone" grant |
| `GET/PUT /notebooks/:id/shares {userIds}` | Maps to user grants with Edit |
| `notebook.visibility` in responses | Derived, as above |
| `teams` endpoints | Unchanged; the new UI calls them "groups" |

`/api/health` `features` gains `"unified"` so new clients know they can use the account-wide calls.

---

## 4. UI (web and native alike)

**Bottom-left workspace button: removed.** Everything it did moves to **Settings > Workspaces**.

**Notebook dropdown**: every notebook you can see, under a header per workspace (Personal, Work, …), in workspace
order you set, each workspace collapsible. A small icon shows notebooks only you can see. "New notebook" at the
bottom of each group (so the workspace is chosen by where you click).

**Settings > Workspaces**: list of workspaces (rename, reorder, leave, create, delete, export, quiet hours). Opening
one shows tabs:

| Tab | Content |
|---|---|
| People | Members with roles, invites ("Invite to Work, add to groups: …, give notebooks: …") |
| Groups | Groups and subgroups, members (admins) |
| Notebooks | Admins: every notebook, owner and who has access; "take over" for orphans |

**Share dialog** (notebook "Share…", Manage only): add people or groups from the workspace's directory (type to
search), pick View / Edit / Manage per row, optional "Everyone in Work" row. Page share stays as today (adds a single
page, people outside allowed), and the dialog shows "Also has access through the notebook: …" so it is clear.

**Tasks**: one list. A filter bar with workspace chips (All, Personal, Work, …) next to the existing filters, saved
views can include it. Each task row shows a small workspace label when "All" is on. Team dashboard becomes a filter
("Group: Machine shop").

**Where new things land**

| New … | Lands in |
|---|---|
| Page | The selected section (its notebook's workspace) |
| Notebook | The workspace whose "New notebook" you clicked |
| Task on a page | The page's workspace |
| Standalone task | The workspace of the active filter if exactly one is on, else your default workspace (Settings) |

Trash, Activity and Search become one view each with the same workspace filter. Templates: the picker shows yours plus
the notebook's workspace's.

---

## 5. Sync and offline

**Yes, sync all of the user's workspaces at once.** The data is small (tree + page metadata + tasks; page content
stays on demand), and the UI now needs all of it anyway.

- The M7 change feed (PR #199, still unmerged) already uses one server-wide sequence, so an **account-wide**
  `GET /changes?since=` is a small change: same rows, filtered to the caller's workspaces, judged at read time. Best
  done *before* #199 merges (its migration number 025 also collides with `025-flow`).
- Access changes (grants, group membership) write the existing `access` entry so clients reconcile.
- Rust core: `sync_workspace(id)` → `sync_all()` with one cursor per account; `cached_tree`/`cached_tasks` gain
  all-workspace variants. The store already holds rows per workspace, so offline data needs no reshaping, just a new
  account-level cursor (store schema v5). Old per-workspace cursors are dropped and a full fetch runs once.
- Fallback for a server without `"unified"`: the core loops `sync_workspace` over all workspaces.

---

## 6. MCP, Flow and realtime

**MCP (AI connector)**: `workspace_id` becomes optional everywhere it is required now (`list_tasks`, `create_task`,
`list_sections`, `flow_list_graphs`); without it, list across workspaces, create in the default workspace.
`list_workspaces` stays. All reads go through the same access predicates, so grants apply automatically.

**Flow**: graphs are workspace-wide today (any member). Phase 5 gives them the same grants (a `resource_kind` column on
the grants table, or a sibling `flow_graph_grants`); migration gives current members access, as for notebooks.
Until then, Flow stays as now and keeps its own workspace picker.

**Realtime** (`/api/events`): already one socket per user, filtered per event by `pageAccess`/`taskVisible`, so it works
once access.ts changes. Changes: recipients come from grants rather than all members; the web client stops dropping
events whose `workspaceId` isn't the current one (`src/store/events.ts`); new `grants` event.

### Everything that assumes "one current workspace"

| Where | What |
|---|---|
| Web store | `st().wsId` in `src/store/workspace.ts`, `events.ts`, `tasks.ts`; `WorkspaceSwitcher` in `shell/Rail.tsx`, `Sidebar.tsx`; Flow store, upload, quick capture, notification settings |
| Server | Workspace-scoped routes: tree, notebooks, tasks, search, trash, activity, tags, teams, task views, templates, files, export, quiet hours, reminders, team dashboard, Flow |
| Server access | `NOTEBOOK_VISIBLE`, `TASK_VISIBLE`, `assertWorkspaceMayGrow`, notebook shares, `membersOf` in events |
| Rust core | `tree`, `tasks`, `task_details`, `tags`, `teams`, `members`, `templates`, `trash`, `sync/pull/resync_workspace`, `last_synced_at` all take one `workspace_id` |
| Native apps | Current-workspace state and switcher: Apple `PhoneShell.swift`; Windows `RailView`, `ShellView*`, `SettingsView.Workspace`, `TasksView.Filters`, `CoreNotesSource`; Android `AppViewModel`, `PhoneDrawer`, `SystemSync` |
| MCP | `workspace_id` on task, section and Flow tools |

Per-workspace things that **stay** per workspace: tags, groups, templates, uploads, quiet hours, export.

---

## 7. Phased rollout

| Phase | What | Size | Ships alone? |
|---|---|---|---|
| **1. Server model** | Migration 029, grants, access.ts rewrite, compat mapping, before/after access test | L (4–5 days) | **Yes.** Invisible: same access for everyone, old UI works |
| **2. Server additions** | `/tree`, `/tasks`, `/search`, grants API, admin list, invite grants, `grants` event, account-wide feed (with #199), MCP optional `workspace_id` | M (3 days) | **Yes**, additive |
| **3. Web UI** | Grouped dropdown, Settings > Workspaces, share dialog, unified tasks/trash/activity, switcher gone | L (4–5 days) | Yes, after 2 (web, Tauri, Capacitor) |
| **4. Rust core** | `sync_all`, cross-workspace caches, grants/groups calls, UniFFI | M (2–3 days) | With 5 |
| **5. Native UI** | The same screens in Apple, Windows, Android | L (2–3 days per app) | Per app, TestFlight 1.99.x first |
| **6. Flow grants** | Per-graph grants | S–M (1–2 days) | Yes |

1 and 2 can go out together or apart. 3 and 4–5 are independent of each other because the old switcher UI keeps
working against the new server; Devon's "build both together" means they are built in the same stretch and the public
releases go out close together, but neither blocks the other.

---

## 8. Open questions for Devon

1. **Default audience of a new notebook?** *Recommend:* only you, with the Share step shown right away prefilled with
   the last audience you used in that workspace.
2. **Standalone tasks in a shared workspace: who sees a new one by default?** *Recommend:* creator and assignee; if you
   pick a group, that group. Existing ones stay visible to the whole workspace.
3. **May admins open notebooks they weren't given?** *Recommend:* no. They see names, owners and access lists, and can
   take over only notebooks nobody can manage any more (logged in Activity).
4. **Flow graphs: per-graph grants (phase 6) or stay workspace-wide?** *Recommend:* per-graph grants, same model as
   notebooks, after the notes work ships.
5. **Name: "Groups" instead of "Teams"?** *Recommend:* yes, one word for both sharing and the task field.
