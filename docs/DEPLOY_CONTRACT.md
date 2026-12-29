# Deploy contract (app ⇄ homelab)

This is the fixed interface between the code in this repo and the homelab that runs it. Either side can change independently as long as this file holds. **Changing anything here needs a note in `docs/STATUS.md`, and the homelab owner must be told.**

## Images
- Registry: `ghcr.io/devswartz/noteapp`
- `:staging` (and `:sha-<shortsha>`) is published by CI on every merge to `main`.
- `:vX.Y.Z` and `:prod` are published by the **Release** workflow, which copies the already-tested `:sha-<shortsha>` image (same digest as `:staging` at that commit; `docs/RELEASING.md`), or by CI when a `vX.Y.Z` git tag is pushed by hand. Either way `:prod` moves and `/api/health` reports the commit SHA, as before.
- The homelab polls GHCR (`noteapp-update@<env>.timer`: every minute in the template since 2026-12-07, was 5 minutes; the homelab applies it, `deploy/README.md`). Nothing in GitHub calls into the homelab.
- The package may be private; the homelab pulls using a GitHub token that has `read:packages`.
- Single image, `linux/amd64`. One container runs everything: the API, the real-time collaboration server, the static web app and the reminder worker.

## Runtime
| Item | Value |
|---|---|
| Listen port | `PORT`, default **3001** inside the container |
| Health check | `GET /api/health` → `200 {"ok":true,"version":"<git sha or tag>"}` |
| Persistent volume | **`/data`** — SQLite DB at `/data/noteapp.db`, attachments in `/data/files/` |
| WebSockets | Same origin and port: `/collab/*` (Yjs) and `/api/events` (live updates). The proxy/tunnel must allow WebSocket upgrade. |
| Run as | non-root user, UID 1000 |
| Shutdown | Handles SIGTERM: flushes open documents, then exits within 10 s |

## Environment variables
| Var | Required | Example / notes |
|---|---|---|
| `NODE_ENV` | yes | `production` |
| `PUBLIC_URL` | yes | `https://app.notiveloapp.com` (staging: `https://staging.notiveloapp.com`) |
| `REDIRECT_HOSTS` | no | Old host names of this server, comma-separated (no scheme). A browser page load (GET/HEAD of an app page) arriving on one gets a `301` to the same path on `PUBLIC_URL`; `/api`, the WebSockets, `/uploads`, `/mcp`, `/oauth`, `/.well-known` and static files keep working there, for app builds that still call the old host. Use after a domain move (`docs/DOMAIN_MOVE.md`). |
| `FLOW_HOST` | no | Host name for Notivelo Flow (e.g. `flow.notiveloapp.com`; no scheme). A browser page load arriving on it gets a `302` to `PUBLIC_URL/flow/<path>` (Flow is the `/flow` route of the web app, so sign-in is shared); `/api`, the WebSockets, `/mcp` and static files keep working there. Unset = no redirect (`/flow` works on the app host regardless). Needs a tunnel ingress for the host pointing at the same service as the app host, Access off (`server/flowHost.ts`, `docs/flow/DESIGN.md` §8). |
| `DATA_DIR` | no | default `/data` |
| `APP_NAME` | no | Product name, default `Notivelo` (`shared/config.ts`). At run time it names the server's side: emails, the MCP server's name and title, the public page footer, the OAuth User-Agent. The web bundle takes it at build time (`APP_NAME=… npm run build`, passed on as `VITE_APP_NAME`), as do the page title and the desktop app's product name. |
| `JWT_SECRET` | yes | 64+ random bytes, different per environment |
| `SMTP_HOST` | yes for email | `email-smtp.<region>.amazonaws.com` (AWS SES SMTP interface) |
| `SMTP_PORT` | no | `587` (STARTTLS) |
| `SMTP_USER` / `SMTP_PASS` | yes for email | SES SMTP credentials (from an IAM user limited to `ses:SendRawEmail`) |
| `MAIL_FROM` | yes for email | `Notivelo <no-reply@notiveloapp.com>` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | yes for web push | generate once per environment: `npx web-push generate-vapid-keys` |
| `VAPID_SUBJECT` | yes for web push | `mailto:<admin address>` |
| `SEED_DEMO` | no | `1` on staging only: loads demo content on an empty DB |
| `SIGNUP_MODE` | no | `invite` (default in production): only people with a pending invite can create an account, plus bootstrap (the first account, or an email in `ADMIN_EMAILS`). `open`: anyone can sign up, and **needs working SMTP**: a new account must confirm its email (a link sent to `PUBLIC_URL/verify-email`) before it can use the app, and pending workspace invites for that address are applied only at confirmation. The very first account is confirmed automatically, unless its address is in `ADMIN_EMAILS`: those always confirm by email. **Without `SMTP_HOST` nothing can be sent, so every new account is treated as confirmed**; don't run `open` in production without SMTP. Accounts that existed before email verification (migration 012) count as confirmed |
| `ADMIN_EMAILS` | yes (staging + prod) | comma-separated instance admins (`/api/admin/stats`); they can always sign up, even in `invite` mode, but are admins only once their email is confirmed (needs working SMTP; without SMTP every account counts as confirmed). They also receive the in-app **Send feedback** emails (`POST /api/feedback`; needs SMTP, see below; with no SMTP or no admins the feedback is only logged as a JSON line with `"event":"feedback"`). **Set it before the first sign-up**: if it's unset, the first account ever created becomes the admin. |
| `OAUTH_KNOWN_CLIENTS` | no | JSON list of AI clients Notivelo's own consent page shows as verified: `[{"name":"ChatGPT (OpenAI)","hosts":["chatgpt.com"],"paths":["/connector_platform_oauth_redirect"]}]`. A client is verified only if every registered redirect URI is https on one of the exact hosts and exact paths of one entry. Unset = defaults (ChatGPT, Claude, Gemini Enterprise, Microsoft 365 Copilot); `[]` = nothing verified |
| `UNVERIFIED_ACCOUNT_DAYS` | no | days an account may stay unconfirmed before the housekeeping job deletes it (default `7`, minimum `1`). Accounts in `ADMIN_EMAILS` and every confirmed account are never deleted |
| `PURGE_DELETES_FILES` | no | Kill switch for "Delete forever also removes the page's files" (docs/design/delete-forever-files.md). Default on. `0`: "Delete forever" and "Empty Trash" keep every file record and stored object, as before the feature (one difference: a file already marked for a later decision, see the end of this entry). Read at each deletion. On is `1`/`true`/`on`/`yes`; any other non-empty value is off (an unknown one with a warning), also in quotes. The values in force are logged once at start (`trash: file deletion settings`). Also read each time the "decide again" job runs (shortly after start and then hourly, less often after a search that ran out of time: 2 h, 4 h, … at most 24 h; it decides files whose decision was lost to a failed search or a server stop): while off, the job does nothing: files marked earlier wait, nothing of them is deleted, and each stays closed to its uploader (open only through a page that shows it) until the switch is on again and the job has decided it. |
| `TRASH_EXPIRY_DELETES_FILES` | no | Default off. `1`: the daily job that purges the Trash after 60 days also removes the files of the pages it deletes, by the same rule (kept if anything else uses them). Off: those pages go and their files stay. No effect while `PURGE_DELETES_FILES=0`. Only `1`/`true`/`on`/`yes` switch it on; any other value, such as `disabled` or `never`, is off. Also read each time the "decide again" job runs: while off, files that the 60-day removal marked while it was on are released and stay stored. |
| `PURGE_FILES_WARN` | no | Default `20`. A deletion that removes at least this many files logs a `warn` line `trash: many files removed` (counts only); below it, an `info` line `trash: files removed`. Nothing is stopped. |
| `PURGE_FILES_SEARCH_MS` | no | Default `30000`. The longest one deletion may spend looking for other uses of its files (the collection of kept files and the search together); past it the files are kept, the pages still go, and `trash: file search failed, files kept` (or `trash: looking for kept files took too long, files kept`) is logged as `warn`. On Postgres it is also the statement timeout of the search's statements (never above the connection's own), so a single slow statement ends too. A deletion or job run whose looking for uses takes more than one second logs `files: looking for uses of files held the database connection for long` (`warn`, with `ms`): when that line appears regularly, the database has outgrown one search per deletion (design doc, section 8). |
| `PURGE_FILES_SEARCH` | no | How that search reads the database. Default `auto`: on Postgres the database returns only the rows that contain one of the file ids while few ids are looked for, and every row is read otherwise; on SQLite every row is read. `filter` / `read` force one of the two. `old` is the search as it was before this setting existed (every document read, page by page): the switch back if the new one misbehaves, also when the collection of kept files (not only the search) fails on the database: with `old` neither uses the new statements. The result is the same on every value; only the time differs. Read at each deletion; the value in force is in the `trash: file deletion settings` line at start (`search`). An unknown value is `auto`, with a warning. |
| `METRICS_API` / `METRICS_CLIENT_IDS` / `METRICS_AUDIENCE` | no | `GET /api/admin/metrics` for the Stavro admin app (docs/api/admin-metrics.md). Off unless `METRICS_API=on` and the core is configured (`CORE_ISSUER`). Accepts only a core `client_credentials` token with scope `notivelo:metrics.read` and `aud` = `METRICS_AUDIENCE` (default `OIDC_AUDIENCE`); `METRICS_CLIENT_IDS` optionally limits the client ids (comma-separated, e.g. `stavro-admin-metrics`). Never a user or session |
| `LOG_LEVEL` | no | `debug` / `info` / `warn` / `error`; default `info` in production. Logs are one JSON object per line on stdout/stderr. Browser error reports appear as `warn` lines with `"event":"client_error"` (stderr); see ARCHITECTURE.md. |
| `TRUST_PROXY_HEADER` | yes (staging + prod) | `cf`: read the client IP from `CF-Connecting-IP` for rate limiting. **Only set this when the app port is reachable solely through cloudflared**; otherwise clients could forge their IP. Default off. |
| `ACCESS_TOKEN_TTL_S` | no | access-token lifetime; production clamps it to 60–3600 s (default 900). Leave unset. |
| `APNS_KEY_ID` / `APNS_TEAM_ID` / `APNS_BUNDLE_ID` / `APNS_PRIVATE_KEY` / `APNS_ENV` | for iOS push | APNs token auth (`.p8` key contents in `APNS_PRIVATE_KEY`; `APNS_ENV` = `production` or `sandbox`). Optional until the iOS app ships. |
| `FCM_SERVICE_ACCOUNT_JSON` | for Android push | Firebase service-account JSON (one line). Optional until the Android app ships. |
| `ANDROID_CERT_SHA256` | for Android app links | SHA-256 fingerprint(s) of the Android signing certificate(s), comma-separated. Served in `/.well-known/assetlinks.json` (404 until set). `APNS_TEAM_ID` likewise drives `/.well-known/apple-app-site-association`. See `docs/MOBILE.md`. |
| `MS_CLIENT_ID` / `MS_CLIENT_SECRET` | for OneNote import | Application (client) ID and a client secret of the Microsoft Entra app registration used by **Import from OneNote** (#117). Supported accounts: personal **and** work/school (the app uses the `common` authority). Redirect URI (platform *Web*), exactly **`${PUBLIC_URL}/api/import/onenote/callback`**: `https://app.notiveloapp.com/api/import/onenote/callback` and `https://staging.notiveloapp.com/api/import/onenote/callback`. Delegated Microsoft Graph permissions: `Notes.Read`, `offline_access`, `User.Read`. **If either is unset the feature is hidden** (no UI; every `/api/import/onenote/*` route answers 404). The secret is a credential: keep it in the homelab `.env` only, and renew it in Entra before it expires. |

If email or push settings are missing, the app still starts and logs a warning; reminders through that channel are skipped. `MAIL_FROM` must be a sender the SMTP provider has verified: confirmation emails, invites and password resets all use it.

`E2E_TEST_HOOKS` is a test-only variable used by the e2e suite and is **ignored when `NODE_ENV=production`**. Never set it on a real environment.

## Hostnames
- Production: `app.notiveloapp.com`
- Staging: `staging.notiveloapp.com`
- Flow (optional, `FLOW_HOST`): `flow.notiveloapp.com` (staging: `flow-staging.notiveloapp.com`), same container as the app host; it only redirects page loads to `/flow`.
- Both go through a Cloudflare Tunnel. **The app's port must not be reachable any other way** (bind it to localhost or the Docker network, or publish it only to the cloudflared host behind a host firewall; never open to the LAN or internet), because rate limiting trusts `CF-Connecting-IP` when `TRUST_PROXY_HEADER=cf`.
- **Cloudflare Access must be off**, because the desktop and mobile apps call the API directly; the app does its own auth.

## Request size and rate limits
- **Uploads through the tunnel:** Cloudflare's free plan rejects request bodies over **100 MB**, so the app's own largest body (workspace import, `POST /api/workspaces/import`) is capped at exactly that; a larger `Content-Length` gets 413 before the body is read. Attachments are capped at 25 MB and JSON bodies at 512 KB.
- **Workspace import/export** hold a whole archive in memory (import: the upload plus up to **300 MB** unpacked). To keep a small box safe with open sign-up: **one import at a time** server-wide, **3 imports an hour per user** and **10 an hour** server-wide, **6 exports an hour per user**. Refused requests get 429 with `Retry-After`. Plan for ~500 MB of headroom over normal use for a running import.
- **OneNote import** runs as a background job with **its own slot: one OneNote import at a time** server-wide (so it never blocks a workspace import, and the other way round), and counts toward the same hourly limits (3 an hour per user, 10 server-wide). A job stops after **30 minutes** (keeping what it imported) and can be cancelled. Files: 25 MB each, **300 MB per job**, **1 GB per user per 24 hours**; at most 5 000 pages and 500 sections a job; each page's HTML at most 1 MB. Plan for ~300 MB of extra disk per running import, as for workspace import. It calls `login.microsoftonline.com` and `graph.microsoft.com` over HTTPS (30 s timeout per request), so outbound access to both is needed.
- These and the auth rate limits (`server/ratelimit.ts`) are in-memory, per process, and reset on restart. `RATE_LIMIT=off` disables them all: **for local testing only, never on a real environment**.

## Backups
- **Prod** runs on Postgres (the production database host, database `<database>`, schema `notivelo`, since 2026-12-09). Two backups: the database host dump (nightly, `<db-backup-dir>/`, kept 14 days) and the app container's `noteapp_backup.sh` (`pg_dump -Fc -n notivelo` plus `files/`, `<backup-dir>/prod/daily/`, kept 14 daily / 8 weekly). Restore steps: `docs/design/postgres-cutover-runbook.md`, *Backups and restore*.
- **Staging** still runs on SQLite. Its DB is backed up with `sqlite3 .backup` or Litestream (never by copying the file while the app is running), together with `/data/files/`, to a destination off the box.
