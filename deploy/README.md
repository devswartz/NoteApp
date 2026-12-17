# deploy/ — homelab templates

Templates for running NoteApp on the homelab, built to `docs/DEPLOY_CONTRACT.md`.
The homelab agent (`docs/HOMELAB_BRIEF.md`) copies these onto the box; nothing
here contains secrets.

| File | Goes to | Purpose |
|---|---|---|
| `compose.yaml` | `/opt/noteapp/<env>/compose.yaml` | One environment. Same file for staging and prod. |
| `.env.example` | `/opt/noteapp/<env>/.env` (mode 600) | Every contract variable plus `NOTEAPP_ENV`, `NOTEAPP_TAG`, `HOST_PORT`. |
| `compose.override.r2.example.yaml` | `/opt/noteapp/<env>/compose.override.yaml` | Optional: uploaded files in R2 (key files from `/opt/noteapp/<env>/secrets/`); see `docs/design/file-storage.md`. |
| `systemd/noteapp-update@.service` | `/etc/systemd/system/` | For `/opt/noteapp/<env>`: `docker compose pull`, `up -d --remove-orphans` and a non-fatal image prune as ONE command under `flock /run/noteapp-update.lock`, shared by every env (a prune must not race another env's pull). |
| `systemd/noteapp-update@.timer` | `/etc/systemd/system/` | Runs the service every minute. |
| `systemd/noteapp-capacity-stat.service` + `.timer` | `/etc/systemd/system/` | Runs `capacity-stat.sh` every 15 minutes, outside the update lock. |
| `capacity-stat.sh` | `/opt/noteapp/capacity-stat.sh` (mode 755) | Run by `noteapp-capacity-stat.timer`. Writes `/opt/noteapp/capacity.json`: `disk_total`, `disk_used`, `images_total`, `images_reclaimable` (both from `docker system df`), `containerd_bytes` (= `images_total`; no `du` of `/var/lib/containerd`), `other_bytes` (disk used minus that), `updated_at`. For the admin capacity screen: the app container cannot see docker/containerd. Mount it read-only into the app to read it. |

## Set up one environment

```sh
sudo mkdir -p /opt/noteapp/staging && cd /opt/noteapp/staging
sudo cp <repo>/deploy/compose.yaml .
sudo cp <repo>/deploy/.env.example .env && sudo chmod 600 .env
sudoedit .env        # NOTEAPP_ENV, NOTEAPP_TAG, HOST_PORT, PUBLIC_URL, JWT_SECRET, SMTP_*, VAPID_*
docker login ghcr.io # token with read:packages only (the package may be private)
docker compose pull && docker compose up -d
docker compose ps    # wait for "healthy"
```

| | staging | prod |
|---|---|---|
| `NOTEAPP_ENV` | `staging` | `prod` |
| `NOTEAPP_TAG` | `staging` | `prod` |
| `HOST_PORT` (cloudflared → `http://<app host>:<port>`) | `3002` | `3001` |
| `BIND_ADDR` | `127.0.0.1`, or `0.0.0.0` + firewall when cloudflared is on another host | same |
| `PUBLIC_URL` | `https://staging.notiveloapp.com` | `https://app.notiveloapp.com` |
| `SEED_DEMO` | `1` | remove |

Each environment gets its own compose project (`noteapp-staging` / `noteapp-prod`)
and so its own named volume for `/data`.

## cloudflared on another host

The template assumes cloudflared runs on the same host and binds the port to
`127.0.0.1`. When the tunnel runs elsewhere (one cloudflared for several app hosts),
set `BIND_ADDR=0.0.0.0` and restrict the published port with a host firewall that
admits only the cloudflared host, for example in the `DOCKER-USER` chain (Docker's
published ports bypass the `INPUT` chain):

```sh
iptables -I DOCKER-USER -p tcp -m conntrack --ctorigdstport <HOST_PORT> ! -s <cloudflared host IP> -j DROP
```

Rate limiting trusts `CF-Connecting-IP` (`TRUST_PROXY_HEADER=cf`), so the port must
never be reachable from anywhere but the tunnel.

## Auto-update

```sh
sudo cp <repo>/deploy/systemd/noteapp-update@.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now noteapp-update@staging.timer
sudo systemctl enable --now noteapp-update@prod.timer

# host capacity stat (own unit and timer, every 15 minutes)
sudo install -m 755 <repo>/deploy/capacity-stat.sh /opt/noteapp/capacity-stat.sh
sudo cp <repo>/deploy/systemd/noteapp-capacity-stat.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now noteapp-capacity-stat.timer
```

The update service takes `flock /run/noteapp-update.lock` around pull, `up -d` and prune, so prod and
staging never overlap (one env's prune racing the other's pull caused a containerd lease race on
2026-11-11). A host that carries its own drop-in for this can delete it after installing these files
(`systemctl cat noteapp-update@prod` to check, then `daemon-reload`).

**Both timers are required.** Prod only changes when a `vX.Y.Z` tag moves `:prod`, and the
desktop and mobile apps update themselves on release, so a prod server left behind gives
users an app that calls features their server doesn't have. CI's `verify deploy` job waits
up to 20 minutes after each publish for the server to report the new build
(`/api/health` → `version`) and fails the run if it doesn't. If it fails, check
`systemctl list-timers 'noteapp-update@*'` and `journalctl -u noteapp-update@prod`.

`docker compose up -d` recreates the container when the pulled image is new **or** the
config changed (`compose.yaml`, the override file, or `.env`). An idle run with neither
change does nothing.

**Editing config on a box with the timer running.** Every timer run is a `docker compose up -d`,
so saving `.env`, `compose.yaml` or `compose.override.yaml` recreates the container within
about a minute, whether or not the image changed. Plan for that:

- Write the file atomically: write the new content to a temp file in the same directory
  (for example `.env.new`, keeping mode 600 for `.env`), then `mv` it over the old file.
  `mv` within one directory is an atomic rename, so a run never reads a half-written file.
  An in-place edit (for example `sudoedit` writing straight to `.env`) can be read half-written
  by a run that starts during the save.
- For multi-step changes, such as a storage migration, stop the timer first so no run
  recreates the container between steps, then start it again when done:

  ```sh
  sudo systemctl stop noteapp-update@<env>.timer     # e.g. staging or prod
  # ... edit .env / override files, run the migration steps ...
  sudo systemctl start noteapp-update@<env>.timer
  ```

**Interval.** The timer runs every minute (since 2026-12-07; it was 5 minutes), so a release
(`docs/RELEASING.md`) is live about a minute after the Release workflow moves `:prod`. An idle
run is one manifest request to GHCR. On a box installed with the old 5-minute timer:

```sh
sudo cp <repo>/deploy/systemd/noteapp-update@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart noteapp-update@staging.timer noteapp-update@prod.timer
systemctl list-timers 'noteapp-update@*'    # NEXT should be under a minute away
```

## Notes
- **Cloudflare Tunnel** must allow WebSocket upgrade (`/collab/*`, `/api/events`) and **Access must be off**.
- **Backups, prod (Postgres since 2026-12-09):** the database is pg-prod CT119 (`192.168.12.188:5432`), database `productivity`, schema `notivelo`; the app reads its URL (TLS verify-full) from `/etc/notivelo/pg-prod.url`. Two copies are taken:
  - pg-prod host dumps: `/mnt/storage/proxmox-backups/pg-prod/productivity-YYYYMMDD-HHMMSS.dump`, nightly at 02:30, kept 14 days, restore-tested weekly.
  - CT115 `noteapp_backup.sh` (04:20): `pg_dump -Fc -n notivelo` plus the attachments in `files/`, archived to `/mnt/noteapp-backups/prod/daily/prod-*.tar.gz` (members `notivelo.dump` and `files/`). Retention 14 daily / 8 weekly.
  - Restore steps and the rollback-window rule: [postgres cutover runbook, Backups and restore](../docs/design/postgres-cutover-runbook.md#backups-and-restore).
- **Backups, staging (still SQLite):** the DB is `/data/noteapp.db` (WAL mode) and attachments are in `/data/files/`. Use `sqlite3 .backup` or Litestream, never a plain file copy while running.
  One way to take a consistent copy from the host: `docker compose exec app node -e "new (require('better-sqlite3'))('/data/noteapp.db').backup('/data/backup.db').then(()=>console.log('ok'))"`, then copy `backup.db` off the volume.
- **Rollback / releases:** see `docs/RELEASING.md`.

## Image pruning

The update unit prunes dangling images older than **2 h** (`docker image prune -f --filter until=2h`). `:prod` and `:staging` are moved tags, so every build leaves a dangling image (about 0.3 GB each); a week of them filled CT115. Rollback re-pulls the `:sha` tag from ghcr, so nothing needed is lost.
