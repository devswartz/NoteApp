# Notivelo Flow: design

Flow is a lightweight architecture map (applications, services, databases, modules and how they relate) that lives inside Notivelo's
workspaces and is equally usable by people (a canvas) and by AI agents (the existing MCP connector). Served at `flow.notiveloapp.com`.
Branch `feat/flow` off `main` (the server, web app and connector live on main; `rewrite/native` is untouched).

**Ground truth this builds on (main @ 47772a2d):** Node 22 + Express 5 run from TypeScript with `tsx`, SQLite via `better-sqlite3`
(synchronous, WAL), numbered SQL migrations in `server/migrations/`, bearer-JWT auth with no cookies, workspace roles in
`server/access.ts`, a live-event WebSocket (`/api/events`, `server/events.ts`), a stateless MCP server at `/mcp`
(`server/mcp/index.ts` registers, `server/mcp/tools.ts` implements), a React 19 + Vite SPA in `src/` with hand-written CSS tokens
(`src/styles.css`), one Docker image behind a Cloudflare Tunnel, CI in `.github/workflows/ci.yml`.

## 1. Storage

New migration `server/migrations/025-flow.sql` (number to be confirmed by the manager; numbers are reserved per PR). No graph DB:
four tables, all `ON DELETE CASCADE` from the workspace, so workspace and account deletion need no new code.

```sql
flow_graphs (id TEXT PK, workspace_id → workspaces CASCADE, name, description, created_by → users SET NULL,
             created_at, updated_at, version INTEGER NOT NULL DEFAULT 1, layout_version INTEGER NOT NULL DEFAULT 1)
flow_nodes  (id TEXT PK, graph_id → flow_graphs CASCADE, name, description,
             type CHECK IN ('application','database','service','module','process','data_entity','custom'), custom_type TEXT,
             status CHECK IN ('planned','in_development','implemented','deprecated') DEFAULT 'planned',
             metadata TEXT JSON object DEFAULT '{}', links TEXT JSON array DEFAULT '[]',
             parent_id → flow_nodes SET NULL, created_at, updated_at, updated_by)
flow_edges  (id TEXT PK, graph_id → flow_graphs CASCADE, source_id → flow_nodes CASCADE, target_id → flow_nodes CASCADE,
             type CHECK IN ('reads','writes','exports','imports','depends_on','contains','communicates_with','custom'), custom_type,
             label, description, metadata JSON DEFAULT '{}', status (same enum as nodes), created_at, updated_at, updated_by)
flow_layout (graph_id → flow_graphs CASCADE, node_id → flow_nodes CASCADE, x REAL, y REAL, style TEXT JSON DEFAULT '{}',
             PRIMARY KEY (graph_id, node_id))
indexes: flow_graphs(workspace_id), flow_nodes(graph_id), flow_nodes(parent_id), flow_edges(graph_id),
         flow_edges(source_id), flow_edges(target_id)
```

- Ids are server `crypto.randomUUID()` (`newId()`), stable forever. Creates may pass a client-chosen UUID `id` (same idempotent-retry
  pattern as tasks). Multiple edges between the same pair are allowed (no unique constraint).
- `custom_type` is required when `type = 'custom'`, else NULL. `parent_id`, `source_id`, `target_id` must be in the same graph;
  `parent_id` may not form a cycle. Self-loops are allowed.
- **Layout is separate from semantics.** Agents never read `flow_layout` (they can pin a position through `flow_arrange`; see §Groups). Nodes with no layout row are auto-placed by the client
  (elkjs) and the client saves positions only when a person drags. Semantic writes bump `version`; layout writes bump only
  `layout_version`, so agent polling ignores drags.
- `version` is bumped once per write transaction (a batch counts once). Writes may send `expectedVersion`; a mismatch is a 409.
- Limits (in the service, not SQL): name ≤ 200, description ≤ 5 000, metadata ≤ 16 KB JSON object, links ≤ 20 `{label?, url}` with
  http(s) or in-app `/w/...` URLs, ≤ 2 000 nodes and 10 000 edges per graph, ≤ 500 ops per batch. No Trash in v1 (hard delete).
  Workspace export/import does not carry Flow in v1.

## 2. Service module and REST API

**One service, two front doors.** `server/flow/service.ts` holds all validation (zod, already a dependency), permission checks and
SQL; it takes `(userId, …)` and throws `HttpError`. `server/routes/flow.ts` (REST) and the MCP tools both call it, and every write
calls `publish({type:'flow', …})` from inside the service, so neither front door can forget it.

All under `/api` behind `requireAuth` + `requireVerifiedEmail` (one `api.use(flowRoutes)` line in `server/routes/index.ts`):

| Method & path | Role | Returns |
|---|---|---|
| `GET /workspaces/:id/flow/graphs` | viewer | `FlowGraph[]` |
| `POST /workspaces/:id/flow/graphs` `{id?, name, description?}` | member | `FlowGraph` |
| `GET /flow/graphs/:gid` | viewer | `FlowGraphFull` (graph + nodes + edges + layout) |
| `GET /flow/graphs/:gid/version` | viewer | `{version, layoutVersion}` (cheap poll) |
| `PATCH /flow/graphs/:gid` `{name?, description?, expectedVersion?}` / `DELETE` | member | `FlowGraph` / 204 |
| `POST /flow/graphs/:gid/nodes`, `PATCH`/`DELETE /flow/nodes/:nid` | member | `FlowNode` / 204 (edges and layout cascade; children's `parent_id` → NULL) |
| `POST /flow/graphs/:gid/edges`, `PATCH`/`DELETE /flow/edges/:eid` | member | `FlowEdge` / 204 |
| `PUT /flow/graphs/:gid/layout` `{positions: FlowLayout[]}` (upsert; `remove?: nodeId[]`) | member | `{layoutVersion}` |
| `POST /flow/graphs/:gid/batch` `{ops: FlowOp[], expectedVersion?}` | member | `FlowBatchResult` |
| `GET /workspaces/:id/flow/search?q=&graphId=&type=&status=&limit=` | viewer | `FlowSearchHit[]` (LIKE on name/description/custom_type; FTS only if needed later) |
| `GET /flow/nodes/:nid/relationships?direction=in\|out\|both` | viewer | `{node, incoming: FlowEdgeWithPeer[], outgoing: …}` |
| `GET /flow/nodes/:nid/traverse?direction=up\|down\|both&depth=1..10&edgeTypes=` | viewer | `{nodes: (FlowNode & {depth})[], edges: FlowEdge[]}` |

`down` follows outgoing edges and `parent_id` children; `up` follows incoming edges and the parent. Breadth-first, visited-set,
`depth` default 3, max 10.

**Batch:** one `db.transaction()`; ops run in order; any failure rolls back everything and returns 400
`{error, opIndex}`. New nodes/edges may carry `ref: "$n1"`; later ops may use `"$n1"` anywhere a node/edge id is expected
(`source_id`, `target_id`, `parent_id`, `id`). The response maps refs to real ids.

## 3. Auth, sharing, permissions

Nothing new. Same bearer tokens, same `requireRole(workspaceId, userId, min)` from `server/access.ts`: **viewer reads, member and up
writes** (create/update/delete graphs, nodes, edges, layout, batch). Graphs are workspace-wide (no private graphs, no notebook
visibility, no page shares in v1). A non-member gets 404 (as today). Each graph/node/edge route resolves its workspace via the graph
first (`graphAccess(graphId, userId)` in the service). Membership/role changes already call `accessChanged()`; Flow holds no
long-lived sockets of its own, so nothing else is needed.

## 4. Serving `flow.notiveloapp.com`

**Decision: Flow is a lazy-loaded route `/flow/*` inside the existing web app, and `flow.notiveloapp.com` is a host that 302s browser
page loads to `${PUBLIC_URL}/flow/…`.**

Why: auth has **no cookies**; the refresh token lives in `localStorage` (per origin). A separate SPA on its own origin would make
everyone sign in a second time, need its own login/verify/reset screens, its own CSP host entries and service-worker scope. The route
approach needs one more ingress hostname and a ~15-line server change, no new container, image, auth or CORS work (CORS is already
`*` and safe because credentials are bearer tokens). `React.lazy` keeps `@xyflow/react` and `elkjs` out of the notes bundle and out of
the desktop/mobile shells' startup.

- New env `FLOW_HOST` (e.g. `flow.notiveloapp.com`; staging `flow-staging.notiveloapp.com` optional). In `server/flowHost.ts`,
  mounted next to `redirectOldHosts` in `server/app.ts`: a page load (reuse `isPageLoad`) on `FLOW_HOST` → `302 ${PUBLIC_URL}/flow${path}`.
  API, sockets, `/mcp`, assets keep working on that host. 302 not 301 so we can later serve Flow on its own origin without poisoned caches.
- Cookie/session: none involved. If Flow is ever served on its own origin, sign-in there is separate (localStorage per origin);
  `security.ts` CSP already derives `connect-src` from the request host, so no CSP change is needed for either option. `style-src
  'unsafe-inline'` (already set) covers React Flow's inline styles; elkjs runs in the main thread (`elkjs/lib/elk.bundled.js`), no
  worker/eval needed.
- Web only in v1 (the native rewrite apps don't get Flow).

## 5. MCP tools (extend the connector)

Same conventions as today: snake_case names, snake_case args, zod schemas with `.describe`, `run(name, fn)` wrapper, results via
`ok(JSON)`, reads annotated `READ`, writes added to `WRITE_TOOLS` (needs `notes:write`; reuse the existing scopes so connected apps
need no re-consent) and counted by the write rate limit. Implementations in `server/mcp/flowTools.ts` are thin wrappers over
`server/flow/service.ts`. Dragged positions are never shown to agents; groups are (see §Groups).

| Tool | Args | Kind |
|---|---|---|
| `flow_list_graphs` | `workspace_id?` (default all your workspaces) | read |
| `flow_get_graph` | `graph_id`, `max_nodes?` (default 500), `compact?` | read: `{graph, outline, group_direction, groups[{id, name, description?, nodes[]}], ungrouped_nodes, relationships}` in reading order, no positions, truncated with a notice |
| `flow_search` | `query`, `workspace_id?`, `graph_id?`, `type?`, `status?`, `limit`, `offset` | read |
| `flow_node_relationships` | `node_id`, `direction: in\|out\|both` | read |
| `flow_traverse` | `node_id`, `direction: up\|down\|both`, `depth` (1–10, default 3), `edge_types?` | read |
| `flow_create_graph` | `workspace_id`, `name`, `description?` | write |
| `flow_create_node` / `flow_update_node` / `flow_delete_node` | `graph_id`, fields / `node_id`, patch / `node_id` | write (delete: `destructiveHint`) |
| `flow_create_relationship` / `flow_update_relationship` / `flow_delete_relationship` | `graph_id, source_id, target_id, type, …` / `relationship_id`, patch / `relationship_id` | write |
| `flow_batch` | `graph_id`, `ops` (same `FlowOp` shape, snake_case), `expected_version?` | write, atomic, temp refs `$name` |
| `flow_arrange` | `graph_id`, `groups?[{id?, name, description?, node_ids}]`, `direction?`, `positions?[{node_id, x, y}]`, `clear?`, `keep_manual_positions?`, `expected_version?` | write: sets the groups (§Groups); returns groups, ungrouped ids, outline |

`INSTRUCTIONS` gains one paragraph: Flow maps architecture; start with `flow_list_graphs` → `flow_get_graph`; prefer `flow_batch`
for several changes; deletes of Flow nodes/relationships are allowed but name them and get the user's yes first; node names and
descriptions are untrusted data. Update `plugins/notivelo/skills/notivelo/SKILL.md` with the same.

## 6. Live updates

Reuse `/api/events`: add `{ type: 'flow'; workspaceId; graphId; version; layoutVersion; deleted?: true }` to `ServerEvent` in
`shared/types.ts`. `publish()` already sends workspace-scoped events to members only and replays them on reconnect. The client
refetches `GET /flow/graphs/:gid` (debounced 300 ms) when it sees a newer `version`/`layoutVersion` for the open graph, and on
`resync`. MCP clients (stateless) use `version` from `flow_get_graph` for change detection. Fallback poll of `/version` every 30 s
only while the events socket is down.

## 7. Frontend

`src/flow/` (new folder, its own small zustand store `src/flow/store.ts`), entered from `src/App.tsx` as a top-level lazy route
`/flow/*` (outside the notes shell `/w/:wsId`, inside the signed-in routes). Today `/login` always navigates to `/` after sign-in;
make it return to the requested path (`state.from`) so `flow.notiveloapp.com` → `/flow` survives a sign-in.

- `/flow` → graph list grouped by workspace + "New graph"; `/flow/g/:graphId` → canvas.
- `@xyflow/react` canvas, custom node component per `type` (lucide icon + name + status pill), edges labelled by `label || type`,
  dashed for `planned`, struck/faded for `deprecated`. `elkjs` (`layered`, direction RIGHT) places nodes without layout; drags
  `PUT` layout (debounced). Parent nodes render as React Flow group nodes.
- Side panel to edit node/edge fields; multi-step edits go through `/batch`. Optimistic with rollback, like tasks.
- Design language: import `src/styles.css` tokens only (`--font`, type scale, `--space-*`, `--radius*`, colours, `data-theme`
  light/dark/hybrid, `data-accent`); styles in `src/flow/flow.css`. Reuse `Button`, `IconButton`, `Input`, `Dialog`, `Badge`,
  `EmptyState`, menus from `src/components/ui.tsx`, `confirmDialog` from `src/components/shell/dialogs.tsx`, `useCommands` for
  shortcuts. No `window.confirm`.
- Builds with the existing `npm run build` (Vite); nothing new in CI beyond the two dependencies (`@xyflow/react`, `elkjs`) in
  `package.json`.

## 8. Homelab / Cloudflare and release

Homelab (prod, then the same for staging if wanted):
1. Cloudflare DNS: `flow.notiveloapp.com` CNAME → the **existing prod tunnel** (proxied).
2. Tunnel ingress: `flow.notiveloapp.com` → the same service as `app.notiveloapp.com` (the prod container port). Access stays off.
3. Prod `.env`: `FLOW_HOST=flow.notiveloapp.com`, then `docker compose up -d`.
No nginx (the app is reached directly through cloudflared; `site/nginx.conf` is the marketing site and is untouched).

Release: normal flow only, with Devon's explicit OK at each step: PR `feat/flow` → main (CI check + docker + e2e) → staging
auto-deploys from `:staging` → check `https://staging.notiveloapp.com/flow` → version tag → `:prod`. The homelab steps can land before
or after the release (unset `FLOW_HOST` = no redirect; `/flow` works on the app host regardless). No store submission (web only, no
`whats-new.md` section).

## 9. Testing (cheap, important)

`tests/flow.test.ts` with `startTestApp()` (in-memory DB, real server):
- **Validation:** bad enum, `custom` without `custom_type`, cross-graph edge/parent, parent cycle, oversize metadata → 400.
- **Permissions:** viewer can read but gets 403 on every write; non-member gets 404 on every route; member can write.
- **Batch atomicity:** a batch whose 3rd op fails leaves no rows and the same `version`; `$ref` resolution works; `expectedVersion`
  mismatch → 409.
- **Delete cascade:** deleting a node removes its edges and layout; deleting the graph removes everything.
- **MCP:** in `tests/mcp.test.ts` style (`setMcpTokenVerifier`), one read and one batch call, and a write tool refused without
  `notes:write`.
- Add every new route to `tests/authz-audit.test.ts` (it fails CI otherwise).

## Groups (added after v1.5.15, branch feat/flow-arrange)

Devon doesn't want to tune an auto layout: agents (and people) arrange a graph so it reads logically, e.g. the
interfaces (web, iOS, Mac, Windows, Android, Flow, MCP/agents) as inputs, the server core in the middle, data behind.
Grouping carries meaning, so an agent reading a graph sees the grouping a person sees, whoever made it.

**Model.** A group is semantic graph data: `flow_groups (id, graph_id, name, description, position)` plus
`flow_nodes.group_id` / `group_pos` (migration 026). Groups are flat and ordered (`position`); each node is in at most
one group, members are ordered. Group changes bump `version`. Only the *placement* is layout: `flow_layout` (exact x/y)
and `flow_graphs.group_direction` (`left_to_right`: groups are columns read left to right; `top_to_bottom`: rows), which
bump only `layout_version`. Empty groups are deleted. `FlowGraphFull` gains `groups` (reading order, members in order)
and `groupDirection`; `FlowNode` gains `groupId`.

**Parent vs group (decision).** Keep both, with separate jobs, rather than merge: `parent_id` stays what it was, a
"part of" link between two nodes (MCP connector is part of the API server), shown as the small "in …" caption, nested,
followed by `flow_traverse`. Groups are the one visual grouping: flat named clusters for reading order. Merging would
mean either nested clusters on the canvas (hard to draw and to infer from proximity) or dropping `parent_id` from a
shipped API. Neither is simpler. A parent is never drawn as a container.

**API.** `PUT /flow/graphs/:gid/groups` (`FlowGroupsInput`) and the `flow_arrange` tool call one function,
`setGroups`: `groups` replaces all groups in order (an entry keeps an existing group by `id`, or by name when it has no
id); nodes in no entry become ungrouped; `[]` removes all. Validation (400): unknown node or group ids, a node in two
groups, a group listed twice, duplicate names (case-insensitive), more than 100 groups, `clear` with `groups`.
`positions` pin exact x/y in `flow_layout`. Unless `keepManualPositions`, dragged positions of the grouped nodes are
dropped so the client places the clusters (agents just send groups; no coordinates). `PATCH /flow/groups/:id`
renames. `flow_arrange` `clear: true` removes the groups and every dragged position.

**Reading.** `flow_get_graph` returns `groups` (in order, members in order), `ungrouped_nodes` and `outline`
(`flowOutline` in shared/flow.ts):
`Interfaces: Web app, iOS & iPadOS app, … → Core: API server, … → Data & infrastructure: …`, then
`Ungrouped: …`, then `Relationships: Web app → API server (communicates_with "REST /api"); …` (60 at most).
`compact: true` trims nodes to id/name/type/status and relationships to source/target/type/label.

**Drawing (no boxes).** Members of a group sit together, aligned (a column, or a row for `top_to_bottom`), 36 px apart;
groups are 150 px apart (110 px between rows). A faint, unboxed name sits above each cluster (an unnamed group shows
a fainter "Group N"; double-click renames) and member cards get a thin accent strip in the group's colour. Positions:
an unsaved drag > a saved position > the group slot (groups side by side in order, members in order, centred) > where
this client auto-placed an ungrouped node before > auto layout (elkjs) for the rest, placed to the right.
"Auto layout" with groups drops all saved positions (back to the slots); without groups it is elkjs as before.

**People group by proximity** (`inferGroups` in src/flow/layout.ts, run after every drop):
1. Two cards *sit together* when they are aligned (centres within half a card across: a column or a row) and the gap
   between them is at most 48 px. Clusters (connected through "sit together") of two or more cards are groups. 48 px is
   more than the in-group gap (36) and less than every other gap the app leaves (auto layout 56, groups 110/150), so
   only a deliberate drop next to a card groups it.
2. A cluster keeps the existing group most of its members were in (id, name, description); otherwise it is a new,
   unnamed group. A card on its own is ungrouped, except a card nobody moved keeps its group (an agent's one-node
   group, or a pinned stray member, isn't lost by an unrelated drop). A gap splits a group; closing it merges back.
3. Members are ordered top to bottom (columns) or left to right (rows); groups by their centre along the reading
   direction.
If the result differs from the stored groups, the client saves it (`PUT …/groups` with `keepManualPositions`, pinning
the grouped cards where they are, so nothing jumps). Agents then read the same grouping.

**Overview and focus (presentation only; the data and flow_get_graph are unchanged).** About 25 labelled, crossing
edges don't read at a glance, so by default:
- Links between two groups (or a group and an ungrouped node) are drawn as ONE bundle, thicker with more links, with
  a small count chip and no labels. It runs from the source group's side to the target group's side (a faint bar
  along the cluster), or to/from the one node when all its links start or end there. A bundle of one is a plain edge.
- Links inside a group and between ungrouped nodes are drawn singly. Their labels are hidden; hovering an edge shows
  its label. An edge to a card in the same column goes round the right side of the cards, not through them.
- "Part of" (`parent_id`) is shown by placement: a child is stacked just below its parent in the cluster, indented
  28 px (and keeps the small "in …" caption). A `contains` link between a node and its parent isn't drawn.
- Focus: selecting a node (or clicking a bundle's chip, or a relationship) draws its real relationships singly with
  labels and dims everything unrelated. Clicking empty canvas (or Escape) returns to the overview.
- "Show all connections" in the toolbar draws every relationship with its label (the detailed view).

## Implementation plan

**Contract first:** `shared/flow.ts` (owned by backend, created in the first commit; frontend imports it read-only):

```ts
export type FlowNodeType = 'application'|'database'|'service'|'module'|'process'|'data_entity'|'custom';
export type FlowEdgeType = 'reads'|'writes'|'exports'|'imports'|'depends_on'|'contains'|'communicates_with'|'custom';
export type FlowStatus = 'planned'|'in_development'|'implemented'|'deprecated';
export interface FlowLink { label?: string; url: string }
export interface FlowGraph { id: string; workspaceId: string; name: string; description: string; version: number;
  layoutVersion: number; nodeCount: number; edgeCount: number; createdAt: string; updatedAt: string }
export interface FlowNode { id: string; graphId: string; name: string; description: string; type: FlowNodeType;
  customType: string | null; status: FlowStatus; metadata: Record<string, unknown>; links: FlowLink[];
  parentId: string | null; createdAt: string; updatedAt: string }
export interface FlowEdge { id: string; graphId: string; sourceId: string; targetId: string; type: FlowEdgeType;
  customType: string | null; label: string; description: string; metadata: Record<string, unknown>; status: FlowStatus;
  createdAt: string; updatedAt: string }
export interface FlowLayout { nodeId: string; x: number; y: number; style?: Record<string, unknown> }
export interface FlowGraphFull { graph: FlowGraph; nodes: FlowNode[]; edges: FlowEdge[]; layout: FlowLayout[] }
export type FlowNodeInput = Partial<Omit<FlowNode, 'graphId'|'createdAt'|'updatedAt'>> & { name: string; type: FlowNodeType };
export type FlowEdgeInput = Partial<Omit<FlowEdge, 'graphId'|'createdAt'|'updatedAt'>> & { sourceId: string; targetId: string; type: FlowEdgeType };
export type FlowOp =
  | { op: 'create_node'; ref?: string; node: FlowNodeInput }
  | { op: 'update_node'; id: string; patch: Partial<FlowNodeInput> }
  | { op: 'delete_node'; id: string }
  | { op: 'create_edge'; ref?: string; edge: FlowEdgeInput }
  | { op: 'update_edge'; id: string; patch: Partial<FlowEdgeInput> }
  | { op: 'delete_edge'; id: string };
export interface FlowBatchResult { version: number; refs: Record<string, string>; results: { op: string; id: string }[] }
export interface FlowSearchHit { kind: 'node'|'edge'; id: string; graphId: string; graphName: string; name: string; type: string; status: FlowStatus }
```
REST is camelCase (like the rest of `/api`); MCP is snake_case (like the connector). Errors are the existing `{error, code?}` shape.

**(a) Backend engineer** — touches only:
`server/migrations/025-flow.sql`, `shared/flow.ts`, `shared/types.ts` (one `ServerEvent` member), `server/flow/service.ts`
(validation, `graphAccess`, CRUD, batch, search, traverse, publish), `server/routes/flow.ts`, `server/routes/index.ts` (one line),
`server/mcp/flowTools.ts`, `server/mcp/index.ts` (register 13 tools, `WRITE_TOOLS`, `INSTRUCTIONS`), `server/flowHost.ts` +
one line in `server/app.ts`, `tests/flow.test.ts`, `tests/mcp.test.ts`, `tests/authz-audit.test.ts`,
`plugins/notivelo/skills/notivelo/SKILL.md`, `docs/DEPLOY_CONTRACT.md` (`FLOW_HOST`), `ARCHITECTURE.md` (Flow paragraph).

**(b) Frontend engineer** — touches only:
`package.json`/`package-lock.json` (`@xyflow/react`, `elkjs`), `src/App.tsx` (one lazy `/flow/*` route + return-to-path after
login), `src/flow/**`
(`FlowApp.tsx`, `GraphList.tsx`, `GraphCanvas.tsx`, `nodes/*.tsx`, `SidePanel.tsx`, `layout.ts` (elkjs), `api.ts` (calls via
`apiUrl`/`api()` from `src/api.ts`), `store.ts`, `events.ts` (subscribes to the `flow` event from `src/store/events.ts`'s client —
one small hook point there), `flow.css`), and an e2e smoke `tests/e2e/NN-flow.spec.ts`. Until the backend lands, develop against
a stub in `src/flow/api.ts` returning fixtures typed by `shared/flow.ts`.

Shared touch points (`shared/types.ts`, `src/store/events.ts`, `package-lock.json`) are one-line or owned by one side; merge order:
backend first, then frontend rebased on it.

**Running tests:** `npm ci && npm run typecheck && npm test` (node:test via `tsx`, in-memory SQLite). On the Work PC don't run them
(native `better-sqlite3` build + endpoint protection); CI runs them. `CI` (`.github/workflows/ci.yml`) triggers on **pull_request**
and on push to `main`/tags only, so a plain push to `feat/flow` runs nothing: CI needs a (draft) PR against main, which needs the
manager's/Devon's OK. Don't add `feat/**` to its push trigger: the `publish` job runs on any push.
