# Session verify: the contract for the suite's per-app BFFs

Combined-app plan, Phase 1, step N6 (with the CSRF rules from N7). This is for Suite S2, the shared-session mode.
Code: `server/identity/sessionVerify.ts` and `server/routes/sessionVerify.ts`. Tests: `tests/session-verify-csrf.test.ts`.

## Setting

Phase 1 skips N5. Each suite app's BFF runs on the same origin as Notivelo, behind the Cloudflare path route
`https://app.notiveloapp.com/x/<app>/*` (Files: `/x/files/*`). Notivelo's web session cookie stays host-only:

| | Production (https) | Dev and tests (http) |
|---|---|---|
| Session cookie | `__Host-nv_session` (HttpOnly, Secure, Path=/, SameSite=Lax) | `nv_session` |
| CSRF cookie | `__Host-nv_csrf` (readable by scripts, Secure, Path=/, SameSite=Strict) | `nv_csrf` |

Both cookies are host-only and have Path=/, so the browser sends them to `/x/files/*` too. A BFF can't read the
session; it only forwards the opaque cookie value to Notivelo, which says who it belongs to.

## Request

```
POST https://app.notiveloapp.com/api/internal/session/verify
Authorization: Bearer <core access token>
Content-Type: application/json

{ "session": "<value of the __Host-nv_session cookie>", "csrf": "<X-CSRF-Token header of the browser request>" }
```

- `session` (required): the raw cookie value, as the BFF got it from the browser. Send the value, not the session id;
  BFFs never see session ids. Values longer than 200 characters are inactive.
- `csrf` (optional): send it on browser writes (POST, PUT, PATCH, DELETE). The answer then includes `csrf_valid`
  (see CSRF below). Leave it out on reads.
- The call is server to server. Call Notivelo's origin directly, e.g. over the internal network, rather than going
  back out through Cloudflare. The `Host` header doesn't matter.

### The caller's token

It is a core `client_credentials` access token for the BFF's own core client. Notivelo checks it the same way as the
metrics token:

| Claim or header | Requirement |
|---|---|
| Signature | Signed by the core (JWKS from discovery), with an alg from the allow-list |
| `iss` | The core issuer |
| JWT header `typ` | `at+jwt` |
| `aud` | Exactly `SESSION_VERIFY_AUDIENCE`, which defaults to `OIDC_AUDIENCE`, itself defaulting to `<PUBLIC_URL>/api` (prod `https://app.notiveloapp.com/api`, staging `https://staging.notiveloapp.com/api`) |
| `sub` | Equal to `client_id`: a client, not a person. There is no `sid` |
| `scope` | Includes `notivelo:session.verify` |
| `client_id` | Listed in `SESSION_VERIFY_CLIENT_IDS` on the Notivelo server |
| `exp` / `nbf` | Valid, with 60 s skew allowed |

Server config:

- `SESSION_VERIFY_CLIENT_IDS`: a comma-separated allow-list, e.g. `suite-files-bff`. When it is empty or unset the
  route is off and answers 404.
- `SESSION_VERIFY_AUDIENCE`: optional.

The route also needs the core configured (`OIDC_ISSUER`) and OIDC honoured.

User tokens are refused, and so are our own HS256 tokens and cookies. A BFF never acts as the user here; it only
learns who the user is.

## Response

These are always JSON with `Cache-Control: no-store`.

### 200, a live session

```json
{
  "active": true,
  "session_id": "6f0c…",
  "sub": "core-account-uuid",
  "sid": "core-sign-in-id-or-null",
  "user": { "id": "notivelo-user-id", "name": "Ada Lovelace", "email": "ada@example.org", "email_verified": true },
  "auth_time": 1765800000,
  "acr": null,
  "amr": ["pwd"],
  "expires_at": "2027-03-15T10:00:00.000Z",
  "workspaces": [
    { "id": "org-uuid", "org_id": "org-uuid", "workspace_id": "notivelo-ws-id", "name": "St Mary's", "role": "admin", "kind": "team", "status": "active" }
  ],
  "default_org_id": "org-uuid",
  "csrf_valid": true,
  "cache_ttl_s": 30
}
```

- `sub`: the core account. Use it as the user key across suite apps. `user.id` is Notivelo's own id.
- `sid`: the core sign-in, the same `sid` that back-channel logout tokens carry. It is null when the core gave none.
- `auth_time`: seconds. It is the time of the last real authentication, which a token refresh does not move forward.
  Use it for step-up checks. `acr` and `amr` come from the sign-in.
- `expires_at`: when the web session ends at the latest (sliding, 90 days). It can end earlier; see Logout.
- `workspaces`: the user's workspaces that have a core org, oldest first. Phase 1 exposes core org ids only.
  - `id` always equals `org_id`, which is a core org UUID. It is the value a module gets as `ModuleProps.workspaceId`
    (`src/modules/contract.ts`), so key your data on it.
  - Workspaces without a core org (e.g. on a server still in local mode) are left out. The Notivelo module host
    doesn't mount modules in such workspaces either; it shows "not available in this workspace yet".
  - `workspace_id` is Notivelo's own id, for reference only.
  - `role` is one of `owner`, `admin`, `member` or `viewer`.
  - `kind` is `"personal"` or `"team"`: the org kind the core reported, kept in Notivelo's org map. A personal org has
    one member, so its data is the user's alone: erase it on `account.deleted`. A map with no stored kind (older
    rows) counts as `"team"`, the same default Notivelo's own API uses, so unknown never leads to erasing.
  - `status` is `"active"` or `"closing"`. `"closing"` means the org is closing or already closed: treat it as
    read-only. It comes from the locally cached org status (kept current by core webhooks and sync), with no call to
    the core. Other core states (suspended, uninstalled) are not exposed: the user has no access then and the
    workspace is typically not listed. Treat an unknown extra value as `"active"`; ignore fields you don't know.
  - Both fields were added later and are additive; a BFF talking to an older Notivelo may not see them.
- `default_org_id`: the core org of the user's default Notivelo workspace (where new notebooks and tasks land). It is
  null when that workspace has no core org, and then it is never one of the excluded ids.
  - **Current workspace.** Notivelo keeps no server-side "current" or last-used workspace; the current one is the
    `/w/:wsId` of the page. The module gets it as `ModuleProps.workspaceId` and must send it with each request to its
    BFF (in the path, e.g. `/x/files/api/orgs/<org-id>/…`, or in a header).
  - The BFF picks the workspace from the request and checks it against `workspaces[]`. Refuse with 403 or 404 when it
    isn't listed.
  - Use `default_org_id` only as a fallback for requests that name no workspace.
- `csrf_valid`: present only when the request carried `csrf`.
- `cache_ttl_s`: the longest time you may reuse this answer (30).

### 200, no session

```json
{ "active": false }
```

This answer means the cookie value is unknown, malformed, expired, signed out, revoked by the core, or its refresh was
refused. Treat the browser as signed out: answer 401 and let the shell send the user to `/login`. This is a normal
answer, not an error (RFC 7662 style).

#### Local sign-ins after the cutover (AUTH_MODE=oidc)

Browsers that signed in with a password before the cutover kept refreshing their local token and so had no session
cookie: verify answered `active: false` for them, while Notivelo itself (bearer token) still worked. They are now moved
onto the cookie session:

- `POST /api/auth/refresh` from a browser (client kind `web`, server/clientKind.ts) in AUTH_MODE=oidc answers as before
  plus `"migrate": "oidc"`. Native apps (`User-Agent: notivelo-core/…`), Capacitor and the old Tauri shells never get it.
- The web app (`src/api.ts` `migrateToWebSession`) then goes to `/api/auth/oidc/login?silent=1&return=<this page>` at a
  safe moment: app start, or when a module reports a 401 (`onSessionExpired`), after its writes have settled. The core is
  asked with `prompt=none`; when it needs the user, the normal core sign-in follows for the same page. Back on the page, a
  refresh finds the cookie session (`GET /api/me` with the cookie), switches to it and ends the local sign-in.
- Guards against loops (`src/lib/authMigration.ts`): app start tries at most every 10 minutes and 3 times a day; a
  module's 401 at most once a minute. If the core sign-in gives another account, the tab keeps its local sign-in.
- The suites' own Sign in link, `/api/auth/oidc/login?return=/x/<app>/`, ends on that path with the session cookie.

So a BFF keeps answering 401 on `active: false`; the shell does the rest.

### Errors (about the caller, never the browser)

| Status | `code` | Meaning |
|---|---|---|
| 401 + `WWW-Authenticate: Bearer error="invalid_token"` | `invalid_token` | No token, not a core JWT, bad signature, wrong `aud`/`iss`/`typ`, expired, or a user token |
| 403 + `WWW-Authenticate: …insufficient_scope, scope="notivelo:session.verify"` | `insufficient_scope` | The scope is missing |
| 403 | `client_not_allowed` | The token is valid but its `client_id` isn't in `SESSION_VERIFY_CLIENT_IDS` |
| 404 | none (`{"error":"Not found"}`) | The route is off on this server (`SESSION_VERIFY_CLIENT_IDS` empty). This is checked before the token, so every caller gets it |
| 5xx | none | Notivelo is down. Fail closed: refuse the browser request (503) and don't serve from a stale cache |

Error bodies look like `{ "error": "<text>", "code": "<code>" }`.

The statuses are fixed: an unlisted client always gets 403 `client_not_allowed`, never 404. 404 means only "the route
is off". A BFF must fail closed on every non-200 answer and on anything it can't parse: refuse the browser request
(401/403 → 503, since it is a configuration error on our side) and never treat it as signed in.

## Caching

- Cache an `active: true` answer for no more than `cache_ttl_s` (30 s). Key it on a hash of the cookie value, never the
  raw value.
- Don't cache `active: false`, or cache it for a few seconds at most, so that a fresh sign-in works at once.
- For writes, call verify with `csrf` on every request rather than using the cache. Or cache the answer per
  (session, csrf token) pair for the same 30 s.
- Never cache across different cookie values, and never put a verify answer in a shared HTTP cache.

## Logout propagation

**There is no push revocation in Phase 1.** Notivelo doesn't call the BFFs when a session ends. A BFF learns about it
only by asking verify again. This is why an active answer must not be reused for longer than `cache_ttl_s`. It is
enough for Phase 1: worst case, a signed-out session keeps working in a module for 30 s.

- A BFF that holds long-lived connections (sockets, sync) must re-verify them at least every `cache_ttl_s` and close
  them on `active: false`.
- If Phase 2 needs instant revocation, the options are a signed revocation webhook from Notivelo to each BFF, or the
  core's back-channel logout to each BFF client.

Each of these ends the Notivelo `bff_sessions` row:

- sign-out in Notivelo (`POST /api/auth/oidc/logout`, which also clears `nv_csrf`);
- the core's back-channel logout (by `sub`, or by `sub` + `sid`);
- a refresh token the core refuses, which verify itself detects when the access token is due;
- session expiry.

From then on verify answers `active: false`. With the 30 s cache, a sign-out reaches every app within 30 s, and it
takes effect at once in a BFF that doesn't cache.

BFFs need no back-channel endpoint of their own in Phase 1. To sign out from inside a module, the shell's sign-out
(Notivelo's) is the only one; a BFF must not try to end the session itself.

## CSRF and Origin: what a BFF must do on state-changing requests

These are the same rules Notivelo applies to its own cookie-authenticated writes (N7). For a POST, PUT, PATCH or
DELETE that a BFF serves on the strength of the session cookie:

1. **Origin.** The `Origin` header must equal `https://app.notiveloapp.com` exactly. When `Origin` is absent, use the
   origin of `Referer`; when both are absent, refuse.
   - Refuse sibling subdomains (`files.notiveloapp.com`, `notiveloapp.com`), `http://`, and `null`.
   - Refuse with 403 `{"code":"csrf"}`.
2. **Token.** The `X-CSRF-Token` header must be present and byte-equal to the `__Host-nv_csrf` cookie. Then send it as
   `csrf` to verify, and require `csrf_valid: true`.
   - The token is bound to the session (an HMAC under Notivelo's secret), so a cookie tossed in from elsewhere doesn't
     pass. Only Notivelo can check that binding, which is why it goes through verify.
   - Read only the `__Host-` cookie name in production. Ignore a same-named cookie without the prefix.
   - Refuse with 403 `{"code":"csrf_token"}`.
3. **The browser side: how a module gets the token.** Don't issue or rotate `nv_csrf` yourself. Notivelo sets it at sign-in and re-issues it on its own API answers.
   The module front end should read `__Host-nv_csrf` from `document.cookie` (it isn't HttpOnly) and send it as
   `X-CSRF-Token` on writes to `/x/<app>/*`, the way `src/api.ts` does. When it gets 403 `csrf_token`, it should make
   one Notivelo API call (e.g. `GET /api/me`, which re-issues the cookie) and retry once.
4. Reads (GET, HEAD, OPTIONS) need neither check, but they must never change state.
   - The Notivelo module host doesn't pass an API client or CSRF helper to modules. `ModuleProps` stays a subset of
     `@suite/contracts` S1, which has no such prop.
   - Each module (or a shared suite package, e.g. `@suite/app-shell`) carries its own small fetch wrapper for
     `apiBase`. The wrapper:
     - sends `credentials: 'same-origin'`;
     - on POST, PUT, PATCH and DELETE, reads `__Host-nv_csrf` (or `nv_csrf` on http dev) from `document.cookie` and
       sets `X-CSRF-Token`;
     - on 403 with `code: "csrf_token"`, calls `GET /api/me` once (Notivelo re-issues the cookie), re-reads the cookie,
       and retries the write once;
     - on 401, hands off to the host's sign-in (navigate to `/login`).
   - Proposal for S1: add an optional `fetch?: (path: string, init?: RequestInit) => Promise<Response>` to
     `ModuleProps`, a host-provided client bound to `apiBase` that does all of the above. Notivelo will pass it once S1
     defines it.
5. Bearer-token callers (native apps, MCP) never send cookies and are not affected. If a BFF also accepts bearer tokens,
   these checks apply only to its cookie path.

Notivelo's own API is unchanged for bearer clients. Native apps, mobile apps, the task API and the MCP connector's
OAuth flow don't need the CSRF token.
