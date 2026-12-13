# Postgres cutover runbook (Night A: the database flip)

For the **executor**: the Unified Platform Business manager's worker, root on the Proxmox host, working inside CT115
with `pct exec 115 -- bash`. Everything below is copy-paste; run it in order. Each step says what you should see. If a
step does not show that, stop and go to [Rollback](#rollback). Nothing here changes the sign-in (that is Night B).

What happens: Notivelo's server moves from its SQLite file to Postgres on pg-prod. The app is stopped (that is the
write fence), the SQLite file is backed up, copied into Postgres, the copy is verified, and the app is started again on
Postgres. Expected downtime: 5–15 minutes (about 5 users). The SQLite file is kept unchanged for rollback.

| | |
|---|---|
| Image | `ghcr.io/devswartz/noteapp:${NOTEAPP_TAG:-prod}` (set in `docker-compose.yml`). For the night: **v1.5.59** or later (v1.5.58 brought `DB_DRIVER`, default `sqlite`; v1.5.59 makes tied rows come back in the same order on both databases: v1.5.58's dry run found 46 order differences) |
| Prod service | `/opt/noteapp/prod/docker-compose.yml`, service `app`, container `noteapp-prod`, runs as uid 1000; host port **3100** |
| Auto-update | `noteapp-update@prod.timer` (pulls and recreates every minute): **paused** for the cutover |
| Data | bind mount `./data` (`/opt/noteapp/prod/data` on the host) at `/data` in the container: `noteapp.db` (+ `-wal`, `-shm`), `files/` |
| Postgres | pg-prod: CT119, `192.168.12.188:5432`, PostgreSQL 17, database `productivity`, schema `notivelo` (exists, owned by the app role `notivelo_rt`; `citext` installed; `USAGE` on `public`: done) |
| Scratch schemas | the dry run and `verify --api` / `api` create and drop throwaway schemas (`notivelo_dryrun`, `notivelo_apicheck_…`), which needs `CREATE` on the database: `notivelo_rt` has it permanently (since 2026-12-09; no grant/revoke steps). The app needs it too for `unaccent` (search) on a fresh database |
| Secrets | `/etc/notivelo/pg-prod.url` (0400, uid 1000; has `sslmode=verify-full&sslrootcert=/etc/notivelo/pg-prod-ca.crt`), `/etc/notivelo/pg-prod-ca.crt` (0444) |
| Tool | `node scripts/pg-cutover/cutover.mjs <command>`, inside the image. Exit code 0 and a last line `PASS …` = passed; `FAIL: …` = failed |

**Piping:** every `docker compose exec` and `docker compose run` below has `-T` and `</dev/null` (without them, a
command piped into `tee` waits for a terminal or swallows the rest of a pasted block). Keep them when you adapt a line.

The server reads the URL from `DATABASE_URL_FILE` and honours `sslmode=verify-full` and `sslrootcert` from it (the
server certificate must chain to `pg-prod-ca.crt` and name `192.168.12.188`). Uploaded files stay on the local disk
(`/data/files`); only the database moves.

**Rules for the next 14 days (rollback window, until ~2026-12-23):** no new database migrations are released (schema
freeze), and the SQLite backup and snapshot below are kept. One app container per Postgres schema, never two.
Devon lifted the schema freeze on 2026-12-09 for migration 036 (Catch up, additive), after a fresh pg_dump; a rollback
to SQLite (R2) then uses `reverse`, which copies the 036 tables too (rehearsed in CI).
Migration 037 (saved task views above workspaces, `docs/rewrite/tasks-workspaces-calendar.md` §3) adds two tables and
copies `task_views` into them, leaving `task_views` in place; take a fresh pg_dump before the release that carries it.
`reverse` copies the new tables like any other (no table list to edit), and an app rollback to before 037 still finds
`task_views` (views made after 037 are missing there).
Migration 038 (`drop-task-views`, prepared on branch `rewrite/mig038-drop-task-views`, not released) drops `task_views`. After it
an app image older than 037 can't run on the database (roll back to v1.5.78 or later), so it waits for Devon to lift
the freeze for it, like 036; take a fresh pg_dump first.

---

## 0. Preparation (any time before the night; one restart, ~10 s)

All commands from the prod directory:

```bash
cd /opt/noteapp/prod
```

**0.1 The secret files.**

```bash
ls -ln /etc/notivelo
```

Expect `-r-------- 1 1000 … pg-prod.url` and `-r--r--r-- … pg-prod-ca.crt`.

**0.2 The release is on prod.** (The timer pulls `:prod` within a minute or two of the release.)

```bash
PORT=3100
curl -s http://127.0.0.1:$PORT/api/health; echo
```

Expect `{"ok":true,"version":"65d4929",…}` (v1.5.59; a later release shows another commit, which is fine).
v1.5.58 (`3ca9021`) is **not** enough: its `verify --api` fails on tied rows.

**0.3 The mounts (already in place; check only).** `/etc/notivelo` is mounted read-only and the data is the bind
mount `./data`:

```bash
docker compose config | grep -n -B2 -A2 'target: /etc/notivelo\|target: /data'
docker compose exec -T app ls -l /etc/notivelo /data </dev/null
```

Expect `source: /etc/notivelo`, `target: /etc/notivelo`, `read_only: true`; `source: /opt/noteapp/prod/data`,
`target: /data`; inside the container the two secret files and `noteapp.db`.

**0.4 Pin the image** so the timer cannot change it during the cutover. `docker-compose.yml` uses
`${NOTEAPP_TAG:-prod}`, so the tag may be unset in `.env`. Note the old line (or that there is none), keep a copy, then
pin:

```bash
grep -E '^NOTEAPP_TAG=' .env || echo "NOTEAPP_TAG not set (compose uses prod)"   # note this for step 9
cp -p .env .env.pre-pg
if grep -qE '^NOTEAPP_TAG=' .env; then sed -i 's/^NOTEAPP_TAG=.*/NOTEAPP_TAG=v1.5.59/' .env; else echo 'NOTEAPP_TAG=v1.5.59' >> .env; fi
grep -E '^NOTEAPP_TAG=' .env
```

Expect `NOTEAPP_TAG=v1.5.59`.

**0.5 Recreate on the pinned image (still SQLite).**

```bash
docker compose up -d
sleep 20; docker compose ps
docker compose logs app | grep listening | tail -1
curl -s http://127.0.0.1:$PORT/api/health; echo
```

Expect the container `healthy`, `… listening on … (data: /data; database: sqlite /data/noteapp.db)` and the same
version as in 0.2.

**0.6 Connection check** (TLS verify-full, privileges, empty target):

```bash
docker compose exec -T -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url app \
  node scripts/pg-cutover/cutover.mjs check --require-tls --expect-empty </dev/null
```

Expect:

```
postgres 17.x …, database productivity, user notivelo_rt
tls on (TLSv1.3)
create schema/extension privilege yes; citext installed; unaccent installed
schema "notivelo": exists; migrations none; users n/a
PASS check
```

(`unaccent` may read `available, not installed` until the app's first start on v1.5.62 or later installs it.) The prerequisites are done on pg-prod: `citext`
installed, schema `notivelo` owned by `notivelo_rt`, `USAGE` on `public`. If `check` says otherwise, stop and tell the
Notivelo manager. A TLS error (`self-signed certificate`, `Hostname/IP does not match`) means the URL, the CA file or the
server certificate is wrong: fix that first.

**0.7 One dry run** (app keeps running; no downtime). An online snapshot of the live file, copied into a throwaway
schema and verified, then dropped.

```bash
DRY=/mnt/noteapp-backups/prod/pg-dryrun-$(date +%Y%m%d-%H%M); mkdir -p $DRY; chown 1000:1000 $DRY 2>/dev/null || chmod 0777 $DRY
R() { docker compose run -T --rm --no-deps -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url -v "$DRY:/cut" app "$@" </dev/null; }
R node scripts/pg-cutover/cutover.mjs snapshot --from /data/noteapp.db --to /cut/snapshot.db
R node scripts/pg-cutover/cutover.mjs copy --sqlite /cut/snapshot.db --schema notivelo_dryrun | tee $DRY/copy.log
R node scripts/pg-cutover/cutover.mjs verify --sqlite /cut/snapshot.db --schema notivelo_dryrun --api | tee $DRY/verify.log
R node scripts/pg-cutover/cutover.mjs drop --schema notivelo_dryrun
```

Expect `PASS snapshot`, `PASS copy`, then the pass criteria of step 6, then `PASS drop`. Note how long copy and verify
took (in the logs) to estimate the night's downtime.

If anything failed here, send the output to the Notivelo manager and do not go ahead with the night.

---

## Night A

```bash
cd /opt/noteapp/prod
PORT=3100
BK=/mnt/noteapp-backups/prod/pg-cutover-$(date +%Y%m%d-%H%M); mkdir -p $BK; chown 1000:1000 $BK 2>/dev/null || chmod 0777 $BK; echo $BK
R() { docker compose run -T --rm --no-deps -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url -v "$BK:/cut" app "$@" </dev/null; }
```

(`R` runs the tool in a one-off container from the same image, with `./data` at `/data`, `/etc/notivelo` and the
backup folder mounted at `/cut`. Backup folders go on the DAS (`/mnt/noteapp-backups`, the mergerfs pool), never on
CT115's rootfs. mergerfs refuses `chown`, so the folder is made writable for the container's uid 1000 with `chmod`
instead. Keep this shell open: later steps use `$BK`, `$PORT` and `R`.)

### 1. Pause the auto-update

```bash
systemctl stop noteapp-update@prod.timer
systemctl is-active noteapp-update@prod.timer noteapp-update@prod.service
```

Expect `inactive` twice. (If the service shows `activating`, wait until it is `inactive`.)

### 2. Write fence: stop the app

There is no in-app read-only mode, so the fence is stopping the container (it saves open pages and exits within 15 s):

```bash
docker compose stop app
docker compose ps -a
```

Expect `noteapp-prod … Exited (0)`. Downtime starts here.

### 3. Backup of the SQLite files

The data is the bind mount `./data`, so the backup is a plain copy on the host:

```bash
cp -p data/noteapp.db $BK/ && for f in data/noteapp.db-wal data/noteapp.db-shm; do [ -f "$f" ] && cp -p "$f" $BK/; done; ls -l $BK
sha256sum $BK/noteapp.db* | tee $BK/backup.sha256
```

Expect `noteapp.db` (and possibly `-wal`/`-shm`) listed with sizes, and their checksums. This is the backup; keep it.

### 4. Snapshot (one consistent file, integrity-checked)

```bash
R node scripts/pg-cutover/cutover.mjs snapshot --from /data/noteapp.db --to /cut/snapshot.db | tee $BK/snapshot.log
```

Expect `snapshot /cut/snapshot.db: … users N, schema 37, integrity ok, foreign key problems 0` and `PASS snapshot`
(an older number, 34 to 36, is also fine when the later migrations are not applied yet; the copy follows the file).

### 5. Copy into pg-prod

```bash
R node scripts/pg-cutover/cutover.mjs copy --sqlite /cut/snapshot.db | tee $BK/copy.log
```

Expect one line per table with its row count, then `copied … rows in … tables into schema "notivelo"` and
`PASS copy`. The copy is one transaction: on any error it prints `FAIL: copy rolled back, Postgres unchanged: …`.
(If a previous attempt already filled the schema it refuses; after checking why, rerun with `--replace`.)

### 6. Verify (the PASS criteria)

```bash
R node scripts/pg-cutover/cutover.mjs verify --sqlite /cut/snapshot.db --api | tee $BK/verify.log
echo "exit ${PIPESTATUS[0]}"
```

**PASS only if all of these hold:**

1. **Exact row counts per table:** on every table line the two counts are equal.
2. **Equal checksums:** every table line shows `=` between the two SHA-256 prefixes (no `MISMATCH`), and
   `counts and checksums: N/N tables equal` then `PASS counts and checksums`.
   **Counts and checksums must PASS, always.** Nothing else in this list may excuse a table line.
3. **Search parity, zero differences:** `search parity: Q queries on pages_fts and tasks_fts, full match sets (no
   LIMIT): 0 differences` then `PASS search parity` (once after the tables, once more for the API check's scratch
   copy). Every query (the API's, plus words and 1–3-letter prefixes taken from the data) must match the same pages
   and tasks on both engines, compared without a LIMIT and without access rules. The line may add `; N row(s) differ
   only by tokenizing (a word inside a URL, e-mail address, path or dotted number)`: accepted (Postgres's parser keeps
   `foo@bar.com` whole, so "bar" finds it only on SQLite; the whole address, or its start, is found on both).
4. **Per-user API equivalence, zero differences:** `per-user API equivalence: U users, R requests, 0 differences`
   then `PASS API equivalence`. (Every user's GET answers, from an API on the snapshot and an API on Postgres, are
   compared; the Postgres side runs on a scratch copy, so the real schema is not touched. Search snippets compare as
   present/empty and search hits in id order; an answer cut at the search limit (20) compares the hits both engines
   returned, because bm25 and ts_rank pick a different best 20 when more rows match; which rows match is item 3.)
   **The only API differences ever accepted are on search URLs** (`GET /workspaces/…/search?q=…`), and only from a
   tool older than v1.5.62; with v1.5.62 or later
   they are 0 as well (rehearsed in CI and on the seeded database: 0 differences), so any `DIFF` line is a FAIL.
5. The last line is `PASS API equivalence` and `exit 0`.

If any of these fails: do **not** flip. Save `$BK/verify.log` for the Notivelo manager and go to
[Rollback R0](#r0-before-the-flip).

### 7. The flip

```bash
cat >> .env <<'EOF'
# Postgres (docs/design/postgres-cutover-runbook.md). Remove these two lines to go back to SQLite.
DB_DRIVER=postgres
DATABASE_URL_FILE=/etc/notivelo/pg-prod.url
EOF
docker compose up -d
```

Expect `Container noteapp-prod Started` (recreated, because the environment changed).

### 8. Smoke checks

```bash
sleep 25; docker compose ps
```

Expect `noteapp-prod … Up … (healthy)`. Then:

```bash
docker compose logs app | grep listening | tail -1
```

Expect `… listening on … (data: /data; database: postgres 192.168.12.188:5432/productivity schema notivelo (sslmode verify-full))`.

```bash
curl -s http://127.0.0.1:$PORT/api/health; echo
```

Expect `{"ok":true,"version":"65d4929","features":[…]}` (the version from 0.2).

```bash
docker compose exec -T app node scripts/pg-cutover/cutover.mjs smoke </dev/null | tee $BK/smoke.log
```

Expect `health 200 {"ok":true,…}`, then
`smoke: U users, W workspaces, P pages in trees, T tasks listed, R requests, 0 failed` and `PASS smoke`. (As every user,
with short-lived tokens signed by the server's own secret: GET /me, /tree, /workspaces, each workspace's tree and
tasks, and the first page and its content. This is the tree / page / tasks check; sign-in itself is checked by Devon.)
Since migration 036 (Catch up) it also prints `migration 036: 036-catch-up.sql applied at …` and GETs `/catchup`,
`/catchup/count` and `/follow` as every user.
Since migration 037 (saved task views above workspaces) it also prints `migration 037: 037-saved-task-views.sql applied
at …` and GETs `/saved-views` as every user (`verify --api` compares `/saved-views` between the engines too).

```bash
docker compose logs --since 10m app | grep -c '"level":"error"'
```

Expect `0`.

Then tell the Notivelo manager the night's result, so that Devon signs in on https://app.notiveloapp.com, opens a
page, edits a line, and ticks a task (the manual login check).

### 9. Resume the auto-update

Undo the pin from 0.4 (normally `:prod` is this release, so nothing is pulled). If 0.4 showed `NOTEAPP_TAG not set`,
remove the line; otherwise put the noted value back:

```bash
sed -i '/^NOTEAPP_TAG=/d' .env                                # 0.4 said: not set
# or: sed -i 's/^NOTEAPP_TAG=.*/NOTEAPP_TAG=prod/' .env        # 0.4 showed NOTEAPP_TAG=prod
docker compose up -d                 # expect: no change (same image), or a quick recreate
systemctl start noteapp-update@prod.timer
systemctl is-active noteapp-update@prod.timer
```

Expect `active`. Keep `$BK` (backup, snapshot, logs) and `.env.pre-pg` for 14 days.

---

## Rollback

### R0. Before the flip

The SQLite file was never changed. Start the app as it was:

```bash
cd /opt/noteapp/prod
PORT=3100
docker compose start app                         # or: docker compose up -d
sleep 25; docker compose ps; curl -s http://127.0.0.1:$PORT/api/health; echo
systemctl start noteapp-update@prod.timer
```

Expect `healthy` and `"ok":true`; the start-up line says `database: sqlite /data/noteapp.db`. The half-filled
Postgres schema can stay; the next attempt uses `copy --replace`.

### R1. Shortly after the flip, if nobody has written anything that must be kept

Back to the SQLite file as it was at the fence (anything written on Postgres since the flip is lost). The cutover
of 2026-12-09 is saved in **`/mnt/noteapp-backups/prod/cutover-20261209/`** (owner root): both `pg-cutover-*` folders
(backup, snapshot, logs) and the pre-Postgres and pre-OIDC copies of `docker-compose.yml` and `.env`. If `.env` or
`data/noteapp.db` is not as it was at the fence, restore it from there first.

```bash
cd /opt/noteapp/prod
PORT=3100
systemctl stop noteapp-update@prod.timer
sed -i '/^# Postgres (docs\/design\/postgres-cutover-runbook.md)/d; /^DB_DRIVER=/d; /^DATABASE_URL_FILE=/d' .env
docker compose up -d
sleep 25; docker compose ps; docker compose logs app | grep listening | tail -1
curl -s http://127.0.0.1:$PORT/api/health; echo
systemctl start noteapp-update@prod.timer
```

Expect `healthy`, `database: sqlite /data/noteapp.db`, `"ok":true`.

### R2. Any time in the 14-day window, keeping what was written on Postgres

A full reverse copy: Postgres → a fresh SQLite file, verified with the same engine (counts, checksums, per-user API
equivalence), then swapped in. The new folder `$RB` goes on the DAS next to the cutover backup
(`/mnt/noteapp-backups/prod/cutover-20261209/`, whose pre-Postgres `.env` and `docker-compose.yml` copies are
there if needed).

The `api` check creates a scratch schema: `notivelo_rt` has `CREATE` on the database (permanent, no grant step).

```bash
cd /opt/noteapp/prod
PORT=3100
RB=/mnt/noteapp-backups/prod/pg-rollback-$(date +%Y%m%d-%H%M); mkdir -p $RB; chown 1000:1000 $RB 2>/dev/null || chmod 0777 $RB
R() { docker compose run -T --rm --no-deps -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url -v "$RB:/cut" app "$@" </dev/null; }
systemctl stop noteapp-update@prod.timer
docker compose stop app                                                       # the fence again
R node scripts/pg-cutover/cutover.mjs reverse --out /cut/rollback.db | tee $RB/reverse.log
R node scripts/pg-cutover/cutover.mjs api --sqlite /cut/rollback.db | tee $RB/api.log
```

Expect `wrote /cut/rollback.db`, every table `=`, `PASS reverse`; then `… 0 differences` and `PASS API equivalence`.
Only then swap the file in (the old SQLite files are moved aside, not deleted):

```bash
mkdir -p data/pre-rollback && mv data/noteapp.db* data/pre-rollback/ && cp -p $RB/rollback.db data/noteapp.db \
  && chown -R 1000:1000 data/noteapp.db data/pre-rollback && ls -l data
sed -i '/^# Postgres (docs\/design\/postgres-cutover-runbook.md)/d; /^DB_DRIVER=/d; /^DATABASE_URL_FILE=/d' .env
docker compose up -d
sleep 25; docker compose ps; docker compose logs app | grep listening | tail -1
curl -s http://127.0.0.1:$PORT/api/health; echo
systemctl start noteapp-update@prod.timer
```

Expect `healthy`, `database: sqlite /data/noteapp.db`, `"ok":true`. Postgres is left as it was (not dropped).

---

## Backups and restore

Current state since the flip (2026-12-09). Prod runs on Postgres; staging stays on SQLite.

- **Prod database:** pg-prod CT119, `192.168.12.188:5432`, database `productivity`, schema `notivelo`. The app connects with TLS verify-full, URL in `/etc/notivelo/pg-prod.url`.
- **pg-prod host dumps:** `/mnt/storage/proxmox-backups/pg-prod/productivity-YYYYMMDD-HHMMSS.dump`, nightly at 02:30, kept 14 days, restore-tested weekly.
- **CT115 `noteapp_backup.sh` (04:20):** for prod it runs `pg_dump -Fc -n notivelo` through `/etc/notivelo/pg-prod.url` and copies the attachments in `files/`. Archives: `/mnt/noteapp-backups/prod/daily/prod-*.tar.gz` (members `notivelo.dump` and `files/`). Retention 14 daily / 8 weekly. The script as it was before the flip is saved as `.pre-pg-20261209`.
- **Staging:** still SQLite, backed up with `sqlite3 .backup` plus `/data/files/`.
- **Cutover backup:** `/mnt/noteapp-backups/prod/cutover-20261209/` (DAS, owner root: mergerfs refuses `chown`). It holds both `pg-cutover-*` folders (backup, snapshot, logs) and the pre-Postgres and pre-OIDC copies of `docker-compose.yml` and `.env`.
- **Keep until ~2026-12-23:** the pre-cutover SQLite file and that cutover backup are the rollback window (R1, R2). Don't delete them before then.
- **Images:** after each successful pull, the update timer prunes dangling images older than 168 h. To clean up by hand: `docker image prune -f` (dangling images only; never `-a`, which would also remove the tagged image a rollback needs).

### Restore a prod dump

On the target database (a scratch database is fine for a test), create the extension first, as a role allowed to create
extensions:

```sql
CREATE EXTENSION citext;
CREATE EXTENSION unaccent;
```

(`unaccent` since v1.5.62: the search config `nv_porter` in the dump uses its dictionary.)

Then restore the dump into it (for a `.tar.gz` archive, extract it first; `notivelo.dump` and `files/` come out):

```bash
pg_restore --no-owner --no-acl -d <db> notivelo.dump
```

Restore test on 2026-12-09: users 9, pages 847, tasks 581, 71 tables, matching live.

## Notes for the Notivelo side

- `DB_DRIVER=sqlite` (default) or `postgres`; with `postgres`: `DATABASE_URL` or `DATABASE_URL_FILE`, `PG_SCHEMA`
  (default `notivelo`). Code: `server/config.ts`, `server/db.ts`, `server/platform/db/pg/`; schema:
  `server/migrations/pg/` (000 compat functions and search config, 034 baseline = SQLite 001–034, 035 core identity,
  applied only when the SQLite side has 035).
- The Postgres side is a better-sqlite3-compatible layer: one connection in a worker thread, the main thread waits
  for each statement (one round trip). Measured statements per request: GET tree 7, tasks 6, page 16, /me 1; POST task
  17. At ~0.3–0.5 ms per round trip on the LAN that adds roughly 2–8 ms per request.
- Search: Postgres full text, config `nv_porter` (000-sqlite-compat.sql) built like FTS5's `porter unicode61`: no
  stop words, one-letter words kept, accents folded (`unaccent`), the original Porter stemmer (Snowball `porter`;
  before v1.5.62 it was Snowball `english` = Porter2, which stems "news", "has", "generously"
  differently), every term prefix-matched as you type. Same matches as SQLite except a word inside a URL, e-mail
  address, path or dotted number (Postgres's parser keeps those whole), and a two-letter query ending in s ("is"
  also finds a lone "I"). Ranking: ts_rank weighted like the app's bm25 (title 10× text), then updated_at, then id:
  deterministic, but not bm25's order where several rows match about equally (e.g. many hits for "the"), so a
  query with more hits than the limit can show a different best 20. Snippets are worded differently from SQLite's.
- Startup never runs `CREATE SCHEMA` for a schema that exists (`IF NOT EXISTS` still needs `CREATE` on the database;
  a restart without that grant crash-looped): server/platform/db/pg/migrate.ts checks `pg_namespace` first, for the
  app and for the cutover tool's `copy`.
- The tool: `scripts/pg-cutover/cutover.ts` (`check`, `snapshot`, `copy`, `verify [--api]`, `api`, `smoke`, `drop`,
  `reverse`). CI's `check (postgres)` job runs the whole test suite on Postgres 17, a TLS verify-full check, and the
  copy → verify → API equivalence → reverse rehearsal on a seeded database. The seed has tied timestamps and
  positions, several tags per task, trashed pages and a Flow graph with a saved layout, so a list without a full
  `ORDER BY` tie-break fails the rehearsal (v1.5.58's queries gave 19 differences there).
- Order: every list the API returns has a unique last `ORDER BY` key (usually `id`; UUIDv7 ids follow creation
  order), so SQLite and Postgres give the same order. Tag ids on a task are in tag-name order, then id. `COLLATE
  NOCASE` becomes `lower(x) COLLATE "C"` on Postgres (byte order, like SQLite). The verifier only evens out what the
  engines really do differently: search snippet wording, the ranking of close search matches (hits compared in id
  order; answers cut at the limit compare their common hits) and words inside URLs/e-mail addresses (search parity's
  "differ only by tokenizing"); nothing else is normalised.
