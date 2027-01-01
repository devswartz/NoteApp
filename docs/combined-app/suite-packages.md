# Suite packages: how Notivelo installs `@suite/contracts` and the module packages

Combined-app plan, Phase 1 (step N3b). The suite's packages are private, but this repo is public, so the packages are
not on a registry and their tarballs are never committed. Each one is an `npm pack` tarball attached to a GitHub release
of a private repo:

| Package | Repo | Tag | Asset | State |
|---|---|---|---|---|
| `@suite/contracts` 0.3.0 | devswartz/suite | `contracts-v0.3.0` | `suite-contracts-0.3.0.tgz` | Installed: sha256 `242ad564…926d` pinned; supersedes 0.1.0 (74180ddd…c78581): adds the optional `ModuleLifecycle` exports (`hasUnstoredWork`, `dispose`) and the `ModuleWorkspace` type; types only, `module.js` is unchanged |
| `@suite-app/files-web` 0.7.1 | devswartz/suite-files | `files-web-v0.7.1` | `suite-app-files-web-0.7.1.tgz` | Installed (sha256 `7cf15acf…2c16`; supersedes 0.7.0 (b922f1b5…d77c): its styles are scoped to Files (see "Files 0.7.1 and Docs 0.1.23" below), no code or back-end change. 0.7.0 superseded 0.6.2 (b6eee527…21b6): exports `hasUnstoredWork` and `dispose` (contracts 0.3.0); uploads keep running after the module unmounts, each tied to the workspace it started in, so the host asks before sign-out and its own reload and calls `dispose` before the session ends (see "Module lifecycle" below); failed uploads can be dismissed; 0.6.2 superseded 0.6.1 (0cb679f4…02bf); download links in the viewer and in version history no longer ask during an upload; asks before the page is left or reloaded while uploads are running, no back-end change; supersedes 0.6.0 (d0add206…fd5d); supersedes 0.5.0 (Open in Docs/Sheets action, hidden until enabled); supersedes 0.4.0 (backend e832523); shared WorkspacePicker and PortalScope (app-shell 0.4.0, design-system 0.11.1), shows member names; styled nav items pinned; follows the host theme, never writes to `<html>`, themes its portaled dialogs and menus under `<body>`) and mounted at `/w/:wsId/files` where the server lists `module:files` (N3c) |
| `@suite-app/docs-web` 0.1.23 | devswartz/suite-docs | `docs-web-v0.1.23` | `suite-app-docs-web-0.1.23.tgz` | Installed (sha256 `9bdd78ef…bd74`; supersedes 0.1.22 (24587b12…86a0): its styles are scoped to Docs (see "Files 0.7.1 and Docs 0.1.23" below), no code or back-end change. 0.1.22 superseded 0.1.21 (d36144c0…0240, never released here): a document opens for writing only after the server has sent its access level and the first sync, so it **needs a sync 0.5.11 server** (live on staging and production); until then it is shown read-only with "Connecting…"; read-only editors work on a copy; no new routes; 0.1.21 superseded 0.1.19 (802dca10…285a): exports `hasUnstoredWork` and `dispose` (contracts 0.3.0); edits the server refuses are shown as "Changes not saved" (sync 0.5.11, new server frames `REJECTED` and `ACCESS`, both optional for the client); viewers get a read-only copy; after `dispose` the module is unusable until the page reloads; no new routes; 0.1.19 superseded 0.1.18 (463a2143…bb10): unconfirmed edits show "Not saved yet" (no more "kept on this device"), a `beforeunload` prompt while edits are unconfirmed, a closed document keeps syncing until stored, warnings when a restore or a comment highlight may not be saved; same exports, sync protocol and routes, no schema change; 0.1.18 superseded 0.1.17 (83e114de…8187): page indicator follows scrolling, page centred with no comments, toolbar edge fades on phones, long title tooltip, no schema change; 0.1.17 superseded 0.1.16 (2b421837…3d38): the editor scrolls inside the embedded module, layout fixes, no schema change; 0.1.16 superseded 0.1.15 (ce4ae346…9745); ODT import/export menus shown only when the Docs BFF reports a converter (off in prod, so none shown); cold-loads `#/doc/<id>` and `?comment=`; portaled menus, dialogs and tooltips keep the module CSS pinned; design-system 0.10.0; follows the host theme, the module root carries the resolved `data-theme`, never writes to `<html>`/`<body>`; hybrid = dark chrome, light page); at `/w/:wsId/docs` where the server lists `module:docs` (Docs BFF up on staging) |
| `@suite-app/sheets-web` 0.1.17 | devswartz/suite-sheets | `sheets-web-v0.1.17` | `suite-app-sheets-web-0.1.17.tgz` | Installed (sha256 `d0458616…fb19`; supersedes 0.1.16 (5ec02b11…2a24): its styles are scoped to Sheets (see "Sheets 0.1.17" below), no code or back-end change. 0.1.16 superseded 0.1.13 (4b98b047…9e0f): exports `hasUnstoredWork` and `dispose` (contracts 0.3.0); a workbook closed with unconfirmed changes stays connected; a new workbook starts from the same first sheet in every client, so it is no longer lost when this host and standalone Sheets open it at the same moment (see "Sheets 0.1.16" below); works with the live Sheets server, no server change; 0.1.13 superseded 0.1.12 (e57a6091…8a55); import worker referenced relative to the module, so Notivelo's build emits it (0.1.11's `/assets/importWorker-*.js` was missing from Notivelo's build: every import failed with "the file could not be read"); supersedes 0.1.11 (XLSX chart and picture import; Open-from-Files hand-off; connector fixes; supersedes 0.1.9; @mentions use the members route; cold-loads `#/doc/<workbookId>`; opaque themed menus pinned; theme fix, never writes to `<html>`); at `/w/:wsId/sheets` where the server lists `module:sheets` (not on staging yet)) |
| `@suite-app/slides-web` 0.1.14 | devswartz/suite-slides | `slides-web-v0.1.14` | `suite-app-slides-web-0.1.14.tgz` | Installed (sha256 `ef771268…858c`; supersedes 0.1.13 (757295dc…eef0): its styles are scoped to Slides (see "Slides 0.1.14" below), same exports and peers. 0.1.13 superseded 0.1.12 (e20c262f…2fd3): a closed deck with unconfirmed changes also opens offline after leaving Slides, and writes and connections are tied to the person who made them (see "Slides 0.1.13" below), same exports, peers and CSS; 0.1.12 superseded 0.1.11 (e78b8c30…85a4): text typed and not sent is kept while its field is gone and the host asks about it (see "Slides 0.1.12" below), same exports, peers and CSS; 0.1.11 superseded 0.1.10 (fc6ef609…2665): a closed deck the tab still holds opens again without the server (see "Slides 0.1.11" below), bundles `@suite/editing` 0.1.3, same exports, peers and CSS; 0.1.10 superseded 0.1.9 (4a3086ea…d6ba): exports `hasUnstoredWork` and `dispose` (contracts 0.3.0); a deck closed with unconfirmed changes stays connected until the server has stored them, and the next editor of that deck goes on with it; after `dispose` it shows nothing until the page is loaded again (see "Module lifecycle" and "Slides 0.1.10" below); no new back-end routes; 0.1.9 superseded 0.1.8 (7bd611b8…52ec); asks before the page is left or reloaded while an edit is unconfirmed or a field holds unsent text; edits a read-only connection refused are shown as not saved; supersedes 0.1.7 (8d0b8702…cdec0); a deck that is trashed or deleted while open turns read-only with Restore and Copy unsaved text; "Not saved yet" label; needs the Slides BFF of the same release; portaled menus and dialogs themed pinned; theme fix, never writes to `<html>`); at `/w/:wsId/slides` where the server lists `module:slides` (BFF not up yet) |

## How it works

- `package.json` depends on each package as `file:vendor/suite/<asset>.tgz`. `package-lock.json` records the sha512
  `integrity` of each tarball, so every install gets exactly the locked bytes.
- `vendor/suite/sources.json` maps each asset name to its repo, tag and the **sha256** the suite published with the
  release.
- `vendor/suite/*.tgz` is git-ignored.
- `scripts/fetch-suite-packages.mjs` runs before every `npm ci`:
  - For each `file:vendor/suite/*.tgz` dependency that is missing, it downloads the asset through the GitHub API
    (`GET /repos/{repo}/releases/tags/{tag}`, then the asset with `Accept: application/octet-stream`).
  - It then checks every tarball against the pinned sha256 and against the lockfile integrity. Either mismatch stops
    the build, and so does a tarball with no pinned sha256.
  - **Missing token:** when a tarball has to be downloaded and no token is found, the step fails at once. It names the
    asset and the secret, and on GitHub Actions it also adds an `::error` annotation. The failure never shows up later
    as a confusing `npm ci` error. Until Devon adds the `SUITE_PACKAGES_TOKEN` secret, every CI job that installs
    dependencies fails at this step.
  - It does nothing while `package.json` has no such dependency.
  - `--check` verifies only and never downloads.

## The token

Use a fine-grained personal access token with read-only access:

- resource owner `devswartz`;
- only the repositories `suite` and `files`;
- permission **Contents: Read-only** (release assets need nothing more).

Store it as the repo secret `SUITE_PACKAGES_TOKEN`. It expires: set a reminder to rotate it, because builds stop at
the fetch step once it lapses.

The script looks for the token in this order:

1. the env var `SUITE_PACKAGES_TOKEN`;
2. the file named by `SUITE_PACKAGES_TOKEN_FILE`;
3. the BuildKit secret file `/run/secrets/suite_packages_token`.

It never prints the token. When every tarball is already present it needs no token.

## CI

- Every job that runs `npm ci` first runs a "Suite packages" step with `SUITE_PACKAGES_TOKEN` from secrets.
  - Workflows: ci, e2e, bdd (web and apple), desktop, mobile, mac-app-store, flow-ci and publish.
  - The step is guarded by `[ -f scripts/fetch-suite-packages.mjs ]`, so a `web_ref` or `native_ref` that predates
    the script still builds.
- The reusable workflows (e2e, bdd, publish) declare the secret under `workflow_call`. Their callers (ci, release,
  apple-release) pass it explicitly; `secrets: inherit` isn't used.
- Docker (the `docker` job in ci.yml and publish.yml): the runner fetches the tarballs into the build context, and
  the Dockerfile only verifies them. The image build gets no token at all.
- Limits, once the dependency is added:
  - pull requests from forks and Dependabot PRs don't get repo secrets, so their builds fail at the fetch step;
  - Dependabot has its own secret store if that matters.

## Docker builds outside CI

The base stage of the Dockerfile copies `vendor/suite/` and the script and runs it with a BuildKit secret mount:

```
RUN --mount=type=secret,id=suite_packages_token,required=false node scripts/fetch-suite-packages.mjs
```

The secret exists only for that one step and is never written to a layer or the build cache. Only the tarballs are,
and the image contains their code anyway. So either:

- fetch first and build as usual (`node scripts/fetch-suite-packages.mjs`, then `docker build .`), or
- let the build fetch: `SUITE_PACKAGES_TOKEN=… docker build --secret id=suite_packages_token,env=SUITE_PACKAGES_TOKEN .`

Never pass the token as a `--build-arg`, because build args end up in the image history.

## Local development

```
SUITE_PACKAGES_TOKEN="$(gh auth token)" node scripts/fetch-suite-packages.mjs && npm ci
```

Any token that can read the two repos works, including your own `gh` login.

## Adding or bumping a package

1. Add the asset to `vendor/suite/sources.json`: repo, tag and the published sha256.
2. Set the dependency in `package.json`, e.g. `"@suite/contracts": "file:vendor/suite/suite-contracts-0.1.0.tgz"`.
3. Run `node scripts/fetch-suite-packages.mjs`. It downloads the tarball and warns that it isn't locked yet.
4. Run `npm install`, then commit `package.json`, `package-lock.json` and `sources.json`. Never commit the tarball. CI
   refuses a dependency that isn't locked.

## The swap

**`@suite/contracts`: done.**

- It is a regular dependency (`file:vendor/suite/suite-contracts-0.1.0.tgz`). The package ships compiled `dist/` with
  `.d.ts` files.
- `src/modules/contract.ts` and the interim types copy are gone.
- The host imports the contract with `import type` only. It needs none of the run-time helpers, so the contract adds
  no bytes to the bundle. A test in `tests/x-prefix.test.ts` enforces this.
- Its `@types/react` peer is 19.3.3, which matches N4.

**`@suite-app/files-web`: done (N3c).**

- `src/modules/registry.ts` loads it with `load: () => import('@suite-app/files-web')` (wrapped in `lazy()`), the only
  reference to it, so it is a chunk of its own that loads when Files opens. `src/modules/stub/` is gone. A test in
  `tests/x-prefix.test.ts` refuses any static import of it.
- The package ships no types, so `src/modules/suite-app-files-web.d.ts` declares them (default `Routes`, `manifest`).
- Peer deps: react, react-dom and yjs are all here. `vite.config.ts` dedupes them, so the module shares Notivelo's
  copies.
- `id`, `title` and `apiBase` are literals that match the package's `manifest`. A static
  `import { manifest } from '@suite-app/files-web'` would pull the whole module into the shell's main chunk.
  Alternatively, the package could add a tiny `./manifest` export.

## Turning a module on: `SUITE_MODULES`

A module shows in the web app only where the server says its back end is there. The server lists `module:<id>` in
`/api/health`'s `features` for each id in **`SUITE_MODULES`** (comma-separated; unset = none). The web app reads the
features once per session (`src/store/unified.ts`) and then:

- shows the module in the left rail directly under Notes and Tasks, one entry each in their style (`.rail-btn`, 20px
  lucide icon and label, the same hover and active states), and on phones as a tab beside Notes and Tasks in the tab
  bar (`src/modules/ModuleNav.tsx`, `src/components/shell/Rail.tsx`, `MobileChrome.tsx`);
- mounts it at `/w/:wsId/<id>/*` (`src/modules/ModuleHost.tsx`). Without the feature that route goes back to the
  workspace, and nothing calls `/x/<id>/*`. On desktop and tablet an open module takes the whole area right of the
  rail: no ribbon, no Notes/Tasks panel, no page list (`src/components/AppShell.tsx`); they come back as they were
  from the rail;
- keeps Notivelo's theme on `<html>` (`data-theme`, `data-accent`; no `data-contrast`) while the module is mounted
  and restores it when it leaves (`src/modules/hostTheme.ts`). A module reads the theme from
  `:root[data-theme=…] .suite-module` and must never write to `<html>`; sheets-web 0.1.1's design-system
  ThemeProvider did (removed `data-theme`, so Notivelo went light and stayed light; fixed in 0.1.2, the guard stays);
- in a workspace without a core org, shows "<Title> isn't available in this workspace yet." instead of mounting it.

Never in the Tauri and Capacitor shells, whatever the server says (plan A-N8).

| Server | Setting | Result |
|---|---|---|
| Staging (`/x/files/*` and `/x/docs/*` routed to their BFFs, core workspace authority) | `SUITE_MODULES=files,docs` | Files and Docs in the rail |
| Once each BFF is routed | `SUITE_MODULES=files,docs,sheets,slides` | All four, in that order |
| Production (local workspace authority, no Files BFF) | unset | No Files anywhere |

Set it only on a server whose origin routes `/x/<id>/*` to that module's BFF. It is read on every `/api/health`, so a
restart picks it up; browsers that are open pick it up on their next sign-in or reload.

**`/x/<id>/internal/*` is LAN-only.** The suite apps serve endpoints such as `/x/<id>/internal/mcp` that must never be
reachable through the public host. Three layers: the BFFs serve `/internal/*` only on a LAN listener; the tunnel ingress
answers 404 for those paths before its `/x/<id>/*` rules (homelab); and Notivelo's server refuses any request it sees
whose path, once normalised, is under `/x/<app>/internal` with its own 404 that is never handed on
(`server/internalPaths.ts`, first middleware in `server/app.ts`). Normalising: repeated percent-decoding (`%2f`, `%5c`,
`%2e`, double-encoding, `%uXXXX`), `\` as `/`, `//` collapsed, `.` and `..` resolved, `;params` and trailing dots or
spaces cut, NUL dropped, lower case. Tests: `tests/suite-internal.test.ts`. A tunnel rule must match just as widely,
e.g. a case-insensitive path regex on the decoded path such as `(?i)^/+x/+[^/]+/+(.*/)?internal(/|;|$)`; it is safer to
match too much than too little.

### Open links: `/open/<app>/<coreOrgId>#<item route>`

The Suite apps' AI tools return links like `https://app.notiveloapp.com/open/docs/<orgId>#/doc/<id>`
(`url` = `PUBLIC_ORIGIN` + `/open/<app>/<coreOrgId>#<item route>`; app is `files`, `docs`, `sheets` or `slides`).
The web app resolves them (`src/pages/OpenLink.tsx`, `src/openLink.ts`):

- **Signed in:** the workspace whose core org id (`ws.orgId`) equals `<coreOrgId>` gets the visit: the URL is replaced by
  `/w/<wsId>/<app>` plus the same hash.
- **Unknown app, or a module the server hasn't switched on (`SUITE_MODULES`):** a "not available" page.
- **No workspace with that org:** "You don't have access to this workspace", with a link home.
- **Signed out:** `/login`, then back to the full `/open` URL, hash included. Password sign-in keeps it in router
  state `from`. Core (OIDC) sign-in sends `return` = path + search to the server (`safeReturn` still applies there);
  the hash never reaches the server, so it waits in `sessionStorage` (`noteapp.returnHash`, one hour, for that exact
  path only) and is put back on the URL after the return.
- **Where a docs link ends:** Docs takes the `#/doc/<id>[?comment=…]` it was opened with off the URL (`replaceState`)
  and moves to its own route, `/w/<wsId>/docs/doc/<id>`, which its in-app links use too. So `/w/<wsId>/docs#/doc/<id>`
  only lasts until the module mounts; the path form is the canonical one, opens the doc cold and after a reload, and
  survives a password sign-in as a plain path (tests/e2e/82-open-link.spec.ts, tests/open-link.test.ts).

### Adding a module

Docs, Sheets and Slides were added this way. A new module needs a `src/modules/registry.ts` entry (sidebar label, lucide icon) and back end at same-origin `/x/<id>`. An entry without `load` is off: no sidebar row
and no route, whatever `SUITE_MODULES` says. When a package is released:

1. Pin it like Files: the tarball's entry (repo, tag, sha256) in `vendor/suite/sources.json`, the `file:vendor/suite/…`
   dependency in `package.json`, its `package-lock.json` entry (sha512 integrity), its licence in
   `scripts/licence-policy.json` if the check needs it, and a `.d.ts` beside `suite-app-files-web.d.ts` if it ships none.
2. Give its registry entry `load: () => import('@suite-app/<id>-web')`.
3. Add `<id>` to `SUITE_MODULES` on the server whose origin routes `/x/<id>/*` to its BFF.

**Loading.** Each module is a lazy chunk (`import()` in the registry; a unit test fails on any static import), so the
main bundle doesn't grow with them, and the service worker leaves their files out of its precache
(`src/sw/precache.ts`): Slides alone is about 13 MB (10 MB of it fonts, its own chunk). A module downloads the first
time it is opened, then comes from the HTTP cache (hashed names). So it doesn't open offline before it has been
opened online once.

The old per-device `files` flag (`VITE_FLAG_FILES`, `localStorage noteapp.flags.files`) is gone: the server decides.

## Module lifecycle (`@suite/contracts` 0.3.0)

A module entry may export `hasUnstoredWork(): boolean` and `dispose(): Promise<void>`. Both are optional, and versions
with and without them are mounted side by side (today: Files 0.7.1, Docs 0.1.23, Sheets 0.1.17 and Slides 0.1.14 all have them).
The host side is `src/modules/lifecycle.ts`:

- A module counts as **loaded** once its package has been imported on this page, mounted or not.
- **Before sign-out and before the new-version reload** the host asks every loaded module `hasUnstoredWork()`. A module
  without the export, or one that throws or answers with anything but a boolean, is "unknown": for those the host falls
  back to what the page's `beforeunload` listeners say. If anything is unstored the user is asked once, in the app.
  That fallback sends the page a `beforeunload` event of its own, also when the user then stays; a listener that does
  more than answer runs then (the PDF viewer in Files ends an annotation edit in progress, keeping it). It goes away
  once every package exports `hasUnstoredWork`.
- **Before the session ends** (sign-out, session expired, another tab signed out or changed account, account deleted)
  the modules are unmounted, then every loaded module's `dispose()` is called. The host waits 2 seconds at most, treats
  a rejection or a throw like an answer, and then goes on. Nothing mounts a module again on that page.
- When the session is already gone the user is **not** asked: nothing could be saved any more.
- Moving between sections and switching workspace inside the app ask nothing and dispose nothing.
- Closing or reloading the tab is the browser's own question; the modules answer it with their own `beforeunload`
  listeners. The host adds none.
- The Tauri and Capacitor shells never load a module, so none of this runs there.

### Slides 0.1.10

What the package does, read from its code and tried in a headless browser against a stand-in back end
(`tests/e2e/92-slides-lifecycle.spec.ts`):

- A deck closed with changes the server has not confirmed stays in memory, still connected, until they are stored.
  Opening the deck again goes on with it. So leaving Slides for another section loses no deck change.
- `hasUnstoredWork()` is true for such a deck, for a request that writes and has not answered, and for a field with
  text that was not sent. It stays true for a closed deck that was trashed, deleted, unshared or made read-only, until
  the deck is opened again with access, or the page is loaded again. The host asks once per sign-out attempt and
  "Sign out" goes through whatever the module still says, so this cannot loop.
- `dispose()` saves nothing: it aborts requests, closes every deck and makes the module render nothing until the page
  is loaded again. The host always loads a fresh page afterwards.
- After a workspace switch inside the app the old deck keeps its open connection. If that connection drops, it does
  not connect again until the user is back in the workspace it belongs to (it checks `GET /api/session` first).
- Not kept: text in a field that was never sent (a comment typed but not posted, chart data not applied). It goes
  with the editor, also on a move to another section or workspace, without a question.
- The browser's own question on closing or reloading the tab still comes from the module's `beforeunload` listeners;
  kept changes do not survive a page load.

### Slides 0.1.11

Offline reopen: if asking for a deck gets no answer at all and the tab holds its unsaved copy (above), the editor
opens on that copy; the connection checks whose session it is before it first sends. It needs nothing new from the host
(the service worker leaves `/x/` alone, and the host unmounts nothing when the line drops), within these limits:

- Only while the Slides module stays on the page: deck list to deck and back. The module asks for its session each time
  it is mounted, so after leaving Slides for another section it shows its "could not reach the server" state until the
  line is back. The kept copy is still there then.
- Only a deck with unconfirmed changes, in the same tab and without a page load. Modules are not precached, so a page
  loaded offline has no Slides at all.
- Still not kept: text that was not sent when the editor closed.

### Slides 0.1.12

Text typed and not sent is no longer lost when its field goes (a move to another section, another view, a closed
dialog): it is there when the field opens again. It covers comments and replies, a version name, the presentation's and
a section's name, the licence number and footer, song details, chart title and data, and alt text. This replaces the
"not kept" points of 0.1.10 and 0.1.11 above. Web only: no new host of requests and no back-end change.

- The text is in memory only, under its user, workspace, deck and field. `hasUnstoredWork()` is true while there is
  any, also with no editor mounted, so sign-out and a new version's reload ask; the browser asks on a reload by hand.
  `dispose()` drops it, and so does any page load.
- A field whose stored value changed since the text was typed does not send it by itself: it says so and offers Apply
  or Discard. A user who may now only read sees what they typed, with Discard.
- It goes with the deck or the object it belongs to (deck deleted or no longer accessible, object or section deleted).
- Tried in `tests/e2e/92-slides-lifecycle.spec.ts`: a comment and a version name. The package's invitation form keeps
  its address too, but it is not shown inside Notivelo.

### Slides 0.1.13

Web only, no back-end change: server 0.0.26 is enough, provided its `/auth/session` names the user (without that the
package refuses every write). Tried against a stand-in back end in
`tests/e2e/92-slides-lifecycle.spec.ts`.

- Offline reopen also works after leaving Slides for another section (this replaces the first limit under 0.1.11).
  Still only for decks with unsaved edits, in the same tab and without a page load.
- A session found to have ended after an offline reopen shows "expired" with a "Sign in" button. The package does not
  call `onSessionExpired` by itself then; the button does, and the host goes to the sign-in as before. In practice the
  host usually notices an ended session first and reloads, without asking, so this button is seldom seen.
- Writes and connections carry whose they are: if the browser's session turns out to be another person's, the package
  opens no sync connection and refuses writes until the author's session is back.
- **The host usually gets there first.** When another tab of this browser signs out or signs in as someone else, the
  host disposes every module and reloads, so unsaved Slides edits in the first tab are dropped, as before this pin.
  The package's guard only matters where the first tab does not hear of the change. Docs and Sheets have no such guard.

### Slides 0.1.14

A package's styles are added to the page when it first mounts and stay until the page is loaded again, so every rule
of a module must be limited to that module. Up to 0.1.13 Slides styled `.suite-module .app-editor` (and
`.app-list`), which also matched the Docs editor: after Slides had been open, a Doc was shown 832 px wide.

- Every selector now starts with `.suite-module[data-module="slides"]` and keyframe names end in `-slides`. The module
  sets that class and attribute itself, on its own root and on the node on `<body>` that holds its dialogs, so it does
  not depend on the host's wrapper.
- Tried in the app against a stand-in back end: the editor, menus, the share dialog and the command palette have the
  same computed styles as with 0.1.13.
- One change beyond styles: a refused request is also retried once when the answer is `{"error":"csrf"}` with no
  `code`. This server always sends a `code`, so nothing changes here.
- No back-end change: server 0.0.26 is still enough.
- `tests/e2e/94-suite-module-styles.spec.ts` opens the modules in several orders and checks that a Doc is still full
  width.

### Files 0.7.1 and Docs 0.1.23

The same change as Slides 0.1.14: every selector is limited to the package's own `data-module` (written with `:where`,
so a rule is no stronger than before) and keyframe names end in `-files` or `-docs`. Apart from that the code and CSS
are the same as in 0.7.0 and 0.1.22. No back-end change is needed.
Checked in this host against the stand-in back end: menus, dialogs and the Files viewer have the same computed styles
as before when the module is alone. With Files 0.7.0 opened first, the dark theme gave Docs another module background
and text colour; with 0.7.1 it does not.

### Sheets 0.1.17

Every selector of the package's own CSS is limited to `data-module="sheets"`, written with `:where`, and its own
keyframe names end in `-sheets`. Apart from that the code and CSS are the same as in 0.1.16. No back-end change is
needed.

The CSS of Univer, the grid library inside the package, is still page-wide, as it was in 0.1.16. It includes keyframes
named `enter` and `exit`, so no other style in this app may use those names.
Checked in this host against the stand-in back end: the editor, menus, dialogs, tooltip and context menu have the same
computed styles as with 0.1.16, and turning the Sheets styles off changes nothing on the Notes, Tasks, Docs, Slides and
Files screens tried.

### Sheets 0.1.16

What the package does, read from its code and tried in a headless browser against a stand-in back end
(`tests/e2e/93-sheets-lifecycle.spec.ts`):

- A workbook closed with changes the server has not confirmed stays connected until they are stored, or until they can't
  be any more (refused, session ended, workbook trashed or gone). Unlike Slides, after that it no longer counts as
  unstored.
- `hasUnstoredWork()` is true for such a workbook, for text in a cell that is still open, and for a write, a create or
  an import that has not been answered.
- A new workbook's first sheet is not the user's work: opening one and signing out asks nothing.
- `dispose()` closes the connections and aborts the requests without saving. The module works again only after the page
  is loaded again.

## `@suite-app/files-web` against the contract (N3c findings, 0.1.0; rechecked for 0.1.1)

Things in the package that don't match `@suite/contracts` 0.1.0 or `session-verify.md`, for the Suite side:

1. **No type declarations.** The tarball has `index.js` only; Notivelo declares the types itself. Please ship
   `index.d.ts` (default export `ComponentType<ModuleProps>`, `manifest: ModuleManifest`).
2. **CSRF token source.** The module doesn't read `__Host-nv_csrf` from `document.cookie` as
   `session-verify.md` (CSRF, point 3) says. It calls `GET <apiBase>/auth/session` and sends its `csrfToken` as
   `x-csrf-token` on writes. So the Files BFF must answer `/x/files/auth/session` with
   `{ "csrfToken": <the __Host-nv_csrf value> }`, or every write fails the double-submit. It also doesn't retry once
   after `GET /api/me` on 403 `csrf_token`. Check this on staging before turning Files on.
3. **Routing ignores `basePath`, `path` and `navigate`.** The module keeps its place in the URL hash
   (`/w/:wsId/files#/folder/<id>`) with `history.pushState`. It works under the host, but `ModuleProps.path` is always
   `/` and copied links are `…/files#/folder/<id>`.
4. **`notify` is used only as the fallback for a lost session;** the module shows its own toasts for everything else.
5. **A server-side current workspace.** On mount it `POST`s `/api/session/workspace` when the BFF session's org isn't
   `workspaceId`, besides sending `x-workspace-id` on each `/api/v1/` call. Two tabs on different workspaces may flip
   that BFF state back and forth.
6. **`manifest.icon` is `'folder'`;** the host draws lucide's `FolderOpen` like the other sidebar rows.
7. **Its own `.suite-module[data-module="files"]` wrapper** inside the host's identical one, and a `<style>` it adds to
   `<head>` on first mount and never removes. The rules are scoped to `.suite-module` and use `--ds-*` tokens that
   Notivelo doesn't define (they fall back to the package's defaults), so Files won't follow Notivelo's theme yet.
8. **PDF preview vs Notivelo's CSP.** The pdf.js worker is inlined as a `data:text/javascript` URL. Notivelo's CSP has
   `worker-src 'self'` and `script-src 'self'`, which block it, so PDF previews in Files will probably fail on
   Notivelo's origin. Either the package ships the worker as a separate file, or the CSP gets loosened (not done here).
   **0.1.1:** the worker is now a separate chunk (`pdf.worker.min-*.js`, loaded by `import()`), which Vite serves from
   Notivelo's own origin, so `'self'` should allow it. Still to confirm on staging with a PDF.

**0.1.1, signed in but no workspace.** The BFF answers 403 `{ "code": "no_workspace", "user": {…} }` for a valid session
that has no workspace; the module shows its own "No workspace yet" state. It treats only a 401 as signed out (then it
calls the host's `onSessionExpired`); any other 403 or 404 is its "This workspace is not available in Files." The host
never turns a module's 403 into a sign-out: the only path to Notivelo's sign-out is `onSessionExpired`, which asks
`GET /api/me` first.

The Tauri and Capacitor builds install the packages too, even though the shells hide modules (plan A-N8). That is why
desktop, mobile and mac-app-store also fetch them.

## What the host passes a module (`ModuleProps`, `@suite/contracts` 0.1.0)

| Prop | Notivelo passes |
|---|---|
| `workspaceId` | The workspace's core org id. Workspaces without one show "not available in this workspace yet" and mount nothing |
| `user` | `{ id, name, email }` of the signed-in user. `id` is Notivelo's user id; the core `sub` is in the verify answer (open question below) |
| `navigate(to)` | The host router's navigate, for absolute in-app paths |
| `notify(message, tone?)` | The host toast; `error` and `info` map onto it directly |
| `apiBase` | `SuiteModule.apiBase` (`/x/files`) |
| `basePath` | `/w/<wsId>/<id>` |
| `path` | The path below `basePath` (`/`, `/doc/1`) |
| `onSessionExpired()` | One `GET /api/me` (deduplicated). Our API client refreshes the session or runs the host's sign-out. A live session also gets a fresh CSRF cookie |

Open question for the Suite side: the contract says `SessionUser.id` is the core subject in the combined app. The
web client doesn't know the core `sub` today; only the server does (and the session-verify answer gives it to BFFs).
For now `user.id` is Notivelo's id, so modules should key users on what their BFF gets from verify (`sub`), not on
`user.id`. We can add the core sub to `/api/me` if modules need it in the browser.

## Docs 0.1.1, Sheets and Slides 0.1.0 (first look)

- None ships a `.d.ts`; `src/modules/suite-app-{docs,sheets,slides}-web.d.ts` stand in.
- Docs and Slides ship `web.css` but neither export it nor import it from `index.js` (which injects its own `<style>`),
  so the host does not load it. If it is needed, export it and import it from `index.js`.
- Slides is 18 MB packed: `index.js` 2.3 MB, `fonts-*.js` 10 MB (loaded by `import()`), `fontkit` 0.8 MB, and the
  source maps (17 MB, not served: the host build makes its own). Fine as a lazy chunk; a smaller font set would help.
- Sheets starts a worker with `new Worker(new URL(..., import.meta.url))`, which Vite bundles as its own chunk.
