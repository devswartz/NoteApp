# Unified workspaces: web UI plan (phase 3)

Status: plan, 2026-12-07. Branch `feat/unified-workspaces-server` (draft PR #214).
Design: [unified-workspaces.md](unified-workspaces.md); server: [unified-workspaces-server-notes.md](unified-workspaces-server-notes.md).

Devon's decisions this plan follows: new notebooks are private to their creator and the Share step opens right away;
new standalone tasks are seen by creator + assignee, optionally widened to a Team (or the workspace); admins see
notebook names and owners only; the word stays **Teams**; Flow stays workspace-wide (keeps its own picker); existing
access is preserved.

## 0. Already done (step 1 of phase 3)

**Server compat fix** (commit "Compat: standalone tasks created without audience stay workspace-wide"): a task created
without `audience` is workspace-wide again (today's web app, native 1.99.x and the MCP `create_task` never send one).
**So the new UI must always send `audience` on standalone task create** (`'private'` by default).

**Client foundation** (commit "Web client foundation for unified workspaces"). The UI chunks use this and do not
re-implement it:

| Piece | Where | What |
|---|---|---|
| Typed calls | `src/api.ts` → `unifiedApi` | `health`, `tree`, `tasks(wsIds)`, `completedTasks({workspaceIds, before, limit})`, `search(q, {workspaceIds})`, `setDefaultWorkspace`, `createNotebook(ws, {name, color, visibility})`, `grants`, `putGrants`, `addGrant`, `removeGrant`, `takeOver`, `adminNotebooks(ws)`, `invite(ws, {email, role, teamIds, notebooks})`, `teams`, `createTeam`, `updateTeam`, `deleteTeam`, `setTeamMembers`, `createTask(ws, {…, audience})` |
| Types | `shared/types.ts` | `UnifiedTree`, `TreeNotebook` (`myRole`, `onlyMe`), `OtherNotebook`, `NotebookGrant(s)`, `GrantRole`, `GrantPrincipalKind`, `AdminNotebook`, `WorkspaceInviteInput/Result`, `TaskAudience`, `Health` |
| Store | `src/store/unified.ts` (`useUnified`, re-exported from `src/store.ts`) | `unified` (feature flag from `/api/health`), `tree`/`treeLoaded` (GET `/tree`), `tasks`/`tasksLoaded` (GET `/tasks` with the filter), `taskWorkspaceFilter` (remembered, `[]` = all), `lastTaskWorkspaceId` (remembered) |
| Actions/selectors | same file | `detectUnified`, `loadUnifiedTree`, `notebooksByWorkspace`, `workspaceOfNotebook/Section/Page`, `defaultWorkspaceId`, `setDefaultWorkspace`, `loadAllTasks`, `setTaskWorkspaceFilter`, `rememberTaskWorkspace(ws, audience?)`, `newTaskWorkspace({pageWorkspaceId})`, `newTaskAudience(ws)`, `inTaskFilter`, `resetUnified` |
| Realtime | `src/store/events.ts` `unifiedEvent` | `task`, `task-deleted`, `tree`, `grants`, `workspaces`, `page-locked` from **any** workspace update the unified state (no-op until it is loaded); `resync` reloads it; `grants` also reloads the current workspace's tree |
| Task create elsewhere | `src/store/tasks.ts` | `createTask(input, { workspaceId })` creates in another workspace than the current one (optimistic copy goes to the unified list) |
| Session | `src/store/session.ts` | feature detection on bootstrap/sign-in; unified state + device prefs reset on sign-out / user change |

Nothing in today's UI reads the new state yet; the app behaves exactly as before.

## 1. Today's workspace-switching UI (everything the bottom-left button does)

The **workspace button** is `WorkspaceSwitcher` in `src/components/shell/Rail.tsx:79-140`, rendered:

- desktop/tablet: bottom of the rail, compact (letter only) — `src/components/shell/Rail.tsx:62`;
- phone: top of the drawer (full name + chevron) — `src/components/Sidebar.tsx:80-84` (import at `:22`).

Its menu, in order:

| # | Option | Code | Does |
|---|---|---|---|
| 1 | One row per workspace (letter logo, name, role as hint, check on the current one) | `Rail.tsx:106-110` | `navigate('/w/<id>')` → `AppShell` (`src/components/AppShell.tsx:36-40`) calls `selectWorkspace` (`src/store/workspace.ts:16-21`), which clears and reloads tree, tasks, members, tags, Teams and stores `noteapp.lastWs` |
| 2 | **New workspace** | `Rail.tsx:112-128` | prompt "New team workspace" → `POST /workspaces` → `loadWorkspaces` → navigate to it |
| 3 | **Workspace settings** | `Rail.tsx:129-131` | `/w/<ws>/settings?scope=workspace` (`src/pages/Settings.tsx:64-67`: General = rename, backup/export/import, OneNote import, delete workspace (`WorkspaceSection`, `:269-338`); Members (`MembersPanel`, incl. **Leave workspace** at `src/components/sharing/MembersPanel.tsx:145-152`, roles, invites); Teams (`src/components/TeamsSettings.tsx`); Tags) |
| 4 | **Activity** | `Rail.tsx:132-134` | `/w/<ws>/activity` (`src/components/sharing/ActivityFeed.tsx`, route `src/routes.tsx:23`) |
| 5 | **Trash** | `Rail.tsx:135-137` | `/w/<ws>/trash` (`src/pages/TrashView.tsx`, route `src/routes.tsx:22`) |

The trigger shows the workspace letter (rail) or letter + name (drawer); tests read the name from `.ws-switch`.

Other places that assume one current workspace:

| Where | What |
|---|---|
| `src/App.tsx:150-155` | `/` redirects to `noteapp.lastWs` (or the first workspace) |
| `src/components/AppShell.tsx:31-40` | the URL's `:wsId` is the current workspace; invalid id → redirect |
| `src/store/workspace.ts` | `selectWorkspace`, `loadTree/Members/Tags/Teams` all for `st().wsId` |
| `src/store/tasks.ts:46-54` | `loadTasks` = `/workspaces/<current>/tasks` |
| `src/store/events.ts:128-196` | drops `task`/`tree`/`members`/… events of other workspaces (the unified state now gets them) |
| `src/components/shell/NotesPanel.tsx:118-210` | notebook picker: "My notebooks" / "Shared with me" of the current workspace only; "New notebook" (`openNewNotebook`) |
| `src/components/shell/NewNotebookDialog.tsx:16-20,46-67` | creates in the current workspace with `visibility: 'shared'` |
| `src/components/shell/notesRows.tsx:123-180` | notebook menu: "Share with people…" (`:140-143`), "Share with workspace"/"Make private" (`:145-157`), "Delete notebook" (`:164-180`), shown by `isMine`/`isAdmin`, not by Manage |
| `src/components/sharing/ShareDialog.tsx` | old notebook share dialog (`/notebooks/:id/shares`, user ids only) |
| `src/components/shell/sidebarState.ts:23-24,117-124` | favourites and recent pages keyed by workspace |
| `src/components/shell/commands.tsx:120-134` | palette: Activity, Trash, Settings, "Go to Workspace settings" (`settings?scope=workspace`) |
| `src/components/CommandPalette.tsx:47` | search = `/workspaces/<current>/search` |
| `src/pages/tasks/CompletedView.tsx:49,82` | `/workspaces/<current>/tasks/completed` |
| `src/components/shell/MobileChrome.tsx:23-30,76-88,133-143` | phone top bar title = current workspace; tab bar links under `/w/<current>` |
| `src/flow/FlowApp.tsx:60-90` | Flow follows the current workspace (`lastWs`) with its own picker — **stays** (decision 5) |
| `src/platform/tauri/quickCapture.tsx:30` | quick capture lands in `lastWs` (D: use `newTaskWorkspace()`) |

## 2. Approach (applies to every chunk)

- **Keep the `/w/:wsId/…` routes.** `:wsId` stops being "the workspace you switched to" and becomes "the workspace of
  what is open". Opening a notebook/page in another workspace simply navigates to `/w/<its ws>/…`; `AppShell` loads that
  workspace's members/tags/Teams as today. No route rewrite, deep links and bookmarks keep working.
- **Feature detection**: the web build ships with its server, so `unified` is normally true. The desktop shell can point
  at an older self-hosted server: when `useUnified(s => s.unified) === false`, keep today's UI (A keeps rendering
  `WorkspaceSwitcher` then; B/C/D fall back to their current screens). While `null` (unknown), render the old UI.
- **Rights from `myRole`** (`TreeNotebook`) and `canShare` (page): Share, Delete notebook and page sharing only with
  Manage; editing hidden for `view`.
- **Mobile web layout** is part of every chunk's definition of done: check at 390×844 (iPhone) and 768×1024 (iPad
  portrait) with the existing `*.mobile.spec.ts` project, drawer and tab bar included.
- **CSS**: each chunk puts new styles in its **own new CSS file** imported by its own component (no edits to
  `src/styles.css` except by A, which owns removing `.ws-switch` styles).
- Copy: "Teams" (not groups), "Everyone in <workspace>", "Only you".

## 3. Chunks

Four chunks with disjoint file sets. Each chunk owns its files outright; files under **Shared** may only be changed
as described there.

### A — Notebook navigation across workspaces (switcher removed)

Scope:
- Notebook dropdown from `/tree`: one collapsible header per workspace (server order; collapsed state remembered per device),
  notebooks under it, "Only you" lock from `onlyMe`, a role hint for `view`, "New notebook" at the bottom of each
  group (calls C's `openNewNotebook({ workspaceId })`; until C lands, navigate to that workspace then `openNewNotebook()`).
  Owners/admins: `otherNotebooks` listed greyed under "Other notebooks in <ws>" with the owner's name, not openable;
  clicking calls C's `openNotebookAccess(nb)`. "Shared with me" (page shares) stays at the end.
- Picking a notebook in another workspace navigates to `/w/<ws>/notes?nb=…` (implicit switch).
- Remove `WorkspaceSwitcher` from the rail and the phone drawer (keep it only for `unified === false`). The rail foot
  keeps sidebar toggle, search, bell, user menu.
- Recents and favourites across workspaces: `sidebarState.ts` keys become account-wide (migrate the per-workspace
  lists into one on first load; drop pages that are gone from `/tree`).
- Realtime: subscribe to every workspace (the socket already receives all; foundation updates `/tree`). Make the
  current-workspace handlers in `events.ts` cope with the open notebook moving workspace; on `grants`/`tree` from
  another workspace nothing in the current view breaks. `page-locked` drops pages from recents.
- `/` home redirect: last opened notebook's workspace (or default workspace) instead of `lastWs`.
- Phone top bar (`MobileChrome.tsx`): title = notebook/page/view, not the workspace name.
- Notebook menu (`notesRows.tsx`): show "Share…" (C's dialog) and "Delete notebook" only with `myRole === 'manage'`;
  remove "Share with workspace / Make private" (the Share dialog's "Everyone in <ws>" row replaces it) when unified.
- Palette command "Go to Workspace settings" → B's route (see contract).

Files (owned): `src/components/shell/Rail.tsx`, `src/components/Sidebar.tsx`, `src/components/shell/NotesPanel.tsx`,
`src/components/shell/notesRows.tsx`, `src/components/shell/sidebarState.ts`, `src/components/shell/navState.ts`,
`src/components/shell/MobileChrome.tsx`, `src/components/shell/commands.tsx`, `src/components/sharing/SharedWithMe.tsx`,
`src/components/AppShell.tsx`, `src/App.tsx`, `src/store/workspace.ts`, `src/store/events.ts`, `src/styles.css`
(removals only), new `src/components/shell/NotebookGroups.tsx` + `.css`.

E2E (A updates): `01-auth-tree` (`.ws-switch` at 16, 20, 33; "New workspace" at 59-62 → B's Settings > Workspaces
"New workspace" button per the contract), `03-collab` (33-35), `11-live-access` (84-88: removed member loses the
workspace → its group disappears from the notebook dropdown), `19-signup.invite` (48), `23-email-verification.verify`
(40, 61, 85), `28-verify-invites.verify` (60-62), `18-sidebar`, `31-nav-rail`, `10-notes-edge` (picker), `helpers.ts`
`openNotebookPicker`. New: `61-unified-notebooks.spec.ts` (+ a `.mobile` variant).

### B — Settings → Workspaces

Scope (everything the old button offered, plus the design's tabs):
- New route section **Settings → Workspaces** (`/w/<ws>/settings?scope=workspaces`; old `?scope=workspace` and
  `?s=members|teams|tags|workspace` links keep working by redirecting into the matching workspace tab).
- Workspace list: every workspace with role; **New workspace**; rename; **default workspace** (radio →
  `setDefaultWorkspace`); leave; delete (owner); export/import and OneNote import; links to that workspace's
  **Activity** and **Trash** (still per workspace on the server); quiet hours stay in Notifications.
- Opening a workspace shows tabs: **People** (members, roles, invites with Teams and notebooks to give —
  `unifiedApi.invite`; only notebooks the inviter manages are offered), **Teams** (existing `TeamsSettings`), **Tags**,
  **Notebooks** (owners/admins: `adminNotebooks`, owner + who has access, **Take over** when nobody can manage it).
- Mobile: list → detail navigation (as today's settings on phones).

Files (owned): `src/pages/Settings.tsx`, `src/components/sharing/MembersPanel.tsx`, `src/components/TeamsSettings.tsx`,
`src/components/WorkspaceData.tsx`, `src/components/OneNoteImport.tsx`, `src/components/sharing/ActivityFeed.tsx`,
`src/pages/TrashView.tsx`, `src/components/notifications/NotificationSettingsPanel.tsx` (only if quiet hours wording
changes), new `src/pages/settings/Workspaces*.tsx` + `.css`.

E2E (B updates): `49-app-dialogs` (15, 40: `?scope=workspace`), `56-settings-scopes` (19-27: reads the name from
`.ws-switch` and opens "Workspace settings" from its menu → use Settings → Workspaces), `57-no-workspace`, `44-trash`,
`51-trash-keeps-tasks` (only if the Trash entry point moves). New: `62-settings-workspaces.spec.ts` (+ `.mobile`).

### C — Notebook Share dialog and new-notebook flow

Scope:
- Rewrite `ShareDialog` on the grants API: rows for people and Teams of the notebook's workspace (type to search;
  members from `/workspaces/:id/members`, Teams from `unifiedApi.teams`), an optional **"Everyone in <workspace>"** row,
  **View / Edit / Manage** per row, remove; save with `putGrants` (or add/remove per row). Errors `last_manager` and
  `has_locked_page` shown as messages. Manage only (others never see the entry point).
- **New notebook**: `openNewNotebook({ workspaceId })` creates with `visibility: 'private'` (`unifiedApi.createNotebook`)
  in the given workspace and opens the Share dialog right away (decision 1); prefill with the last audience used in
  that workspace (kept in C's own kv key). Older servers (`unified === false`): today's behaviour.
- **Admins and other people's notebooks** (`OtherNotebook` from `/tree`): `openNotebookAccess(nb)` shows the name and
  owner, "Ask <owner> to share it with you" (no server endpoint for access requests exists — see question 1), and
  **Take over** only when the server allows it (`takeOver`, 409 `has_manager` → "Someone can still manage it").
- Page share dialog: add "Also has access through the notebook: …" from `grants` (Manage) or omit for non-managers;
  page share button only when `canShare`.

Files (owned): `src/components/sharing/ShareDialog.tsx`, `src/components/sharing/PageShareDialog.tsx`,
`src/components/shell/NewNotebookDialog.tsx`, `src/components/shell/notebookTemplates.ts`, new
`src/components/sharing/GrantsEditor.tsx`, `src/components/sharing/NotebookAccess.tsx` + `.css`. In
`src/pages/PageView.tsx` only the page-share button guard (lines ~350-356).

E2E (C updates): `14-invites-sharing` (39 `.ws-switch` → A's group header; 70-112 share a private notebook with people
→ new dialog), `25-page-share` (101, 192 `.ws-switch`), `04-permissions` (57: private notebook hidden),
`29-template-privacy`, `60-locked-pages` (sharing refused with a locked page). New: `63-notebook-share.spec.ts`
(+ `.mobile`).

### D — Tasks and search across workspaces

Scope:
- Task views (Today/Upcoming/Team/All/Calendar/Completed, sidebar Tasks and Calendar panels) read the cross-workspace
  list (`useUnified.tasks` via `loadAllTasks`) when unified. Merge the two task stores in `src/store/tasks.ts` (optimistic
  actions must update whichever list holds the task; the per-workspace list stays for page task chips).
- **Workspace filter chips** (All, Personal, Work, …) next to the existing filters, remembered (`setTaskWorkspaceFilter`),
  included in saved views (`savedViewsCore.ts` query gets `workspaces`). Each row shows a small workspace label when
  more than one workspace is shown. Team dashboard: Team filter within the selected workspace(s).
- **New task**: on a page → the page's workspace, no audience; standalone → `newTaskWorkspace()` and
  `newTaskAudience(ws)` (default `'private'` = only you + assignee; picker: Only us / Team … / Everyone in <ws>), always
  sent; then `rememberTaskWorkspace(ws, choice)`. Task detail shows and (creator/admin) edits the audience. Assignee and
  Team pickers use the task's workspace's members/Teams (fetch when it isn't the current workspace).
- Completed view: `unifiedApi.completedTasks`.
- **Search** (palette `CommandPalette.tsx`): `unifiedApi.search` across workspaces with the same workspace chips; page hits
  open `/w/<hit.workspaceId>/p/<id>`.
- Quick capture (Tauri) and QuickAdd: `newTaskWorkspace()`.
- Mobile: chips scroll horizontally in the filter bar; workspace label stays one line.

Files (owned): `src/pages/TasksView.tsx`, `src/pages/tasks/*`, `src/components/shell/TasksPanel.tsx`,
`src/components/shell/CalendarPanel.tsx`, `src/components/QuickAdd.tsx`, `src/components/TaskDetail.tsx`,
`src/components/TaskRow.tsx`, `src/components/TaskControls.tsx`, `src/components/CommandPalette.tsx`,
`src/store/tasks.ts`, `src/store/taskWrites.ts`, `src/platform/tauri/quickCapture.tsx`, new
`src/pages/tasks/WorkspaceChips.tsx` + `.css`.

E2E (D updates): `06-editor-search` (search), `05-dashboard`, `12-bulk-tasks`, `31-tags-teams-views`,
`37-stacked-filters`, `38-filter-hierarchy`, `47-assignee-by-team`, `55-status-filter`, `60-due-calendar`, `02-task-sync`
only if a selector changes. New: `64-tasks-across-workspaces.spec.ts` (+ `.mobile`).

## 4. Shared files and who may touch them

| File | Rule |
|---|---|
| `src/store/unified.ts` | Foundation. A may add tree helpers in the "Notebooks across workspaces" section; D may add task helpers in the "Tasks across workspaces" section. No renames or signature changes. |
| `src/api.ts` (`unifiedApi`) | Append-only: a chunk adds a call at the end of the object with a `// A:`/`B:`/`C:`/`D:` comment. |
| `src/store.ts` (barrel) | Append-only re-exports. |
| `shared/types.ts`, `server/**` | No changes in phase 3 unless the manager agrees (server work goes to a separate task). |
| `tests/e2e/helpers.ts` | A owns `openNotebookPicker`; others append new helpers at the end in a block marked with their letter. |
| `src/pages/PageView.tsx` | C: page-share guard only. Nobody else. |
| `src/styles.css` | A only (removing switcher styles). New styles go in per-chunk CSS files. |

### Contracts between chunks (so specs and code can be written in parallel)

| Provider | Export / selector | Used by |
|---|---|---|
| A | Dropdown groups: `.nb-menu .nb-ws-group[data-ws-id]` with a header button named after the workspace | B, C, D specs |
| B | Route `/w/<ws>/settings?scope=workspaces[&ws=<id>&tab=people\|teams\|tags\|notebooks]`; button "New workspace" | A (palette, 01 spec) |
| C | `openNewNotebook({ workspaceId })`, `openShareDialog(notebookId)` (same name as today), `openNotebookAccess(nb: OtherNotebook & { workspaceId })` | A |
| D | none needed by others | — |

Merge order: any; A then C is smoothest (C's spec uses A's selector). Each chunk keeps `npm run build`, `npm test` and
its e2e specs green on its own.

## 5. Questions for Devon

1. **Request access**: should a member who sees nothing (or an admin looking at another person's notebook) be able to
   send "Request access" (a notification to the notebook's managers)? The server has no endpoint for that yet. Until
   decided, C shows "Ask <owner> to share it with you" and admins get **Take over** only for orphaned notebooks.
2. **Activity and Trash**: the server keeps them per workspace. Fine to reach them from Settings → Workspaces → <ws>
   (B), or should phase 3 add account-wide Activity/Trash with the workspace filter (needs server work)?
3. **Workspace order** in the dropdown: creation order for now (the server stores no order). Add drag-to-reorder later?
