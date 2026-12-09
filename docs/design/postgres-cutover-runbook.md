# Postgres cutover runbook (Night A: the database flip)

For the **executor**: the Unified Platform Business manager's worker, root on the Proxmox host, working inside CT115
with `pct exec 115 -- bash`. Everything below is copy-paste; run it in order. Each step says what you should see. If a
step does not show that, stop and go to [Rollback](#rollback). Nothing here changes the sign-in (that is Night B).

What happens: Notivelo's server moves from its SQLite file to Postgres on pg-prod. The app is stopped (that is the
write fence), the SQLite file is backed up, copied into Postgres, the copy is verified, and the app is started again on
Postgres. Expected downtime: 5–15 minutes (about 5 users). The SQLite file is kept unchanged for rollback.

| | |
|---|---|
| Image | `ghcr.io/devswartz/noteapp:v1.5.58` (the first release with `DB_DRIVER`; its default is `sqlite`) |
| Prod service | docker compose in `/opt/noteapp/prod`, service `app`, container `noteapp-prod`, runs as uid 1000 |
| Auto-update | `noteapp-update@prod.timer` (pulls and recreates every minute): **paused** for the cutover |
| Data | named volume mounted at `/data` in the container: `/data/noteapp.db` (+ `-wal`, `-shm`), `/data/files/` |
| Postgres | pg-prod: CT119, `192.168.12.188:5432`, PostgreSQL 17, database `productivity`, schema `notivelo` |
| Secrets | `/etc/notivelo/pg-prod.url` (0400, uid 1000; has `sslmode=verify-full&sslrootcert=/etc/notivelo/pg-prod-ca.crt`), `/etc/notivelo/pg-prod-ca.crt` (0444) |
| Tool | `node scripts/pg-cutover/cutover.mjs <command>`, inside the image. Exit code 0 and a last line `PASS …` = passed; `FAIL: …` = failed |

The server reads the URL from `DATABASE_URL_FILE` and honours `sslmode=verify-full` and `sslrootcert` from it (the
server certificate must chain to `pg-prod-ca.crt` and name `192.168.12.188`). Uploaded files stay on the local disk
(`/data/files`); only the database moves.

**Rules for the next 14 days (rollback window, until ~Jan 4):** no new database migrations are released (schema
freeze), and the SQLite backup and snapshot below are kept. One app container per Postgres schema, never two.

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
PORT=$(grep -E '^HOST_PORT=' .env | cut -d= -f2); PORT=${PORT:-3001}; echo $PORT
curl -s http://127.0.0.1:$PORT/api/health; echo
```

Expect `{"ok":true,"version":"3ca9021",…}` (v1.5.58; a later release shows another commit, which is fine).

**0.3 Compose change: mount `/etc/notivelo` read-only.** Back up the compose file, then add one line to the `app`
service's `volumes:` list (keep the existing `data:/data` line):

```bash
cp -p compose.yaml compose.yaml.pre-pg
```

```yaml
    volumes:
      - data:/data
      - /etc/notivelo:/etc/notivelo:ro      # Postgres URL + CA (docs/design/postgres-cutover-runbook.md)
```

Check:

```bash
docker compose config | grep -n '/etc/notivelo'
```

Expect `source: /etc/notivelo`, `target: /etc/notivelo`, `read_only: true`.

**0.4 Pin the image** so the timer cannot change it during the cutover. Note the old value, then set the tag:

```bash
grep -E '^NOTEAPP_TAG=' .env          # note this value (normally: prod) for step 9
sed -i 's/^NOTEAPP_TAG=.*/NOTEAPP_TAG=v1.5.58/' .env
cp -p .env .env.pre-pg
```

**0.5 Recreate with the mount (still SQLite).**

```bash
docker compose up -d
sleep 20; docker compose ps
docker compose exec app ls -l /etc/notivelo
docker compose logs app | grep listening | tail -1
```

Expect the container `healthy`, the two files listed (readable inside), and
`… listening on http://localhost:3001 (data: /data; database: sqlite /data/noteapp.db)`.

**0.6 Connection check** (TLS verify-full, privileges, empty target):

```bash
docker compose exec -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url app \
  node scripts/pg-cutover/cutover.mjs check --require-tls --expect-empty
```

Expect:

```
postgres 17.x …, database productivity, user <role>
tls on (TLSv1.3)
create schema/extension privilege yes; citext installed      (or: citext available, not installed)
schema "notivelo": absent; migrations none; users n/a
PASS check
```

If it says `FAIL: citext is not installed and this user cannot install it`, the pg-prod admin runs once, in database
`productivity`: `CREATE EXTENSION citext WITH SCHEMA public;`. If the role may not create schemas, the admin creates
schema `notivelo` owned by the role. A TLS error (`self-signed certificate`, `Hostname/IP does not match`) means the URL,
the CA file or the server certificate is wrong: fix that first.

**0.7 One dry run** (app keeps running; no downtime). An online snapshot of the live file, copied into a throwaway
schema and verified, then dropped:

```bash
DRY=/opt/noteapp/prod/pg-dryrun-$(date +%Y%m%d-%H%M); mkdir -p $DRY; chown 1000:1000 $DRY
R() { docker compose run --rm --no-deps -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url -v "$DRY:/cut" app "$@"; }
R node scripts/pg-cutover/cutover.mjs snapshot --from /data/noteapp.db --to /cut/snapshot.db
R node scripts/pg-cutover/cutover.mjs copy --sqlite /cut/snapshot.db --schema notivelo_dryrun | tee $DRY/copy.log
R node scripts/pg-cutover/cutover.mjs verify --sqlite /cut/snapshot.db --schema notivelo_dryrun --api | tee $DRY/verify.log
R node scripts/pg-cutover/cutover.mjs drop --schema notivelo_dryrun
```

Expect `PASS snapshot`, `PASS copy`, then the pass criteria of step 6, then `PASS drop`. Note how long copy and verify
took (in the logs) to estimate the night's downtime. If anything fails here, send the output to the Notivelo manager
and do not go ahead with the night.

---

## Night A

```bash
cd /opt/noteapp/prod
PORT=$(grep -E '^HOST_PORT=' .env | cut -d= -f2); PORT=${PORT:-3001}
BK=/opt/noteapp/prod/pg-cutover-$(date +%Y%m%d-%H%M); mkdir -p $BK; chown 1000:1000 $BK; echo $BK
R() { docker compose run --rm --no-deps -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url -v "$BK:/cut" app "$@"; }
```

(`R` runs the tool in a one-off container from the same image, with the data volume, `/etc/notivelo` and the backup
folder mounted at `/cut`. Keep this shell open: later steps use `$BK`, `$PORT` and `R`.)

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

```bash
docker compose run --rm --no-deps -v "$BK:/cut" app sh -c \
  'cp -p /data/noteapp.db /cut/ && for f in /data/noteapp.db-wal /data/noteapp.db-shm; do [ -f "$f" ] && cp -p "$f" /cut/; done; ls -l /cut'
sha256sum $BK/noteapp.db* | tee $BK/backup.sha256
```

Expect `noteapp.db` (and possibly `-wal`/`-shm`) listed with sizes, and their checksums. This is the backup; keep it.

### 4. Snapshot (one consistent file, integrity-checked)

```bash
R node scripts/pg-cutover/cutover.mjs snapshot --from /data/noteapp.db --to /cut/snapshot.db | tee $BK/snapshot.log
```

Expect `snapshot /cut/snapshot.db: … users N, schema 35, integrity ok, foreign key problems 0` and `PASS snapshot`
(`schema 34` is also fine if migration 035 is not applied; the copy follows the file).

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
echo "exit $?"
```

**PASS only if all of these hold:**

1. **Exact row counts per table:** on every table line the two counts are equal.
2. **Equal checksums:** every table line shows `=` between the two SHA-256 prefixes (no `MISMATCH`), and
   `counts and checksums: N/N tables equal` then `PASS counts and checksums`.
3. **Per-user API equivalence, zero differences:** `per-user API equivalence: U users, R requests, 0 differences`
   then `PASS API equivalence`. (Every user's GET answers, from an API on the snapshot and an API on Postgres, are
   compared; the Postgres side runs on a scratch copy, so the real schema is not touched. Search snippets compare as
   present/empty and search hits in id order, since the two engines word snippets and rank close matches differently.)
4. The last line is `PASS API equivalence` and `exit 0`.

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

Expect `… listening on http://localhost:3001 (data: /data; database: postgres 192.168.12.188:5432/productivity schema notivelo (sslmode verify-full))`.

```bash
curl -s http://127.0.0.1:$PORT/api/health; echo
```

Expect `{"ok":true,"version":"3ca9021","features":[…]}`.

```bash
docker compose exec app node scripts/pg-cutover/cutover.mjs smoke | tee $BK/smoke.log
```

Expect `health 200 {"ok":true,…}`, then
`smoke: U users, W workspaces, P pages in trees, T tasks listed, R requests, 0 failed` and `PASS smoke`. (As every user,
with short-lived tokens signed by the server's own secret: GET /me, /tree, /workspaces, each workspace's tree and
tasks, and the first page and its content. This is the tree / page / tasks check; sign-in itself is checked by Devon.)

```bash
docker compose logs --since 10m app | grep -c '"level":"error"'
```

Expect `0`.

Then tell the Notivelo manager the night's result, so that Devon signs in on https://app.notiveloapp.com, opens a
page, edits a line, and ticks a task (the manual login check).

### 9. Resume the auto-update

Put the tag back to the value noted in 0.4 (normally `prod`; since `:prod` is this release, nothing is pulled):

```bash
sed -i 's/^NOTEAPP_TAG=.*/NOTEAPP_TAG=prod/' .env
docker compose up -d                 # expect: no change (same image), or a quick recreate
systemctl start noteapp-update@prod.timer
systemctl is-active noteapp-update@prod.timer
```

Expect `active`. Keep `$BK` (backup, snapshot, logs) and `compose.yaml.pre-pg` for 14 days.

---

## Rollback

### R0. Before the flip

The SQLite file was never changed. Start the app as it was:

```bash
cd /opt/noteapp/prod
docker compose start app                         # or: docker compose up -d
sleep 25; docker compose ps; curl -s http://127.0.0.1:$PORT/api/health; echo
systemctl start noteapp-update@prod.timer
```

Expect `healthy` and `"ok":true`; the start-up line says `database: sqlite /data/noteapp.db`. The half-filled
Postgres schema can stay; the next attempt uses `copy --replace`.

### R1. Shortly after the flip, if nobody has written anything that must be kept

Back to the SQLite file as it was at the fence (anything written on Postgres since the flip is lost):

```bash
cd /opt/noteapp/prod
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
equivalence), then swapped in.

```bash
cd /opt/noteapp/prod
PORT=$(grep -E '^HOST_PORT=' .env | cut -d= -f2); PORT=${PORT:-3001}
RB=/opt/noteapp/prod/pg-rollback-$(date +%Y%m%d-%H%M); mkdir -p $RB; chown 1000:1000 $RB
R() { docker compose run --rm --no-deps -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url -v "$RB:/cut" app "$@"; }
systemctl stop noteapp-update@prod.timer
docker compose stop app                                                       # the fence again
R node scripts/pg-cutover/cutover.mjs reverse --out /cut/rollback.db | tee $RB/reverse.log
R node scripts/pg-cutover/cutover.mjs api --sqlite /cut/rollback.db | tee $RB/api.log
```

Expect `wrote /cut/rollback.db`, every table `=`, `PASS reverse`; then `… 0 differences` and `PASS API equivalence`.
Only then swap the file in (the old SQLite files are moved aside, not deleted):

```bash
docker compose run --rm --no-deps -v "$RB:/cut" app sh -c \
  'mkdir -p /data/pre-rollback && mv /data/noteapp.db* /data/pre-rollback/ && cp /cut/rollback.db /data/noteapp.db && ls -l /data'
sed -i '/^# Postgres (docs\/design\/postgres-cutover-runbook.md)/d; /^DB_DRIVER=/d; /^DATABASE_URL_FILE=/d' .env
docker compose up -d
sleep 25; docker compose ps; docker compose logs app | grep listening | tail -1
curl -s http://127.0.0.1:$PORT/api/health; echo
systemctl start noteapp-update@prod.timer
```

Expect `healthy`, `database: sqlite /data/noteapp.db`, `"ok":true`. Postgres is left as it was (not dropped).

---

## Notes for the Notivelo side

- `DB_DRIVER=sqlite` (default) or `postgres`; with `postgres`: `DATABASE_URL` or `DATABASE_URL_FILE`, `PG_SCHEMA`
  (default `notivelo`). Code: `server/config.ts`, `server/db.ts`, `server/platform/db/pg/`; schema:
  `server/migrations/pg/` (000 compat functions and search config, 034 baseline = SQLite 001–034, 035 core identity,
  applied only when the SQLite side has 035).
- The Postgres side is a better-sqlite3-compatible layer: one connection in a worker thread, the main thread waits
  for each statement (one round trip). Measured statements per request: GET tree 7, tasks 6, page 16, /me 1; POST task
  17. At ~0.3–0.5 ms per round trip on the LAN that adds roughly 2–8 ms per request.
- Search: Postgres full text with a porter-like English stemmer and ts_rank weighted like the app's bm25 (title 10×
  text). Snippets are worded differently from SQLite's (same hits).
- The tool: `scripts/pg-cutover/cutover.ts` (`check`, `snapshot`, `copy`, `verify [--api]`, `api`, `smoke`, `drop`,
  `reverse`). CI's `check (postgres)` job runs the whole test suite on Postgres 17, a TLS verify-full check, and the
  copy → verify → API equivalence → reverse rehearsal on a seeded database.
