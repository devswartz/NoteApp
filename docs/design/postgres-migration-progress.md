# Postgres migration: progress (Phase 0, repository layer on SQLite)

Plan: `docs/design/postgres-migration.md` (branch `design/postgres-and-template`, 51674a5), §4. This file tracks the
port: which domains are behind Kysely repositories, which release shipped each, and what the Postgres phase must know.

## How the repository layer works

| Piece | Where | Notes |
|---|---|---|
| Generic handle | `server/platform/db/` | No app imports. `createDb`, `RootDb`, `Tx`, `inTx`, `sql`: the same shape as `@core/db`. `createDb({mode:'pg'})` throws until the Postgres phase; switching is a dialect/driver change there |
| SQLite dialect | `server/platform/db/sqlite.ts` | Kysely over the **existing** better-sqlite3 connection (one connection; Kysely serializes it). Statement cache, booleans bound as 1/0, hybrid-period guards (below) |
| App handle | `server/data/db.ts` | The scopes (below), over the handle for the current engine (`dbMode()`, `sqlite` only today), picked per scope so a later in-process flip works |
| Table types | `server/data/schema.ts` | Added per domain. Types are what SQLite returns today (ISO text times, 0/1 flags) |
| Repositories | `server/data/<domain>/repo.ts` | Each function takes a scoped handle (`Db`, or a transaction on one) first. Routes call repositories, not SQL |

### Scopes (ADR-068, accepted)

Repositories are reached only through a scope (`server/platform/db/scope.ts`, bound in `server/data/db.ts`). A
repository function takes a `Db` (a `Scoped<Schema>`), which only a scope hands out, so a call without a scope doesn't
compile. On SQLite the scopes change nothing (no transaction, no RLS) and only report themselves; on Postgres each
opens a transaction and sets the RLS context with `SET LOCAL`.

| Scope | Use | Postgres (later) |
|---|---|---|
| `withOrgScope(workspaceId, fn)` | Work in one workspace | `app.org_id` (withTenant) |
| `withTwoOrgScope(a, b, fn)` | A write across two workspaces (cross-workspace moves) | Two orgs in one transaction (plan Q4) |
| `withAccountScope(userId, fn)` | A signed-in user's own rows, and reads across their workspaces | `current_account()` + `current_orgs()` from membership |
| `withSystemScope(reason, fn)` | No user yet, or none at all: sign-in, sign-up, refresh, sign-out, password reset, email verification, `/s/` share links, invites, ICS feeds, AI connector token lookups, housekeeping, health | Narrow definer functions or the migrator role; **audited** |

System scopes are audited: counted per reason (`scopeStats`), and each reason is logged (`db system scope`, with the
count) at most once a minute.

### Transactions (no awaits inside better-sqlite3 transactions)

- A synchronous `db.transaction(() => …)` must never call a repository: its awaited query would run after the
  transaction ended, outside it. **Guard 1** throws when a repository query is issued while a synchronous
  transaction is open (checked when the query is issued). So a transaction moves to the repository layer as a whole.
- A repository transaction is `inTx(exec, async (tx) => …)`. Inside it, await **only the database**. On SQLite every
  query resolves as a microtask, so such a transaction finishes inside the macrotask it started in and no other
  request can interleave (the same guarantee the synchronous code had). **Guard 2** detects a transaction still open
  after control returned to the event loop: strict mode (tests, development) rolls it back with an error; production
  logs `db guard` and commits as before.
- Slow work (bcrypt, mail, network) happens before or after the transaction, never inside it. Check-then-write
  sequences that used to be one synchronous run go into one `inTx`.
- Hybrid period: synchronous code not yet ported may be **called inside** a repository transaction. On SQLite it runs
  on the same connection inside the same `BEGIN`, so it is atomic with it (a test covers this). On Postgres it would
  not be, so every such call is marked `// sync-in-tx:` and must be ported before the flip.
- `inTx` reuses the caller's transaction, so repository functions compose.

### Dual-mode logic (for code that sync callers still need)

Some logic is called both from code not ported yet (synchronous, sometimes inside a better-sqlite3 transaction) and
from repositories. Instead of keeping two copies, write it once as a **dual-mode computation**
(`server/platform/db/dual.ts`): a generator that yields its queries.

```ts
import { first, run, tx, type Q } from '../../platform/db/dual.ts';
export function* rename(id: string, title: string): Q<void> {
  yield* tx(function* () {                                  // a transaction, or a savepoint inside the caller's
    if (!(yield* first('SELECT 1 AS x FROM tasks WHERE id = ?', [id]))) throw new HttpError(404, 'Not found');
    yield* run('UPDATE tasks SET title = ? WHERE id = ?', [title, id]);
  });
}
runSync(db, rename(id, t));            // the old synchronous export keeps its name and signature
await runAsync(exec, rename(id, t));   // repositories
```

- Both runners execute the same statements in the same order (`tests/data-dual.test.ts`), including nested
  transactions (better-sqlite3 savepoints = `SAVEPOINT` in async mode) and failures the logic catches.
- Inside a computation, call other computations with `yield*`, never plain: a forgotten `yield*` creates the
  generator and silently does nothing (TypeScript catches it only where the result is used). Plain synchronous code (publishing events, collab.ts page
  edits, pure helpers) may be called between yields.
- Used for: access checks (`server/data/access/core.ts`, run by both `access.ts` and `data/access/repo.ts`) and the
  task domain (`server/data/tasks/{core,placement,trash}.ts`, run by `tasks.ts`/`taskPlacement.ts`/`taskTrash.ts`
  and `data/tasks/repo.ts`). Domains 5, 7 and 13 can call these from either side.
- When the last synchronous caller is gone, a computation can become a plain async function and `runSync` goes.

### Rules for new code

- New SQL goes in a repository. Portable SQL: no SQLite-only functions in new queries unless wrapped in a helper with
  a Postgres twin; `ON CONFLICT … DO NOTHING` instead of `INSERT OR IGNORE`; ids and timestamps from JS.
- Generic code goes under `server/platform/`, with no domain imports. The app name comes from config (`APP_NAME`).

## Porting recipe (one domain per PR)

Read "How the repository layer works" above first. Domain 2 (`server/auth.ts`, `server/routes/auth.ts`,
`server/verification.ts`, `server/data/{users,sessions,verification}/repo.ts`) is the worked example.

### 1. Repository functions

- One file per domain: `server/data/<domain>/repo.ts`. Each function is `async (exec: Db, …args)`, does one query
  (or a small fixed group), and returns plain rows or values. No HTTP errors, no `publish()`, no mail in a repository.
- **Table types.** A table's type lives in `server/data/schema.ts` (`Schema`). If the table is already there, add the
  columns you need to it. A new table: add its interface and its line in `Schema` (keep it alphabetical inside the
  domain's block, so parallel PRs conflict only trivially). Types are what SQLite returns: ISO text times,
  `number` 0/1 flags, JSON as text.
- **Portable SQL.** Use the builder. Where the old SQL had:
  - `INSERT OR IGNORE` → `.onConflict((oc) => oc.doNothing())` (note: it no longer skips a CHECK/NOT NULL failure;
    list it under "For the Postgres phase" if that could matter);
  - `INSERT … ON CONFLICT DO UPDATE` → `.onConflict((oc) => oc.column(…).doUpdateSet((eb) => ({ c: eb.ref('excluded.c') })))`;
  - SQLite-only functions (`json_each`, `strftime`, `datetime`, `COLLATE NOCASE` in a query, `rowid`, FTS `MATCH`)
    → keep them with `sql\`…\`` inside the repository, and add a line to "For the Postgres phase" naming the function;
  - access predicates from `server/access.ts` (`NOTEBOOK_VISIBLE`, `PAGE_VISIBLE`, `TASK_VISIBLE`, … SQL text with
    `@userId`) → embed them in a raw query (below) and pass `userId`; they expect the aliases `n` (notebooks), `pg`
    (pages), `t` (tasks). `server/data/access/repo.ts` re-exports them.
- **Raw SQL** (`server/platform/db/raw.ts`: `all`, `first`, `value`, `column`, `run`): the old SQL text, run through
  Kysely with bound parameters, `@name` (object) or `?` (array, in order); literals are left alone, a missing value
  throws. Use it for joins, correlated subqueries, predicates, and anything where the builder would risk a semantic
  change. It is the fastest exact port: `db.prepare(S).get(a, b)` → `await first(db, S, [a, b])`,
  `.pluck().get()` → `value`, `.pluck().all()` → `column`, `.run().changes` → `run`. Engine-specific text in it
  needs a Postgres twin later (list it).
- **Access checks**: async twins of `roleIn`, `requireRole`, `notebookAccess(Any)`, `sectionAccess`, `pageAccess`,
  `pageShare`, `pagePeople`, `notebookGrant`, `isSharedWith`, `sessionUnlocked`, `lockOpen`, `pageLockedBy`,
  `taskVisible(NoLocked)` are in `server/data/access/repo.ts` (same rules, same SQL; `tests/access-twins.test.ts`
  checks they agree). The sync ones in `access.ts` stay for unported callers.
- Keep the **exact** semantics: same rows, same order (ORDER BY ties included), same NULL handling. Known quirks are
  kept and listed under "Behaviour notes and bugs found", never fixed in a port PR.

### 2. Scopes: every repository call runs in one

| The work | Scope |
|---|---|
| A route with a workspace in the path or body, or an entity whose workspace you already know | `withOrgScope(workspaceId, (db) => …)` |
| A write that moves something between two workspaces | `withTwoOrgScope(fromWs, toWs, …)` |
| The signed-in user's own rows (profile, settings, devices, sessions) and account-wide reads across their workspaces (`/tree`, `/tasks`, search, the feed) | `withAccountScope(req.user.id, …)` |
| An entity route (`/pages/:id`, `/tasks/:id`) before its workspace is known | `withAccountScope(req.user.id, …)` for the lookup and access check; then `withOrgScope(ws, …)` for the writes |
| No user (yet): sign-in, share links `/s/`, invite landing pages, ICS feeds, AI connector token lookups, timers and housekeeping, health | `withSystemScope('<short reason>', …)`: reuse an existing reason where one fits (`sign-in`, `housekeeping`, …) |

A helper that is called from inside someone else's scope or transaction takes the `exec` as a parameter instead of
opening its own scope. Optional-`exec` helpers (`getUser(id, exec?)`) open a scope only when called without one.

### 3. Transactions (the rule)

- A synchronous `db.transaction(() => …)` that you port becomes **one** `inTx(db, async (tx) => …)` holding every
  statement it held, in the same order. Pass `tx` to everything inside.
- Inside `inTx`, `await` only repository calls. Hash, mail, fetch, `fs`, timers: before or after. Strict mode makes
  the test suite fail any transaction that crosses the event loop.
- Never call an async repository function from inside a remaining synchronous `db.transaction` (guard 1 throws).
  If an unported transaction elsewhere calls a helper you are porting, **keep the sync helper** (as
  `fooSync`, or leave it in place) for that caller and add the async one next to it; note it in your PR.
- Unported synchronous code may be called inside your `inTx` (same connection on SQLite: it is atomic with it). Mark
  each such call `// sync-in-tx: <module> not ported yet` and add it to the `sync-in-tx` list under "For the Postgres phase".
- Read-decide-write sequences that were one synchronous run (no transaction, but no await either) and that guard
  something (uniqueness, positions, counters, "last owner") go into one `inTx`. Pure reads can stay separate awaits.
- Module-level caches: invalidate after the transaction commits, not inside it.

### 4. Callers

- Callers become `async` (Express 5 handles async handlers and middleware; `h()` takes async functions). Socket
  handlers: see `/collab` in domain 2 (pause the socket while awaiting, resume before closing, skip registration if
  it closed meanwhile).
- Fire-and-forget calls (`void f()`) must not turn a former synchronous throw into an unhandled rejection: catch and log.
- Exported functions keep their names (a test lists middleware names).

### 5. Tests

- The full suite must pass with assertions unchanged. Allowed edits: `await` (and parentheses) where a function a
  test calls directly became async. List them in the PR.
- Add an equivalence test only where cheap (a tricky query, a quirk you kept).
- Run: `rm -rf data && npm test` (a stale `./data/noteapp.db` from an earlier run breaks `tests/mcp.test.ts`, which
  imports server modules before the test app sets `DB_FILE`). On the development PC the two password-flood timing tests in
  `tests/ratelimit.test.ts`/`limits` fail on main too; CI is the judge. `npx tsc -p tsconfig.json --noEmit` must be clean.
- e2e runs in CI on the PR.

### 6. PR and release

1. Branch from current `origin/main`: `casa/<worker>-p0-d<N>-<domain>`.
2. Port, test, update this file: your domain's row (status, PR, files) and any "For the Postgres phase"
   (including the `sync-in-tx` list there) and "Behaviour notes" entries.
3. `node scripts/release-prep.mjs X.Y.Z` with X.Y.Z **above the latest released tag and above main's version** (check
   both, and other open PRs' titles: parallel PRs claim versions too). Replace the CHANGELOG TODO with one user-facing
   line ("Postgres groundwork: <area> … Nothing changes for users. No database migration.").
4. Push, open the PR (title ends with `(vX.Y.Z)`).
5. Right before `scripts/release.sh <PR>`: re-check the latest tag; if it caught up, bump again. `release.sh` fails at
   once with "no required checks reported" if CI hasn't registered yet: wait for `gh pr checks <PR> --required` to list
   them first.
6. A schema migration needed? Stop and ask the manager.

### Domains → files

"Owner files" are the files whose SQL the domain moves. Domains are **file-disjoint**, so they can run in parallel;
the only shared edits are `server/data/schema.ts` (append your tables) and this file (your row). "Needs first" lists
real ordering constraints.

| # | Domain | Owner files (SQL calls) | Needs first | Parallel? |
|---|---|---|---|---|
| 3 | Workspaces, members, teams, invites, access requests, grants, **access helpers** (3a: helpers, access twins, teams/tags/views; 3b: the rest) | `workspaces.ts` 16, `grants.ts` 32, `routes/workspaces.ts` 43, `routes/teams.ts` 34, `routes/accessRequests.ts` 13, `requests.ts`, `routes/unified.ts` 7, `access.ts` 8 | – | In progress (lead). Adds `server/data/access/` (async twins of `roleIn`, `requireRole`, `notebookGrant`, `pageAccess`, … and Kysely predicate helpers) |
| 4 | Tree: notebooks, sections, page metadata, seed, demo | `tree.ts` 19, `routes/tree.ts` 22, `seed.ts` 3, `accountTree.ts` 1, `demo.ts` 7, `demoContent.ts` 9 | Uses access helpers: sync ones are fine until 3 lands | Yes |
| 5 | Pages / collab storage, search, links, public pages, versions | `collab.ts` 19, `routes/pages.ts` 17, `links.ts` 1, `routes/pageLinks.ts` 3, `publicPage.ts` 3, `versions.ts` 5 | – | Yes. Highest risk: save timers (one in flight per page), FTS (`pages_fts`) |
| 6 | Tasks, placement, task notes, task trash | `tasks.ts` 33, `taskPlacement.ts` 41, `taskTrash.ts` 15, `taskNotes.ts` | – | Yes. `createTask` is called by `seed.ts` (domain 4) inside sign-up: keep a sync path until 4 ports |
| 7 | Trash | `trash.ts` 55 | Best after 4, 5, 6 (its transactions span them); can go now with `sync-in-tx` calls | Yes, with care |
| 8 | Feed | `feed.ts` 19 (`routes/feed.ts` has none) | – | Yes |
| 9 | Flow | `flow/service.ts` 54, `flow/history.ts` 19, `mcp/flowTools.ts` | – | Yes (self-contained) |
| 10 | Uploads metadata | `routes/files.ts` 4 | – | Yes (small) |
| 11 | Reminders | `reminders/*.ts` (store 13, push 9, devices 5, snooze 4, quiet 4, ics 4, scheduler 3, settings 3, deliver 3, digest 2, email 1, recurring 1), `notifications.ts` 4, `routes/notifications.ts` 3 | – | Yes. Scheduler: one run in flight |
| 12 | OAuth | `oauth/store.ts` 23, `oauth/clients.ts` 5, `oauth/verify.ts` 1 | – | Yes (domain 2 added `data/oauth/repo.ts`: extend it) |
| 13a | Locks | `locks.ts` 49, `routes/locks.ts` 4 | – | Yes (domain 2 added `data/locks/repo.ts`: extend it) |
| 13b | Templates | `templates.ts` 21, `routes/templates.ts` 13 | – | Yes |
| 13c | Comments, activity | `routes/comments.ts` 17, `routes/activity.ts` 9 | – | Yes |
| 13d | Export, user export, account deletion | `export.ts` 33, `userExport.ts` 13, `accounts.ts` 25, `routes/export.ts` 1 | Last: reads every domain's tables | After the others |
| 13e | MCP tools, OneNote import, admin, data migrations, events | `mcp/tools.ts` 12, `onenote.ts` 5, `admin.ts` 1, `routes/admin.ts` 1, `dataMigrations.ts` 7, `events.ts` 3 | MCP tools call tasks/pages/tree helpers | After 4–6 |

## Domains

Owner: who is porting it (the worker's casa id); claim a row before starting so nobody duplicates work.

| # | Domain | Owner | Status | PR | Release | Notes |
|---|---|---|---|---|---|---|
| 1 | Foundation (Kysely, dialect, guards), health | 403aa97b | Shipped | #246 | v1.5.46 | `GET /api/health` uses the repository (a system scope since domain 2) |
| 2 | Users, auth, sessions, email verification | 403aa97b | Shipped | #249 | v1.5.48 | `server/auth.ts`, `routes/auth.ts`, `verification.ts` behind `data/{users,sessions,verification}`; small pieces of `data/{workspaces,locks,oauth}`. Both sockets hold messages during the async user lookup. Adds the ADR-068 scopes |
| 3a | Raw SQL helpers, async access twins, teams/tags/task views | 403aa97b | Shipped | #250 | v1.5.50 | `server/platform/db/raw.ts`, `server/data/access/`, `server/data/teams/`, `routes/teams.ts` |
| 3b | Workspaces, members, invites, access requests, grants, page shares | 403aa97b | Shipped | #252 | v1.5.51 | `routes/workspaces.ts`, `routes/accessRequests.ts`, the grants API in `routes/unified.ts`, invites and page shares in `workspaces.ts`, behind `data/{workspaces,grants,accessRequests}`. `grants.ts` keeps sync `grantsOf`/`putGrant` for tests |
| 4 | Tree: notebooks, sections, page metadata, `/tree`, seed, demo | 403aa97b | Shipped | #254 | v1.5.53 | `routes/tree.ts`, `GET /tree` and the `?workspace=` filter in `routes/unified.ts`, `seed.ts`, `demo.ts`, `demoContent.ts`, `createWorkspace`, behind `data/tree`. Sync copies kept in `tree.ts` (`nextPos`, `positionAt`, `sectionSubtree`, `sectionPathNames`, `nextSectionPos`, `copyPage`, `detachPagesTasks`) and `accountTree.ts` (feed) for unported callers |
| 5 | Pages / collab storage, search, links, public pages, versions | 7c16f126 | In review | | | Dual-mode: `data/pages/core.ts` (content storage + `pages_fts`), `data/pages/links.ts` (backlinks), `data/versions/core.ts`; async in `data/pages/repo.ts`, `data/versions/repo.ts`, `data/search/repo.ts`. `routes/pages.ts`, `routes/pageLinks.ts`, `routes/search.ts`, `/search` in `routes/unified.ts`, `publicPage.ts` (system scope `share link`) and the version sweep (`housekeeping`) are async. **Collab rooms still run their SQL synchronously** (`runSync`), so save timing is unchanged; `links.ts`, `versions.ts` are thin sync runners (same exports). Seed and demo seed pages through the async `seedPageDoc` |
| 6 | Tasks, placement, task notes, task trash | 403aa97b | Shipped | #255 | v1.5.55 | Dual-mode: `data/tasks/{core,placement,trash}.ts`; async in `data/tasks/repo.ts`, used by `routes/tasks.ts`, the `/tasks` calls in `routes/unified.ts`, seed/demo, workspaces, teams, tree. `tasks.ts`, `taskPlacement.ts`, `taskTrash.ts` are now thin sync runners (same exports) for collab, templates, OneNote, trash and MCP. Access checks are dual-mode too (`data/access/core.ts`), one copy for `access.ts` and `data/access/repo.ts` |
| 7 | Trash | 403aa97b, 7c16f126 (release) | Shipped | #256 | v1.5.56 | Dual-mode: `data/trash/core.ts` (async in `data/trash/repo.ts`), used by `routes/trash.ts`, notebook/section delete in `routes/tree.ts` and housekeeping. `trash.ts` is a thin sync runner (same exports) for `routes/pages.ts` (domain 5) and tests. `detachPagesTasks` moved from `tree.ts` into it (its only caller) |
| 8 | Feed | 47763628 | Merged | #258 | – | `server/feed.ts` (`readFeed` one `inTx` in an account scope; `pruneFeed` async, housekeeping scope) behind `data/feed`, reusing `data/tree` (`myWorkspaces`, `treeNotebooks/Sections/Pages`) `data/tasks/core.rowToTask` and `data/locks/repo.viewTasks`. `accountTree.ts` keeps only `ONLY_ME` and `MyWorkspace`. Triggers unchanged |
| 9 | Flow | 47763628, 5bbaddd0 | Merged | #266 | – | `server/flow/service.ts`, `flow/history.ts` on raw repository queries (`server/platform/db/raw.ts`, SQL kept in place: the domain is self-contained). Each service call is one scope (account; the workspace's for list/create by workspace) and one `inTx`, events published after the commit. `routes/flow.ts`, `mcp/flowTools.ts`, `scripts/flow-seed.ts` await it |
| 10 | Uploads metadata | a3b63a88 | Merged | #260 | – | Dual-mode: `data/files/core.ts` (async in `data/files/repo.ts`), used by the upload routes, `GET /files/:id` and `/uploads` (`canReadFileAsync`, same cache). `routes/files.ts` keeps sync `fileVisible` (templates, 13b) and `canReadFile` (user export, 13d) as runners |
| 11 | Reminders, notifications, calendar feed | 16a56d10 | Merged | #263 | – | `server/reminders/*`, `notifications.ts`, `mentionPush.ts`, `routes/{reminders,notifications}.ts` behind `data/reminders/repo.ts` and `data/notifications/repo.ts`. Dual-mode: `data/reminders/core.ts` (`getSettings`, `nextDueDate`, now yielded by `tasks/core.updateTask`) and `data/notifications/core.ts` (`notify`, mention/comment notifications). Sync runners kept with the same names: `reminders/settings.getSettings`, `reminders/recurring.nextDueDate`, `notifications.notify/userName/notifyPageMentions/pageMentionPreview`. `DeliveryChannel.targets`/`forget` may return promises |
| 12 | OAuth | 47763628, 5bbaddd0 | Merged | #268 | – | `server/oauth/{store,clients,verify}.ts` behind `data/oauth/repo.ts` (same SQL text and order); every store/clients function takes the caller's scoped handle first. Routes: register, authorize (`resolveClient` opens its own scopes so the metadata fetch runs outside them), token, revoke and the consent screen (`/api/oauth/requests/:id`) in system scopes (`oauth register`, `oauth authorize`, `oauth token`, `oauth consent`); connected apps in the user's account scope; `/mcp` token check in `ai connector token`; `pruneOAuth`/`pruneClients` async (`housekeeping`), awaited. `verifyAccessToken` keeps its signature |
| 13a | Locks | a3b63a88 | Merged | #261 | – | Dual-mode: `data/locks/core.ts` (async in `data/locks/repo.ts`), used by `routes/locks.ts`, `/uploads` link tags, and the lock checks/`viewTasks` in `routes/{tree,unified,workspaces,tasks,pages,search}.ts`. `locks.ts` is a thin sync runner (same exports); the feed (8) uses the async repo. Collab's keep-alive on edits runs async (fire and forget, logged on failure). The unlock sweep runs async (system scope `housekeeping`) |
| 13b | Templates | e0820cea | Merged | #262 | – | Dual-mode: `data/templates/core.ts` (async in `data/templates/repo.ts`), used by `routes/templates.ts` and workspace delete (`routes/workspaces.ts`). `routes/pages.ts` (new page from a template) uses the async ones too. `templates.ts` is a thin sync runner (same exports) for `routes/files.ts` (10) and `export.ts` (13d). No release (flip rule: PR → green CI → merge) |
| 13c | Comments, activity | e0820cea | Merged | #264 | – | `routes/comments.ts` behind `data/comments/repo.ts`. Activity: dual-mode lookups and writers in `data/activity/core.ts` (async in `data/activity/repo.ts`); the recorder middleware, page-save entries, `GET /workspaces/:id/activity` and the two writers in `routes/unified.ts` are async. `routes/activity.ts` keeps sync `recordActivity` / `pageActivityCtx` / `taskActivityCtx` for `mcp/tools.ts` (13e). No release (flip rule) |
| 13d | Export, user export, account deletion | 72f42a31 | Merged | #265 | – | `export.ts`, `userExport.ts`, `accounts.ts`, `routes/export.ts` behind `data/{export,accounts}`. `exportWorkspace`, `exportUserData`, `deleteAccount`, `deletionPreview` are async now |
| 13e | MCP tools, OneNote import, admin, data migrations, events | 72f42a31, 88196ede | In review | #267 | | `mcp/tools.ts` behind `data/mcp/repo.ts` plus the task, tree, access and activity repositories; every tool runs in `withAccountScope` (as the task routes). `onenote.ts` behind `data/onenote/repo.ts` and the task repository (org scope). `admin.ts`, `routes/admin.ts` behind `data/admin/repo.ts` (system scopes `instance admin`, `admin stats`); `isInstanceAdmin` is async. Data migrations: dual-mode `data/migrations/core.ts`, run at startup through `data/migrations/repo.ts` (system scope `data migration`); `dataMigrations.ts` keeps sync runners with the same names for tests. Events: the three lookups are dual-mode in `data/events/core.ts`, still run synchronously by `events.ts` (see below). `routes/activity.ts` no longer has the sync activity writers. No release (flip rule) |

## For the Postgres phase

Things found while porting that the Postgres lane must handle. Each names the repository function.

- Locks (13a): `locks/core.lockersInSections` builds an `IN (?, ?, …)` list (portable); `lockPage`/`removeLock` write
  `pages_fts` (FTS, plan §10). `INSERT … ON CONFLICT (…) DO UPDATE` in `grantUnlock`/`startReset` (portable).
  The feed (8) now uses `data/locks/repo.viewTasks`; the sync runners left in `locks.ts` have no server callers.
- Files (10): `files/core.referencedInVisiblePage` uses SQLite `instr(ydoc, needle)` on the Yjs blobs (`pages.ydoc`,
  `page_versions.ydoc`); Postgres: `position(needle in ydoc) > 0` on `bytea`. `files/core.fileVisible` calls
  `templates/core.visibleTemplate` (dual-mode since 13b).
- `users.email`, `workspace_invites.email`, `page_invites.email` are `COLLATE NOCASE`: equality lookups by email
  (`users.findUserByEmail`, `emailTaken`, `workspaces.liveInvitesFor`, `hasLiveInvite`, `hasLiveAdminPageInvite`) are
  case-insensitive on SQLite. Postgres needs `citext` (plan §5) or the repositories must compare `lower()`.
- `users.unverifiedBefore` breaks ties on `rowid` (insertion order). Postgres: order by id (UUIDv7) or `created_at` only.
- `workspaces.addMemberIfAbsent` uses `ON CONFLICT DO NOTHING` where the old SQL had `INSERT OR IGNORE`. Same result
  for duplicates; a CHECK failure on `role` would now throw instead of being skipped (roles come from validated invites).
- `sync-in-tx` calls still to port before the flip:
  task moves, detaches, duplicates, trash and restore → `collab.editPageDoc` /
  `pageDocState` (5, page edits after the row transaction, as before); `syncPageTasks` → collab's `mayAttach` /
  `mayDetach` callbacks (5).
- **Collab persistence (domain 5) still runs synchronously.** `collab.ts` runs `data/pages/core.ts` with `runSync`
  (room load, `persistNow`, `editPageDoc`, `seedPageDoc` for sync callers, `pageDocState`, `isCanvasPage`, the
  outside-editor task guard) and `versions.snapshot` on room load. That keeps each save one synchronous run, so only one
  save is ever in flight per page and nothing interleaves with Yjs updates. Before the flip: make `persist` async with an
  explicit one-save-in-flight-per-room latch (a dirty flag re-schedules after the running save), make the room load
  async (the `/collab` socket already pauses during setup), and move `editPageDoc` callers (task core, MCP tools,
  `routes/pages.ts` convert) to an async `editPageDoc`. `data/pages/core.searchableText` duplicates the query of
  `locks.searchableText` (13a keeps its own).
- Domain 5 SQLite-only SQL: `pages_fts` writes in `data/pages/core` (`saveRoom`, `saveStoredDoc`, `saveSeededDoc`)
  and `data/pages/repo` (`insertPage`, `setTitle`); FTS5 `MATCH`, `snippet()`, `bm25()` and `json_each(@ws)` in
  `data/search/repo.pageHits/taskHits` (plan §10; `= ANY($1)`).
- Task domain SQL kept as SQLite text: `json_each(@ws)` in `tasks/core.listTasksIn/listCompletedIn`; `lower(name)`
  tag matching in `placement.sameTag` (portable). `INSERT OR IGNORE` on `task_tags` became `ON CONFLICT DO NOTHING`.
- Trash: `trash/core` keeps calling collab's `closeRoom` / `extractPage` synchronously (5); `pages_fts` deletes and
  inserts on trash and restore (FTS, plan §10); `WITH RECURSIVE` subtree queries (portable).
- The bulk bar's "set" step (`placement.batchTasks` → `updateMany`) holds events with `events.holdEvents`, which is
  synchronous (a global, 13e): that one step still runs synchronously on the connection in async mode. Postgres needs
  an AsyncLocalStorage-based hold in events.ts first. The AI connector's `update_tasks` (fields) uses the same step.
- **The event hub (13e) still runs its lookups synchronously.** `publish()` is called from synchronous code, inside
  synchronous transactions and between repository awaits, and numbers, buffers and delivers each event in one run, so
  `events.ts` runs `data/events/core.ts` (`isMember`, `membersOf`, `pageShareHolders`) and the `access.ts` runners
  (`pageAccess`, `taskVisible`, `pageLockedBy`) with `runSync`. Before the flip: keep numbering/buffering synchronous
  and make delivery async (recipients and per-user filtering after the event is buffered, in publish order), and
  replace `holdEvents` (above). On Postgres the lookups would also read outside the publisher's transaction (events
  published inside one may name rows that are not committed yet).
- AI connector (13e): `mcp/tools.ts` still edits page docs through collab's synchronous `editPageDoc`, `pageDocState`,
  `tidyDefaultText`, `flushAll`, and snapshots through `versions.snapshot` (5, `beforeEdit`). SQLite-only SQL in
  `data/mcp/repo.ts`: `json_each(@ws)` in `visibleNotebooksIn`, `visibleSectionsIn`, `taskIds` (Postgres: `= ANY($1)`);
  FTS5 `MATCH`, `snippet()`, `bm25()` in `searchPages` and the `pages_fts` insert in `insertPage` (plan §10);
  `ORDER BY created_at, rowid` in `admin/repo.firstUserId` (ties; Postgres: `created_at, id`).
- Data migrations (13e): startup runs all three steps in one system scope; on Postgres that scope is one transaction,
  so each page's transaction becomes a savepoint and the whole run commits at the end. Before the flip, give each step
  (or each batch) its own scope. `clearStoredPositionMigrations` finds pages with SQLite `instr(ydoc, CAST(… AS BLOB))`
  (Postgres: `position(… in ydoc) > 0` on `bytea`); `INSERT OR IGNORE` into `data_migrations` (Postgres:
  `ON CONFLICT DO NOTHING`). `backfillTaskBoxes` keeps its sync runner on a passed better-sqlite3 handle for the
  fixture-database tests. OneNote import (13e): the sections it creates go through `tree/repo.nextSectionPos`.
- SQLite-only SQL kept in raw queries: `json_each(@ws)` / `json_each(@ids)` in `tree.treeNotebooks/Sections/Pages`,
  `trashedPagesIn` (Postgres: `= ANY($1)`), `WITH RECURSIVE` in `tree.sectionSubtree/sectionHeight` (portable),
  `pages_fts` inserts in `demoContent` (FTS, plan §10).
- `COLLATE NOCASE` in queries: `workspaces.membersOf`, `routes/workspaces` team view, `teams.listTags` (and `tags.name` is a
  NOCASE column: `teams.tagByName`, `tagNameTaken`). Postgres: `lower()` ordering / `citext`.
- OAuth (12): `putCimdClient` is `INSERT … ON CONFLICT(id) DO UPDATE` (portable). `oauth_requests` rows have no
  owner until answered and `oauth_clients` are global, so the consent screen and the token endpoints use system scopes;
  `connectedAppRows` (account scope) joins `oauth_clients`, so RLS on `oauth_clients` must let any signed-in user read
  them. `accessTokenInfo` joins `users` in a system scope. Token and code hashes are compared with `=` (portable).
- Feed (`data/feed/repo.ts`): `json_each(@ws)` / `json_each(?)` in `feedSeqAt/feedHasAfter/feedRows`, `pagesInSections`,
  `tasksOnPages`, `visibleTaskRows` (Postgres: `= ANY($1)`); `WITH RECURSIVE` in `sectionWithSubsections` (portable).
  `putMark` is `ON CONFLICT (at) DO UPDATE` where the old SQL had `INSERT OR REPLACE` (same: `at` is the only key);
  `pruneUpTo` raises the floor with `CASE` where the old SQL had SQLite's two-argument `MAX(floor, ?)`. The feed
  triggers (migration 034) and the `feed_meta` counter are SQLite triggers: the Postgres phase needs their twins.
- Flow (9): `COLLATE NOCASE` ordering in `service.listGraphs` and `service.search`; `LIKE … ESCAPE ''` in `search`
  (case-insensitive for ASCII on SQLite: Postgres needs `ILIKE`); `history.insert` takes the new revision id from the
  insert (`insertId`; Postgres: `RETURNING id`); `flow_revisions.snapshot` is a gzip BLOB (Postgres: `bytea`).
  Under RLS: `createGraph` and batch `opCreateNode`/`opCreateEdge` check a client-chosen id for a clash inside the
  workspace (or account) scope, so an id used in another workspace would hit the primary key (500, not 409 "id already
  used"); `history.applyState`'s `who()` and `service.userNames` read other users in an account scope (restores and
  history names need `users` readable there).
- Templates (13b): `json_each(?)` in `templates/core.createTemplate` (the task snapshot query; Postgres: `= ANY($1)`).
  `createTemplate` checks each attachment with `files/core.fileVisible` (dual-mode), before its transaction. `createTemplate` / `useTemplate` copy attachment bytes (`fs.copyFileSync`) inside their transaction,
  as before: synchronous, so it never crosses the event loop, but on Postgres it holds the transaction open for the
  copy. `useTemplate` creates tasks with `tasks/core.createTask` (dual-mode) inside the same transaction.
- Comments/activity (13c): `ORDER BY created_at, rowid` in `comments.getThread` / `pageThreads` (Postgres: order by
  id, UUIDv7). Page-save entries look the page up under a system scope (`page saved`), then write under the org scope.
  `mcp/tools.ts` (13e) writes through `data/activity/repo.ts`; its "via <app>" merge (`mcp/repo.lastViaEntry`,
  `newestActivityId`, `touchActivity`) is one transaction. `accounts.ts` (13d) deletes activity rows directly.
- `teams.replaceTeamMembers`, `grants.setLegacyShares`, `grants.applyInviteGrants`, `workspaces.acceptPendingPageInvites`
  use `ON CONFLICT DO NOTHING` where the old SQL had `INSERT OR IGNORE` (same for duplicates).

- Core identity (migration 035, PR #241, `server/data/{identity,webhooks,taskApi}`): `core_revocations.id` is
  `AUTOINCREMENT` (identity column on Postgres); `webhook_deliveries` log orders ties by `rowid`
  (`webhooks.deliveriesOf`; Postgres: by id); `users.email` NOCASE lookup in `identity.userLinkByEmail`;
  `upsertEntitlements` uses `ON CONFLICT … DO UPDATE … WHERE excluded.version > …` (portable). System-scope reasons
  added: `core revocation`, `core sync`, `core webhook`, `core import`, `webhook lookup`, `webhook delivery`.
- Domain 11, sync callers of the dual-mode notification/settings code still to switch to the async twins
  (`data/notifications/repo.ts`, `data/reminders/repo.ts`) when their domains port: `routes/accessRequests.ts` →
  `notify`, `userName`, `getSettings` (3b, outside transactions); the `onComment` hook (13c: `routes/comments.ts` calls
  hooks synchronously) and the `onPageMentions` hook (5: `collab.ts` save). They run `runSync` today.
- Domain 11 SQLite-only SQL: `ORDER BY created_at DESC, rowid DESC` in `notifications.listNotifications` (Postgres:
  order by id, UUIDv7); `actor_id IS ?` in `notifications/core.notify` (Postgres: `IS NOT DISTINCT FROM`).
  `notification_log` claims use `ON CONFLICT DO NOTHING` (as before).
- Domain 11 system-scope reasons: `reminders` (scheduler pass, `syncReminders`, digests), `reminder delivery`
  (`notification_log`), `push delivery` (subscriptions/device tokens looked up by endpoint or token, and the
  register upserts that may move a token from another user), `snooze` (push action token), `ics feed`, `housekeeping`
  (log and token pruning).

- Catch up (migration 036, `server/data/catchup/repo.ts`, `server/catchup.ts`): new SQL only in the repository,
  portable (`ON CONFLICT … DO UPDATE … WHERE excluded.x > t.x` for latest-wins cursors and seen rows, partial unique
  indexes on `follow_levels`). `page_seen.marker` is `bytea`, `page_clients.client_id` `bigint` (uint32). In memory, per
  instance: the Catch up rate limits (`ratelimit.takeCatchup`) and the "what changed" cache (`catchup.pageEdits`, 500
  entries). The default cursor reads migration 036's `schema_migrations.applied_at` (the cutover copy now carries
  `applied_at` from SQLite to Postgres, as reverse already did the other way). `catchup.events` is a `UNION ALL`
  (sorted in JS, so both engines answer the same). `page_clients` writes come from collab's update handler, fire and
  forget (org scope); seen-on-edit from collab saves and comment hooks (account scope). Activity edit coalescing now
  deletes and re-inserts a session's entry when other entries came in between (one row per person and page per
  15 minutes; the feed stays in id order).

## Direct better-sqlite3 calls left outside the repositories (2026-12-09, after 13e, Flow (9) and OAuth (12))

Found with `grep -rnE "\.(prepare|transaction|pragma|exec)\(" server` outside `server/data/` and `server/platform/db/`,
excluding `RegExp.exec`. "Calls" counts the matching lines.

| File | Calls | Domain | Callers / notes |
|---|---|---|---|
| `server/tree.ts` | 14 | 4 Tree (sync copies kept) | Live caller: `copyPage` (`POST /pages/:id/copy` in `routes/pages.ts`; section copy in `routes/tree.ts`, called inside the copy's `inTx`, so sync-in-tx). `positionAt` is used by tests only; `nextPos`, `sectionSubtree`, `sectionChain`, `sectionPathNames`, `nextSectionPos` have no callers left (the repo versions are used) |
| `server/grants.ts` | 3 | 3b (sync copies kept) | `grantsOf`, `putGrant`, `dropGrant`: tests only |
| `server/db.ts` | 12 | Foundation | The connection itself: `pragma` (WAL, foreign keys, `user_version`) and the schema migrator. Stays SQLite-only; Postgres uses its own migrator |
| `server/dataMigrations.ts` | 0 | 13e | Only `runSync` on a passed handle (`backfillTaskBoxes`, fixture-database tests) |

Synchronous runners over the raw connection (`runSync(db, …)`, the sync compat layer: same dual-mode code, no SQL of
their own): `access.ts` 15, `locks.ts` 29, `tasks.ts` 18, `collab.ts` 9, `templates.ts` 9, `taskPlacement.ts` 8,
`taskTrash.ts` 8, `trash.ts` 8, `notifications.ts` 5, `versions.ts` 5, `events.ts` 3, `dataMigrations.ts` 3,
`routes/files.ts` 2, `links.ts` 1, `reminders/recurring.ts` 1, `reminders/settings.ts` 1. Their remaining
callers (collab (5), the event hub (13e), domain 11's notification hooks, tests) are listed under "For the Postgres
phase" above.

## Behaviour notes and bugs found (kept as they are)

- **Bell access recheck (catch-up P1a, deliberate fix):** `GET /notifications` re-checks access when it reads
  (`data/notifications/repo.visiblePages/visibleTasks/memberWorkspaces`, one query each per page of results): rows
  about a page the reader can no longer see (grant revoked, page/section/notebook in Trash, locked by someone else),
  a hidden task, or a workspace they left are dropped, from the items and the unread count. The count reads at most
  500 unread rows (`unreadForCount`). Invites and access-request answers stay readable after leaving a workspace.
- Domain 13e: same rules, SQL and order. A tool call that was one synchronous run is now a sequence of awaits under
  one account scope; on SQLite those awaits resolve as microtasks, so nothing interleaves (as before). Read-decide-write
  runs that guard something are one transaction each: creating a page (position + insert + index row), the 15-minute
  "via <app>" merge of activity entries, and an imported OneNote notebook, section or page (position + insert).
  `read_page` looks up the task lines it renders before rendering (`pageBoxes` is synchronous; same tasks, same
  visibility checks). A failure renaming a half-imported OneNote notebook to "(incomplete)" is now logged
  (`OneNote import: marking a notebook incomplete failed`) and the import still finishes its clean-up; before, the
  throw skipped the clean-up. Startup awaits the data migrations (top-level await, before the server listens, as before).
- Domain 13d: the workspace export reads in one transaction (a consistent snapshot, as the synchronous run was);
  import and account deletion are one `inTx` each, same statements in the same order. Import still writes attachment
  bytes synchronously inside the transaction (no await), as before. "Export my data" reads without a transaction
  (separate awaits), file checks through `canReadFileAsync` (same rules and cache).
- Domain 13c: same rules, SQL and order. Comment create (id check + inserts) is one transaction (one uninterrupted
  run before). The activity recorder awaits its snapshot before the handler runs and writes after `finish` (as
  before); a page-save entry is written asynchronously after the save, and a failure there is now logged
  (`activity: page edit entry failed`) instead of being thrown into collab's save path.
- **`pruneUnverifiedAccounts` never deletes anything when `ADMIN_EMAILS` is empty.** The old SQL used
  `LOWER(email) NOT IN (NULL)` for an empty list, which is never true. The port keeps this exactly
  (`users.unverifiedBefore` returns nothing for an empty list). Fixing it is a separate, deliberate change: it would
  start deleting week-old unconfirmed accounts in production.
- Domain 9: no change in rules or order. Each Flow call was one synchronous run; it is now one transaction (reads
  included), and its live event goes out after the commit with the version read inside it. `arrange` with `auto`
  still lays out between two transactions (checks, then elkjs, then the save), as before. The connector's
  `flow_delete_node` / `flow_delete_relationship` read the item and then delete it in two service calls (they were one
  uninterrupted run); `scripts/flow-seed.ts` now awaits `arrange` (it relied on its synchronous part).
- Domain 8: no change. `GET /changes` reads in one transaction as before; `pruneFeed` is one transaction as before and
  is now awaited by housekeeping.
- Domain 13b: none in rules or order. The routes check access through the async twins under an account scope and
  write under an org scope; `POST /pages/:id/pending-template` is still one transaction (claim + tasks + files), and
  the template's own transactions nest inside it as savepoints, as before.
- Domain 12: no change in rules or order. Each former `db.transaction` is one `inTx` (approve, code exchange, refresh
  with rotation, revoking a connection); a replayed code or refresh token still revokes the connection after the
  transaction rolls back. `revokeToken` (look up, then revoke) and `pruneOAuth` (three deletes) were separate
  statements in one synchronous run and are now one transaction each; `verifyAccessToken` reads the token and writes
  the throttled `last_used_at` in one transaction. Fetching a client metadata document runs outside any scope or transaction.
- Domain 13a: the lockout counter (`recordFailure`), reset-code check (`consumeResetCode`) and keep-alive
  (`keepUnlocked`) are one transaction each (one uninterrupted run before). bcrypt and mail run outside every scope:
  the hash is read first, compared after. Locking / removing a lock looks the page's workspace up first (account
  scope), then runs the same checks and writes in that workspace's scope (same 404s).
- Domain 11: the scheduler's claim loop (due query, quiet-hours defer, claim, visibility, snooze token) is one
  transaction per pass, and `syncReminders` stays one transaction; creating a reminder (cap check + insert), saving
  settings (upsert + resync mark) and registering a push subscription (owner check, delete, upsert) are one
  transaction each (one uninterrupted run before). `deliver()` claims each target with an await between channels
  (claims are idempotent, as before) and awaits `forget` for a gone target before it resolves. A mention push now
  looks up the page lock asynchronously (it was synchronous inside `notify`); delivery was already async.
- Domain 10: none. `/uploads` and `GET /files/:id` look the file up and check access through the repository (same
  rules, same order, same one-minute "yes" cache).
- Domain 5: no change in rules or order. Read-decide-write runs that were one synchronous run are one transaction each:
  creating a page (position + insert + index row), a page title/icon write with its `titleWas`/`iconWas` check, a page
  move (`POST /pages/:id/move`: section + position; `PATCH` moves in their own transaction after the title, so a
  failed move keeps the title, as before), turning a share link on, and a snapshot taken by a route. A move's
  `accessChanged()` and task events now run after its transaction commits (they used to run mid-run; the position
  write is the only thing that moved past them). The public page reads the pages and tasks it mentions up front (a
  first, recording render) instead of during rendering. The version sweep runs async under `housekeeping`.
- Domain 7: none; the same code runs in both modes. Housekeeping's Trash purge runs async under a system scope.
- Domain 6: no change in rules or order; the task logic is the same code for both runners. `listTasksIn` /
  `listCompletedIn` are awaited after the `?workspace=` filter (they were synchronous calls before).
- Domain 4: notebook and section creation, notebook and section moves (position + update) are one transaction each
  (one uninterrupted run before). `PATCH /sections/:id` still saves name and colour one by one before the move, and
  copying a section is still not one transaction (each page copy is its own), as before. `createWorkspace` and the
  seed are async and run in the caller's transaction. `index.ts` awaits the demo seed (top-level await).
- Domain 3: check-then-write runs that were one synchronous run are one transaction each (tag by name, team/view
  caps and positions, last-owner checks on role change and removal, page-share cap, take-over). Publishing after a
  page share now happens after its transaction commits (it used to happen inside the same synchronous run).
- Domain 2: a database error while issuing a verification token is now logged (`sendVerificationEmail` returns false)
  instead of an unhandled rejection. Both WebSocket endpoints (`/collab`, `/api/events`) look the user up
  asynchronously; `/collab` pauses the socket meanwhile so the client's first sync message isn't lost, and a socket
  that closed during the lookup is not registered.

- Domain 13d: `accounts.planOwned` orders by `w.rowid` / `m.rowid` (ties; Postgres: `created_at, id` / `joined_at`
  plus a key). Account deletion and its stand-in user, import's tags, task tags and template sections use
  `ON CONFLICT DO NOTHING` where the old SQL had `INSERT OR IGNORE` (same for duplicates). Import inserts into
  `pages_fts`; account deletion deletes from it (FTS, plan §10). `deleteAccount` runs in the deleted user's account
  scope, also from housekeeping (it deletes whole workspaces: Postgres needs a system or definer path there).

## Not done yet (P1 items)

- Lint (or test ratchet) refusing new raw `db.prepare` outside `server/data/`: held back so in-flight feature branches
  aren't broken mid-flight; to be agreed with the manager.
- Postgres test lane (`embedded-postgres`), `DB_MODE` ops switch, write-pause fence: later phases.
