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
| `aud` | Exactly `SESSION_VERIFY_AUDIENCE`, which defaults to `OIDC_AUDIENCE` (`https://app.notiveloapp.com/api`) |
| `sub` | Equal to `client_id`: a client, not a person. There is no `sid` |
| `scope` | Includes `notivelo:session.verify` |
| `client_id` | Listed in `SESSION_VERIFY_CLIENT_IDS` on the Notivelo server |
| `exp` / `nbf` | Valid, with 60 s skew allowed |

Server config:

- `SESSION_VERIFY_CLIENT_IDS`: a comma-separated allow-list, e.g. `notivelo-bff-files`. When it is empty or unset the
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
    { "id": "org-uuid", "workspace_id": "notivelo-ws-id", "org_id": "org-uuid", "name": "St Mary's", "role": "admin" }
  ],
  "csrf_valid": true,
  "cache_ttl_s": 30
}
```

- `sub`: the core account. Use it as the user key across suite apps. `user.id` is Notivelo's own id.
- `sid`: the core sign-in, the same `sid` that back-channel logout tokens carry. It is null when the core gave none.
- `auth_time`: seconds. It is the time of the last real authentication, which a token refresh does not move forward.
  Use it for step-up checks. `acr` and `amr` come from the sign-in.
- `expires_at`: when the web session ends at the latest (sliding, 90 days). It can end earlier; see Logout.
- `workspaces`: every workspace the user belongs to, oldest first.
  - `id` is `org_id ?? workspace_id`. It is the value a module gets as `ModuleProps.workspaceId`
    (`src/modules/contract.ts`), so key your data on it.
  - `role` is one of `owner`, `admin`, `member` or `viewer`.
- `csrf_valid`: present only when the request carried `csrf`.
- `cache_ttl_s`: the longest time you may reuse this answer (30).

### 200, no session

```json
{ "active": false }
```

This answer means the cookie value is unknown, malformed, expired, signed out, revoked by the core, or its refresh was
refused. Treat the browser as signed out: answer 401 and let the shell send the user to `/login`. This is a normal
answer, not an error (RFC 7662 style).

### Errors (about the caller, never the browser)

| Status | `code` | Meaning |
|---|---|---|
| 401 + `WWW-Authenticate: Bearer error="invalid_token"` | `invalid_token` | No token, not a core JWT, bad signature, wrong `aud`/`iss`/`typ`, expired, or a user token |
| 403 + `WWW-Authenticate: …insufficient_scope, scope="notivelo:session.verify"` | `insufficient_scope` | The scope is missing |
| 403 | `client_not_allowed` | The `client_id` isn't in `SESSION_VERIFY_CLIENT_IDS` |
| 404 | none | The route is off on this server |
| 5xx | none | Notivelo is down. Fail closed: refuse the browser request (503) and don't serve from a stale cache |

Error bodies look like `{ "error": "<text>", "code": "<code>" }`.

## Caching

- Cache an `active: true` answer for no more than `cache_ttl_s` (30 s). Key it on a hash of the cookie value, never the
  raw value.
- Don't cache `active: false`, or cache it for a few seconds at most, so that a fresh sign-in works at once.
- For writes, call verify with `csrf` on every request rather than using the cache. Or cache the answer per
  (session, csrf token) pair for the same 30 s.
- Never cache across different cookie values, and never put a verify answer in a shared HTTP cache.

## Logout propagation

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
3. Don't issue or rotate `nv_csrf` yourself. Notivelo sets it at sign-in and re-issues it on its own API answers.
   The module front end should read `__Host-nv_csrf` from `document.cookie` (it isn't HttpOnly) and send it as
   `X-CSRF-Token` on writes to `/x/<app>/*`, the way `src/api.ts` does. When it gets 403 `csrf_token`, it should make
   one Notivelo API call (e.g. `GET /api/me`, which re-issues the cookie) and retry once.
4. Reads (GET, HEAD, OPTIONS) need neither check, but they must never change state.
5. Bearer-token callers (native apps, MCP) never send cookies and are not affected. If a BFF also accepts bearer tokens,
   these checks apply only to its cookie path.

Notivelo's own API is unchanged for bearer clients. Native apps, mobile apps, the task API and the MCP connector's
OAuth flow don't need the CSRF token.
