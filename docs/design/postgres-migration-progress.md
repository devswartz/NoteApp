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

### Rules for new code

- New SQL goes in a repository. Portable SQL: no SQLite-only functions in new queries unless wrapped in a helper with
  a Postgres twin; `ON CONFLICT … DO NOTHING` instead of `INSERT OR IGNORE`; ids and timestamps from JS.
- Generic code goes under `server/platform/`, with no domain imports. The app name comes from config (`APP_NAME`).

## Domains

| # | Domain | Status | PR | Release | Notes |
|---|---|---|---|---|---|
| 1 | Foundation (Kysely, dialect, guards), health | Shipped | #246 | v1.5.46 | `GET /api/health` uses the repository (a system scope since domain 2) |
| 2 | Users, auth, sessions, email verification | In review | | | `server/auth.ts`, `routes/auth.ts`, `verification.ts` behind `data/{users,sessions,verification}`; small pieces of `data/{workspaces,locks,oauth}`. Both sockets hold messages during the async user lookup. Adds the ADR-068 scopes |
| 3 | Workspaces, members, teams, invites, access requests, grants | Not started | | | |
| 4 | Tree: notebooks, sections, page metadata, seed | Not started | | | |
| 5 | Pages / collab storage, search | Not started | | | |
| 6 | Tasks, placement, task trash | Not started | | | |
| 7 | Trash, versions | Not started | | | |
| 8 | Feed | Not started | | | |
| 9 | Flow | Not started | | | |
| 10 | Uploads metadata | Not started | | | |
| 11 | Reminders | Not started | | | |
| 12 | OAuth | Not started | | | |
| 13 | Misc (locks, shares, templates, comments, notifications, activity, export, accounts, MCP, OneNote) | Not started | | | |

## For the Postgres phase

Things found while porting that the Postgres lane must handle. Each names the repository function.

- `users.email`, `workspace_invites.email`, `page_invites.email` are `COLLATE NOCASE`: equality lookups by email
  (`users.findUserByEmail`, `emailTaken`, `workspaces.liveInvitesFor`, `hasLiveInvite`, `hasLiveAdminPageInvite`) are
  case-insensitive on SQLite. Postgres needs `citext` (plan §5) or the repositories must compare `lower()`.
- `users.unverifiedBefore` breaks ties on `rowid` (insertion order). Postgres: order by id (UUIDv7) or `created_at` only.
- `workspaces.addMemberIfAbsent` uses `ON CONFLICT DO NOTHING` where the old SQL had `INSERT OR IGNORE`. Same result
  for duplicates; a CHECK failure on `role` would now throw instead of being skipped (roles come from validated invites).
- `sync-in-tx` calls still to port before the flip: `verification.acceptPendingInvites` → `grants.applyInviteGrants`,
  `workspaces.acceptPendingPageInvites`; `/auth/register` → `workspaces.createWorkspace` (and the seed content).

## Behaviour notes and bugs found (kept as they are)

- **`pruneUnverifiedAccounts` never deletes anything when `ADMIN_EMAILS` is empty.** The old SQL used
  `LOWER(email) NOT IN (NULL)` for an empty list, which is never true. The port keeps this exactly
  (`users.unverifiedBefore` returns nothing for an empty list). Fixing it is a separate, deliberate change: it would
  start deleting week-old unconfirmed accounts in production.
- Domain 2: a database error while issuing a verification token is now logged (`sendVerificationEmail` returns false)
  instead of an unhandled rejection. Both WebSocket endpoints (`/collab`, `/api/events`) look the user up
  asynchronously; `/collab` pauses the socket meanwhile so the client's first sync message isn't lost, and a socket
  that closed during the lookup is not registered.

## Not done yet (P1 items)

- Lint (or test ratchet) refusing new raw `db.prepare` outside `server/data/`: held back so in-flight feature branches
  aren't broken mid-flight; to be agreed with the manager.
- Postgres test lane (`embedded-postgres`), `DB_MODE` ops switch, write-pause fence: later phases.
