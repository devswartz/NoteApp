# MCP gateway (D′): staging end-to-end test, 2026-12-16

Tested against **https://staging.notiveloapp.com** (health `version: e878d11`), core **https://id-staging.notiveloapp.com**,
client `notivelo-mcp-gateway-staging`, with the synthetic fixture **suite-e2e-stg-1** only. Run from the Work PC with
headless Playwright and plain `fetch`, 03:56–04:18Z; follow-up rows 17–21 (with UPB on CT129 and the staging core) 04:22–04:47Z. Nothing on main, in the server env or on prod was changed.
Scripts and screenshots: `.verify/gateway-e2e/` (tokens and the browser session stayed in the git-ignored
`.verify/gateway-e2e/.secrets/`; no token, RT, password or connect ticket appears in this report).

How it was driven:
- **Sign-in:** Notivelo `/login` → "Sign in with Notivelo account" → core login form (password piped from the vault into
  the script's environment, never printed).
- **Gateway connect:** `POST /api/mcp-gateway/start` (from the signed-in page, with CSRF), open the link, core consent,
  `Allow`.
- **MCP client:** a test client registered with DCR on Notivelo's own AS (`/oauth/register`, loopback redirect), auth
  code + PKCE, consent `Allow`, token `notes:read notes:write`. Then JSON-RPC to `https://staging.notiveloapp.com/mcp`.

## Results

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Gateway on; `GET /api/mcp-gateway` before connecting | **PASS** | 200 `{"enabled":true,"connected":false,"apps":{},…,"available":[docs,sheets,slides,files]}` |
| 2 | `tools/list` before connecting: Notivelo tools + `connect_suite_apps`, no suite tools; `docs_create` by name says "isn't connected" + link | **PASS** | 40 tools, 0 `docs_/sheets_/slides_/files_`, `connect_suite_apps` present. `docs_create` → `isError`, "Docs isn't connected to this connector yet. Ask the user to open this link … /api/mcp-gateway/authorize?ticket=<redacted>" |
| 3 | Core consent covers the four apps with Read / Read-and-edit each | **PASS** | `/auth` 303 → `/interaction/…` with radio groups `access:https://{docs,sheets,slides,files}-staging.notiveloapp.com/mcp`, all defaulting to `write`. Screenshot `04-core-consent.png`, `05-connect1-consent.png` |
| 4 | Connect with Sheets lowered to Read → callback "Connected", status `connected:true` | **PASS** | callback 200 "Connected. Your AI app can now use…"; `GET /api/mcp-gateway` → `connected:true`. Core `/account/apps` shows "Docs: read and edit · Files (staging): read and edit · Sheets: read · Slides: read and edit" (`10a-…png`) |
| 5 | `tools/list` after connect: write+read for granted apps, Sheets read-only | **PASS** | 114 tools: docs 17 (8 write), sheets 8 (all `readOnlyHint`), slides 30, files 19. Tool names are the apps' own: `docs_create_document`, `sheets_read_range`, `sheets_create_workbook`, `slides_create` |
| 6 | One tool per app works through the gateway (token refresh per app) | **PASS** | `docs_/sheets_/slides_/files_list_workspaces` all 200, `isError:false`, each lists the core orgs `01a27112-…` (Personal) and `01a27a4a-…`. After the calls `apps` = `{docs,sheets,files,slides: write}` (one refresh per app recorded) |
| 7 | Sheets write tool called by name with a read-only grant → "read-only access" | **FAIL (minor)** | `sheets_create_workbook` / `sheets_write_range` → `isError`, "Sheets has no tool called sheets_write_range. List the tools again to see what's available." The expected "The user allowed Sheets read-only access … reconnect" message never shows, because the **Sheets app itself leaves write tools out of `tools/list` for a `sheets:read` token**, so the gateway's `read_only_grant` branch (`server/mcpGateway/tools.ts:215`) is unreachable. No data risk (the write is refused); only the guidance is worse. **Side: Notivelo gateway** (when the app doesn't list the tool and the grant is read, answer with the read-only message + connect link) |
| 8 | Stale tool list after re-consenting with more access | **FAIL** | After reconnecting with Sheets = Read and edit at 04:01:35Z, status showed `sheets:"write"`, but `tools/list` at 04:01:47Z still showed only Sheets' 8 read tools, and `sheets_create_workbook` would answer "no tool called". It healed at 04:05:07Z (26 tools) when the 5-min cache expired. Cause: `lists` in `server/mcpGateway/tools.ts` is keyed by **app only**, and the app's list depends on the token's scope. So the first caller's list (read-only or write) is reused for **every user** for 5 min. A write user can lose the write tools for up to 5 min after any read-only user lists them. **Side: Notivelo gateway** (key the cache by `(app, access)`, or drop that app's entry on connect) |
| 9 | Parallel refreshes are serialized; RT rotation; no revoke cascade (`refreshParallelPolicy: revoke`) | **PASS** | Fresh connect (only docs primed), then 8 concurrent `tools/call` (2 × each app) → 8/8 ok in 0.3–0.6 s; `refreshedAt` 04:01:35 → 04:01:39Z, all four apps `write`; a second round 4/4 ok. An unserialized double refresh would have revoked the grant at the core (next call `invalid_grant`, grant row dropped); that did not happen. The first `tools/list` (which refreshes apps with `Promise.all`) also passed |
| 10 | Refresh after the access tokens expire (> 15 min) | **PASS** | 04:16:43Z (15 min after the last refresh): 8 concurrent calls → 8/8 ok; `refreshedAt` 04:01:39 → 04:16:44Z; another round 4/4 ok. So every app refreshed once more on a rotated RT with no `invalid_grant` |
| 11 | Write cap 60/min per (sub, app) | **PASS** | 62 quick `docs_rename_document` calls with a non-existent doc id (no data touched): calls 1–60 reached the app (`Error (not_found)`), and call 61 returned "Too many changes in Docs in a short time. Try again in 55 seconds." (5.6 s total). The cap is per app: `slides_rename_deck` straight afterwards reached Slides (`validation_failed` from the app, not the cap) |
| 12 | Resource outside the four is refused, **at the gateway** | **PASS** | `tools/call` `lists_list_lists`, `notivelo_list_pages`, `mail_send`, `docsx_list` → `MCP error -32602: Tool … not found` (no proxying) |
| 13 | Resource outside the four is refused, **at the core** (gateway client asking `/auth` for docs + another resource) | **PASS** | `/auth` 303 → callback `error=invalid_target&error_description=a connector may request connector resources only` for `https://staging.notiveloapp.com/mcp`, `https://app.notiveloapp.com/mcp`, `https://lists-staging.notiveloapp.com/mcp` and `https://evil.example/mcp`. No consent shown. (Control with docs only: code issued. Notivelo's callback answered **400 "This link could not be verified"** for the forged `state`, so a code that Notivelo did not start is never exchanged) |
| 14 | Notivelo Disconnect (`DELETE /api/mcp-gateway`) calls `/token/revocation`, then tools fail cleanly | **PASS** | `DELETE` → 200 `{"disconnected":true}` (349 ms); status `connected:false`. Core `/account/apps` went from listing "Notivelo AI connector" to "No AI app is connected" (`10a`/`10b` screenshots). Notivelo has no other way to destroy the core grant, so the revocation call happened. Afterwards all four `*_list_workspaces` → `isError` "X isn't connected to this connector yet … <connect link>"; `tools/list` shows 0 suite tools |
| 15 | Kill switch: core `/account/apps` Disconnect | **PASS** (within the 900 s contract) | Fresh connect, then Disconnect on the core page at 04:17:09Z. Right after: `docs_list_workspaces` (cached access token) **still served**. `sheets_list_workspaces` (needs a refresh) → "The connection to Sheets has expired or was revoked … <link>". The grant was then dropped: status `connected:false`, and slides, files and docs → "isn't connected … <link>". Notes: the cached Docs token still worked about 1 s after the core revoke (allowed by the ≤ 900 s design, but the apps did not act on `connector.grant_revoked` at once: **Suite/Core** if immediate cut-off is wanted). Later calls say "isn't connected" rather than design step 9's "expired or was revoked" (cosmetic, **Notivelo gateway**) |
| 16 | Demo through Notivelo `/mcp`: docs_create → sheets_read → slides_create → sheets_create, `workspace` = core org id from `list_workspaces.core_org_id` | **PASS** | `list_workspaces` returns `core_org_id: "01a27112-a0c5-7709-8880-c5d52171b818"` (used as `workspace`). `docs_create_document` → `{id: ef67a63a-…, title, version}`. `sheets_read_range` on the 4 existing fixture workbooks → app answer `Error (not_found): This workbook has no sheets.` (the fixtures are empty, not a gateway fault). `slides_create` → `{deck:{id:c4dd75c1-…}, slides:[3], version, link:{path:"/x/slides/#/doc/c4dd75c1-…", workspace:"01a27112-…"}}`. `sheets_create_workbook` (sheet "Data", 3×2 values) → `{workbook:{id:e8095552-…}, sheets:[…]}`, then `sheets_read_range A1:B3` on it → the values, wrapped in the app's untrusted-data fence |
| 17 | Audit line with `trace_id` | **PARTIAL** (UPB) | The gateway logs `mcp gateway call` with `trace_id` and sends `X-Trace-Id` (`server/mcpGateway/tools.ts`). UPB found that **Sheets ignores `X-Trace-Id`**, so a gateway call can't be matched to the Sheets log line by trace id. Not checked here for Docs/Slides/Files |
| 18 | Each app refuses another app's token (direct, LAN) | **PASS** (UPB, run on the LAN) | 12 of 12 cross-app pairs → `401 invalid_token`; each app → 200 with its own token. (From the Work PC the LAN hop times out and the public `<app>-staging` hosts answer 404, as they should) |
| 19 | Direct `403 insufficient_scope` from Sheets with a read token | **PASS** (UPB) | A `sheets:read` token on a Sheets write tool → `403 insufficient_scope` |
| 20a | `core-admin connectors block --client notivelo-mcp-gateway-staging` (block 04:23:19.191Z, grantsRevoked=3) | **PASS** | 04:23:49Z: Docs and Sheets still answered from cached access tokens; Slides answered "The connection to Slides has expired or was revoked" + connect link (its refresh got `invalid_grant`, gateway dropped the grant); Files "isn't connected yet" + link; status `connected:false`. From 04:23:57Z all 4 "isn't connected yet" + link. Reconnect while blocked refused at core `/auth`: "Not available – Connections for this app are switched off at the moment (access_denied)" (`b1-reconnect-blocked-consent.png`). Core log: `client_blocked` route=token 04:23:50Z, route=auth 04:24:01Z. Log: `block-log.txt` |
| 20b | Unblock (04:24:48.766Z) + reconnect | **PASS** | First reconnect attempt 04:24:48Z → connected 04:24:54Z; all 4 apps answered at 04:25:01Z (`unblock-log.txt`). Grants do not come back by themselves: a reconnect is needed, as expected |
| 20c | `CORE_CONNECTORS=off` (core recreated, listening 04:25:18.215Z) | **PASS** (≤ 900 s) | Grants are not revoked by `off`, so cached access tokens kept working until 04:38:53Z. First refresh at 04:39:27Z refused: "The connection to Docs has expired or was revoked" + link; grant dropped; the other apps "isn't connected yet" + link; status `connected:false`. Cut-off 849 s after `off`. Reconnect during `off` refused with the same "Not available … (access_denied)" page (`off-reconnect-consent.png`). Log: `off-log.txt` |
| 20d | Back to open (04:41:08.240Z) + reconnect | **PASS** | Reconnected 04:41:51Z (core skipped consent: the user's consent still stands); all 4 apps answered at 04:42:23Z (`on-log.txt`) |
| 20e | Account disable (throwaway account) | **PENDING** | I can't self-sign-up on id-staging: `/signup` needs an e-mailed code plus Cloudflare Turnstile, and there is no test inbox (`20-signup-form.png`). UPB is creating a pre-verified throwaway on `@rehearsal.notiveloapp.com`. Its vault entry waits for Devon to unlock the vault on CT105. Then: connect it, disable or delete it, and expect tools to fail with a connect link and status `connected:false` |
| 21a | RT replay revokes the grant | **PASS** | UPB ran `.verify/gateway-e2e/upb-rt-replay.ts` in the Notivelo staging container (steps: `UPB-RT-REPLAY.md`; it unseals the current RT in memory, waits for rotation, then replays the old RT once with the gateway's client assertion). Fresh connect 04:45:22Z (only Docs primed). Script: 04:45:37.979Z grant found, waiting. 04:46:18Z: `sheets_list_workspaces` OK (rotation); script 04:46:19.022Z rotated, replaying the old RT once. 04:46:40Z: `slides_list_workspaces` → "The connection to Slides has expired or was revoked" + connect link; Docs/Sheets/Files → "isn't connected yet" + link; status `connected:false` (`replay-log.txt`). Replay answer from the core 04:46:19.304Z: `400 invalid_grant`. The core log has no `refresh_token` events (see Failures 4), so the grant revocation is shown only by the gateway's behaviour above |
| 21b | Notivelo container restart with a live grant | **PASS** | UPB restarted noteapp-staging at 04:44:19.699Z (healthy 04:44:26Z); the grant row survived (all 4 apps write). 04:45:09Z: `tools/list` through `/mcp` gave the same gateway tools as before (17 docs, 26 sheets, 30 slides, 19 files), all 4 `*_list_workspaces` OK, `refreshedAt` 04:45:09Z (refreshes after restart worked; the in-memory token cache was empty) (`restart-log.txt`). Not tested: a restart in the middle of a refresh |

## Failures and who should fix them
1. **Stale per-app tool list (row 8). Side: Notivelo gateway.** `server/mcpGateway/tools.ts` `lists` is a
   `Map<appId, …>` filled from whichever user's token listed the app first. The Suite apps filter `tools/list` by
   the token's scope, so the cached list is wrong for users with more access. That is visible for 5 min after any
   read-only user calls the app (and right after a user re-consents from Read to Read and edit). Exact symptom:
   `sheets_create_workbook` → `{"isError":true,"content":[{"type":"text","text":"Sheets has no tool called sheets_create_workbook. List the tools again to see what's available."}]}`
   while `GET /api/mcp-gateway` says `"sheets":"write"`. Fix: key the cache by `(app, access)` (Read vs Read and
   edit lists), or let the app list everything and filter in the gateway only.
2. **Read-only message unreachable (row 7). Side: Notivelo gateway** (adapting to Suite behaviour). With a read grant
   the app's list has no write tools, so a write tool called by name gets "has no tool called …" and no connect link.
   Fix: when the tool is unknown and the grant for that app is `read`, answer the read-only message with a connect link.
3. **Small items.** After a core-side revoke, the first refresh says "expired or was revoked". Every later call says
   "isn't connected yet", because the grant row is gone (Notivelo gateway, cosmetic). A cached access token keeps
   working after `/account/apps` Disconnect until it expires (≤ 900 s, as designed). For an immediate cut-off the apps
   must act on `connector.grant_revoked` (Suite/Core).

4. **Follow-up findings (rows 17–21).**
   - **Core logging gap. Side: Core (Church Platform).** The staging core logs no `refresh_token` grant events at all:
     no refreshes, no rotations, no replay detection or grant revocation. Consent and `client_credentials` events do
     appear. Without them, a replay-triggered revocation can't be audited on the core side.
   - **Sheets ignores `X-Trace-Id`. Side: Suite (Sheets).** Gateway calls can't be matched to Sheets log lines by
     `trace_id` (row 17).
   - **Cosmetic. Side: Core.** A reconnect while the client is blocked or `off` lands on an unstyled HTML page,
     "Not available – Connections for this app are switched off at the moment (access_denied)". The page is
     correct, but plain.
   - **As designed, worth knowing.** `connectors block` revokes grants, but cached access tokens keep working until
     the gateway's next refresh. That happens at once for an app that wasn't primed, and at most 840 s later
     otherwise. `connectors off` doesn't revoke grants. The cut-off came at the first refresh, 849 s after `off`.
     Either way the gateway then drops the grant. After unblock or on, the user has to reconnect; consent is skipped
     if it still stands.

No Core faults in the OAuth behaviour itself were found. The core's consent screen, multi-resource grant, per-resource refresh, rotation under
`revoke` policy, `invalid_target` for foreign resources and `/token/revocation` all behaved as in the D′ spec.

## Notes for the record
- Demo tool names differ from the brief's shorthand: `docs_create` → `docs_create_document`, `sheets_read` →
  `sheets_read_range`, `sheets_create` → `sheets_create_workbook`; `slides_create` is as named.
- Core consent: the client still shows as "Notivelo AI connector **(unverified)**". Add `staging.notiveloapp.com` to
  `CORE_CONNECTOR_VERIFIED` if that matters for staging (spec §4).
- Re-authorizing with an existing consent skips the consent screen and redirects straight to the callback with a code.
  This is standard, but the "lower Sheets to Read" step needs a fresh grant (Disconnect first), as done here.
- Cleanup (synthetic account only): the doc `ef67a63a-…` was trashed with `docs_move_to_trash`, the workbook
  `e8095552-…` with `sheets_trash_workbook`, and the deck `c4dd75c1-…` in the Slides web UI (no MCP tool trashes a
  deck; `17-slides-after-trash.png`). End state: the gateway is disconnected for suite-e2e-stg-1, and the test DCR
  client's Notivelo token was revoked. After the follow-up, the fixture is disconnected again: the replay revoked its
  grant. UPB removed the replay script from the container.
