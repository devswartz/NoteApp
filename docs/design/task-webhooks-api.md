# Outbound task webhooks and the public task API (v1)

Status: draft, 2026-12-08, branch `feat/core-auth`. For the church-platform task link (the Universal Core's
apps reading and writing Notivelo tasks). Companion to `docs/design/core-auth-migration.md`.

Code: `server/webhooks.ts`, `server/routes/webhooks.ts`, `server/taskApi.ts`; migration
`035-core-identity.sql` (`webhook_subscriptions`, `webhook_deliveries`); tests `tests/webhooks.test.ts`.

## 1. Webhooks

### Subscriptions (per workspace, owners and admins)

| Method | Path | Body / result |
|---|---|---|
| GET | `/api/workspaces/:id/webhooks` | list (never includes the secret) |
| POST | `/api/workspaces/:id/webhooks` | `{url, events?, description?}` → 201, subscription **plus `secret` (shown once)** |
| PATCH | `/api/webhooks/:id` | `{url?, events?, description?, active?}` |
| DELETE | `/api/webhooks/:id` | |
| POST | `/api/webhooks/:id/rotate-secret` | → `{secret}` (old one stops at once) |
| GET | `/api/webhooks/:id/deliveries?limit=50` | delivery log, newest first (max 200) |
| POST | `/api/webhooks/:id/deliveries/:deliveryId/redeliver` | queue again now |

* `url`: https only (in development also http to loopback). Never credentials or a fragment. At connect time the
  resolved address must be public (private, loopback, link-local, CGNAT and documentation ranges refused), so
  DNS can't be pointed at internal services.
* `events`: any of `task.created`, `task.updated`, `task.completed`, `task.deleted`; default all.
* At most 10 subscriptions per workspace. Entitlement `webhooks` (default allow, see the core doc §5.7).
* The secret (`whsec_…`) is stored sealed (AES-256-GCM, key derived from the server secret) because the
  server needs it to sign.

### What is sent

A subscription sees what **the person who created it** sees, like an API token of theirs:

* a task event is sent only if that person can see the task (`taskVisibleNoLocked`): notebooks not shared
  with them, private standalone tasks of others and tasks on locked pages are never sent;
* `task.deleted` carries only the id (the task is in the Trash; its content isn't repeated).

Events come from the server's live event stream (`server/events.ts` `onPublish`), so every change made
anywhere (web, apps, MCP connector, this API) produces them. Classification from the task's timestamps:
`completed_at == updated_at` and status done → `task.completed`; `created_at == updated_at` and open →
`task.created`; else `task.updated` (reopening is an update).

### Request

```
POST <url>
Content-Type: application/json
User-Agent: Notivelo-Webhooks/1
Notivelo-Event: task.completed
Notivelo-Delivery: 2f0c…            (stable across retries: use it to de-duplicate)
Notivelo-Signature: t=1796750641,v1=5d41…   (hex HMAC-SHA256(secret, "<t>.<raw body>"))

{
  "id": "evt_…",                    (same for every subscription of one change)
  "type": "task.completed",
  "api_version": "2026-12-01",
  "created_at": "2026-12-08T10:00:00.000Z",
  "workspace_id": "…",
  "data": { "task": { …ApiTask, see §2… } }
}
```

Verifying: recompute the HMAC over `t + "." + rawBody` with the secret, compare in constant time, and reject
timestamps more than 5 minutes old.

### Delivery, retries, log

* Any 2xx within 10 s = delivered. Otherwise retried after **1 min, 5 min, 30 min, 2 h, 6 h, 12 h**
  (7 attempts over ~21 h), then `failed`. Deliveries are independent (no ordering guarantee between
  them; use `updated_at`).
* The worker runs in the server process (kicked on every new event, plus a 5 s sweep). Pending
  deliveries survive restarts (they're rows).
* `webhook_deliveries` keeps every attempt's outcome (status, attempts, last HTTP status, last error,
  next attempt, delivered at) and the payload; delivered/failed rows are pruned after 30 days.
* A paused subscription (`active: false`) keeps its pending deliveries until resumed.

## 2. Public task API v1

Base: `/api/v1`. Auth: the same as the app (our access tokens, a core access token with `aud = notivelo`, or
the web session). Every response has `Notivelo-Api-Version: 1`. Errors: HTTP status +
`{ "error": "<message>", "code": "<machine code>"? }`. Entitlement `api.v1` (default allow).

Versioning: within v1, fields are never removed or renamed and their meaning doesn't change; new optional
fields and endpoints may appear. A breaking change gets `/api/v2`, and v1 stays for at least 12 months.

### Task object (`ApiTask`)

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) | |
| `workspace_id` | string | |
| `title` | string | ≤ 1000 chars |
| `description` | string | plain text / markdown |
| `status` | `"open"` \| `"done"` | |
| `priority` | `"urgent"` \| `"high"` \| `"medium"` \| `"none"` | |
| `due_date` | `YYYY-MM-DD` \| null | local date |
| `due_time` | `HH:mm` \| null | |
| `assignee_id` | string \| null | a workspace member |
| `page_id` | string \| null | the note it's on |
| `parent_id` | string \| null | parent task (subtask) |
| `created_by`, `completed_by` | string / null | user ids |
| `created_at`, `updated_at`, `completed_at` | ISO 8601 / null | |

### Endpoints

| Method | Path | |
|---|---|---|
| GET | `/tasks?workspace_id=…&status=open\|done\|all&updated_since=ISO&limit=1..200&cursor=…` | `{data: ApiTask[], next_cursor}`; ordered by `updated_at, id`; default status `open`, limit 50 |
| GET | `/tasks/:id` | `{data}`; 404 if not visible to the caller |
| POST | `/tasks` | `{workspace_id, title, description?, status?, priority?, due_date?, due_time?, assignee_id?}` → 201 `{data}` |
| PATCH | `/tasks/:id` | any of `title, description, status, priority, due_date, due_time, assignee_id` → `{data}` |
| DELETE | `/tasks/:id` | to the Trash (restorable in the app for 60 days) → `{deleted: true, id}` |

Sync pattern for the platform: keep the last `updated_at` seen; poll `GET /tasks?status=all&updated_since=…`
on start-up and after a webhook gap; otherwise apply webhooks. Deletions only arrive by webhook
(`task.deleted`); a polling-only client can check `GET /tasks/:id` → 404.

### Not in v1 (yet)

Tags, teams, recurrence, reminders, checklists, notes content, moving tasks between pages. The app's own
`/api/tasks…` routes are internal and may change at any time.

## 3. Open questions

1. Should the platform subscribe per workspace (what we built) or per org (one subscription for every
   workspace mapped to an org)?
2. Should webhook payloads be signed with JWS (a key the core can fetch) instead of a shared secret?
3. Auth for server-to-server use: a core client-credentials token with an org claim, mapped to a
   Notivelo service identity? Today every call acts as a user.
