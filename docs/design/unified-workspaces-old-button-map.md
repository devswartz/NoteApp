# The old workspace button → where each option lives now

Unified workspaces, phase 3 chunk B (plan: [unified-workspaces-web-plan.md](unified-workspaces-web-plan.md) §1, §3 B).
The bottom-left workspace button (`WorkspaceSwitcher`, `src/components/shell/Rail.tsx`; top of the phone drawer) goes
away with chunk A. Nothing it offered is lost:

| Old option (Rail.tsx) | Where it is now | Route / file |
|---|---|---|
| One row per workspace (switch to it) | No switching: every workspace's notebooks are in the notebook dropdown, one group per workspace (chunk A). Opening a notebook goes to its workspace's `/w/<ws>/…`. The workspace list itself is **Settings → Workspaces** (name, your role, notebook count, default). | `/w/<ws>/settings?scope=workspaces` — `src/pages/settings/Workspaces.tsx` (`WorkspaceList`) |
| **New workspace** | **Settings → Workspaces → New workspace** (button at the top of the list); opens the new workspace's People tab. Also "Import from export…" next to it. | `newWorkspace()` in `src/pages/settings/WorkspacesNav.tsx`; `ImportWorkspaceButton` in `src/components/WorkspaceData.tsx` |
| **Workspace settings → General**: rename | Settings → Workspaces → *ws* → **General** → Workspace name / Rename | `…&ws=<id>&tab=general` (`GeneralTab`) |
| General: backup / export / import | General → Backup and import | same |
| General: OneNote import | General → Import from OneNote (the ribbon's Import → From OneNote… still links here via `?s=workspace`) | same |
| General: delete workspace (owner) | General → Danger zone → Delete workspace (type the name) | same |
| (new) Default workspace | List: **Default** radio per workspace; General: "Make default" | `setDefaultWorkspace` (`src/store/unified.ts`) |
| **Members** (invite, roles, remove, pending invites) | Settings → Workspaces → *ws* → **People**; invites can also add the person to **Teams** and give notebooks you manage | `…&tab=people` (`src/components/sharing/MembersPanel.tsx`) |
| Members: **Leave workspace** | People → the leave icon on your own row; General → Leave workspace; the list's **⋯** menu → Leave workspace | `leaveWorkspace()` in `WorkspacesNav.tsx` |
| **Teams** | Settings → Workspaces → *ws* → **Teams** | `…&tab=teams` (`TeamsPanel`, `src/components/TeamsSettings.tsx`) |
| **Tags** | Settings → Workspaces → *ws* → **Tags** | `…&tab=tags` (`TagsPanel`) |
| (new) Notebooks — owners/admins | Settings → Workspaces → *ws* → **Notebooks**: every notebook's name, owner and who has access (never content), **Take over** when nobody can manage it | `…&tab=notebooks` (`NotebooksTab`, `unifiedApi.adminNotebooks` / `takeOver`) |
| **Activity** | Settings → Workspaces → *ws* → **Activity** button (header of every tab), General → Open Activity, the list's ⋯ menu. The Activity screen names its workspace, linking back. | `/w/<ws>/activity` (`src/components/sharing/ActivityFeed.tsx`) |
| **Trash** | Same three places → **Trash**. The Trash screen names its workspace, linking back. | `/w/<ws>/trash` (`src/pages/TrashView.tsx`) |
| Quiet hours (were never on the button) | Unchanged: Settings → Notifications (linked from the Workspaces list) | `?s=notifications` |

## Old links keep working

| Old link | Opens |
|---|---|
| `/w/<ws>/settings?scope=workspace` ("Workspace settings", palette "Go to Workspace settings") | `?scope=workspaces&ws=<ws>&tab=general` |
| `?s=workspace` | `…&tab=general` |
| `?s=members` | `…&tab=people` |
| `?s=teams` | `…&tab=teams` |
| `?s=tags` | `…&tab=tags` |

A `?ws=<other>` link opened under another workspace's URL is redirected to `/w/<other>/settings?…`, so the panels
show that workspace's members, Teams and tags (AppShell loads them for the URL's workspace).

## How you get there

Avatar menu → **Workspaces** (straight to the list), or Avatar menu → **Settings** → **Workspaces** (second item
under Account). Command palette: "Go to Workspace settings" opens the workspace of what is open. On phones: Settings list → Workspaces →
a workspace → tabs; "‹ Workspaces" and "‹ Settings" go back.

Screens: `docs/design/screens/settings-workspaces.png`, `settings-workspace-detail.png`,
`settings-workspaces-mobile.png`, `settings-workspace-detail-mobile.png`.
