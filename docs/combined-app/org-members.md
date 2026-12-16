# Org members: the member list for the suite's per-app BFFs

Embedded Docs, Sheets and Slides have no member store of their own (`/x/<app>/api/workspaces/<ws>/members` was 404, so
people showed as "Teammate" and the share and mention pickers were empty). Notivelo, the host, answers.
Code: `server/identity/orgMembers.ts`, `server/routes/sessionVerify.ts`. Tests: `tests/session-verify-csrf.test.ts`.

**Where members come from.** Notivelo's own database (`workspace_members` joined to `users`), kept in step with the core
by the membership sync. The AI connector's `list_workspace_members` reads the same tables (without emails). A core org
maps to one Notivelo workspace through `org_workspaces` (the `workspaces[].org_id` of session verify).

## Request

```
POST https://app.notiveloapp.com/api/internal/org/members
Authorization: Bearer <core client_credentials token>
Content-Type: application/json

{ "org_id": "<core org id = ModuleProps.workspaceId>", "sub": "<core sub of the requesting user, from session verify>" }
```

**Auth: exactly like session verify.** A core service token (typ `service`, audience of the Notivelo API) of a client in
`SESSION_VERIFY_CLIENT_IDS`. It reuses the scope `notivelo:session.verify`: no new core scope or client change is
needed, the same BFF clients already hold it, and the call is part of the same "BFF acts for a session" flow. Errors as
for verify: 401 `invalid_token`, 403 `insufficient_scope` / `client_not_allowed`, 404 when the route is off.

**Only for the user's own orgs.** `sub` must belong to a member of the workspace mapped to `org_id`. Unknown org,
unknown sub and not-a-member give the same answer: `404 { "error": "...", "code": "not_a_member" }`, so nothing is
revealed about orgs the user is not in. The BFF takes `sub` from its own verified session, never from the browser.

## Response (200)

```json
{ "org_id": "…", "members": [
  { "sub": "core-sub", "user_id": "notivelo-user-id", "name": "Ada Lovelace", "email": "ada@example.com",
    "role": "owner|admin|member|viewer", "avatar_url": null, "color": "#3b82f6" } ] }
```

- `sub`: the core user id; null only for a local-only account never linked to the core.
- `email`: shown as in Notivelo's own member list (every member sees every member's email); null for core members who
  never signed in to Notivelo (listed by core display name, `user_id` null, when the core is the workspace authority).
- `avatar_url`: always null (Notivelo has no avatar images yet); use `color` and the initials of `name`.
- Sorted by name. `Cache-Control: no-store`; a BFF may cache the list for the 30 s of `cache_ttl_s`.

## Client hook

Not added: the BFFs need names server-side, and the browser can reach the BFF, which calls this. A client hook would
have to go through Notivelo's cookie-authenticated `/api/workspaces/:id/members`, which takes the Notivelo workspace id
and not the org id the module gets.
