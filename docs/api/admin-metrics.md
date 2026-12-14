# GET /api/admin/metrics

Aggregate usage numbers for the Stavro admin app (admin.stavrolabs.com), which pulls them nightly, server to server.
Aggregates only, with no PII: no emails, names, user ids, workspace ids or workspace names.

Code: `server/routes/metrics.ts` (route and response), `server/identity/metricsAuth.ts` (who may call it),
`server/data/metrics/repo.ts` (queries), `server/metrics/activity.ts` (daily activity, migration 041).
Tests: `tests/admin-metrics.test.ts`.

## Auth

Only a **core service token** works: an access token from the identity core (`id.notiveloapp.com`) obtained with
`client_credentials` (the Stavro client, e.g. `stavro-admin-metrics`, with `private_key_jwt`), with `resource` =
Notivelo's API resource and scope `notivelo:metrics.read`.

```
GET /api/admin/metrics
Authorization: Bearer <core access token>
```

The token is checked locally against the core's JWKS (from discovery), the same cached keys the rest of the server uses
(`server/identity/core.ts`, `verifyCoreJwt` with `typ: 'service'`):

| Check | Rule |
|---|---|
| signature | ES256 by default (`OIDC_ALLOWED_ALGS`), key from the core's JWKS by `kid` |
| `iss` | exactly the core issuer (`CORE_ISSUER`) |
| header `typ` | `at+jwt` (or `application/at+jwt`), required |
| `aud` | exactly `METRICS_AUDIENCE` (default `OIDC_AUDIENCE`, i.e. `<PUBLIC_URL>/api`; prod `https://app.notiveloapp.com/api`): a string or a one-element array |
| `exp` / `nbf` | required / honoured, 60 s skew |
| `client_id`, `scope` | present; `scope` contains `notivelo:metrics.read` |
| `sub` | equal to `client_id` (a client, not a person); no `sid`, no `nonce` |
| client | in `METRICS_CLIENT_IDS` when that is set |

User sessions never work here: the route ignores cookies, our own access tokens (HS256) are not core tokens, and a core
user token's `sub` is the account, not the client. The instance-admin check of the other `/api/admin/*` routes plays
no part (the route is mounted before user authentication).

### Errors

All errors are JSON `{ "error": "<message>", "code": "<code>" }`.

| Status | `code` | When |
|---|---|---|
| 401 | `invalid_token` | no bearer token, not a core JWT, or any check above fails (`WWW-Authenticate: Bearer error="invalid_token"`) |
| 403 | `insufficient_scope` | valid token without `notivelo:metrics.read` |
| 403 | `client_not_allowed` | `METRICS_CLIENT_IDS` is set and the token's `client_id` is not in it |
| 403 | `metrics_disabled` | `METRICS_API` is not on, or the core is not configured |
| 429 | (none) | rate limited; `Retry-After` in seconds |

### Rate limit

Every request counts, refused ones included: 10 per IP, refilling 1 per minute, and 30 server-wide, refilling 2 per
minute (`metricsIp` / `metricsGlobal` in `server/ratelimit.ts`). In memory, per process. Behind the tunnel every caller
shares one IP unless `TRUST_PROXY_HEADER=cf`.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `METRICS_API` | off | `on` (or `1`/`true`/`yes`) enables the route. Needs `CORE_ISSUER` (or `OIDC_ISSUER`) as well |
| `METRICS_CLIENT_IDS` | empty (any client) | comma- or space-separated client ids allowed, e.g. `stavro-admin-metrics` |
| `METRICS_AUDIENCE` | `OIDC_AUDIENCE` (`<PUBLIC_URL>/api`) | the `aud` the token must carry |

## Response

`200 application/json`, `Cache-Control: no-store`.

```json
{
  "generated_at": "2026-12-14T03:00:00.000Z",
  "version": "1.5.70",
  "signups_daily": [{ "date": "2026-09-16", "count": 0 }, { "date": "2026-12-14", "count": 2 }],
  "active_users": {
    "dau": 12,
    "wau": 30,
    "mau": 55,
    "dau_daily": [{ "date": "2026-09-16", "count": 0 }, { "date": "2026-12-14", "count": 12 }],
    "tracked_since": "2026-12-15"
  },
  "content": {
    "users": 80,
    "workspaces": { "total": 95, "team": 20, "personal": 75 },
    "notebooks": 210,
    "sections": 640,
    "pages": 4200,
    "tasks": { "open": 900, "done": 2300 },
    "created": {
      "pages": { "d1": 14, "d7": 90, "d30": 350 },
      "tasks": { "d1": 20, "d7": 140, "d30": 600 }
    }
  }
}
```

(Series shortened here; they always hold 90 entries.)

| Field | Type | Meaning |
|---|---|---|
| `generated_at` | ISO 8601 string (UTC) | when the numbers were computed |
| `version` | string | the server version (`package.json`) |
| `signups_daily` | array of 90 `{ date, count }` | accounts created per UTC day, oldest first, ending today (today is partial). Days with none are `0`. Deleted accounts are no longer counted |
| `active_users.dau` | integer | distinct active users today (UTC, partial day) |
| `active_users.wau` | integer | distinct active users over the last 7 UTC days, today included |
| `active_users.mau` | integer | distinct active users over the last 30 UTC days, today included |
| `active_users.dau_daily` | array of 90 `{ date, count }` | distinct active users per UTC day, oldest first, ending today |
| `active_users.tracked_since` | `YYYY-MM-DD` or `null` | the first day with activity recorded. Days before it are `0` because nothing was recorded, not because nobody was active |
| `content.users` | integer | accounts |
| `content.workspaces.total` / `.team` / `.personal` | integer | workspaces; `personal` = the core says `personal` (`org_workspaces.kind`) or, for a workspace not mapped to a core org, it has exactly one member; `team` = the rest |
| `content.notebooks` / `.sections` / `.pages` | integer | not in the Trash |
| `content.tasks.open` / `.done` | integer | not in the Trash |
| `content.created.pages` / `.tasks` `.d1` / `.d7` / `.d30` | integer | created in the last 24 hours / 7 days / 30 days (rolling, ending at `generated_at`), including ones since moved to the Trash |

`date` values are `YYYY-MM-DD` in UTC. New fields may be added; existing ones keep their meaning.

### What "active" means

A user is active on a UTC day when they made at least one authenticated request to the REST API (`/api/*` behind
sign-in, including the task API `/api/v1`) from any Notivelo app that day. AI connector calls (`/mcp`) and share-link
views do not count.

Source: `user_activity_days` (migration 041), one row per (UTC day, user), written on the first authenticated request a
user makes each day (an in-memory set keeps it to one write per user per day per process). Rows hold a SHA-256 of the
user id, never the id itself, and are pruned after 400 days by the 6-hourly housekeeping. No existing table was
reliable for this: refresh-token rotations only cover our own sessions (not core sign-ins), access tokens outlive a
day's use, and the activity feed only sees edits. History starts when this ships (`tracked_since`).
