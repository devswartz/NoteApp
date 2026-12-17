# Remember the last page per workspace

When you switch from workspace A to B and back to A, A reopens where you were in A, not a default. The web app and
the desktop/mobile shells do this today (`src/components/shell/wsMemory.ts`, `navState.ts`, `sidebarState.ts`); the
native apps should match it.

## What is remembered

Per signed-in user **and** workspace, on this device only (platform key-value store, key `noteapp.sidebar`, entry
`wsMem["<userId>:<workspaceId>"]`). Nothing goes to the server. Two accounts on one device keep separate places.

| Field   | Meaning |
|---------|---------|
| `view`  | The rail view last used in this workspace: `notes` or `tasks`. |
| `notes` | The last Notes path visited (a page `/w/<ws>/p/<page>`, or a section / notebook screen `/w/<ws>/notes?sec=` / `?nb=`). |
| `tasks` | The last Tasks path visited, with its query (the view, filters, List or Calendar). |
| `nb`, `sec` | The notebook and section selected in Notes, used when the page itself is gone. |

Updated whenever the location changes (view + path) and whenever the Notes selection changes (`nb`, `sec`).

## Reopening a workspace

Applies when the workspace is entered without a specific target (switching workspace, the app launching into it).

1. **A deep link or URL to a specific page, task view or section always wins.** The remembered place is only
   consulted for the bare workspace route (`/w/<ws>`), never for a path that names something.
2. View: this workspace's remembered `view`; if it has none, the device-wide last view; else today's default.
3. Tasks: reopen the remembered `tasks` path.
4. Notes: reopen the remembered `notes` path, checking it still exists and is visible to the user:
   1. the page, if it still exists in the tree the user can see;
   2. else its section (reopens that section's last page, else its first page, else the empty-section screen);
   3. else its notebook (its last section, as when opening a notebook);
   4. else today's default (the last page open on this device, else the Notes overview / Today on a phone).

   Deleted, moved to another workspace, or no longer shared: all take the same fallback. Never show an error.
   A remembered section or notebook screen is kept while that section / notebook exists.
5. A remembered path that belongs to a different workspace is ignored (unified workspaces).

## Not covered

Suite modules (Files, Docs, Sheets, Slides, Flow) are separate apps outside the workspace shell (`/flow/*`, module
routes), not a rail view, so they are not part of the per-workspace view memory.

## Tests

`tests/wsMemory.test.ts`: key per user and workspace, page / section / notebook fallback, cross-workspace paths,
per-workspace view, merge behaviour. No BDD scenario: `features/` has no workspace-switching coverage.
