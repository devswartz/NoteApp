# Notivelo server: SQLite → Postgres (design)

Status: **design, no code.** Date: 2026-12-08. Base: `origin/main` at `ada45457` (v1.5.42).
Companion docs: `docs/design/core-auth-migration.md` and `core-contract-review.md` (branch `feat/core-auth`), and the
core ADRs on Church-Platform `int/v2.2`: 061 (trust domains), 066 (links and events), 068 (Notivelo on Postgres,
*proposed*), 069 (collaboration engine, *proposed*), 070–078 (*proposed*).

This doc is Notivelo's side of ADR-068. Where it agrees with ADR-068, it says so and doesn't repeat it. Where it
differs, it says why. The main difference is the order: **the database moves first, then login** (§3).

---

## 0. Decisions already made (Devon, 2026-12-08)

| Topic | Decision |
|---|---|
| Schedule | +4–5 weeks on promotion is accepted |
| Method | Kysely repositories on SQLite first → CDC to Postgres → soak ≥ 7 days (checksums + shadow reads) → flip → reverse CDC as rollback |
| "Never offline" | No hard outage. A planned write pause of 5–10 min is fine if the app stays up, shows a clear status, and edits queue or reads continue |
| Target | Dedicated `productivity` trust-domain DB on the core's Postgres (ADR-061), never shared with church data |
| Ids | UUIDv7 for new ids |
| Links | `objref://{app}/{org}/{kind}/{id}` |
| Strings | A catalog now; Spanish at the church launch |
| Analytics | Self-hosted, anonymous PostHog or Umami |
| Licences | Third-party notices screen + licence CI (cargo-deny + npm) |

---

## 1. Where we start (measured on `origin/main`)

| Item | Today |
|---|---|
| Driver | `better-sqlite3`, **synchronous**, one global `db` in `server/db.ts` |
| DB calls | **≈ 1,016** `.prepare/.transaction/.exec/.pragma` calls in ≈ 70 files. Heaviest: `trash.ts` 55, `routes/workspaces.ts` 43, `taskPlacement.ts` 41, `routes/teams.ts` 34, `tasks.ts` 33 |
| Schema | 34 migrations (001–034; 035 isn't on main yet), ≈ 55 tables, 35 `TEXT` uuid ids, 2 `AUTOINCREMENT` tables |
| Triggers | **≈ 43**: 32 in 034 (account feed), 8 in 029, 3 for FTS |
| Search | FTS5 `pages_fts`, `tasks_fts` (`porter unicode61`); `pages_fts` written by `collab.ts` on save |
| JSON | `json_each(@ws)` for "all my workspaces" queries; ≈ 15 `json_*` uses |
| Dates | ISO-8601 `TEXT`; ≈ 60 `strftime/datetime/COLLATE NOCASE` uses |
| Yjs | Whole `Y.encodeStateAsUpdate` saved to `pages.ydoc` (debounced); rooms in memory, **one process** |
| Live events | `server/events.ts`: in-memory ring buffer keyed by a process `BOOT` id → single instance only |
| Account feed | `feed_meta.seq`, one counter bumped in the writing transaction; correct only because SQLite has **one writer** |
| Files | `$DATA_DIR/files/<id><ext>` on the container's `/data` volume |
| Access rules | SQL fragments in app code (`PAGE_VISIBLE`, `TASK_VISIBLE`, `pageAccess`): no RLS |
| Export | Yes: user export `GET /api/me/export` (`server/userExport.ts`) and owner/admin workspace export (`server/export.ts`) |
| Account deletion | **Yes**: `server/accounts.ts` `deleteAccount()`, one transaction, `USER_FK_DECISIONS` + a FK test |
| i18n / analytics / notices / licence CI | **None** |
| Users | ≈ 9 real accounts: the data is small, so the load and checksums take minutes |

---

## 2. Phases and estimate

Units: worker-sessions (WS) of about one focused day. Calendar weeks assume 2–3 workers in parallel.

| # | Phase | Output | WS | Weeks |
|---|---|---|---|---|
| P0 | Measure | Table sizes, largest `ydoc`, write rate, socket count, a restore-tested SQLite backup | 1 | 0.5 |
| P1 | Data-layer foundation | Kysely + `DB_MODE`, async `Tx` plumbing, the two test lanes, lint against new raw `prepare` | 3 | 1 |
| P2 | Port by domain (on SQLite, shipped to prod) | ≈ 12 domain PRs (§4), each with a concurrency audit | 14–16 | 2.5–3 |
| P3 | Postgres baseline (parallel with P2) | `0001_baseline.sql`, RLS, PL/pgSQL triggers, FTS, roles | 4 | 1 (parallel) |
| P4 | CDC + initial load | `_cdc_log`, replicator, loader with reject report | 3 | 1 |
| P5 | Soak + rehearsals | ≥ 7 days: checksums, shadow reads, 2 synthetic rehearsals + 1 dress rehearsal | 3 | 1.5 |
| P6 | Cutover | Write fence, flip, reverse CDC | 1 | 1 day |
| P7 | Rollback window | 2 weeks of reverse CDC + daily reverse checksums (doesn't block feature work) | 1 | (2) |
| F | Files → S3 (parallel with P4–P5) | `@core/storage`-shaped port, backfill, flip | 3 | (parallel) |
| C | Cheap-now items (§12) | Folded into P1–P5 | 4–5 | (parallel) |
| | **Total** | | **≈ 37–41 WS** | **≈ 7–8 weeks to the flip** |

- This matches ADR-068's research (32–34 WS) plus files and the cheap-now items.
- Feature work keeps shipping during P2, because every port PR ships to prod on SQLite.
- The delay to promotion is **+4–5 weeks** (accepted), since P0–P2 overlap normal work.
- **Biggest risk:** sync → async races (ADR-068 R1). Handlers that read, decide, then write in one synchronous run
  must move into one Kysely transaction, or they become interleavable.

---

## 3. Sequencing against the auth cutover

**Recommendation: build both in parallel, and cut over the database first, while still on local login. Then
auth.** Never in the same week, and auth Phase 2 (`both`) waits until the DB rollback window has closed.

This reverses ADR-068's default order ("login first, then DB"). ADR-068 already allows DB-first as an owner
exception. We ask the core team to make DB-first the default (§14, Q1).

| Reason | Detail |
|---|---|
| Fewer external dependencies on the riskier move | The DB move needs only `pg-prod`. Auth needs the core-prod issuer, which depends on the suite name and domain, both still open |
| The org key doesn't need auth | RLS uses `org_id`. At import we set **`org_id` = the workspace UUID** (ADR-068 item 3). At the auth cutover the core adopts those UUIDs as org ids, so no rows are rewritten |
| Membership stays ours | RLS context (`current_orgs()`) comes from Notivelo's own `workspace_members`, which exists before and after auth |
| One bulk change at a time | The auth cutover imports bcrypt hashes and links `external_sub`. Doing it on the final store means it runs once, with no CDC of fresh identity data in flight |
| Cleaner rollbacks | DB rollback = flip `DB_MODE` back. Auth rollback = flip `AUTH_MODE` back. Neither touches the other's state |
| Auth tables are already additive | `org_workspaces`, `core_revocations`, `via_org` etc. ship dark (auth Phase 0) and ride along in CDC like any table |

**What DB-first costs:** sessions and refresh tokens (local login) must replicate exactly, or people get signed out,
which counts as a hard outage. They are ordinary tables in CDC and in the checksums, and the shadow-read set covers
`/api/me`.

| Week | DB track | Auth track |
|---|---|---|
| 1–3 | P0, P1, P2 | Phase 0 ships dark (on SQLite, through the new repositories) |
| 3–5 | P2, P3, P4, F | Staging rehearsal against core-preprod |
| 5–7 | P5 soak + rehearsals | Ready, waiting |
| 7–8 | **P6 flip**, P7 window opens | Frozen |
| 9–10 | P7 window closes, SQLite retired | **Phase 2 `both`**, then Phase 3 `oidc` |

---

## 4. The repository layer (P1–P2)

**Shape** (ADR-068 item 4, same as the core's stack):

- Kysely `^0.29` over `@core/db` (`createDb`, `RootDb`, `Tx`). SQLite uses Kysely's `SqliteDialect` on
  `better-sqlite3`. Postgres uses `pg` through `@core/db`.
- `server/data/<domain>/repo.ts`. Each function takes a `Tx`. Routes, `collab.ts` and the MCP tools never see SQL.
- `access.ts` predicates (`PAGE_VISIBLE`, `TASK_VISIBLE`) become Kysely expression helpers, shared by all repos.
- Every write runs through `withTenant(db, {org, principal}, fn)`. Reads across workspaces use the multi-org read
  context (§6).
- `DB_MODE` ∈ `sqlite | pg`, held in memory and flipped by an authenticated ops endpoint. Both engines are in the
  same build.

**Async everywhere.** Every caller of a repository becomes `async`. That means Express handlers, `collab.ts`
persistence, the reminder scheduler, MCP tools, the OneNote import, Trash, and account deletion.

| Concurrency hazard | Rule |
|---|---|
| Check-then-write across an `await` | One transaction. Use `SELECT … FOR UPDATE` on Postgres. On SQLite, writes already take `BEGIN IMMEDIATE` |
| Order positions (pages, tasks, sections) | Compute and write in one transaction, with a unique `(parent, position)` constraint or a retry |
| Timers (`collab` saves, reminders) | One in flight per key: a per-key promise chain |
| Module-level caches | Invalidate on commit, not on write |

**Domain order** (small and safe first, most-written last):

| # | Domain | Calls (approx.) |
|---|---|---|
| 1 | config, health, seed, verification | 20 |
| 2 | users, auth, sessions, oauth store | 60 |
| 3 | workspaces, members, teams, invites, access requests | 110 |
| 4 | tree: notebooks, sections, pages metadata | 60 |
| 5 | locks, shares, grants, page links | 40 |
| 6 | templates | 35 |
| 7 | comments, notifications, activity | 40 |
| 8 | reminders (scheduler, devices, push, digest) | 55 |
| 9 | tasks, placement, task trash | 90 |
| 10 | trash, versions, export, account deletion | 95 |
| 11 | collab persistence + search | 25 |
| 12 | Flow, MCP tools, OneNote import, feed | 120 |

**Tests:** two lanes. The SQLite lane is today's `node --test` suite (137 files). The Postgres lane runs the same
suite on `embedded-postgres`, and it gates the cutover. A golden-response test covers about 40 endpoints and must be
byte-identical on both engines.

---

## 5. Schema translation (P3)

One consolidated Postgres baseline: `migrations/pg/0001_baseline.sql`, applied with the core's
`runMigrationsByDatabase`, numbered `NNNN_*.sql` and checksummed. SQLite migrations 001–034 stay for the SQLite lane
until retirement.

| SQLite | Postgres | Note |
|---|---|---|
| `TEXT` uuid ids | `uuid` | Existing v4 ids are kept. New ids are **UUIDv7** (`@core/kernel` `uuidv7()`) |
| Non-uuid ids (`deleted-user`, 32-hex file ids, tokens) | `uuid` with a fixed constant for `deleted-user`; file ids → UUIDv7 + an `old_id` lookup | Old `/files/<hex>` links keep working through the lookup |
| `INTEGER PRIMARY KEY AUTOINCREMENT` | `bigint GENERATED ALWAYS AS IDENTITY` | Loader sets the identity start above the max |
| ISO `TEXT` dates | `timestamptz` | Loader rejects unparsable values into the report |
| `INTEGER` 0/1 flags | `boolean` | |
| JSON in `TEXT` | `jsonb` | |
| `BLOB` (`ydoc`, versions, Flow snapshots) | `bytea` | |
| `COLLATE NOCASE`, `LIKE` | `citext` for emails; `ILIKE` or `lower()` indexes | ADR-068 R5: `LIKE` is case-sensitive in Postgres |
| `json_each(@ws)` | `= ANY($1::uuid[])` | |
| `INSERT OR IGNORE / REPLACE` | `ON CONFLICT DO NOTHING / UPDATE` | |
| `WITHOUT ROWID` | plain table + PK | |
| FTS5 virtual tables | `tsvector` columns + GIN (§10) | |
| SQL triggers | PL/pgSQL functions + triggers | Generated from one spec (§7) |

**New columns on every tenant table** (ADR-068, 072, 073):

| Column | Why |
|---|---|
| `org_id uuid NOT NULL` | RLS key. Denormalized onto child rows (sections, pages, versions, comments, Flow rows). Composite FKs `(org_id, parent_id)` |
| `version bigint NOT NULL DEFAULT 1` | ADR-072, on mirrorable objects (pages, tasks, notebooks, sections) |
| `created_by`, `updated_by` | Already present on most tables. They become account ids (§14, Q5) |
| `data_owner` class (table-level comment / registry) | ADR-073: `personal` or `org`, drives export and deletion |

**The account feed (034).** The 32 feed triggers stay as triggers, translated to PL/pgSQL. Triggers are the only way
to cover every write path, including FK cascades. One semantic change is needed:

- **Problem:** SQLite has one writer, so `seq` follows commit order. In Postgres two transactions can take
  positions 10 and 11 and commit 11 first. A reader at cursor 11 would then skip 10 forever.
- **Fix:** each feed row also stores `xid xid8 DEFAULT pg_current_xact_id()`. A reader returns rows only up to the
  **safe horizon**: positions whose transactions are all older than `pg_snapshot_xmin(pg_current_snapshot())`.
  Cost: a cursor lags by at most the longest open write transaction (milliseconds).
- **Fallback:** the single-row counter (`UPDATE feed_meta SET seq = seq + 1 RETURNING seq`). It is correct and
  simple, but it serializes every write. Acceptable at Tier 0 if the horizon reader slips.

**Feed vs outbox: both, with different jobs.**

| | Account feed (keep) | Outbox (add, ADR-066/072) |
|---|---|---|
| For | Notivelo's own clients: "what changed that I can see" | Other apps and services: `object.changed`, webhooks; and the cross-instance live bus |
| Written by | Triggers | Repository layer, in the writing transaction |
| Shape | Last-modified index plus per-user access rows | Append-only events, thin |
| Retention | 90 days (`pruneFeed`) | Until relayed, plus the replay window |

Merging them later is possible (the feed is a projection of the outbox), but not in this move.

---

## 6. Tenancy and RLS

As ADR-068 item 3, with Notivelo's specifics:

| Item | Design |
|---|---|
| Database | `productivity`, schema `notivelo`; shared `platform` schema |
| Roles | `notivelo_rt` (NOBYPASSRLS, DML on `notivelo`, read on `platform`); `productivity_owner` (migrations); `productivity_migrator` (load + CDC, dropped after P7); `ops_ro` |
| Tenant key | `org_id` = workspace UUID (§3). Personal workspaces are orgs of kind `personal` |
| Org write | `org_id = platform.current_org()` for INSERT, UPDATE, DELETE |
| Multi-org read | `org_id = ANY(platform.current_orgs())`, SELECT only. Set by the server from `workspace_members`, never from the client. Used by tree, search, Tasks views, the feed |
| Account | `account_id = platform.current_account()`, for `users`, sessions, refresh tokens, device tokens, notification settings, feed access rows |
| No context | Zero rows (validation test) |
| Sharing | Notebook grants, page shares, teams, locks stay in app code. RLS is the tenant wall, not the sharing model |

**Two hard cases:**

1. **Public pages and share links** (`/s/<token>`, `publicPage.ts`) are read by people with no membership. They go
   through a narrow `SECURITY DEFINER` function `notivelo.public_page(token)` that returns one page, owned by
   `productivity_owner`. There's no RLS bypass on the runtime role.
2. **Cross-workspace task moves** write two orgs. They use two `withTenant` transactions inside a small saga with an
   idempotency key, since a write can only hold one org. At Tier 0 a single transaction that switches
   `SET LOCAL app.org_id` between statements is simpler. **Ask the core** whether `tenancy-pg` allows that (Q4).

---

## 7. CDC, checksums, shadow reads (P4–P5)

**Mechanism: triggers plus a change log on SQLite.** We rejected app-level dual-write.

| | Triggers + `_cdc_log` (chosen) | Dual-write in the repository |
|---|---|---|
| Coverage | Every write, including FK cascades and the feed's own triggers | Misses cascades and trigger side-effects |
| Atomicity | Same SQLite transaction as the write | Two systems: a partial failure needs repair |
| Latency on the request path | None (Postgres isn't on it) | Postgres latency and outages hit users |
| Effort | Generated triggers for ≈ 55 tables | Touches every repo function |

**Pieces:**

| Piece | Design |
|---|---|
| `_cdc_log` (SQLite) | `(n INTEGER PK, tbl, pk_json, op, at)`. AFTER INSERT/UPDATE/DELETE triggers, **generated** from a table spec by a script, never hand-written |
| Loader | Snapshot at a known `_cdc_log.n`, convert types (§5), fill `org_id`, write a **reject report** (never a silent drop) |
| Replicator | Reads `_cdc_log` after `n`. For each entry, reads the **current row** by PK from SQLite and upserts or deletes it in Postgres (row-state, idempotent, order-tolerant). Records `last_n` in Postgres. Exposes a lag metric |
| Bypass | Replicator writes with `productivity_migrator` and `session_replication_role = replica`, so Postgres triggers don't fire twice. The feed rows are themselves replicated |
| Checksums | Per table, per org: `sha256` over rows sorted by PK, each row canonicalized (uuid lowercase, timestamps UTC ms, booleans, sorted JSON keys). Hourly, plus on demand. Mismatch → page an alert and list the PKs |
| Yjs check | Byte equality of `ydoc` (copied as is), plus a semantic check: decode both and compare `extractPage()` text and task ids |
| Shadow reads | ≈ 1% of GETs (and 100% of a fixed list: `/api/me`, `/tree`, `/tasks`, `/changes`, search) run the repo call on both engines once Postgres has replicated past the request's `n`. Normalized results are compared. Diffs are logged as ids only (no content in logs) |
| Soak exit | 7 consecutive days with zero unexplained checksum diffs, a shadow-read diff rate of 0 after triage, the Postgres test lane green, and the search ranking set passing |

**Reverse CDC (after the flip):** generated PL/pgSQL triggers write `notivelo._cdc_log` in Postgres. The same
replicator code runs the other way into SQLite. The daily reverse checksum uses the same canonical form. Rollback is
the same fence, a flip back to `sqlite`, and an `epoch` bump.

---

## 8. Cutover with a write pause (P6)

**Server steps:**

1. **Announce** (T-24 h): in-app notice plus a status page entry.
2. **Fence:** `write_pause = on`. Read requests continue. Write requests wait up to 5 s, then get
   `503 write_paused` with `Retry-After`. Collab rooms keep accepting Yjs updates and broadcasting them **in memory**;
   only persistence is held.
3. **Drain:** replicator to lag 0. Fast verify: checksums of the 10 busiest tables plus row counts for all.
4. Set Postgres feed `seq` above SQLite's and **bump `epoch`**. Clients resync once (`410 epoch_changed`, already
   handled).
5. **Flip** `DB_MODE=pg` in process (no restart, no socket drops).
6. **Release the fence.** Held room saves flush to Postgres.
7. Start **reverse CDC**. Watch error rate, p95 and lag for 1 h.

Target pause: under 1 minute. Allowed: up to 10 minutes. Abort if not done by then: unflip, release, retry another day.

**Client UX:**

| Client | During the pause |
|---|---|
| Web | Top **status banner**: "Saving is paused for maintenance. You can keep reading and typing; your page edits will save in a few minutes." Page editing goes on (Yjs in memory). Structural actions (new page, move, delete, share) are disabled with the same tooltip. Task ticks and edits queue in a small IndexedDB outbox with an `Idempotency-Key` and replay after |
| Native (Apple, Windows, Android) | Treat `503 write_paused` like offline: the Rust core's queue holds ops and retries. A slim status strip shows the banner text |
| MCP connector | Writes return a clear error ("Notivelo is briefly read-only for maintenance; retry in a few minutes"). Reads work |
| Live events | A new `{type:'maintenance', state:'write_paused'\|'ok', until}` message on the events socket drives the banner. `GET /api/status` gives the same for clients that just loaded |

This UX (banner, `write_paused`, web outbox) ships in P1–P2 and is tested by an e2e that toggles the fence on
staging. It's reused for every later Postgres maintenance step.

---

## 9. Yjs storage in Postgres

ADR-069 says: keep full-state saves at the cutover (parity), then move to an update log. We follow that, in two steps.

**Step A (at the cutover):** `pages.ydoc bytea`, saved as today (debounced full state). No behaviour change.

**Step B (2–4 weeks after the flip, before a second server instance):**

| Table | Columns |
|---|---|
| `doc_snapshots` | `org_id, page_id, subdoc ('body'\|'ink'), state bytea, state_vector bytea, upto_seq bigint, updated_at` |
| `doc_updates` | `org_id, page_id, subdoc, seq bigint identity, update bytea, actor uuid, at` |

| Concern | Design |
|---|---|
| Write | Each incoming update is appended, batched every ≈ 250 ms per room, in one insert |
| Load | Snapshot + updates after `upto_seq`, applied in order |
| Compaction | When updates > 500 or > 1 MB or older than 10 min idle: load, `encodeStateAsUpdate`, write a new snapshot, delete updates ≤ `upto_seq`, in one transaction. Derived data (text, `search_tsv`, task sync, checklist counts, mentions) runs here, as `persistNow` does today |
| Owner per room | `pg_try_advisory_lock(hashtext(page_id))` on a session connection: the instance holding it compacts and runs derived work; others only append and relay |
| Versions | `page_versions` keep their snapshot ladder (≤ 200 per page) |
| Addressing | `objref://notivelo/{org}/page/{id}#body` (ADR-069 item 2) |

**Multi-instance fan-out:** Postgres `LISTEN/NOTIFY`, no new broker (ADR-069 item 6).

| Channel | Payload | Use |
|---|---|---|
| `nv_doc` | `{page, subdoc, seq}` (ids only; NOTIFY limit is 8 KB) | Peers fetch new rows from `doc_updates` and broadcast them to their sockets |
| `nv_aw` | Awareness bytes, if ≤ 7 KB, otherwise dropped | Cursors and presence. Ephemeral, never stored |
| `nv_evt` | Outbox position | Replaces `events.ts`'s in-memory `BOOT`/ring buffer: replay comes from the outbox, so a reconnect to another instance works |

At Tier 0 we still run **one instance**. Step B removes the blocker for two.

---

## 10. Search: Postgres FTS

| Item | Design |
|---|---|
| Pages | `pages.search_tsv tsvector`, set in the same transaction as the save, from `title` (weight A) + `searchableText()` (weight B). Locked pages keep their title only, as today |
| Tasks | Generated column `tasks.search_tsv` from `title` (A) + `description` (B) |
| Config | `simple` + `unaccent` now. A per-workspace language config (`english`, `spanish`) is added at the Spanish launch, since stemming depends on language |
| Index | GIN on `search_tsv`. `pg_trgm` GIN on titles for prefix and typo matches |
| Query | `websearch_to_tsquery` + prefix on the last term; `ts_rank_cd` |
| Ranking set | ≈ 30 fixed queries over the synthetic dataset with expected top-3 results; must pass on both engines before the flip (exact order may differ, top-3 membership may not) |

---

## 11. Files to S3-compatible storage (track F)

| Item | Design |
|---|---|
| Interface | ADR-070's `@core/storage` (`ObjectStore`, LocalDisk and S3 adapters). **It isn't built yet:** we write the port in `server/platform/storage/` with ADR-070's names and give it to the core (Q6) |
| Bucket | `productivity-files` (ADR-070) on the homelab's S3-compatible store |
| Keys | `{org_id}/notivelo/{file_id}[/{variant}]` |
| Access | Unchanged rules (`canReadFile`). Downloads stream through the app or use a short signed URL issued after the check. No public bucket |
| Move | 1) write new files to both disk and S3; 2) backfill old files with checksums; 3) read from S3, fall back to disk; 4) after 7 clean days, disk read-only; 5) remove after the rollback window |
| Exports | User and workspace export zips written to bucket `exports`, with a 24 h expiry |
| Rollback | Reads fall back to disk until step 5 |

It runs alongside P4–P5, independent of the DB flip.

---

## 12. Cheap-now items, folded into the phases

| Item | Status today | What we do | Phase |
|---|---|---|---|
| **UUIDv7** | v4 via `crypto.randomUUID()` | `newId()` in `db.ts` → `@core/kernel` `uuidv7()`. Old ids are kept | P1 |
| **objref** | None | A small `objref.ts` (parse, format) per ADR-072, shaped to move to `@core/kernel` (the parser doesn't exist there yet). Used in MCP tool output, the outbox and Yjs addressing | P1 |
| **/v1 + event names** | `/api/*`, ad-hoc event types | `/api/v1/*` aliases (ADR-071). New routes use RFC 9457 errors and `{items, next_cursor}`. Outbox events are `notivelo.{entity}.{verb}` in past tense (fits the core regex `^[a-z]+\.[a-z_]+\.[a-z_]+$`), plus the cross-app `object.changed {ref, version, change}` (ADR-066) | P2 |
| **Outbox** | None | `notivelo.outbox` in the baseline (ADR-072), written by repos | P3 |
| **Export** | User and workspace export exist | Drive both from the `data_owner` registry, so a new table can't be missed (test like the FK test) | P2 (domain 10) |
| **Account deletion** | Exists (`deleteAccount`) | Keep the code. Add the ADR-073 entry point: handle `account.deletion_requested` from the core (after auth) by calling it | P2, wired after auth |
| **Entitlements / feature registry** | Auth branch has `requireEntitlement(feature, workspaceOf)` | One `features.ts` registry: keys `notivelo.{feature}` / `notivelo.{resource}.{unit}`, each route declares a key or `entitlement: none`. A coverage test fails on an undeclared route (ADR-077). Default allow until the core sends entitlements | P2 |
| **i18n catalog** | English literals | ICU MessageFormat catalog (`en` now, `es` at the church launch). Server error messages and emails first; a lint against new literal UI text (ADR-075). Store IANA time zone on recurring reminders | P1–P2 |
| **Analytics** | None | `track('notivelo.{area}.{action}')` to self-hosted Umami or PostHog. Anonymous, no content, no ids beyond a random install id, opt-out in Settings, 13-month retention (ADR-074) | P2 |
| **Third-party notices** | **Missing** | Generated `THIRD_PARTY_NOTICES` (npm + cargo) shipped with web and native, shown in Settings → About → Licences | P2 |
| **Licence CI** | None | `cargo-deny` (`deny.toml`) + an npm licence check on lockfile changes, with the allow-list MIT, BSD-2/3, ISC, Apache-2.0, MPL-2.0 and the bans GPL/AGPL/LGPL-3, SSPL, BSL. Fails the PR | P1 |

---

## 13. Homelab steps

The homelab is driven by its own Claude session (Devon forwards a brief). Nothing here is done from this repo.

| # | Step | When |
|---|---|---|
| H1 | `pg-prod`: create database `productivity`, schemas `platform` and `notivelo`, roles (§6), extensions `citext`, `unaccent`, `pg_trgm` | P3 |
| H2 | Backups for `productivity`: base backup + WAL archive (PITR), with a tested restore drill (the core-prod standard, ADR-062) | P3 |
| H3 | Network: CT115 (Notivelo) → `pg-prod`, TLS, `notivelo_rt` and `productivity_migrator` secrets in the container env | P4 |
| H4 | S3-compatible store: bucket `productivity-files` and `exports`, an access key scoped to them | F |
| H5 | `pg-preprod`: the same, with synthetic data only, for staging and the two rehearsals | P4 |
| H6 | Keep the SQLite Litestream/`.backup` job running until P7 ends; then archive the final file encrypted for 90 days | P7 |
| H7 | Monitoring: replicator lag, checksum job result, Postgres connections, `write_pause` state | P4 |

---

## 14. Open questions for the core team

| # | Question | Our proposal |
|---|---|---|
| Q1 | Make **DB-first, then auth** ADR-068's default order (§3)? | Yes |
| Q2 | Contract v0.2: will the core create orgs **with Notivelo's workspace UUIDs** (including personal workspaces) at the auth cutover? | Yes, or we must rewrite `org_id` on every row |
| Q3 | When will `tenancy-pg` have `current_orgs()` and `current_account()`, and the fresh migration chain for new databases? | Needed by P3 |
| Q4 | May one transaction switch `app.org_id` between statements (cross-workspace moves)? | Allow it for the owning app only |
| Q5 | Account id in `created_by`: Notivelo's user UUID, or the core `sub`? | Keep our user UUID; map `sub` in `users.external_sub` (ADR-073 says `sub`) |
| Q6 | Who builds `@core/storage`, `outbox`, `auth-rp`, `app-sdk` (track/i18n)? | Notivelo writes them in-repo against the ADR shapes and upstreams them |
| Q7 | Outbox column: `organization_id` (church `platform`) or `org_id` (ADR-068)? | `org_id` for the new databases |
| Q8 | Event names: ADR-071 `{app}.{entity}.{verb}` is still *proposed*. Is it safe to adopt now? | Yes |
| Q9 | Webhook signatures: HMAC (contract) or JWS (open in ADR-066)? | HMAC |
| Q10 | Who owns `pg-prod` backups and restore drills for `productivity`? | Core ops, with Notivelo on the drill |
| Q11 | `@core/kernel` `ids.ts` imports `node:crypto` but is meant to be browser-safe. Will it be fixed? | Yes (the web app needs `uuidv7()` too) |
| Q12 | Is the licence register (ADR-078) shared, or one per app? | One per repo, same format, same CI |
