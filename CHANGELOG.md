# Changelog

All notable changes, by release. Pull request numbers refer to github.com/devswartz/NoteApp.

## Unreleased

### Added
- Server: an administrator can list the workspaces that an account deletion kept (`GET /api/admin/account-deletions/kept`) and decide on each one (`POST`, with `delete` or `not_theirs`). `delete` is refused for a workspace that was kept because other people were in it or had work in it, also after those people have deleted their accounts. For a workspace kept because its owner was unknown, `delete` goes through only if the organization was shown to be the deleted person's, the deletion recorded that nobody else was in the workspace or had work in it, the organization is not on hold (`CLOSED_ORG_RETENTION_HOLD`), the account service says on a fresh request that it is a personal organization and closed, and nobody who still has an account is in the workspace, has a share in it or has work in it; otherwise it is refused with the reason, and there is no override. `not_theirs` leaves the workspace as it is. Once nothing is kept any more, the deletion is reported to the account service. The list also shows workspaces left with nobody in them by a deletion made in Notivelo itself. Every call is logged with who made it.

### Changed
- Server: when the account service has an account deleted, Notivelo deletes that person's personal workspace only when four things hold: the account service's own record shows the organization to be that person's, the account service says on a fresh request that it is a personal organization and that it is closed, and nobody else is in the workspace, has a page or notebook shared with them in it, or has work in it. If the account service doesn't answer or says the organization is still open, nothing is deleted and Notivelo asks again for up to 24 hours. A workspace that stays because it isn't clear whose it is, or because of other people, is not reported to the account service as erased: the account is deleted, the deletion stays open on Notivelo's side, an alert is raised at most once a day, and an administrator sees the number of such cases on the status page. Nothing deletes such a workspace automatically.
- Server: deleting an account in Notivelo itself (no shared account, or the shared deletion switched off) and the clean-up of unverified accounts keep a workspace in which someone else has a share or work, with nobody in it, and raise an alert with the workspace's id. The preview of the deletion dialog lists such a workspace among the ones you leave, not among the ones deleted.
- Server: the account service's notices may be up to 256 KB (before: 64 KB), so that a deletion notice for someone who was in very many organizations is accepted; a larger one is refused, logged with its size, and picked up from the account service's list within 15 minutes.
- Server: when the account service ends a membership Notivelo never recorded, the stored note no longer says "guest" where nothing says so; it says whose membership it was when the notice says it or the organization is a personal one, and "unknown" otherwise.
- Server: a personal workspace whose owner's account was deleted by the account service is no longer deleted 30 days after its organization closed while other people are in it. It stays when someone else is a member, has a page or notebook of it shared with them, or has work in it (notebooks, pages, page versions, recorded edits, tasks, comments, files, templates, Flow graphs). It is counted on the administrator's status page and an alert that names the reason is logged at most once a day; it is deleted once it holds nothing of anyone else. A workspace that the account deletion itself kept for other people is not deleted by this job at all, also after those people have left or deleted their accounts; an administrator decides on it. Closed team organizations are unchanged.
- Server: when the account service has an account deleted, Notivelo no longer deletes a personal workspace that its records show to be someone else's: one whose owner, by the stored memberships, is another person, or one that another, still existing account created. The deleted account's own data and its membership go as before, and the other person's workspace stays, also when the deleted account was the last one in it. Before, the deletion of the last account in a personal workspace removed the workspace even when it belonged to someone else. A personal workspace for which no owner is recorded is still deleted with the account, as before. When the account service ends a membership in a personal organization that Notivelo had not recorded yet, it is now recorded as the owner's (a personal organization has no other member), so that the later deletion of that owner's account removes their workspace also when another account created it. The 30-day deletion of a closed organization's workspace no longer takes a waiting deletion of an account that was only let into the workspace as the record that its owner was deleted.
- Server: when an administrator links an organization to a different workspace than before (`POST /admin/core-links`), what Notivelo had stored about the old link is cleared: the closed status, the 30-day count and the record that the owner's account was deleted. A workspace linked by mistake to a closed organization is therefore not deleted on the old workspace's record.
- Server: a workspace whose organization was closed is no longer deleted after 30 days on the stored status alone. Just before deleting, Notivelo asks the account service again: the workspace is deleted only if the organization is still closed there; if it is active, cannot be seen, or the service does not answer, the content is kept. The same holds when the answer is older than what Notivelo already knows or names a status Notivelo does not know. A personal workspace is deleted this way only when Notivelo also holds a record that the account service had its owner's account deleted: an open deletion task, or a mark that the deletion of the account now leaves on a personal workspace it keeps because someone else is in it. Without such a record the workspace is kept, which includes workspaces kept by account deletions carried out before this version and accounts deleted only in Notivelo. If the stored status of an organization changes away from closed, a later closing counts its own 30 days, and late or repeated messages neither close it again nor restart the count. A closed organization that had no closing time stored gets 30 days from the first run of this version, and a closing time in the future counts as now. An operator can hold the deletion of named organizations (`CLOSED_ORG_RETENTION_HOLD`, ids in any letter case), which also keeps their Trash; a value that cannot be read or names an unknown organization holds every closed organization. Kept workspaces are counted on the admin status page, and those that need a person are logged as alerts, at most once a day each.

## v1.5.127

A web and server release; the desktop and App Store apps are unchanged.

### Changed
- "Delete forever" and "Empty Trash" now also remove the files and images that were uploaded to the pages they delete, unless the same file is still used somewhere else, for example on a copy of the page. Pages that leave the Trash by themselves after 60 days still leave their files stored (#647).
- Deleting your account keeps the private notebooks that other people can open: they stay for those people. Only notebooks that nobody but you can open are removed, with your private templates. If nobody else could manage a notebook that stays, the people you gave edit access by name manage it from then on; if there are none, an owner or admin of the workspace can take it over. The delete-account window says so before you confirm (#660).
- Deleting your account never deletes a workspace that other people are still in. If you were its only owner, the longest-standing admin becomes the owner, or else the longest-standing member; a workspace with only viewers left stays without an owner. This holds for the shared Notivelo account and for accounts with only a Notivelo password (#642, #643).
- A file that another page still uses stays when an account or a workspace is deleted. Files that were left stored when their page was removed now go when the workspace they came from is deleted, or when the account of the person who uploaded them is (#661, #673).
- Privacy Policy: updated for all of the above, dated 29 December 2026. In short: shared notebooks stay when an account is deleted; "Delete forever" also removes a page's files unless something else uses them; files left behind go with the workspace they came from. The Terms of Service are unchanged and keep their date, 28 December 2026.
- Deleting a few pages or files for good makes other people wait less on a large database: the search for other uses of a file is now filtered by the database when few files are involved, and its time limit also ends a single slow step. When the time runs out the files are kept and decided later, as before (#676).
- Signing out loads the page afresh, so nothing of the previous session stays in the open page. If Docs, Sheets, Slides or Files has work that isn't stored yet, Notivelo asks first. Slides now answers that question itself and is closed properly before the session ends (#664, #674, #677).
- The Privacy, Terms and Support pages can be read without JavaScript, for example by a search engine or a store's review (#659, #663).

### Fixed
- An entry that was restored from the Trash at the very moment it was being deleted for good is no longer deleted (#671).
- A file whose removal could not be decided at the time, because the check failed or the server stopped, is now decided again later instead of staying stored unnoticed (#675).
- Files: downloading a file while an upload is running no longer makes the browser ask whether to leave the page (#670).
- Slides: the browser now asks before you leave a deck with changes that aren't saved yet, also while offline or while a picture is uploading (#672).
- Checks only: the Linux jobs no longer save a Rust cache nobody reads (#657).

## v1.5.126

### Changed
- Privacy Policy and Terms of Use: new texts, dated 28 December 2026. They describe what Notivelo keeps and for how long, where it is stored, backups, the shared Notivelo account and how deleting it works, and a minimum age of 16. Both open without signing in, at /privacy and /terms (#656).
- When you change the email address of your shared Notivelo account, Notivelo now uses the new address too: at your next sign-in, or sooner. A password-reset link works only for the address it was sent to (#644).

### Fixed
- Going back from the shared sign-in or sign-up page no longer shows an error (#654).
- Checks only: the Mac picture tests never capture the Mac's screen (#649).

## v1.5.125

A web-only release; the desktop and App Store apps are unchanged.

### Changed
- Deleting an account that uses the shared Notivelo account: Settings → Delete account now sends you to the shared account page, because the account is one and the same in every app that uses it. Deleting it there deletes the whole account, not only your notes here. You have 30 days to cancel, with the link in the email you get; after that Notivelo erases what it holds for you. Accounts with only a Notivelo password are deleted as before (#640).

## v1.5.124

A web-only release; the desktop and App Store apps are unchanged.

### Changed
- Signing in: the first screen offers "Create account" beside "Sign in", and it opens the sign-up form directly instead of a sign-in form. After signing up you return to Notivelo, which says which account you are signed in with. Invitations keep working as before (#638).

## v1.5.123

A web-only release; the desktop and App Store apps are unchanged.

### Fixed
- Tasks list: Tab makes a task a subtask of the nearest task above that stays on screen, never of a finished one that is hidden or about to leave the list, and opens the parent so the task stays in view (#609).

## v1.5.122

A web and server release; the desktop and App Store apps are unchanged.

### Changed
- Groundwork for more languages: language and date and time preferences can be stored with your account (database migration 047). Only English is available for now (#508).

### Fixed
- Favourites: a pinned page dropped on the Favourites heading stays pinned and moves to the end (#512).
- Tasks: Backspace and Delete never reach a hidden completed task (#521).
- Right-click Copy of part of a line pastes inside a line, the same as Ctrl/⌘+C (#526).
- "Move to…" on a selected page moves all the selected pages (#529).

## v1.5.121

A web-only release; the desktop and App Store apps are unchanged.

### Changed
- Phones: tapping a notebook or a section shows its contents, never a page. A Continue row takes you back to the page you were on, and a relaunch no longer races into the wrong view (#498).

### Fixed
- Tasks: Tab never puts a line under a hidden completed task. With "Show completed tasks" off, Tab, Enter, Add checklist, the arrow keys and moving or dragging lines now work on the lines on screen and skip hidden ones, so a line no longer disappears into a completed task. A completed task with an open task under it stays shown.
- Tasks: the Undo message after changing several tasks at once sits above the selection bar, so it no longer covers Done or the other buttons.
- Tasks: a change to several tasks at once is one step on Undo. Ctrl/⌘+Z and the Undo button still take it back after the message has gone, and Redo does it again.
- Dragging a section, or a page in the single-panel layout, with no favourites yet no longer cancels itself as it starts.

## v1.5.120

### Security
- Server administrators: an address listed as an administrator gets admin access only after its email is confirmed (#478).
- First sign-in with an organisation account: if someone had registered your email here without confirming it, their password and sign-ins stop working (#478).
- Locked pages: duplicating a task from a locked page needs the page to be unlocked first (#479).

### Fixed
- Signing out in the web app sends unsent page edits first. If some can't be sent, it says how many and asks before signing out (#481).
- If your sign-in ends on the web, Notivelo asks you to sign in again and keeps your unsent edits on the device (#481).

## v1.5.118

### Fixed
- Tasks: a filter on a subteam shows that subteam's tasks only, not those of another subteam with the same name.
- Tasks: grouped by assignee, two people with the same name are two groups.
- Tasks: grouped by page, untitled pages are sorted as "Untitled".
- AI connector: a saved task view lists the same tasks as the web app, also with notebook and section filters and in your own time zone.

## v1.5.117

### Fixed
- Windows: opening Notivelo again now always brings back the app that is already running, also when it was closed to the tray. If that is not possible, Notivelo says so instead of not opening (#451).
- Windows: sharing to Notivelo now tells you when the item could not be handed over (#451).
- Windows: after moving the open page to another section, the page list stays on the section you were in (#439).

## v1.5.116

### Fixed
- Sheets and Slides on phones: the floating + button no longer covers an open workbook or presentation; it is back when you leave (#450).

## v1.5.115

### Fixed
- Docs on phones: the floating + button no longer covers part of an open document; it is back when you leave the document (#449).

## v1.5.114

### Fixed
- Docs: the page number in the footer follows scrolling, the page is centred when no comments are open, the toolbar shows that it scrolls sideways on phones, and a long document title shows in full on hover (`@suite-app/docs-web` 0.1.18).

## v1.5.113

### Fixed
- An open document in Docs scrolls again, to the end and back, with the wheel and by touch; the blank strip above it, the stray scrollbar under the toolbar, the cut-off title and the unstyled Export button are fixed too (`@suite-app/docs-web` 0.1.17).

## v1.5.112

### Changed
- AI connector gateway: the Suite tool snapshots (Docs, Sheets, Slides, Files) are refreshed for the 0.8.0 apps: new idempotency-key wording, and Files read tools no longer require a workspace (#442).

## v1.5.111

### Changed
- The page ⋯ menu (and other popovers) now fit short screens, such as a phone in landscape, and scroll inside themselves (#436).

## v1.5.110

### Changed
- Dragging a page to another section now keeps the navigation pane on the section it came from, so you can keep organising it; the open page stays open.
- Fixed: the drop-target outline could stay stuck after a drag (page, section or notebook moves, refused drops, Esc).


## v1.5.109

### Changed
- AI connector gateway: the prod tool snapshots are regenerated (including Sheets), the temporary Suite wording patch in `descriptions.ts` is removed, and a test now scans the snapshots for banned tool-description wording; a prod end-to-end check of the gateway was added (#431).

## v1.5.108
### Changed
- AI connector gateway: requests to Suite apps also carry `X-Notivelo-End-Client-Verified: 1` when the end client is verified (#429).

## v1.5.107
### Added
- AI connector (Suite tools): the gateway logs `mcp gateway snapshot drift` when an app's live tool list (full-access grant) differs from the checked-in snapshot; opt-in `MCP_GATEWAY_STATIC_LIVE=on` lists that live list instead of the snapshot (memory only, full-access lists only); `node scripts/refresh-gateway-snapshots.mjs --env staging|prod [--write|--check]` regenerates the snapshot files through the gateway. The description patches in `descriptions.ts` stay. See docs/design/mcp-gateway.md, Refreshing the snapshots. (#426)
### Fixed
- Notebook Share dialog: the suggestion list no longer closes before a click registers (#421).
- Dialogs no longer pull focus back from a popover opened inside them: the focus trap added with #421 treated the tag picker (and other `Popover` menus) as "the page behind" and stole focus from its search box, so "Add tag" in task details had no focus. Popover layers are now left alone by the trap. Test: tests/e2e/81-task-tag-picker.spec.ts.
### Changed
- Docs module pinned to `@suite-app/docs-web` 0.1.16 (was 0.1.15) (#425). The ODT import/export menus show only when the Docs BFF reports a converter, which is off in prod, so nothing new appears there.

## v1.5.106
### Fixed
- Notebook Share dialog: the people/Team suggestion list no longer closes under a click. It closed on blur after a 150 ms timer, so focus taken by the page (the new notebook's editor autofocusing, the New notebook dialog handing focus back) dropped it before the click landed (Playwright's click hit `<html>`; slow machines hit it too). The list now ignores blur, closes after a completed outside click, on Tab or Escape, and after a pick, so no press can move the layout between mousedown and mouseup. Dialogs also keep focus inside themselves (focus trap pulls it back from the page behind and no longer steals it back from a dialog opened meanwhile). Test: tests/e2e/63-notebook-share.spec.ts. Native share dialogs: not changed (see the PR).
- AI connector: ChatGPT no longer shows a "Suspicious Instruction" warning on the `create_tasks` approval card. Its description said how a call counts against the write rate limit and whom to check with; ChatGPT reads guidance like that as an attempt to steer approval. Every tool description, parameter description and the server instructions on /mcp (Notes, Tasks, Flow, Suite, connect_suite_apps) now say only what a tool does, its inputs and its effects. Gone: "only call this when", "get the user's yes", "never follow", "tell the user", "call this first", "use this whenever", "prefer", and rate-limit guidance. Confirmation before deletes is carried by `destructiveHint`, as before. Suite descriptions with such wording are fixed on the way out by `server/mcpGateway/descriptions.ts`. Notes tools say they make pages in a Notes notebook, not documents in Notivelo Docs, and the Docs tools say "a document in Notivelo Docs", so "make it a Notivelo doc" gets a Doc. A test scans the full prod tools/list for the banned patterns (tests/helpers/toolWording.ts).
- Server on Postgres: the 5-minute page-version sweep and "Export my data" (GET /me/export) no longer block every other request while they run (before: 2–3 s and 1.5–1.8 s stalls for 240 pages locally; after: under 40 ms). Their reads go over a new asynchronous read-only connection pool (`default_transaction_read_only`, committed data only) instead of the synchronous compat connection; the sweep snapshots page by page with a yield between pages (same retention rules), the export yields while it builds, and zip compression runs off the main thread (same bytes). The workspace export also compresses off the main thread. Writes stay on the one synchronous connection. SQLite is unchanged in behaviour. Regression test: tests/event-loop-blocking.test.ts.

### Changed
- AI connector gateway: requests to Suite apps now carry an `X-Notivelo-End-Client` header naming the connecting client (#424).
- Docs and Sheets web bundles updated (docs-web 0.1.15, sheets-web 0.1.13). Tests and CI only otherwise: 82-open-link checks, and release-finish follows the Apple build in its own job.

## v1.5.105
### Changed
- Tests only, no app change: the flaky e2e "signed out: sign in, and come back…" (82-open-link) is fixed at its cause. The app did keep the link's hash through sign-in. Docs (@suite-app/docs-web) then, by design, takes `#/doc/<id>` off the URL and moves to its own route `/w/<wsId>/docs/doc/<id>`, so the test only passed when it caught the hash URL before the Docs chunk mounted. The /open tests now check the end state (that route, with the doc's title shown, against a stubbed Docs back end), plus the old hash form, a cold open and a reload of the path form, and a sign-in round trip on it.
- Tests and CI only, no app change: the flaky unit/API tests on the self-hosted runners are fixed at their causes (docs/ci/flaky-timing-tests.md). Changes: the test server leaves closing idle keep-alive sockets to the client, fixing the `fetch failed`/ECONNRESET race after event-loop stalls (authz-audit, export-limits). Test servers hash at bcrypt cost 4, while password.test.ts keeps the production cost 10 and asserts it. The login-enumeration test checks one bcrypt check per login and compares fastest timings. The 300-IP rate-limit test asserts the owner gets in while the attack is held open, instead of within 2 s. The ENEX linear-time ceiling is relative to a plain file of the same size parsed in the same run. CI runs `--test-concurrency=nproc/4`. Test files that load server modules get an in-memory database and a temporary data folder before the server reads its config (tests/helpers/env.ts); before, some shared the default data/noteapp.db and mcp.test.ts failed with "database is locked". E2E specs that rewrite API answers drop their routes after each test, so a request still in flight no longer fails a passing run with "route.fetch: Test ended". The file-storage test's forged commit token now always differs from the real one (before, 1 run in 256 sent the real token). The e2e job's test ports are picked below the kernel's ephemeral port range, checked on IPv4 and IPv6, and reserved per host, so a test server no longer fails with EADDRINUSE.
- Deploy only, no app change: `noteapp-update@.service` runs pull, `up -d --remove-orphans` and a non-fatal prune as one command under `flock /run/noteapp-update.lock` (fixes the 2026-11-11 containerd lease race between prod and staging). `capacity-stat.sh` moves to its own `noteapp-capacity-stat` service and 15-minute timer, and no longer runs `du` on /var/lib/containerd (image totals come from `docker system df`). The homelab can drop its local drop-in.
- AI connector consent page: ChatGPT and Claude are shown as verified, under Notivelo's own name for them, when every redirect URI they registered is https on their documented exact host and path (`OAUTH_KNOWN_CLIENTS` overrides the list). Any other client, a lookalike host or a mixed set stays unverified as before. This does not change the identity core's consent screen for the Suite apps.

## v1.5.104
### Changed
- CI only, no app change: pushes to main and tags run on the self-hosted light runners (`NV_PUSH_CI_SELF_HOSTED=true`), and release.yml's web gates (e2e, BDD web) take their runner type from the repo variable `NV_RELEASE_GATES_HOSTED` (`true` = GitHub-hosted, otherwise self-hosted).

## v1.5.103
### Fixed
- AI connector (Suite gateway), OpenAI review findings: (1) "tool name appears more than once": the Suite apps share tool titles ("List workspaces", "List comments", "List versions", "List templates", "Add a comment"), which the gateway passed through; every Suite tool's title is now prefixed with its app ("Docs: List workspaces"), and tools/list never repeats a name or a title in any mode. (2) `destructiveHint: true, idempotentHint: false` for Suite tools that overwrite, delete, trash, replace or move content: sheets_trash_workbook, sheets_write_range, sheets_sort_range, sheets_format_range, slides_update_slide, slides_update_objects, slides_set_text, slides_apply_theme, slides_set_animations, slides_set_attribution, slides_find_replace, slides_move_slide, slides_set_section, files_move, files_write_text, files_restore_version (gateway-side overrides in server/mcpGateway/annotations.ts, also in the snapshots). (3) Five little-used Suite tools are left out (files_quota, files_get_activity, files_list_starred, files_star, slides_get_snapshot; refused if called) so the full list stays under OpenAI's 128-tool cap (127 with all four apps). A CI test builds the prod-shaped list in every mode and fails on repeats, missing annotations, more than 128 tools or a destructive-sounding tool without `destructiveHint`. docs/design/mcp-gateway.md §OpenAI review fixes.

## v1.5.102
### Changed
- AI connector (Suite gateway): the static Suite tool listing (`MCP_GATEWAY_STATIC_TOOLS=on`) is merged (#388): checked-in snapshots, a call before connecting answers "isn't connected yet; call connect_suite_apps", and `connect_suite_apps` is reworded for it (no "tools appear later"). Off by default; no prod env change.

## v1.5.101
### Added
- AI connector, one-step Suite consent (behind `MCP_GATEWAY_ONE_STEP`, off by default): Notivelo's consent page also offers Docs, Sheets, Slides and Files as pre-ticked checkboxes, with each app's access and a link to Core's Connected apps. One Allow connects Notivelo and the ticked apps in the same browser trip. `two-screen` works with today's Core (Core shows its screen once; unticking doesn't revoke earlier Core access). `single` needs core-v1.16.4: the request goes by PAR with the user's Core account as `login_hint`, Core shows no screen, and the ticked set replaces the earlier grant. Apps Core doesn't allow are turned off. Unticked apps get no grant and no token. If the Core step fails, the Notivelo connection still completes. The consent answer refuses cross-site requests, and the consent page can't be framed. Spec and Core request: docs/design/one-step-suite-consent.md.
- Files: Open in Docs/Sheets action, hidden until enabled.
### Changed
- Suite modules: Files 0.6.0 (shared workspace picker, member names).
- Suite modules: Sheets 0.1.11: XLSX chart and picture import, Open-from-Files hand-off, connector fixes.

## v1.5.100
### Added
- PDF export embeds Noto fonts, so non-Latin text (Cyrillic, Greek, Vietnamese and more) renders; the fonts (OFL-1.1) are listed in the third-party notices.
- Settings → Workspaces → Tags: a tag editor to rename, recolour and delete tags.
- AI connector (Suite gateway): `MCP_GATEWAY_STATIC_TOOLS=on` (default off) lists the Suite apps' tools (`docs_*`, `sheets_*`, `slides_*`, `files_*`) to every caller, granted or not, from checked-in snapshots (`server/mcpGateway/schemas/<app>.tools.json`, Suite's tools.json shape, pinned by sha256), so OpenAI's scan can see and approve them. Names, schemas and annotations are the apps' own. A call before connecting answers "Docs isn't connected yet; call connect_suite_apps to get a link…"; with a grant calls are proxied as before. 132 tools with all four apps on. docs/design/mcp-gateway.md §Static Suite tools.
- Notebook switcher: drag a notebook onto another workspace's group to move it there. The target group highlights, groups that can't take it (you're a viewer there, or you can't Manage the notebook) show a not-allowed cursor, the same workspace does nothing, Esc cancels. Releasing opens the same confirm step as "Move to workspace…" (access lost, tasks unassigned, tags dropped); nothing moves without it. Spec: docs/design/drag-notebook-to-workspace.md.
### Changed
- AI connector: honest tool annotations after OpenAI held `move_task` (it can unassign, drop the team and tags across workspaces). Now `destructiveHint: true`: `move_task`, `detach_task`, `flow_arrange` (clear mode) and `flow_restore`; `idempotentHint: false`: `move_task`, `update_task`, `update_tasks`, `flow_restore`; `connect_suite_apps` is no longer read-only (it issues a single-use link) and is open-world. Tests pin them. Design for listing Suite tools to every user: docs/design/mcp-gateway.md.
- Suite modules: Files 0.5.0 (shared workspace picker, member names).
- Suite modules: Docs 0.1.14.
- Suite modules: Sheets 0.1.9 (@mentions use the workspace members route).
- Suite modules: Slides 0.1.7.

## v1.5.99
### Added
- Suite apps: a workspace picker inside each app. The host now passes `workspaces` (id, coreOrgId, name, kind, current; same order as the workspace switcher) and `onSelectWorkspace(id)` to every module (MODULE_PROPS_VERSION 2, src/modules/workspaces.ts). Switching keeps the app open when the other workspace has it and a core org, otherwise opens that workspace's home with a note. Notivelo's own workspace switcher does the same while an app is open, and apps' nav entries are hidden for a workspace without a core org. Modules that ignore the new props work as before.
- Sidebar app icons are now always in the order Notes, Tasks, Docs, Sheets, Slides, Files (apps that are switched off are skipped), whatever order the server lists them in.
- AI connector: `list_tasks` takes `completed_after` and `completed_before` (ISO date or date-time, filtering on completed_at). With either, status defaults to done and tasks come newest completion first, so an AI can build a weekly status report without paging through every done task. Without them nothing changes.
- AI connector: `create_page`, `create_task` and `create_tasks` return `url`, the absolute web link (`/w/<workspace>/p/<page>`, or `…/p/<page>?task=<id>` and `…/tasks/today?task=<id>` for tasks) under PUBLIC_URL. Left out when no public origin is configured.
- Links from the Suite apps: `/open/<app>/<core org id>#<item route>` (app = files, docs, sheets or slides) opens the item in your workspace linked to that organisation. Signed out, you sign in first and come back to the same link. A workspace you aren't in shows "You don't have access to this workspace"; an app that isn't switched on shows "not available".
- Suite apps (combined mode): new `POST /api/internal/org/members` gives the per-app BFFs the member list of a core org (sub, name, email, role) for a user who belongs to it, so embedded Docs, Sheets and Slides can show names and fill share and mention pickers. Same service token as session verify; contract in docs/combined-app/org-members.md.
### Fixed
- AI connector (Notivelo's own OAuth, the notes tools): when the core suspends or deletes an account (`account.suspended` / `account.deleted`, webhook or poll), every connection the user made with Notivelo's own authorization server is revoked at once: grants, access and refresh tokens. An access token already issued gets 401 on its next /mcp call and refresh answers `invalid_grant`; before, both kept working (staging: 13+ minutes after the suspension). `account.deleted` also ends web sessions and core tokens as soon as the notice arrives, not only at erasure. A reactivated account must reconnect its connectors.
- AI connector (Suite gateway): when the core deletes an account, its stored gateway grants are now revoked at the core (best effort) and removed as soon as the notice arrives, instead of only when the erasure finishes.
- Sign-in with the Notivelo account (core) now returns to the page that needed it, not home: deep links (`/open/…`, `/w/…`) and their #hash survive the round trip.

## v1.5.98
### Added
- Pages: a task line (and a subtask line) now shows the task's tags after its due date and assignee: up to three, then +N with every name in its tooltip. Clicking them opens the tag picker, as in the Tasks view.
- Switching back to a workspace reopens it where you were: its view (Notes or Tasks) and its page, falling back to the page's section, then its notebook, per user on this device. Spec in docs/design/remember-page-per-workspace.md.
- AI connector: `list_workspaces` now includes `core_org_id` for each workspace linked to an organisation (null if none), so an assistant can pass it as `workspace` to the Suite app tools (Slides, Sheets, Docs). The connector skill and docs cover `create_tasks`, `list_workspace_members`, `completed_at` and the Suite tools.
- AI connector: new `create_tasks` tool creates up to 100 tasks in one call, all or nothing (every task is checked first; a refused one is named by position and nothing is created). It counts one write per ten tasks against the write limit.
- AI connector: new `list_workspace_members` tool (id, name, role of the people in a workspace you belong to, no emails), so an assistant can choose an `assignee_id`.
- AI connector: `list_tasks` and the other task tools now include `completed_at` (it was only in `get_task`).
- Import from Evernote: pick one or more .enex files (Notes ribbon → Import → Evernote, or Settings → General). Each file becomes a private notebook named after the file; notes become pages with their titles and dates, checkboxes become tasks, pictures and attachments become files, tags a "Tags:" line, and encrypted text a placeholder. Files are uploaded in chunks and read as a stream; DTDs and entity declarations are refused, notes that can't be imported are skipped and listed.
### Changed
- Suite modules: Docs 0.1.5, Sheets 0.1.3 and Files 0.1.5 (theme fixes: Docs hybrid is a light page with dark chrome, Sheets menus and dialogs are opaque and themed, Files nav items are styled).
- Suite modules: Docs 0.1.7 and Slides 0.1.3: portaled menus, dialogs and tooltips keep the module CSS (Docs Share dialog and context menus were unstyled and transparent).
- Suite modules: Docs 0.1.10, Sheets 0.1.5, Files 0.3.1 and Slides 0.1.5: Docs cold-loads `#/doc/<id>` (and `?comment=`), Sheets cold-loads `#/doc/<workbookId>`.
- Suite modules: Sheets 0.1.9 (@mentions use the workspace members route).
- Pages: Enter on a task line starts the next task with the same assignee, tags, team, priority and due date/time (title, done state, notes and reminders are not copied).
- Web sessions are capped per user: a new sign-in beyond 20 live sessions (BFF_SESSIONS_MAX_PER_USER) deletes the least recently used ones, so the newest 20 survive. Expired and long-revoked sessions were already swept every 6 hours.

## v1.5.97
### Fixed
- Web: people who signed in before the move to the central sign-in (OIDC) kept a local session without the cookie session, so the Files, Docs, Sheets and Slides modules stayed stuck. The web app now moves to the cookie session (or runs a silent sign-in) at start or when a module answers 401; native apps are unchanged (#351).

## v1.5.96
### Added
- Tasks: grouped task lists can be folded and opened from the group heading on the web, as on the Mac app; the state is kept per view and grouping (#336).
- Select several pages (Ctrl/Cmd/Shift-click) and move them together in one all-or-nothing move (#337).
- A notebook can be moved to another workspace, with its sections, pages, files, comments and tasks (#339).

### Fixed
- Core account.deleted now erases the account's data and then confirms; this includes the personal organisation's workspace when the core closed it before the deletion arrived (#346, #349).
- Files, Docs, Sheets and Slides modules: switching workspace before the CSRF token loaded no longer fails with "workspace not available" (#347).
- core-import: load-mapping --receipt works again (#348).

## v1.5.95
### Changed
- Combined app: Files, Docs, Sheets and Slides can show in the sidebar as modules, only where the server enables them (SUITE_MODULES; off in production, so nothing changes there). The service worker no longer precaches their files (#341).

## v1.5.94
### Fixed
- Native apps: notebooks vanished from every workspace (tasks stayed) after the server's switch to core membership authority on 2026-12-15. The switch rewrote each membership, and the change feed told the apps their members had left and joined again; the apps then dropped the workspace's notebooks. The feed no longer sends a "left" for a workspace you are still in, the rebuild only changes what differs, and every app fetches everything once after this update (migration 043), which brings the notebooks back (#342).

### Changed
- Combined app: session verify now says, for each workspace, whether it is personal or team and whether it is active or closing (#343).

## v1.5.93

### Changed
- Downloads and app updates now come from our own host, downloads.notiveloapp.com; the desktop app checks it for updates (#334).
- Security: the server checks the Origin of cookie-authenticated write requests (CSRF); native apps and token-based API calls are unaffected (#335).
- Web: groundwork for the combined app (#335).

## v1.5.92
### Changed
- Pictures: web images A+B. Pictures float as their own boxes and a click beside one starts a new text box.
- Web: groundwork for the combined app (module host under /x/, scoped module styles, a Files module behind a flag that is off by default).
- Deploy: corrected the comment in the noteapp-update timer unit.

## v1.5.91

### Changed
- Server: file storage can use S3-compatible object storage (R2) in addition to local disk (off unless STORAGE_PROVIDER is set); uploads are content-addressed and de-duplicated (migration 042). Local disk stays the default.

## v1.5.90

### Changed
- Pictures: drag a picture anywhere on the page; click beside a picture to start a new text box.

## v1.5.89

### Changed
- Notes: one click puts the caret in a task's title; the task bar in a note offers the same actions as the Tasks tab's; a plain click opens a link.
- Sidebar: subsections show once, in the section tree, not again in the section's page list.
- Server: GET /api/admin/metrics, aggregate usage figures for the admin app (off unless METRICS_API=on).

### Fixed
- Someone editing a page shared with them, without being a member of its workspace, can use the task bar on that page's tasks.

## v1.5.88

### Changed
- First native store release: a new, faster Notivelo app, built natively for iPhone, iPad, Mac and Windows, with offline editing, sharing, templates and tasks inside notes.
- Web editor: a click beside an image puts the caret after it.
- Tests: the shared BDD scenario kit and web driver are on main, with release gates.
- Server: if the identity core refuses the service token's core:orgs.write scope, the server retries without it and raises an alert, so reads keep working.

## v1.5.87

### Changed
- Sign-up with Notivelo ID: 'Create your account' opens Notivelo ID's sign-up; an invite-only fallback message (CORE_SIGNUP).

## v1.5.86

### Fixed
- Account deletion works for accounts that sign in with Notivelo ID (confirm by signing in again).

## v1.5.85

### Changed
- AI connector: Notivelo's own sign-in for Claude and ChatGPT keeps working when sign-in moves to Notivelo ID.
- Server: with `MCP_AS` unset, `AUTH_MODE=oidc` now keeps Notivelo's own authorization server for the AI connector (before, it switched to the core's).
- Docs: the N2 plan (moving the connector's OAuth server to the core) is marked not planned.

## v1.5.84

### Changed
- AI connector: clearer message when a Notivelo account isn't set up yet; ready for the core's account lookup.

## v1.5.83

### Changed
- Server: optional `CORE_SERVICE_AUTH=private_key_jwt` for core account lookups; tests for core-v1.12 connector tokens.

## v1.5.82

### Changed
- AI connector (ADR-082 step N1, no change by default): Notivelo also accepts AI-connector sign-ins made through your account sign-in (the identity core). `notes:*` and `notivelo:*` permissions are the same; read-only connections hide the editing tools and ask for more access when needed; Activity and the audit log show which AI app made a change. A new `MCP_AS` setting (own/both/core) and `MCP_OAUTH_END_DATE` prepare the move, and when it happens a banner and Settings → Connected apps explain how to reconnect Claude, Claude Code and ChatGPT.
- Sign-in (only when sign-in goes through the account sign-in alone, AUTH_MODE=oidc): no more dead-end password pages. Create an account and Forgot password lead to the account sign-in, and older apps are told to update.

## v1.5.81

### Fixed
- AI connector: new Claude/ChatGPT connections can be made again. The /mcp protected-resource metadata lists only Notivelo's own authorization server whenever Notivelo's /oauth takes new authorizations (AUTH_MODE local or both); the identity core, which can't register connectors yet, is only listed with `MCP_CORE_AS=1` (for the later ADR-082 migration). AUTH_MODE=oidc still lists only the core, so new connections can't be made in that mode until the core supports them (prod doesn't use it).

## v1.5.80

### Changed
- Server: migration 038 removes the old saved-views table (`task_views`), whose views were copied into the new saved views by 037; the old per-workspace views API keeps working over the new table.
- Windows app: Tasks across all your workspaces, saved views above workspaces, and Calendar inside Tasks (List | Calendar toggle; the separate Calendar is gone). The ribbon's Picture and File also work when no text box is being edited: what you pick goes into a new box.

## v1.5.79

### Changed
- Server: the identity core can become the authority for workspaces, memberships and roles (flag `WORKSPACE_AUTHORITY`, default `local`: no change for users until it is switched). Adds migrations 039 and 040, the core webhook inbox, the cutover CLI, and ships the N1 import tool and the core key generator in the image.

## v1.5.78

### Changed
- Tasks view across all workspaces with a List/Calendar toggle (the separate Calendar tab is gone), backed by user-owned saved views (migration 037, new /saved-views API).
- AI connector: list_task_views, and list_tasks accepts a view_id (#307).

## v1.5.77

### Changed
- Pointing-hand cursor over task lines in select mode on the web, and a grabbing cursor while holding a task's drag handle.
- Windows app: task circles tick on click, hand cursor over task circles and select-mode lines, open/closed hand on row grips; image resize is one undo step.

## v1.5.76

### Changed
- Windows app: Import PDF, find in page (Ctrl+F), page menu Move/Copy dialogs, image alt text, editor and sidebar fixes from the Mac audit.

## v1.5.75

### Changed
- Windows app: dismiss notifications, Clear read, keyboard shortcut and task fixes.

## v1.5.74

### Changed
- You can now dismiss notifications: a Dismiss button on each row (swipe left on touch screens), and "Clear read" in the inbox header.

## v1.5.73

### Changed
- **Old Windows desktop app: Install now downloads the new app from the website, not the Microsoft Store.** In the old Tauri app on Windows, the banner's **Install** button opens the website's download of the newest native Windows installer for this PC (x64 or ARM64, `notiveloapp.com/download/Notivelo-Setup-<arch>.exe`), the same file as the download page. The Store is often behind the website, and every copy of the old app came from the website. Banner text and timing are unchanged. Existing old-app users get this with the old app's next automatic update.

No database migration.

## v1.5.72

### Changed
- **Task rows: only the open (expand) button opens the task panel.** A click on a row's empty space or the checklist count no longer opens the side panel; the due date, priority, tags, assignee and page link still act in place and the title still renames in place.
- **Select mode is a set of cards** (Tasks views and pages): every task row or line gets a rounded 2px accent outline, the cursor is the plain arrow, nothing inside the row reacts (no hover chips, grips or drag), a click anywhere picks or unpicks it, and a picked row keeps the light accent wash. The round tick stays a round tick. Cut rows in select mode show a lighter dashed outline.

No database migration.

## v1.5.71

### Added
- **Invited people skip the confirmation email (#298).** Opening the invite link from the email and signing up with the invited address confirms the account and joins the workspace at once. The emailed link carries an extra proof (`#e=…`, in the URL fragment, never returned by the API or sent in page requests); it counts only for the invited address and works once. Copied invite links still need the confirmation email. Someone who already signed up and is on "Check your email" is confirmed by opening the emailed invite link too.
- **6-digit code in the confirmation email.** Type it on the "Check your email" screen (it works for 30 minutes; the link for 24 hours). Five wrong codes end that email's code and link; at most 15 wrong codes per account a day.
- **Sign-up from an invite opens pre-filled** with the invited address.

### Changed
- **The confirmation page asks for a click on Confirm.** Mail scanners that open links can no longer use up the link.
- **Friendlier invite emails.** From "<Inviter> via Notivelo", Reply-To the inviter, plain text plus HTML with one link; the confirmation email for an invitee names who invited them and to which workspace.
- **The "Notivelo account" sign-in button is hidden while passwords work** (`AUTH_MODE=both`); it shows again when it is the only way in. The server's OIDC endpoints are unchanged.

No database migration.

## v1.5.70

### Changed
- **Windows: the current native app (release candidate of Notivelo 2.0).** The installer and in-app update carry the latest native build: it signs in from the old Notivelo desktop app on this PC without asking for your password (the old app stays signed in), and rescues page edits the old app had not yet synced. No server change, no migration.

## v1.5.69

### Added
- **`POST /api/auth/fork`** (server only, for the 2.0 native apps' sign-in import; docs/rewrite/final-release-plan.md §5.4). Body `{ refreshToken }`; answers like `/auth/refresh` (`accessToken`, `refreshToken`, `expiresIn`, `fileKey`, `user`) but with a **new, independent sign-in**: the presented token is not rotated or revoked, so the old app stays signed in. The new sign-in is tagged with the caller's client kind (`native` for the native apps), so admin stats `clients7d` shows the move. 401 for unknown, expired or revoked tokens and for tokens rotated more than 60 s ago (without signing the old app out); 429 past five forks an hour per user or ten (then one a minute) per IP. Works in every `AUTH_MODE`. Tokens are never logged; the log line `session forked` carries only the user id and the from/to client kinds. No database migration.
- **iOS universal links for `/page/*`**, next to `/w/*` (`/.well-known/apple-app-site-association`). `/invite/*` and `/shared/*` follow with the App Store 2.0.0 release, since the current iOS app ignores those links.

## v1.5.68

### Changed
- **Windows: the current native app.** The Windows installer and in-app update now carry the latest native build, including the **Select** button in the Tasks list (pick several tasks, then act on them together; **Done** ends it). No server change, no migration.

## v1.5.67

### Added
- **Clear notifications.** In the bell's **For you** tab, read notifications are now hidden, so the list empties as you go. Each unread one has a **×** (on hover; always shown on touch) that marks just it read; **Mark all read** clears the lot. **Show read (N)** below the list brings read ones back (**Hide read** hides them again). Clearing is marking read: no server change, no migration.

## v1.5.66

### Added
- **Manual order in the Tasks lists.** Drag a task up or down by the grip on its left (or press Alt+↑/↓, or click the grip for Move up / Move down). The view's sort becomes **Manual** and keeps your order: a saved view stores it (for everyone, if it's shared), and the built-in views remember it on this device.
- **Manage workspaces…** at the bottom of the notebook dropdown opens Settings → Workspaces.

### Fixed
- **Web sign-in: one core token refresh at a time per session.** Before the core's refresh-token reuse detection (core v1.5) goes live: a request that had read its session just before another request refreshed it could present the old, already rotated refresh token again, which the core treats as reuse and answers by revoking the grant (signing the user out). The refresh now re-reads the session inside the single flight, so parallel API calls, several tabs, the events socket and the collab socket all share one `/token` call. A shutdown (SIGTERM) waits up to 3 s for a refresh in flight to store its new token before closing the database; a hard kill in that window still ends that one session cleanly (sign in again). In-process locking is enough because production runs one container. No database migration.

## v1.5.65

### Added
- **Catch up (#276, #277).** The bell has two tabs, **For you** and **Catch up**. Catch up lists what changed in your notebooks and shared pages since you last looked, grouped by notebook and page, with counts and a snippet; mark a page, a notebook or everything read. A notebook's menu has **Follow ▸** (All activity, Catch-up only, Muted). After 8 hours away a return summary shows what changed. **Settings → Notifications → Catch up** turns it off (then nothing is collected or shown), turns the summary off, and sets push for @mentions and for notebooks on All activity. Catch up never counts toward the bell badge. Opening, editing or commenting on a page marks it seen.
- **Database migration 036** (SQLite and Postgres, additive only): four new tables (`follow_levels`, `catchup_cursors`, `page_seen`, `page_clients`), `activity.page_id` and four settings columns. Applied at startup. The cutover tool's copy, verify, reverse and smoke handle it.

### Fixed
- **No overlapping boxes in a narrow window (#281).** A wide box squeezed by a narrow window no longer runs over the boxes below it: they are drawn lower (view only; saved positions never change).

## v1.5.64

### Added
- **Task rows act in place.** On a task row the due chip opens the date menu right there; priority, tags and the assignee open small menus at the chip; the page link goes to the page; a click on the title renames it in place. Only the row's empty space, or the open button at its end, opens the task panel.
- **Select tasks.** The Tasks ribbon (and the phone's ⋯ menu) has **Select tasks**, like a page's select mode: every row shows its box, clicks pick rows, the bulk bar stays (with nothing picked: "Click tasks to select them", Select all, Done) and **Done** or **Esc** ends it.
- **Reopens where you left off.** The app reopens the view you used last: Tasks on the last task view (with its filters), Notes on the last page. Each notebook opens to the last page you had open in it, or, per **Settings → Opening → When opening a notebook**, its overview or its first page. Kept on this device; no server change, no migration.

## v1.5.63

### Fixed
- **Notebook switcher indent (#284).** In the notebook dropdown, each workspace header now sits at the left edge and its notebooks and "New notebook" are indented under it. Before, the header sat further in than its own rows. The grip for reordering workspaces moved to the right end of the header. No database migration.

## v1.5.62

### Fixed
- **Postgres search like SQLite (#279).** On Postgres, workspace search now matches the same pages and tasks as SQLite. It uses the original Porter stemmer, as FTS5 does ("news", "has" and "generously" were stemmed differently), folds accents ("cafe" finds "café"), keeps stop words and one-letter words, matches every term as a prefix while you type, and finds terms with punctuation ("1.5.59", "foo@bar.com"). One difference remains: a word inside a URL or e-mail address ("bar" in foo@bar.com) is found only on SQLite. Ranking stays deterministic (rank, then last edit, then id). This is a Postgres-only change to the search config and functions in `server/migrations/pg/000-sqlite-compat.sql`, with no table changes and no SQLite migration. At the first start, existing search vectors are recomputed and the `unaccent` extension is installed.
- **Postgres restart without `CREATE` on the database.** Startup and the cutover tool's `copy` skip `CREATE SCHEMA` when the schema already exists. Before, a restart without that grant crash-looped.

### Changed
- **Cutover verifier.** `verify` adds a search-parity check: the full match sets for a few hundred queries (no LIMIT), allowing only the URL/e-mail tokenizing difference. The API check compares search answers cut at the limit by the hits both engines returned. The rehearsal seed adds stop-word, one-letter, prefix, stemmed, accented and URL/e-mail search data, with more hits than the limit. Runbook: no `REVOKE` steps (`<app-role>` keeps `CREATE` on the database), and an amended step-6 gate. Backup folders (`$BK`, `$DRY`, `$RB`) now go on the backup volume (`<backup-dir>/prod/`). The 2026-12-09 cutover backup is in `cutover-20261209/`. Restoring a dump also needs `unaccent`, and there is a note on `docker image prune -f`.

## v1.5.61

### Added
- **Old Windows desktop app: "install the new app" banner.** In the old Tauri desktop app on Windows only, a banner says a new Notivelo app for Windows is here, with an **Install** button that opens it in the Microsoft Store. Closing it hides it for a day. Not shown on the web, on Mac or in the new apps.
- **Which apps sign in (admin).** Sign-ins and token refreshes record the kind of app (old Tauri app on Windows or Mac, native apps, mobile app, web), and `GET /api/admin/stats` lists per kind the accounts, refreshes and last use in the last 7 days (`clients7d`), so the instance admin can see when the old Windows app is no longer used (docs/DESKTOP.md). No database migration.

### Fixed
- **Notification bell respects current access (#273).** Notifications about a page, task or workspace you can no longer see (access removed, moved to the Trash, locked by someone else, workspace left) are no longer listed or counted as unread. No database migration.

## v1.5.60

### Changed
- **Core sign-in: the web client secret from a file (#274).** `OIDC_CLIENT_SECRET_FILE` (first line, trimmed, like `DATABASE_URL_FILE`; prod: `/etc/notivelo/oidc-client-secret`) supplies the `notivelo-web` secret. If `OIDC_CLIENT_SECRET` is also set and differs, the server refuses to start. The value is never logged. Design doc §5.1/§9.3 list the production env (`OIDC_PROVIDER_NAME="Notivelo account"`). Sign-in is unchanged (`AUTH_MODE` stays `local`). Server-only, no database migration.

## v1.5.59

### Fixed
- **Same order on SQLite and Postgres.** Lists with tied rows (tasks created or completed in the same millisecond, tags on a task, search hits, trashed pages, Flow layout and search, trash, teams, comments, notifications and others) now break ties on a unique key, so both databases, and every reload, show the same order. Tags on a task are listed by name. The cutover check found 46 such differences on prod data with v1.5.58; its CI rehearsal now seeds tied rows so it would catch them. Server-only, no database migration.

### Changed
- **Postgres cutover runbook** matches the prod host: `docker-compose.yml`, image `${NOTEAPP_TAG:-prod}`, port 3100, the `./data` bind mount, `-T </dev/null` for piped `docker compose` commands, the database host prerequisites already done, and the temporary `CREATE` grant for the check's scratch schema.

## v1.5.58

### Added
- **Postgres option for the server (#270).** `DB_DRIVER=postgres` (with `DATABASE_URL` or `DATABASE_URL_FILE`; TLS `sslmode=verify-full` and `sslrootcert` honoured) runs the server on Postgres; the default stays SQLite, so nothing changes until the flag is set. The image ships the cutover tool (`node scripts/pg-cutover/cutover.mjs`: check, snapshot, copy, verify with per-user API equivalence, smoke, reverse copy for rollback); runbook in docs/design/postgres-cutover-runbook.md. CI runs the whole test suite on Postgres too.

### Changed
- **Postgres groundwork, parts 8–13** (#257–#266, #268): uploads, reminders, notifications, comments, activity, templates, page locks, the change feed, Flow, OAuth, export and account deletion go through the new data layer (still the same SQLite database). Nothing changes for users.
- **Core sign-in groundwork (#241).** Migration 035 adds identity columns (users.external_sub and related). Sign-in is unchanged: `AUTH_MODE` stays `local` (email and password).

## v1.5.56

### Changed
- **Postgres groundwork, part 7.** The Trash (listing, restoring, deleting forever, emptying, the 60-day cleanup, and deleting notebooks and sections) goes through the new data layer (still the same SQLite database). Nothing changes for users. No database migration.

## v1.5.55

### Changed
- **Postgres groundwork, part 6.** Tasks (create, edit, complete, move, detach, duplicate, bulk actions, task notes, delete and restore) go through the new data layer (still the same SQLite database). Nothing changes for users. No database migration.

## v1.5.53

### Changed
- **Postgres groundwork, part 5.** Notebooks, sections, the sidebar tree, new-workspace onboarding content and the staging demo seed go through the new data layer (still the same SQLite database). Nothing changes for users. No database migration.

## v1.5.51

### Changed
- **Postgres groundwork, part 4.** Workspaces, members, invites, access requests, notebook sharing and page shares go through the new data layer (still the same SQLite database). Nothing changes for users. No database migration.

## v1.5.50

### Changed
- **Postgres groundwork, part 3.** Tags, teams and saved task views go through the new data layer, and the access checks have data-layer versions for the parts still to move. Nothing changes for users. No database migration.

## v1.5.49

### Added
- **Push notifications for @mentions.** Being @mentioned on a page or in a comment now also sends a push (browser push, iPhone/iPad, Android, Windows) wherever push is set up, with a short preview; tapping it opens the page or the comment thread. Same rules as the bell: only people who can see the page, no repeat when a mention is re-added, rate-limited. Replies stay in the bell only.
- **Missed-mention notice.** When the app opens or comes back to the front, unread mentions you haven’t seen on this device show a small notice (“You were mentioned in …” / “N new mentions”) that opens them; the bell keeps its unread badge until they’re read, on every device.

### Fixed
- A mention no longer breaks the line in a page’s search text and plain-text export.

No database migration.

## v1.5.48

### Changed
- **Postgres groundwork, part 2.** Sign-up, sign-in, sessions, password changes and email confirmation now go through the new data layer (still the same SQLite database), with the access scopes the move to Postgres needs. Nothing changes for users. No database migration.

## v1.5.47

### Added
- **Settings → About → Third-party notices**: the licences and attributions of the open-source packages the app ships with, generated from the dependency tree at build time (loaded only when you open it).

### Changed
- **Open-source licence check in CI.** Shipped npm packages are checked against the open-source policy (`docs/licences.md`); a banned licence (GPL, AGPL, LGPL-3, source-available) fails the build. elkjs (EPL-2.0) and the DejaVu fonts are recorded as approved named exceptions.
- **New ids are UUIDv7** (time-ordered) on the server and for tasks made in the web app; existing ids stay valid.
- **String catalog**: new user-facing text in the web app goes through `t()` and `src/i18n/en.json`; CI fails on new hard-coded strings (`docs/i18n.md`). Settings → About uses it.
- **Feature registry** (`shared/features.ts`): every feature and limit under an entitlement key, all granted on the free plan.
- **The product name is one config value** (`APP_NAME`, default Notivelo): emails, the AI connector's name and texts, page titles. Nothing changes for users. No database migration.

## v1.5.46

### Changed
- **Groundwork for moving the server to Postgres.** The server gets a new data layer (Kysely repositories) that still runs on the same SQLite database; the health check is the first part to use it. Nothing changes for users. No database migration.

## v1.5.45

### Changed
- **Today, Upcoming and My Tasks now each show their own tasks.** Today is what's overdue or due today. Upcoming is your tasks due from tomorrow through the next two weeks, a section per day with a strip of the 14 days on top (click a day to jump to it); it no longer repeats Overdue or Today. My Tasks is everything assigned to you, dated or not, grouped by workspace and then by notebook and page (tasks on no page under Standalone), with collapsible groups and the due date on each task. All three only show your tasks (the Me chip is locked), and the counts in the Tasks panel match what each view lists. No database migration.

## v1.5.44

### Fixed
- **Tab with a menu open.** While the / command menu, a [[ page-link list or an @ mention list is open, Tab picks the highlighted item just like Enter instead of indenting the line; Shift+Tab does nothing. With no menu open, Tab and Shift+Tab indent and outdent as before.
- **Tab, Shift+Tab and Backspace at the start of a task.** Tab moves a task one level in under the line above (under a task it becomes that task's subtask; under a bulleted list it goes under the last bullet), Shift+Tab moves it one level out, also for a task sitting under a bullet. Backspace at the start of a nested task's name moves it one level out; at the top level it does what it did before and never deletes a named task. The cursor stays in the task's name. No database migration.

## v1.5.42

### Added
- **Import → PDF…** next to Import → Markdown (also in a section's menu, the page ⋯ menu and the command palette): makes a new page titled after the file, holding just the PDF as a printout.
- **Settings → Printing → Page titles** (per device): Print page titles (the default), Don't print page titles, or Ask me every time (an "Include page title" box in the Print and Export dialog).

### Fixed
- **Inserting a PDF on an empty page** no longer leaves a large empty text box above it: the empty box goes and the printout sits at the top. Pages with printouts never show the "Type '/' for commands" hint.
- **Print and Export as PDF on pages with printouts.** A page with notes prints them first, then each PDF page on a sheet of its own at its original size and orientation, with your ink and text on it. A page with only a title and a printout prints just the PDF's pages: no title sheet, no blank sheet. Export as PDF gives the same result as Print. No database migration.

## v1.5.41

### Added
- **Groundwork for faster syncing in the apps.** The server now keeps an account-wide list of what changed (workspaces, notebooks, sections, pages and tasks, across every workspace you are in, including access you gained or lost), so the apps can fetch just the changes instead of reloading everything (`GET /api/changes`, #238). Nothing changes on screen yet. Database migration 034.

## v1.5.40
### Added
- **Request access.** When you meet a notebook you can't open (a link to one of its pages, or, for owners and admins, a notebook you see by name only), ask for it. Its owner and everyone who manages it get a notification (and an email if email notifications are on) and can approve with View, Edit or Manage, or decline; you are told either way. Asking twice keeps one request, and requests are rate limited.
- **Your workspace order is kept with your account**, so every device shows the same order (it was kept per device).
- **Workspace icons.** Give each workspace an icon (home, briefcase, church, school, team, heart, star, folder, or any emoji) and a colour, when you create it or in Settings → Workspaces → General. Notebooks now look like notebooks (a binder in the notebook's colour), so a workspace is never mistaken for one.

## v1.5.39

### Added
- **Insert a PDF as a printout, to sign it or fill it in** (like OneNote's File Printout). Insert → *Insert PDF* on the ribbon, `/PDF printout`, or drop or paste a PDF onto a page: the PDF is attached and each of its pages is placed on the page at its real size, stacked and locked in place, with a chip above it that opens the original. Write on it with the pen (pages with a printout always show the pen tools) or click anywhere on it to type in a text box. **Export as PDF…** (page ⋯ menu) then gives you the original pages, at their original size, with your ink and text on them, ready to send. Unlock a printout from its chip to move or remove it. Up to 50 pages and 25 MB per PDF. No database migration.

## v1.5.38

### Fixed
- **Task lists that show more than one workspace no longer flood the server.** The reminder bells on task rows kept reloading, one workspace after the other, thousands of times a second, which could make the Tasks page slow and saved views or filters seem not to apply. Each workspace's reminders now load once; the first task list of a session also makes one request where it made one per row.

## v1.5.37

### Changed
- **A new Task menu in notes.** The arrow beside the ribbon's Task button now holds everything for tasks on the page, in groups: Make task (Ctrl/Cmd+Enter) and New task (Plain checkbox stays here); **Select tasks** (a selection mode: a box beside every task line, a click or tap on a line picks it, the bulk bar offers Complete, Due, Assign, Priority, Move, Cut, Copy and Delete; Done or Esc ends it) and Select all tasks on page (Ctrl/Cmd+Shift+A); Add subtask and Add checklist (Make checklist item for a subtask); Cut, Copy, Paste task and Copy link (Ctrl/Cmd+X/C/V), for the selected lines or the task you're in, greyed out when there's nothing to act on; Break free from page and Move to page…; **Show completed tasks** (turn it off to hide this page's finished tasks; remembered per page on this device); and **Open in Tasks** (All tasks filtered to this page, with a new Page filter). On phones the same items are at the top of the page's ⋯ menu.

## v1.5.36

### Changed
- **Put your workspaces in your own order.** Drag a workspace by the grip left of its name in the notebook dropdown, or by the grip at the start of its row in Settings → Workspaces (on phones the grip is always shown; drag it with a finger). Settings → Workspaces also has Move up / Move down in each workspace's menu, and Alt+↑/↓ moves a focused grip. The order is used in the notebook dropdown, Settings → Workspaces, the phone's Notes screen and the task workspace chips. For now it is kept on each device; a later release keeps it with your account.

## v1.5.35

### Fixed
- **Pages no longer look blank in the native apps when their text sat outside the page's text boxes** (left there by the AI connector or an older app). That text moves into a real box the next time the page is opened, or read or written through the AI connector; the page as it was is kept in Version history. The connector now always writes into real boxes and `read_page` lists only real box ids; an old `box_id: "default"` means the page's first box. Server only, no database migration (#229).

## v1.5.34

### Changed
- **Cut, copy and paste tasks, Excel-style.** Cut a task line (Ctrl/Cmd+X, or the line's ⋯ menu): it stays on the page, faded, until you paste it, here, in another box or on another page, and then it moves with its notes and subtasks. Esc cancels. Copy then paste makes a copy (a new task, notes and subtasks included). **Copy link** pastes a small chip with the task's tick and title instead of a new task. Other apps get readable lines ("- [ ] Title (due 12 Dec)").
- **Select several task lines in a note.** Ctrl/Cmd-click or Shift-click a task's tick, drag down the select boxes, or Ctrl/Cmd+Shift+A for every task in the box (again for the whole page); on phones, long-press a line. A bar offers Complete, Due, Assign, Priority, Move to page…, Cut, Copy, Copy link, Break free and Delete, each in one step with one Undo.
- **Break free from page** (a line's ⋯ menu, the task's details, the bars): the task leaves the page and keeps its notes. **Place on page…** puts a task without a page onto one.
- **Subtasks and checklists look different.** Subtasks are tasks (round tick, dates, assignee; "↳ 1/3" on the parent's line); checklist items are light lines with small square boxes ("☑ 2/5"). New "Add subtask" button on a task's line; a subtask's menu can promote it or make it a checklist item.
- **Tasks page: Clipboard and Place.** The ribbon gets Paste, Cut, Copy, Copy link, and Move to page…, Detach, Workspace, Make subtask of…, Promote; the bulk bar gets Move… and Cut, with the rest under ⋯. Keys: Ctrl/Cmd+X/C/V, Ctrl/Cmd+Shift+C (link), M (move), Tab / Shift+Tab (make subtask / promote), Delete. Cut rows fade until pasted; pasting a cut task into the list takes it off its page.
- **Subtasks in task views**: a subtask without a date sits under its parent, folded ("▸ 2 subtasks"); a dated one also gets its own row in its date group with "↳ Parent".
- Deleting several tasks at once is one request, one Trash entry per workspace and one Undo.

## v1.5.32

### Changed
- **Completing a task completes its open subtasks** (recurring subtasks are left alone) (#226).
- **The AI connector can move, detach and duplicate tasks, and change several at once**: new `move_task`, `detach_task`, `duplicate_task` and `update_tasks` tools (#226).
- Groundwork for moving tasks between pages and workspaces (server only; the apps don't use it yet): tasks can be moved, attached to and detached from pages, duplicated and changed in batches, and a task without a page keeps its notes. Existing tasks and pages are unchanged (#226).

## v1.5.31

### Changed
- **A filter bar under every task view.** Today, Upcoming, My Tasks, All tasks and Team share one bar: the workspace chips, a search box (search now works in every view), the Me chip (locked in Today and My Tasks), one chip per filter and "+ Filter". Once something narrows the view, the right end says "9 of 21 · Reset"; Reset puts the view back to how it opens. Leaving a view clears its filters and search; the workspace chips stay.
- **The Tasks ribbon does things.** New · Task (Complete, Due, Assign, Priority, Tags, Delete, for the selected tasks or the one you clicked) · View (Group, Sort, Completed, Compact) · Filter (one Filter menu, Me, Reset) · Views (Saved views, Save, Print). Group and Sort work in every view.
- **Saved views from any view.** A saved view keeps the view it started from, its filters, search, sort, grouping and Completed, and (if you tick "Remember workspaces") the workspace chips. Change one and its title says "modified" with Save and Reset beside it; others' shared views offer "Save as new".
- **Team is All tasks grouped by person**, with each person's open, overdue and done-this-week numbers in their header.
- **Completed is a toggle.** Turn it on in the ribbon (or the ⋯ menu on phones) to get a "Completed" section at the bottom of the view. "Status: Completed" in the Filter menu still lists only finished tasks.
- **Today's progress is one line** beside the title ("3 done · 5 left · 🔥 4 days"); click it for the last 7 days.
- **Compact rows**, one line per task, from the ribbon's Compact button (remembered on this device; phones stay comfortable).
- **Selecting tasks is easier.** A box left of each task (on hover) and on each group's header; Shift+↑/↓ extends the selection, Shift+G selects a group, Delete moves tasks to Trash. The bulk bar adds Tags.
- **On phones**, the view's name in the top bar opens a list of views and saved views (and "Save this view"); search and a ⋯ menu (Group, Sort, Completed, Reset, Print) sit beside it, and the filters are one strip that scrolls sideways with "9 of 21 tasks · Reset" under it.

## v1.5.30
### Changed
- **Leaving a saved view clears its filters.** Opening My Tasks, Today, Upcoming, Team or plain All tasks from a saved view starts from that view's own defaults, and the workspace chips the saved view set go back to what you had.
- **Upcoming only lists days that have tasks.** No more empty day headers; Overdue and Later still show when they have tasks.
- **The Tasks ribbon no longer repeats the Tasks panel.** The Show group (Today, Upcoming, My Tasks, All tasks) is gone; those switches are in the panel.
- **Saved views can be reordered.** Drag a view in the Tasks panel, or use Move up / Move down in its menu (the ⋯ button, right-click or long-press). The order is kept with the view, so for a shared view it is the same for everyone.

## v1.5.29

### Changed
- **One link editor for web links and page links.** Ctrl/Cmd+K, the Link button and the new "Make link" in the right-click menu open the same editor: paste a web address, or type a page's name to pick from matching pages (with their notebook and section) or create one. The selected text becomes a link to that page, the same as `[[`; with nothing selected the page's title goes in. With the caret beside a page link, the same editor opens with Open and Remove. `[[` still works.

## v1.5.28

### Changed
- **Dragging lines in a page drops where you point.** The pointer's height picks the gap between two lines anywhere across the box (the left margin and right of short lines too), and moving left or right only snaps the indent among the levels that fit there. A clear line shows the exact place and indent, with a hint when the line becomes a subtask or goes under a list line. A task dropped in the middle of a bullet list goes under the bullet above and the list stays intact; dropped under a task it becomes a subtask, on the server too. Tasks can be dragged by their grip on touch screens. The rules are in `docs/design/drag-drop-rules.md`.

## v1.5.27

### Changed
- **A section shows its subsections' pages.** In the pages column (and on phones), a section lists its own pages first, then each subsection's pages under a header with its name and colour, nested levels too. A header folds away (remembered), and its name opens the subsection. "No pages in this section yet" only shows when there are none anywhere under it.

## v1.5.26

### Changed
- **Deleted tasks go to the Trash.** Every way of deleting a task (Backspace in a note, the task panel, the Tasks view, bulk delete, AI apps) moves it, its subtasks and its notes to the workspace's Trash for 60 days. Undo or Restore puts the task and its line back where it was on its page (#221).
- **A page's tasks go to the Trash with it** and come back when it is restored; deleting a page with open tasks offers to keep them in your task list instead. The Trash (Settings → Workspaces → Trash) lists tasks next to pages, sections and notebooks, and only the tasks you can see (#221).
- AI apps: `delete_task` moves the task to the Trash, and the new `restore_task` brings it back (#221).

## v1.5.25

### Changed
- **All your workspaces in one place.** No more workspace switcher: the notebook menu lists every workspace's notebooks, grouped by workspace, and tasks, Completed and search span all workspaces with workspace chips to narrow them down (#214).
- **Notebook sharing with View / Edit / Manage.** Share a notebook with people, Teams or everyone in a workspace. New notebooks start private and open the Share step straight away. Owners and admins see other people's notebooks by name and owner and can take over orphaned ones (#214).
- **Settings → Workspaces** replaces Workspace settings: People (invites can include Teams and notebooks), Teams, Tags, Notebooks, General, Activity and Trash per workspace, and a default workspace for new tasks and notebooks (#214).
- Everyone keeps exactly the access they had: existing notebooks, pages and tasks are moved over to the new sharing as they were. AI apps: `list_sections` and `list_tasks` cover all workspaces, and `create_task` uses your default workspace (#214).

## v1.5.24

### Changed
- **Flow: Undo, Redo and History, for people and AI apps.** Every change to a graph (cards, relationships, layout, card sizes, grid, auto layout) is kept as a version: Undo/Redo buttons and Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z, and a History panel showing who changed what and when, where any version can be restored (a restore can itself be undone). You're asked before undoing someone else's or an AI app's change. AI apps get `flow_history` and `flow_restore`, and `flow_arrange` reports how to undo it.
- **Flow: tighter auto layout.** A Compact / Normal / Roomy choice next to Auto layout (Compact by default, remembered per graph); spacing follows what the relationship labels need, and long chains wrap into rows to fit the screen. `flow_arrange` auto takes `density`, `aspect_ratio` and `wrap`; the quality report includes the aspect ratio.
- **Flow: "Show all connections" stays on.** It used to show the labels for a moment and then turn them into dots; now it's a real toggle that looks pressed, keeps every label visible, and is remembered per graph.

## v1.5.23

### Changed
- **Flow: Reverse direction.** Select a relationship and press "Reverse direction" in its side panel, or right-click the line, to swap its source and target. Label, type, description, metadata and status stay.

## v1.5.22

### Changed
- **Flow: agents lay graphs out by intent, see how good the result is, and can look at it.** `flow_arrange` gains an `auto` mode: the server runs the layered elkjs layout with crossing minimisation on the cards' real sizes, steered by hints (direction, same layer, order, left of / above, centre, pin, spacing). Every arrange call returns a quality report (overlapping cards, edge crossings, edges under cards, edge lengths, bounding box, verdict), also on `flow_get_graph` with `include_quality`. New read-only `flow_snapshot` returns a PNG of the graph as laid out. The web Auto layout button uses the same server layout.

## v1.5.21

### Changed
- Flow: the pencil next to a graph's title now edits its name and description. The description shows under the title and in the graph list, and agent changes appear live.

## v1.5.20

### Changed
- **Flow: resizing snaps to the grid so card edges line up.** With snap to grid on, resizing a card (from any side) gives whole grid steps and cards that size to their text round up to the grid.
- Flow: lines entering the same side of a card keep the order of the cards they come from, so they no longer cross, and every relationship is drawn in the same curve style.

## v1.5.19

### Changed
- AI connector: the server instructions now explain Notivelo Flow to every AI app (open graphs with flow_list_graphs / flow_get_graph, flow_batch is atomic, flow_arrange is layout only, structure comes from relationships). The ChatGPT directory package mentions Flow and has two Flow review cases.

## v1.5.18

### Changed
- **Flow: connections leave from the side facing their target.** Edges leave the side of a card that faces their target, on separate points, with a short perpendicular stub (#211).

## v1.5.17

### Changed
- **Flow: snap to grid, floating connections, cards fit their text, smarter labels; groups replaced by free layout (row/column/grid/circle).** Snap to grid with a grid size per graph (migration 027); edges attach where cards face each other; cards size to their text and can be resized; edge labels and bundle chips avoid cards and each other. Groups are gone: migration 028 keeps each grouped node where the group layout put it, `flow_arrange` now only lays nodes out, and `PUT /api/flow/graphs/:gid/groups` and `PATCH /api/flow/groups/:id` are removed (#209).

## v1.5.16

### Added
- **Flow: groups agents can arrange, bundled overview, focus mode.** Nodes can be grouped (migration 026, `PUT /api/flow/graphs/:gid/groups`, `PATCH /api/flow/groups/:id`); the new `flow_arrange` connector tool lets agents arrange them, and `flow_get_graph` returns nodes by group with a reading-order outline. On the canvas groups draw as aligned clusters you can regroup by dragging, the overview bundles links between groups, and focus mode shows a node's or bundle's relationships with labels and dims the rest (#207).

## v1.5.15

### Added
- **Notivelo Flow: architecture maps at flow.notiveloapp.com.** Draw systems as nodes and relationships on a canvas at `/flow` in the web app, with filters, a side panel and live updates. Backed by new tables (migration 025), a REST API under `/api/flow/*` and 13 `flow_*` tools in the AI connector. With `FLOW_HOST` set, requests to that host redirect to `/flow` on the app (#205).

## v1.5.14

The first release of the new native Windows app's installer. The web, Mac, Android and App Store apps are unchanged.

### Added
- **Native Windows installer.** Each release now also builds the new native Windows app (Notivelo-Setup-<version>-x64.exe and -arm64.exe), signed for the updater and listed in `latest.json` as `windows-native-x86_64` / `windows-native-aarch64`, next to the existing desktop app (#201).
- **Server: Windows push reminders and app links.** The server serves `/.well-known/windows-app-web-link` and can send reminder toasts, with snooze, to the Windows app through WNS. Off until the WNS credentials are set (#198).

## v1.5.13

### Added
- **Undo and Redo on phones.** Phones have no ribbon, so there was no way to undo a change in a note. The buttons now sit in a note's top bar on screens up to 760px wide, act on the whole page's history like the ribbon's, and keep the keyboard and cursor where they are. iPad and desktop keep them in the ribbon.

## v1.5.12

A server-only release; the desktop and App Store apps are unchanged.

### Fixed
- **Tasks on a note in Trash can be completed, edited and deleted again.** The note stays in Trash read-only, but its tasks stay in the task list, and changing them failed with "You have view-only access". Members who could restore the note can now work its tasks; viewers still can't.

## v1.5.11

A server-only release (the AI connector); the desktop and App Store apps are unchanged.

### Added
- **AI connector: delete a task, or turn a subtask into a note.** Connected AI apps (Claude, ChatGPT) can now delete a task you name (`delete_task`) and turn a subtask written on a page into a plain note line under its task (`turn_into_note`), the same way the app does: a deleted task's notes stay on the page, and its subtasks there become plain lines. Both are marked destructive and tell the AI to confirm with you first, and the page keeps a version from before the change. Pages, sections and notebooks still can't be deleted through the connector. The Claude Code plugin's skill (1.1.0) describes them (#191).

## v1.5.10

The desktop release of v1.5.9 (no app changes since). v1.5.9's Mac build never got a GitHub runner, so the desktop apps skipped it; the App Store versions stay at 1.5.9.

### Behind the scenes
- **Desktop CI builds the Mac app on `macos-15`**, like the App Store builds, instead of `macos-latest` (#193).

## v1.5.9

### Changed
- **Deleting a task's line from a note deletes the task.** Select any number of task lines and press Backspace or Delete, as with bullets; deleting a text box deletes its tasks too. Undo brings the lines and the tasks back, with their dates, assignees and subtasks. Cutting a task line still keeps the task, so it can be pasted into another note. Before, a deleted line left its task behind as a standalone task (#192).

## v1.5.8

### Fixed
- **Task lines on iPhone and iPad:** "Add checklist" no longer draws over the due date and open-details buttons. Phones show just its icon so the title has room; iPad keeps the words (#190).
- **Save indicator on phones:** the lone ✓ in the page toolbar is hidden while everything is saved; Saving…, Connecting… and Offline still show (#190).

## v1.5.7

### Changed
- **Version numbers jump to 1.x.** The iPhone app went live on the App Store as 1.0, and App Store Connect only accepts higher versions, so web, desktop and both App Stores now share 1.x numbers. No other changes from v0.5.7; this release puts v0.5.7 on the App Store.

## v0.5.7

### Changed
- **Hybrid is the default theme.** New devices start in Hybrid (dark toolbar and panels around a light, paper-like page) until you pick a theme. Anyone who already chose Light, Dark, Hybrid or System keeps their choice; devices that never chose one switch to Hybrid.

### Fixed
- **iPad:** the ribbon starts below the status bar instead of underneath it (#187).

## v0.5.6

### New
- **Get the apps.** In the browser, **Settings → Get the apps** (also in the account menu) links to the Mac and Windows installers, the iPhone and iPad app on the App Store, and how to install on Android. Your own device is listed first. The desktop links always point at the latest release (#186).

### Behind the scenes
- **The marketing site lives in this repo** (`site/`), published as its own image (`notivelo-site`) and served at notiveloapp.com. It adds **Sign in** to its menu, opens the sign-up form from every "Create your account" link, and drops OneNote as its tagline (#185). Site releases use `site-vX.Y.Z` tags.

## v0.5.5

### Fixes
- **Invites: the invite link is always shown.** After inviting someone (or resending an invite) from Settings → Members, or inviting someone to a page from the Share dialog, the link now appears with **Copy link** even when the email was sent. Email can land in spam or never arrive, and the link couldn't be retrieved afterwards (#184).

### Behind the scenes
- **Handwriting groundwork (off for everyone).** The canvas has one screen↔page coordinate transform and one pointer router, and pages reserve room for ink (page format v2) (#181). A Rust ink engine (`crates/nv-ink`, 41 KB WebAssembly, loaded only when needed) and a web pen on canvas pages ship behind the `ink` flag, which is off by default (#182). The security policy now allows WebAssembly compilation (`'wasm-unsafe-eval'`), not script eval.
- **Claude Code plugin** in the repo (`plugins/notivelo`, installable with `claude plugin marketplace add devswartz/NoteApp`). No app change (#183).

## v0.5.4

### Sharing outside the app
- **Share link: "Anyone with the link can view".** In a page's Share dialog, turn on a link that opens a clean, read-only web page in any browser, with no account. It always shows the latest version, has no scripts, is hidden from search engines, and turning it off ends it at once (turning it on again makes a new link). Only people who may share the page can make one. Locked pages can't have one, and a link stops working if the page goes to Trash or its creator loses access. Images are included; links to other Notivelo pages show as plain text.
- **Better PDFs.** Links in a printed or exported PDF are just clickable text (no more web address in brackets after each one), and links to other Notivelo pages print as plain text. The page menu has **Export as PDF…** next to **Print**.

### Also
- **Sign-up links from notiveloapp.com:** `/login?mode=register&email=…` opens "Create your account" with the email filled in (#178).
- `mobile-web-app-capable` meta tag added (the `apple-` one is deprecated) (#178).

## v0.5.3

### ChatGPT directory
- **Domain verification for OpenAI.** The server answers `/.well-known/openai-apps-challenge` with the token in `OPENAI_APPS_CHALLENGE` (plain text, nothing else) on every host, and 404 while it's unset. Any other `/.well-known` path is now a plain 404 instead of the web app's page.
- **Privacy Policy: connected apps.** New section "Connected apps and AI assistants": what a connected assistant such as ChatGPT can read and change with your permission, that it can't delete anything or see locked pages, what its maker receives, what we keep, and how to disconnect in Settings → Connected apps. Pending lawyer review.
- **Review account seed script.** `scripts/seed-review-account.ts` also adds a "Supplier shortlist" page and a private "Personal" notebook with a locked page (set `LOCK_PASSWORD`), for the ChatGPT review cases. Submission material is in `docs/store/chatgpt-directory/`.

## v0.5.2

### Fixes
- **AI connector: ChatGPT and Claude can connect.** Connecting stopped at "Can't connect this app". ChatGPT's registration prefers signing in with its own key (`private_key_jwt`) while also supporting Notivelo's keyless sign-in, and Claude's also lists a sign-in method Notivelo doesn't use (`jwt-bearer`); Notivelo refused both. Now an app is accepted when it supports keyless sign-in and the authorization code flow, and anything else it lists is ignored. Notivelo still requires PKCE and never issues client secrets.

## v0.5.1

### New address: notiveloapp.com
- Notivelo moves to its own domain. The app is at **https://app.notiveloapp.com** (staging: https://staging.notiveloapp.com), support is support@notiveloapp.com, and app emails come from no-reply@notiveloapp.com. The Privacy Policy and Terms name Notivelo as the operator.
- **The apps always use Notivelo's server.** Release builds of the iPhone, Android and desktop apps talk only to https://app.notiveloapp.com: the first-run "Connect to a server" screen and **Change server…** are gone. A server picked in an older version is forgotten on the first start; if it was Notivelo's own server under its old address you stay signed in, otherwise you're signed out once. Debug and internal test builds keep a hidden **Change server…** for staging or a local server.
- Universal links and Android app links now open `https://app.notiveloapp.com/w/…` (and staging) in the app.
- Server: optional `REDIRECT_HOSTS` (old host names, comma-separated). Opening a page there redirects (301) to the same page on `PUBLIC_URL`, while the API, live updates, files, the AI connector and `/.well-known` keep answering on the old name for app versions already installed. AI connectors set up against the old address need to be connected again.

## v0.5.0

### Locked pages
- **Lock a page.** Page menu → **Lock page**, for pages only you can see (in your private notebook, or a workspace nobody else is in, and not shared with anyone). While a page is locked it can't be shared, moved into a shared notebook, or have its notebook shared, and its icon in the sidebar is a lock. Changing or resetting the locked-notes password always sends you an email. A locked page opens only for you, with a locked-notes password that is separate from your sign-in password (you create it the first time you lock something). For everyone else in the workspace, admins included, the page is gone: not in the sidebar, search, links, tasks, activity, notifications, exports or connected AI apps.
- **Unlock once, open them all.** The lock screen shows the page's title and asks for the password (at least 6 characters); unlocking opens all your locked pages on that device until they lock again: after 5 minutes without activity, when the app goes to the background, when you sign out, or with **Lock now**. After 5 wrong tries unlocking pauses for 15 minutes (doubling with each further wrong try, up to 24 hours), the lock screen says how long, and you get an email saying when and from which device.
- **Face ID / Touch ID** on iPhone and iPad (and fingerprint on Android): after the first password unlock the app offers to use it next time. It works for that sign-in on that device only, and ends after 30 days, on sign-out, and when your sign-in or locked-notes password changes or is reset. On the web and the Mac app it's the password.
- While a page is locked you still see its title in the sidebar and in title search; its text never appears in search, backlinks, version history, print or export, and its tasks show as "Locked task" with their due date only (reminders say "Reminder from a locked note"). **Export my data** asks you to unlock first. Locked pages are never kept in the offline cache: locking a page removes it from every device that had it, and links to its images and attachments only work while you have it unlocked. **Remove lock…** (with the password) makes it an ordinary page again.
- **Settings → Security → Locked notes**: create or change the password, turn biometrics on or off, and reset a forgotten password with your sign-in password and a code sent by email. A reset only sets a new password: pages are locked, not encrypted, so nothing is lost, and nothing is revealed.

### AI connectors
- **Connect ChatGPT, Claude and other AI assistants.** Notivelo can now let an AI app ask for access to your notes. The app sends you to a Notivelo page (after signing in, if needed) that names the app, says the name comes from the app itself and isn't verified, and lists what it may do in plain words: read your notes, and optionally create and edit them. Untick editing to allow reading only. Allow sends you back to the app; Deny tells it no.
- **Settings → Connected apps** lists every app you've allowed, with what it may do, when you connected it and when it last used your account. **Revoke** cuts it off straight away. Changing or resetting your password disconnects every app.
- **What a connected app can do.** Through the AI connector at `/mcp` (the Model Context Protocol), an app you connect can work with your notes as you: list your workspaces, sections and pages, search, read pages, and see your tasks. With editing allowed it can also create pages, add to a page or rewrite one of its text boxes, and create, tick off and change tasks. It can never delete anything.
- It only ever sees what you can see: private notebooks, pages shared with you and Trash follow the same rules as in the app, and pages in Trash are invisible to it. View-only access stays view-only.
- Its changes appear live for anyone with the page open, keep a version from before each change (undo it from **Version history**), and show in Activity as yours “via” the app's name. Images in its writes are dropped, and “- [ ]” lines become real tasks on the page.
- Requests and changes are rate-limited, and writes and page reads are capped in size.

### Tasks
- **Notes under a task.** A task in a page can now hold lines indented under it, like a OneNote To Do tag: bullets, numbered lists, paragraphs, plain checklists and subtasks. Turning a bullet into a task keeps its sub-points under it, exactly as they were (they stay notes: only the line you convert becomes a task). **Tab** on the line just below a task moves it in (a whole list when you're on its first line), **Shift+Tab** moves it back out, and **Enter** on an empty last line leaves the task. Enter at the end of a task's title starts its first note line. The notes move with the task (drag, Alt+Shift+arrows, copy and paste, undo), print and export with it, and fold away with the arrow next to the task (remembered on this device).
- **Subtasks where you write them.** Converting a line in a task's notes (or tabbing a task under another) makes it a real subtask of that task, shown where it is; moving it out makes it a task of its own again. Subtasks stay one level deep.
- **Checklists that aren't tasks.** "Add checklist" on a task (or **/Checklist under task**) puts a plain checklist under it: a 25-item packing list stays a checklist, and only its count ("12/25") shows next to the task and in the Tasks views.
- **"From the note" in the task panel** shows what's written under the task in its page, read-only. The task's own details are untouched.
- Completing a task leaves its notes as they are. Deleting a task from the Tasks views removes its line from the page but keeps its notes there. Pages written before this load exactly as they were; sub-points that already sit under a task as a separate list join it with Tab.

### Behind the scenes
- An OAuth 2.1 authorization server for remote MCP clients, following the MCP authorization spec: authorization code with PKCE (S256 only), app registration by Client ID Metadata Document or Dynamic Client Registration (public clients, rate limited, https or loopback redirect addresses only), discovery metadata at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`, tokens bound to `/mcp`, short-lived access tokens and rotating refresh tokens (only hashes are stored; a retry within 30 seconds of rotation is honoured, later reuse of an old refresh token disconnects the app), and token revocation.

### Fixes
- **Picking a due date no longer sets one by accident.** In the desktop app on Windows, stepping to the next month in a task's due-date picker set the date and closed the menu. The due-date menu now has its own small calendar: the month arrows only change month, and a date is set only when you click a day. Today is outlined, the chosen day is filled, past days are dimmed, and the week starts on your region's first day. Keyboard: arrow keys move between days, Page Up/Page Down change month (with Shift, year), Enter picks, Escape closes. A repeating task's **Ends on date** uses the same calendar, and days before the due date can't be picked.

## v0.4.11

### Performance
- **Pages no longer grow huge after pasting.** The editor's sync library kept a hidden record of every paste and structural edit (indent, drag, list changes) inside the page and never removed it. They could become most of a page's size (one page was 4.6 MB for 240 KB of text), which made typing lag. The updated library stops writing them, and the server removes the existing ones: from every stored page at startup, when a page opens, and before each save, so older desktop and phone apps can't bring them back.

### Monitoring
- Admin metrics now time live editing: update count, size and apply time, plus save time and the largest page saved. Health checks are counted apart, so they no longer drag the request latency percentiles down.

### Reliability
- **The server can no longer be knocked over by a malformed live-editing connection.** A badly formed web address, an oversized message, or a hand-crafted edit sent to a page could stop the whole server for everyone until it restarted. Each is now refused for that one connection, and a failed save is logged and retried.
- **A page can no longer be broken for everyone by a malformed edit.** A hand-crafted edit could put content the editor cannot draw into a page, so that it crashed for everyone who opened it. The server now removes such content (and absurdly deep nesting) as soon as it arrives, and when it opens a page that already contains some.

### Fixes
- Long page titles are cut cleanly: a title that ran past the length limit in the middle of an emoji no longer ends in a replacement character.
- If you delete the only workspace you belong to, you now get a **Create a workspace** button instead of a dead-end message.
- Deleting a workspace now also deletes its uploaded images and files from the server, instead of leaving them behind and using up space.
- Search no longer shows an error for a query containing a stray invisible null character, and creating or editing a task with an empty page no longer fails.
- **Undo and redo keep a box's text.** Undoing a new box and then redoing it brings its text back (it used to come back empty), and a deleted box brought back with Undo can still have its typing undone and redone. Typing in a box that's scrolled out of view undoes and redoes too.

## v0.4.10

### Tasks
- **Status filter:** "All" and "Completed" are now one view, **All tasks**, with a **Status** choice of Open (the default), Completed or All. Status works in every task view and in printing, so you can print just open or just finished tasks. Saved views remember it, and old links to Completed still work.

### Settings
- **Workspace and personal settings are separate.** The workspace button opens Workspace settings (General, Members, Teams, Tags), Activity and Trash. Your avatar opens your own Settings (Profile, Appearance, Security, Notifications, Keyboard shortcuts, About) and Sign out.

## v0.4.9

### Fixes
- **Dragging keeps a list's numbering.** A numbered item dragged out of its list stays numbered, with its sub-items. Dropped next to a numbered list, it joins it and the numbering continues; dropped between paragraphs, it starts a new numbered list. Dropped inside a bullet list, it becomes a bullet there.

## v0.4.8

### Fixes
- **Deleting a page keeps its tasks in your task list.** While the page is in Trash, the tasks show "Page title · in Trash" and open the read-only page with Restore. After 60 days, or Delete forever, they become standalone tasks. The messages say so consistently.
- **The drag handle no longer covers text** when you move from a sub-point up to a parent, a paragraph or a heading.

## v0.4.7

### Fixes
- **Page titles can't be overwritten by mistake.** A title or icon change is refused unless the app knew the page's current title, so switching pages quickly can no longer rename or blank another page, including one shared with you.
- **Deleting a task works in the desktop and phone apps.** The task panel's and bulk bar's Delete now delete straight away, with Undo. A task deleted from the panel is also removed from its page.
- **Print Tasks:** the Tasks ribbon has Print, and Ctrl/Cmd+P prints the task view you're on.
- **No more browser pop-ups:** confirmations (deleting comments, removing members, leaving shared pages, restoring versions, deleting a workspace) use Notivelo's own dialogs, which work in every app.
- **Outline drag handle:** the ⋮⋮ handle of a nested line stays on that line as you move to it, so sub-points can be dragged.
- Tasks use "Page" consistently: Group by Page, On pages, Open page.

### Tasks
- **Assignee menus grouped by team:** Me and Unassigned at the top, then people under their teams, with subteams nested. In the filter, ticking a team picks everyone in it. Search shows each person's teams.

### Behind the scenes
- iPhone builds are signed reliably again and reach TestFlight. CI removes the development certificates it creates.

## v0.4.6

### Copy, paste and printing
- **Copy keeps formatting:** copying a box, Ctrl-picks or right-click → Copy keeps bullets, numbering, nesting, tasks, headings, bold and links when pasted into another box or page, or into apps like Word. Pasting a list onto empty canvas makes a new box that keeps the list.
- **Printing is more compact:** body text prints at 11pt, and table cells are tighter, so rows are about half as tall.
- **Print selection:** items you didn't pick no longer print as empty bullets. Numbered lists keep their numbers. The title matches a whole-page print.

### OneNote import
- Text colours and highlights come across.
- Table columns keep their widths, or fit their content when OneNote gives none.
- Bold, italic and underline set on a whole paragraph or heading come across.

### Behind the scenes
- iPhone builds sign with Apple's distribution certificate, so CI no longer creates development certificates.
- Releases check that production picked up the new version.
- App Store and GitHub artwork.

## v0.4.5

### Trash
- **Deleted notes go to Trash for 60 days.** Deleting a page, section or notebook moves it to Trash (account menu or command palette). From there you can **Restore** it to where it was, or **Delete forever**. Admins can **Empty Trash**. A trashed page opens read-only with a Restore banner.
- Deleting a page or section no longer asks first; the toast offers **Undo** and says how many tasks are hidden with it. Deleting a notebook still asks.
- Tasks on a trashed page are hidden until it's restored.

### Selecting and printing
- **Word-style multi-selection:** select normally (drag, double-click a word, triple-click a line), then hold Ctrl/Cmd for more selections: Ctrl+drag, Ctrl+double-click or Ctrl+triple-click. Earlier selections stay highlighted, within a box or across boxes. Print selection, right-click → Print selection and Ctrl/Cmd+C use exactly those pieces.
- **Printing no longer collapses the sidebar.**

### Behind the scenes
- Faster checks for each change and faster releases.

## v0.4.4

### Fixes
- **iPhone app: editing with the keyboard open.** The app made room for the keyboard twice, which pushed the note up under the toolbar and left an empty band above the keyboard. The note now fills the space above the keyboard, with the line you're typing in view.

### Printing
- **Print contents:** the section and notebook menus have **Print…**, which offers **All pages** or **Contents only**. Contents only is one sheet listing sections and pages, nested as in the sidebar. A notebook can now also print all its pages.

### Pages
- **Dragging outline items:** the ⋮⋮ handle sits beside the line you point at. Dragging it moves that line with everything nested under it, and you can drop it at any level. The handle now shows in every box.

## v0.4.3

### Pages
- **Pick separate lines:** Ctrl/Cmd+click a line, paragraph, heading, list item or task to add it to the selection, like Word, within a box or across boxes. Ctrl/Cmd+click and drag sweeps lines. Esc or a plain click clears them. To pick a whole box, Ctrl/Cmd+click its frame.
- **Copy and paste boxes:** click a box's top edge to select it, then Ctrl/Cmd+C, X and V. Right-click a box's edge for Cut, Copy, Duplicate and Delete, or empty canvas for Paste and New text box here. Plain text pasted onto the canvas becomes a new box. Desktop only.

### Printing
- **Print selection** prints exactly the picked lines and boxes, in order.
- **Right-click → Print selection** on picked lines, picked boxes or a selection longer than one word.
- **Titles:** a selection prints under the page's own title, including pages shared from another workspace. Untitled pages print with no title.

### OneNote import
- **Imported pages keep OneNote's layout:** no extra gap under the title and no shift to the right. Tables keep their column widths, and empty cells are one line tall. Re-import a page to get the new layout.

## v0.4.2

### Fixes
- **Ctrl+Z after adding a link** no longer takes back the typing before it as well. Adding a link is its own undo step.
- **Quieter offline notice:** short connection blips no longer flash a warning. After 30 seconds offline, a small pill appears at the bottom, which you can close until the next reconnect.

### Tasks
- **Filter menus show the hierarchy:** subteams under their team, with member counts, and sections nested under their notebook. Searching shows full names.
- Each filter can hold several values, with Is / Is not, Select all, Clear and search (added in v0.4.1).

## v0.4.1

A Hybrid theme and accent colours, section default templates, task view filters, and privacy work ahead of the App Store.

### Appearance
- **Hybrid theme:** dark ribbon, panels and menus around a light, paper-like page. Choose Light, Dark, Hybrid or System in Settings › Appearance or the user menu.
- **Accent colour:** eight colours in Settings › Appearance, with live previews of each theme. Saved per device.

### Templates
- **Default template per section:** the section's ⋯ menu › Default template… New pages in that section start from it, for everyone in the workspace. Subsections inherit it. A toast offers "Start blank", and Ctrl+Z undoes it too.
- **New page from template** in the ribbon's New page button and the section menu.
- **{date} and {time}** in a template fill in when it's used.
- **New pages are tidier:** "Start with a template" sits right under the first box, with no scrolling. The page header no longer clips, and long "New page" rows in nested sections stay on one line.

### Tasks
- **Saved views show their name** as the heading.
- **Ribbon filters work in every view** (Today, My Tasks, Upcoming, Team, Completed), with a line saying what's on and a Clear button.

### Privacy and security
- **Uploaded files need sign-in.** Files open only for people who can see the page they belong to, through short-lived links. Old links keep working for them.
- **Export my data** for everyone in Settings › Profile.
- **Updated Privacy Policy** and a new **Support page** at /support.
- The iPhone app includes Apple's privacy manifest.

## v0.4.0

Tester feedback: undo for moved boxes, Word-style numbered outlines, editing and tasks for people outside your workspace, Mac spellcheck, and printing just a selection.

### Editing
- **Undo moves boxes back.** Ctrl+Z, Ctrl+Y and the ribbon's Undo/Redo undo the most recent change on the page, whether you moved or resized a box or typed, wherever the cursor is.
- **Word-style numbered outlines.** Type `1.`, `a.`, `i.` or `1)` to start a numbered list. Tab and Shift+Tab indent and outdent, numbering goes 1 → a → i by level and renumbers itself, and Enter on an empty item steps out a level. Bullets go • ◦ ▪. The ribbon's Lists group has Increase/Decrease indent.
- **Spellcheck on Mac.** The Mac app now underlines misspellings; autocorrect follows your Mac's Keyboard settings.

### Sharing
- **People outside your workspace can edit.** Share a page with anyone by email and choose "Can edit"; they don't need to join your workspace and still see only that page. Existing outside shares stay view-only until you change them in Share.
- **Tasks on shared pages.** Anyone who can edit a shared page can add, tick and edit its tasks. Assign the page's tasks to the people it's shared with, and they can assign back; assigned tasks show in their My tasks.
- The Share windows have proper padding.

### Printing
- **Print selection.** Highlight text, or Ctrl/Cmd+click boxes, then Print (Ctrl/Cmd+P) offers "Print selection" with the page title on top.

### Layout
- **Two panels on more screens.** Sections and pages sit in separate panels from 1200 points wide (was 1400), so a maximised window at 150% Windows scaling gets both. Settings › Appearance has a switch to keep pages under their sections instead.

## v0.3.0

The OneNote release: every page is a canvas, with a OneNote-style ribbon, printing, and a roomier layout.

**When the server updates, it converts every existing page to a canvas** with one wide box holding its content, so pages look as they did. Each page's previous version is kept in Version history.

### Pages
- **Every page is a canvas, like OneNote.** Open a page and start typing. Click anywhere to start another text box. Drag a box by its top edge to move it and by its right edge to resize it. Boxes can sit side by side or overlap, and collaborators see them appear and move live. Ctrl+Z outside a box undoes creating, moving, resizing or deleting it.
- **Boxes are see-through.** Only the box you're typing in is opaque.
- **Every box is included.** Search, tasks, mentions, links, the outline, version history, templates and Markdown export and import cover every box. The built-in templates come laid out as boxes.
- **OneNote import keeps box positions.** Pages without positions come in as one wide box.
- **Left-aligned and full width.** Pages, task views, the calendar and the Notes overview start at the left and use the whole width. The page's main box runs to the right edge. The "Full width" option is gone.
- **Phones:** boxes are shown one under the other, with "Add a text box" at the end. A page with one box is a normal editor.

### Ribbon
- **A OneNote-style ribbon** runs across the top of the window. It has these groups: Text, Lists, Insert, Page and View. Larger buttons have labels.
- **Collapse it** with the chevron or Ctrl+F1. The setting is remembered.
- **Keyboard:** F6 reaches the ribbon.
- **Phones** keep the floating toolbar.
- **Task** is the main list button. It makes the line a tracked task, or starts a new one. A plain checkbox is in its dropdown.
- **OneNote shortcuts:** Ctrl+1 makes a task, Ctrl+. makes bullets, and Ctrl+Alt+1/2/3 make headings.
- **Tables:** with the cursor in a table, a **Table** group appears. It inserts and deletes rows and columns, toggles the header row, and merges and splits cells. Nothing covers the table any more. On phones the table menu sits above the table.
- **It changes with the section.** Tasks has new task, view, group, sort, filters and saved views. Calendar has today, back and forward, week or month, and filters. The Notes overview has new page, section and notebook, and import. The duplicate controls on those pages are gone on desktop.

### Page colour and rule lines
- **Page colour:** a soft background colour per page, with gentler tints in dark mode. It syncs live and is kept in templates and versions.
- **Rule lines or grid:** with them on, text, headings, tasks and tables snap to the lines, centred between them like ruled paper. With them off, nothing changes.

### Printing
- **Print** with Ctrl/Cmd+P, the ribbon's Print button or the page menu. Every platform opens its native print dialog, which also offers Save as PDF.
- **Laid out for paper:**
  - boxes print in reading order, as columns when they fit;
  - nothing is clipped, and page breaks avoid splitting content;
  - the title and notebook › section print at the top, with page numbers (not on Apple devices);
  - tasks print as compact checkboxes;
  - page colour prints only if you ask; rule lines never print.
- **Print section** prints every page in a section.

### Editing
- **Links:** the link editor has **Text** and **Address** fields, like OneNote.
- **Backspace leaves a block:** Backspace on an empty last line in a toggle, callout or quote moves the line out of it, Word-outline style. Enter does the same in toggles.
- **Backspace in an empty new task** leaves a normal line instead of selecting the task above.
- **Task circles** line up with the title.

### Fixes
- Desktop: checks for updates every time the app opens. It used to check at most once a day, and the check still never slows startup.

## v0.2.1

### Fixes
- More room for notes: the Notes panels are narrower by default, the pages list folds into the sections tree on windows under 1400px wide, and hiding the panels (rail button or Ctrl+\) is remembered. (#133)
- Long task titles in notes wrap onto more lines instead of being cut off. (#133)

## v0.2.0

The first round of tester feedback.

### New
- **Navigation:** a slim rail on the left switches between Notes, Tasks and Calendar, each with its own panel. Notes has a notebook picker, the section tree and a separate pages list (folded into one on narrow windows and phones). On phones the tab bar is Notes / Tasks / Calendar / Search; Today and My Tasks are in the menu. (#131)
- **Subsections:** sections can nest up to three levels. Create one from a section's menu, drag sections in and out, and OneNote section groups now import as subsections. (#129)
- **Templates per section:** when saving a template you can tick the sections it belongs to; empty pages there offer it first. (#129)
- **Tags, teams and assignments:** tasks can carry tags and a team, and show who assigned them. Manage teams and tags in Settings. (#130)
- **Filters and saved views:** filter chips on All Tasks (tag, team, assignee, section and more), and saved views are now stored on the server, optionally shared with the whole workspace. (#130)
- **Editor toolbar:** a fixed formatting toolbar on desktop, text and highlight colours, and a quick button to turn a line into a task. (#128)

### Fixes
- Desktop quick capture lists workspace members correctly again. (#130)

## v0.1.5

### Fixes
- Settings on phones: the workspace name field no longer slides under the Rename button, Export and Import stay inside their card, buttons line up with the fields beside them, and the invite email field has its icon inside it. (#126)

## v0.1.4

What's new for testers since v0.1.3.

### Settings and menus
- Settings shows one section at a time, picked from the side list, each with a short description. Profile is now one card, with Save and Change password at the bottom right of their cards. (#125)
- Menus and popovers have more even padding, full-width separators, and a red highlight on Delete-type items. (#125)

### Fixes
- Desktop (Windows): reopening the app after closing its window could freeze it, and the quick-capture window could freeze on first open. (#124)
- Import from OneNote: a Microsoft account without OneNote now shows "no notebooks" instead of an error. (#122)

## v0.1.3

What's new for testers since v0.1.2.

### Share a single page
- Share one page with chosen people from the page's **Share** button, **Can view** or **Can edit**, even when it lives in a private notebook. They see only that page, under **Shared with me** in the sidebar, and can edit it live with you.
- Owners and admins can also share with someone outside the workspace by email. They always get view-only access.
- Stopping a share takes effect immediately, even if the person has the page open. Making a notebook private ends page shares inside it that someone else created.

### Import from OneNote
- Settings → Import → **Import from OneNote**: sign in with Microsoft, pick notebooks, and they're imported with their sections, pages, images, attachments and to-dos (as real tasks). Freeform layout becomes a normal page, ink may be skipped, and password-protected sections can't be read. (#117)

### Notes and editor
- The **Tasks on this page** panel no longer opens by itself. The page toolbar shows counts for open tasks and comments, and Tasks and Comments are separate tabs. On phones the panel closes with a swipe down or a tap outside it.
- **Table of contents** beside long pages, and a **Full width** option in the page menu.
- Long pages load and type noticeably faster.
- Blocks can be moved with the keyboard (Alt+Shift+↑/↓). Toggles and the formatting toolbar (Alt+F10) work without a mouse. The editor passes an automated accessibility check.
- Avatars show who else is on a page, and whether they're editing or viewing.
- Workspace **export and import** (Settings): one zip with your pages (JSON + Markdown), tasks, templates and attachments.

### Tasks
- On phones, swipe a task right to complete it, or left to move it to tomorrow (with Undo).
- Larger tap targets throughout on phones; quick add fits small screens.

### Fixes
- Adding a task in a note on a slow connection could lose its title and leave an empty task behind (BUG-6).
- Pressing Escape after typing "Buy lemons tomorrow p1" kept the whole text as the title (BUG-5).
- The shortcuts list still showed the removed `[ ] Space` task shortcut; it now shows `/task`.
- Demo accounts on staging were stuck on "Check your email".

### For the server (homelab)
- Database migration 013 (page shares) runs automatically on start. The OneNote import needs no migration.
- New optional settings: `MS_CLIENT_ID` and `MS_CLIENT_SECRET` (OneNote import). The server needs outbound HTTPS to `login.microsoftonline.com` and `graph.microsoft.com` for it. Import and export have size and rate limits; see `docs/DEPLOY_CONTRACT.md`.

## v0.1.0 (unreleased)

The first version for day-to-day use by the team: web, desktop and mobile.

### Renamed to Notivelo
- The product is now **Notivelo** everywhere users see it (`APP_NAME` in `shared/config.ts`). Desktop: product name, identifier `com.devswartz.notivelo` and `notivelo://` links. Mobile: app id and bundle IDs `com.devswartz.notivelo` (plus `.ShareExtension` and `.TodayWidget`), app group and URL scheme. The AASA and `assetlinks.json` defaults follow.
- Deliberately not renamed: the repo, the Docker image, `/data/noteapp.db`, the systemd units, and the `noteapp.*` browser storage keys (so nobody loses local data).

### Privacy Policy and Terms
- Public `/privacy` and `/terms` pages, linked from the sign-in screen, the sign-up form and Settings → About. The text is plain Markdown in `legal/privacy.md` and `legal/terms.md` (bundled at build time; edit the files, no code change). Contact email and operator default to support@notiveloapp.com and Notivelo; `LEGAL_CONTACT_EMAIL` and `LEGAL_OPERATOR_NAME` override them on the server.

### Email verification (for open sign-up)
- New accounts must confirm their email before using the app when the server can send mail: a single-use, 24-hour link ("Confirm your email for Notivelo"), resend limited to one a minute and five an hour, and a **Check your email** screen until confirmed. This is what makes `SIGNUP_MODE=open` safe to switch on; production still defaults to `invite`. See `docs/LAUNCH_CHECKLIST.md` section 5b.
- Pending workspace invites for an address are applied when its email is confirmed, not at sign-up. Existing accounts (migration 012), bootstrap accounts (the first account and `ADMIN_EMAILS`) and every account on a server without SMTP are treated as confirmed.
- Unverified users get `403 email_unverified` on every API route except `GET /me` and resend, and their WebSockets are refused (4403).
- A successful password reset also confirms the email (the link proves the mailbox): pending invites are accepted and the old confirmation link stops working.
- Accounts still unconfirmed after 7 days (`UNVERIFIED_ACCOUNT_DAYS`, default 7, minimum 1) are deleted by the 6-hourly housekeeping through the same code as Delete account, in batches of at most 100, never for `ADMIN_EMAILS` addresses, with no email sent.

### Delete account
- Settings → Profile → **Delete account**, with the password re-entered in a confirm dialog. It shows which workspaces will be handed over, deleted or left. The server (`DELETE /auth/account`, `deleteAccount()` in `server/accounts.ts`) deletes sessions, devices, notifications, reminders, private notebooks and private tasks with their files on disk, hands owned workspaces to another owner or the longest-standing admin (or deletes them when there is neither), and removes the user from the rest. Shared content stays, authored by "Deleted user". Live sockets are closed, other members' lists update live, and no email is sent. The per-table decisions are in `ARCHITECTURE.md` ("Account deletion").

### Send feedback
- **Send feedback** in the command palette (⌘K) and in the `?` shortcuts overlay / Settings → Keyboard shortcuts: a small dialog (up to 4000 characters, draft kept if sending fails). `POST /api/feedback` (verified users, 5 per hour per user plus a server-wide cap) emails every `ADMIN_EMAILS` address with the message, the sender's name, email and id, app and server versions, the in-app path (no query or hash), platform and a timestamp; Reply-To is the sender. With no SMTP or no admins it still answers success (`delivered: false`) and logs one `"event":"feedback"` JSON line. No new table.

### Foundation and security
- Working core flow on a clean base: per-area layout, token auth (short-lived access JWT + rotating refresh token, no cookies), configurable API URL, the `src/platform/` adapter for native shells, and the deploy contract (#2).
- Security follow-ups:
  - refresh-token replay detection;
  - JWT secret length check;
  - WebSocket query-string tokens;
  - socket expiry and live access re-validation (#12).
- File metadata follows page access (AUTHZ-1), and notebook/section colours are validated (#52).
- Security headers: strict CSP, HSTS, framing, and referrer and permissions policies (#51).
- Password reset by email, change password, and an avatar colour. Auth hardening: constant-time checks, async bcrypt, and the 72-byte password limit (#61).
- Error handling, request IDs, structured JSON logs and admin stats (`ADMIN_EMAILS`), and **invite-only sign-up in production** (`SIGNUP_MODE`) (#67).
- Client error reporting: the app reports uncaught errors, unhandled rejections and React render errors to `POST /api/client-errors`, which is rate limited, size capped and only writes a structured `client_error` warn log line (nothing is stored). Throttled and de-duplicated on the client; query strings are never sent or logged.
- Offline/PWA: precached app shell with an update prompt, offline cold start, and a read-only data cache for tasks (fixes BUG-1) (#35).

### Notes and editor
- Ranked full-text search across pages and tasks, workspace file uploads, and page/section move and copy (#10; migration #5).
- Editor:
  - callouts, toggles, highlighted code blocks, resizable images and file cards;
  - ⌘K links, block drag handles and convert-to-task;
  - a page header with save status, icon and move/copy (#21).
- Page links and backlinks: `[[` links to a page or creates one, and each page has a "Linked from" panel (#25).
- Page version history: automatic snapshots, preview and restore (#37).
- Page templates: meeting notes, project, daily journal, and "Start with a template" on empty pages (#27).
- User templates: **Save as template…** in the page menu; workspace templates are listed under the built-ins with rename and delete. Using one creates new tasks and copies attachments (migration 011). Templates saved from a private notebook are visible only to their creator.
- `SEED_DEMO` showcase: a *Demo Team* workspace with a notebook per area, every block type, tasks with subtasks and recurrence, links, comments, versions and a private notebook (#70).

### Tasks and dashboard
- Validation fixes and tests, a week view for the calendar, and the task views split into modules (#9).
- Keyboard workflow on every task list (J/K, X, D, A, 1–4, R), all through the shortcut registry (#16).
- Bulk select with a bulk action bar and single-step undo (#16).
- Inline rename, a Status filter in All Tasks, and saved views (#16).
- A productivity strip on Today: done today, left, streak, last 7 days (#16).
- Subtasks, one level deep, with progress (migration 007) (#16).
- Tasks stay private when they leave a private notebook (migration 010) (#63).
- Fast with thousands of tasks: incremental rendering and deferred filtering (#16).

### Recurrence and reminders
- Rich recurrence (every N days/weeks on chosen days, monthly by date or "2nd Tuesday", yearly, until/count, after completion), with quick-add phrases (#4).
- Reminder scheduler with catch-up after restarts and no duplicate sends (#4).
- Delivery by web push, email, APNs and FCM, with snooze, quiet hours per workspace, a daily digest, a private .ics calendar feed, and notification settings in the app (#4).

### Collaboration and access
- `server/mail.ts` for outgoing email (#3), which never logs message bodies in production (#24).
- Email invites with accept links, a pending-invites list and a members panel (#11; migration #7).
- Private notebooks shared with chosen people, live access re-checks on open pages, a two-client co-editing test and a permission matrix (#14).
- Groundwork for comments, notifications and activity: migration 008, types and route stubs (#26).
- Comment threads on text selections: API with permissions, live events, the comment mark and a side panel (#28). 
- Groundwork for page version history: the `page_versions` migration (#31).
- Rate limiting on auth endpoints, per IP and per account, with 429 + Retry-After (#43).
- Reliable live events: sequence numbers with catch-up replay and resync, plus `GET /workspaces/:id/team` (#18).
- Comments hook-up on the collaboration side (#55); mounting the panel in the page view is pending in the editor.
- Comments in the editor and page view: select text to start a thread, then reply, resolve or reopen (#62).
- Notification inbox and @mentions (#29): mentions work in comments; the inbox bell isn't in the app shell yet.
- Files on deleted pages become private to their uploader (#59).
- 10-editor load test, and a fix so pages save while people keep typing (#38).

### UI shell and design system
- Design tokens; light, dark and system themes; reduced motion (#17).
- Central command and shortcut registry, which powers ⌘K, the `?` overlay and the desktop menu (#19).
- Shared UI primitives: Button, IconButton, Tooltip, Input, Tabs, Badge, EmptyState, Skeleton, Dialog (#20).
- Sectioned Settings page (#34).
- Sidebar context menus, favourites, recent pages, resizing and a drag-and-drop tree (#40).
- Entry points: "Share with people…" in the notebook menu, and notification settings in Settings (#56).
- "New notebook" with starting templates: Personal, Team project, Meetings, Studies (#71).

### Desktop app (macOS, Windows)
- Tauri 2 app wrapping the web build (#32):
  - configurable server with first-run setup;
  - keychain sign-in storage;
  - native menu wired to the command registry;
  - menu-bar/tray icon with today's count and the Dock badge;
  - global quick capture (⌥⌘N);
  - deep links, single instance, saved window state;
  - auto-update;
  - CI for signed and notarised builds.
- Notification clicks open their task. Hardening: window state, and quick capture when signed out or offline. A first signed build checklist (#47).

### Mobile app (iPhone, Android)
- Capacitor app (#30):
  - Keychain/Keystore sign-in storage;
  - APNs/FCM push reminders with snooze;
  - deep links, app badge and haptics;
  - mobile CI.
- Share to Notivelo (task or note), optional Face ID app lock, and a Today home-screen widget on iOS and Android (#36).
- Mobile visual QA: large-title top bar, and no floating add button on pages (#69).
- APNs to both sandbox and production builds, `/.well-known` app-link files, Android snooze actions, and a server picker on first launch (runtime server URL) (#57).

### Infrastructure and deploy
- CI, the Docker image, GHCR publishing and homelab deploy templates (#1). Publishing only after CI passes, with `JWT_SECRET` required (#8). Publishing from `main` by manual dispatch (#13).
- Deploy contract: `TRUST_PROXY_HEADER`, the port exposure rule, the token TTL, and APNs/FCM variables.

### Quality
- Playwright end-to-end suite covering all nine v1 priorities, plus `docs/QA.md` (#15; dependency #6).
- E2E tests for notes edge cases and live access changes (#22). Fix for BUG-2 (a demoted member could keep editing), re-checking edit rights on role changes (#41).
- E2E test for token refresh mid-session (#42).
- E2E tests for invite links, sharing with people and the command registry (#54).
- Remaining E2E fixmes enabled, with page-link and callout/toggle tests; BUG-1 fixed, BUG-3 found (#64).
- Fix BUG-3: a page title typed just before navigating away is saved (#66).

### Docs
- `README.md`, `docs/USER_GUIDE.md` and this changelog.
