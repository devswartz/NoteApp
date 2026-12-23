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
- **Layout is separate from semantics.** Agents don't need `flow_layout`: they read relationships, and can place cards with `flow_arrange` (§Layout). Nodes with no layout row are auto-placed by the client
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
`server/flow/service.ts`. Positions are for humans: agents get them only when they ask (`include_positions`) and set them with `flow_arrange` (§Layout).

| Tool | Args | Kind |
|---|---|---|
| `flow_list_graphs` | `workspace_id?` (default all your workspaces) | read |
| `flow_get_graph` | `graph_id`, `max_nodes?` (default 500), `compact?`, `include_positions?`, `include_quality?` | read: `{graph, layout_settings, nodes, relationships}`, truncated with a notice; positions and `layout_quality` only if asked |
| `flow_snapshot` | `graph_id`, `labels?`, `max_px?` (default 2000, max 4000) | read (`readOnlyHint`): a PNG (MCP image content) of the graph as laid out, plus `{width, height, verdict}` (§Auto layout) |
| `flow_search` | `query`, `workspace_id?`, `graph_id?`, `type?`, `status?`, `limit`, `offset` | read |
| `flow_node_relationships` | `node_id`, `direction: in\|out\|both` | read |
| `flow_traverse` | `node_id`, `direction: up\|down\|both`, `depth` (1–10, default 3), `edge_types?` | read |
| `flow_create_graph` | `workspace_id`, `name`, `description?` | write |
| `flow_create_node` / `flow_update_node` / `flow_delete_node` | `graph_id`, fields / `node_id`, patch / `node_id` | write (delete: `destructiveHint`) |
| `flow_create_relationship` / `flow_update_relationship` / `flow_delete_relationship` | `graph_id, source_id, target_id, type, …` / `relationship_id`, patch / `relationship_id` | write |
| `flow_batch` | `graph_id`, `ops` (same `FlowOp` shape, snake_case), `expected_version?` | write, atomic, temp refs `$name` |
| `flow_arrange` | `graph_id`, one of `auto?{direction, same_layer, order, relative, centre, pin, density, aspect_ratio, wrap, spacing, layer_spacing}` / `positions?[{node_id, x, y}]` / `pattern?` (`row`\|`column`\|`grid`\|`circle`) + `node_ids?`, `centre_node_id?`, `radius?`, `origin?`, `spacing?`, `columns?` / `clear?`, `expected_version?` | write: layout only (§Layout); returns the saved positions, the quality report, (auto) `unmet` hints and `undo_point` (the revision holding the layout before it) |
| `flow_history` | `graph_id`, `limit?` (default 30) | read: revisions newest first (who, `by_agent`, when, summary) and what Undo would take back (§History) |
| `flow_restore` | `graph_id`, `revision_id` | write (`destructiveHint`, idempotent): the graph as it was right after that revision, recorded as a new revision |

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
  `PUT` layout (debounced). Parent nodes are drawn as ordinary cards with an "in …" caption.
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

## Layout (replaces "Groups", v1.5.16 onwards; branch feat/flow-grid)

**No groups.** v1.5.16 shipped named groups, inferred from where cards sit. Devon removed them: where cards sit is
layout, nothing more ("sometimes items in a group may be positioned in a circle around a core"), so it is never drawn
as a grouping and never inferred. There are no group labels, port bars, group columns or group bundles. Agents
understand a graph from its **relationships**, not from positions; positions are for humans only.

**Model.** Migration 028 converts any existing group arrangement into stored x/y (`flow_layout`: each grouped node
without a saved position gets the slot the column layout gave it, so current graphs keep their look), bumps their
`layout_version`, then forgets the groups. The tables/columns (`flow_groups`, `flow_nodes.group_id/group_pos`,
`flow_graphs.group_direction`) stay because SQLite cannot drop a column with a foreign key, but nothing reads them.
`FlowGraphFull` has `layout`, `snapToGrid`, `gridSize`; no `groups`/`groupDirection`; `FlowNode` has no `groupId`.
Removed: `PUT /flow/graphs/:gid/groups`, `PATCH /flow/groups/:id`, `flowOutline`, `inferGroups`.

**Layout data.** `flow_layout (graph_id, node_id, x, y, style)`: `x,y` are the card's top-left; `style` holds a card's
manual size `{w, h}`. Layout writes bump only `layout_version`. `PUT /flow/graphs/:gid/layout` takes `positions`
(with optional `style`), `remove`, and the shared grid settings `snapToGrid` / `gridSize` (8, 16, 24 or 32; default 16,
off), saved per graph (`flow_graphs.snap_to_grid/grid_size`, migration 027) so every user and device sees the same.

**Arrange (agents).** `PUT /flow/graphs/:gid/arrange` and the `flow_arrange` tool call one function, `arrange`
(layout only; never changes nodes or relationships; bumps `layoutVersion`). Exactly one of:
- `positions: [{node_id, x, y}]` exact top-left positions;
- `pattern` with `node_ids` in order: `row`, `column`, `grid` (`columns`, default about square) from `origin` (default:
  where the first node is, else 0,0) with `spacing` px between cards (default 40; a card is planned as 320×100 (the widest)), or
  `circle`: `centre_node_id` at `origin` (a centre point; default where it is now), `node_ids` clockwise from the top at
  `radius` px (default wide enough not to overlap);
- `clear: true`: forget every saved position and card size; the client lays the graph out afresh.
Patterns snap to the grid when snap to grid is on. Validation (400): unknown node ids, a node twice in `positions`, more
than one mode, a pattern without nodes, coordinates out of range.

**Reading.** `flow_get_graph` returns `{graph, layout_settings, nodes, relationships}`; `include_positions: true` adds
`x`, `y` to nodes that have a saved position (off by default). No groups, no outline.

**Drawing.** Dragging a card just saves its x/y (snapped to the grid when on). Positions: an unsaved drag > a saved
position > where this client auto-placed a node before > auto layout (elkjs) for the rest. "Auto layout" forgets every
hand-made card size and asks the server to lay every node out (`PUT …/arrange {auto: {}, resetSizes: true, sizes}` with
the sizes this client measured), the same engine an agent's `flow_arrange auto` runs (§Auto layout).

**Overview and focus.**
- Every real relationship is drawn, as a floating edge (src/flow/edgeRoute.ts, computed from the live positions, so
  moving a card re-routes it). **Sides** come from the real gap between the card edges, not the angle between centres:
  if the other card lies clearly beside (its near edge past this card's far edge, with room for both stubs, 32 px), the
  line uses the facing left/right sides; top/bottom only when the cards overlap horizontally (stacked) or are only just
  beside with one well above the other. **Ends** sit at the middle of the side, or spread along it (≤ 22 px apart,
  ≥ 12 px from the corners, ordered by where each line's other end is: by y on left/right sides, by x on top/bottom,
  so they don't cross) when several lines use one side;
  several relationships between one pair get their own ends and run side by side. Each end leaves (and the arrowhead
  enters) perpendicular to its side with a 16 px straight stub, then a smooth curve whose control points continue
  straight out of the stubs. Every relationship uses this one style (curves and right-angle routes sharing a side
  cross each other); if the curve would run under another card, a flatter or rounder curve, or an S-curve through a
  free channel between the cards, whichever crosses the least card area, is drawn instead. Labels show on hover.
- Focus: selecting a node (or a relationship) shows its relationships with labels (in and out tinted differently) and
  dims the rest. Clicking empty canvas (or Escape) returns to the overview.
- "Show all connections" draws every relationship with its label. It is a toggle (pressed look, `aria-pressed`) that
  stays on until turned off and is remembered per graph on the device (`noteapp.flow.showAll.<graphId>`). While it is
  on, a label with no free spot still shows as a label at the least crowded spot (fewest cards, then labels, covered)
  instead of a dot. (Until v1.5.24 every such label became a dot ~90 ms after it was drawn, which on most graphs was
  all of them: the toggle looked as if it flashed and switched itself off.)
- Labels and placement are collision-aware: for each visible label the canvas tries points along the edge path
  (t = 0.5, 0.4, 0.6, 0.3, …), rejects a spot whose box (6 px padding) overlaps a card or a label placed before it
  (selected edge first, then by id), and takes the first free one; with none free the edge shows a small dot whose
  hover tooltip shows the label above everything. Recomputed (throttled) when cards move. Labels are drawn inside the
  zoomed viewport, so their boxes are in flow units and don't depend on the zoom. Labels longer than 24 characters
  are truncated; the full text is in the tooltip.

**Cards.** The title and description wrap to at most two lines; width follows the text between 200 and 320 px; layout
uses the real sizes. A selected card shows resize handles; a manual size is saved in `style` `{w, h}` (layout, bumps
`layoutVersion`); "Auto layout" or `clear` resets it. Snap to grid: a toolbar button (grid icon) opens a popover with
on/off and 8/16/24/32 px; when on, React Flow snaps drags to the grid and the dotted background gap matches it.

## Auto layout, quality report and snapshot (v1.5.22 onwards; agents arrange with intent, then check and look)

Agents placed cards badly with raw x/y and never saw the result. Now they describe intent, the server computes real
positions, every arrange call says how good the result is, and `flow_snapshot` shows it.

**Auto layout** (`shared/flowLayout.ts`, used by the server and the web app). `flow_arrange` / `PUT …/arrange` mode
`auto` runs elkjs (`elk.bundled.js`, no worker, so it runs in Node) with the layered algorithm, network-simplex
placement and LAYER_SWEEP crossing minimisation, on the cards' real sizes: a hand-made size saved in `style` `{w, h}`,
else the size the web app measured (`sizes`, sent by the "Auto layout" button), else the size the card's text needs,
estimated without a browser (average glyph widths; 200–320 wide). Snapped to the graph's grid when snap is on. Hints:
- `direction`: `left_to_right` (default) or `top_to_bottom`;
- `sameLayer`: lists of nodes in one layer (one column, or one row top to bottom);
- `order`: lists of nodes in this order along their layer;
- `relative`: `{node, relation, other}` with `left_of | right_of | above | below | aligned_with`, best effort;
- `centre`: a node placed in the middle of its layer;
- `pin`: nodes that keep their saved position (400 if they have none);
- `density`: `compact` (default; the web app's picker next to "Auto layout", remembered per graph), `normal` or
  `roomy`. The gap between layers is what the relationship labels need (a label sits on its line where it clears
  every card, so left to right needs about a label's width between layers, top to bottom a label's height): compact
  leaves room for the median label (72–150 px), normal for the longest (120–210, about the old default), roomy more
  (180–300); cards in a layer are 24 / 40 / 72 px apart;
- `spacing` (in a layer) and `layerSpacing` (between layers) override the density (before v1.5.24: 56 and 180);
- `aspectRatio` (default 1.6, a 16:10 screen) and `wrap` (default true): a long chain is cut between layers into bands
  (rows left to right, columns top to bottom) in snake order (every other band runs back, so the line to the next
  band is short), using the fewest bands that let the whole graph be seen at the largest zoom on a screen of that
  shape (900 px high); only when that zoom is at least 1.2× what one strip allows, and never with `pin`.

Measured on the seeded demo graph (16 nodes, 24 relationships, 4 layers; fit zoom on a 1380×640 canvas, at most 1.1):
old defaults 1820×875 px, fit zoom 0.73; compact 1584×683, 0.87; normal 1822×779, 0.76; roomy 2062×971, 0.66.
A 14-step chain: one 5140×76 strip (fit zoom 0.27) becomes three snake rows, 1432×444 (0.96), clean.
Screenshots `16-auto-layout` (before) and `17-compact` (after).

elkjs 0.10 ignores ELK's per-node layer/order constraint options in the layered algorithm (checked), so hints run in
passes: (A) a plain layered run gives each node a layer (read back from where it sits on the main axis); (B) the
layer hints move nodes between layers (`sameLayer`, `aligned_with`, and `left_of`/`right_of` (or `above`/`below` top to
bottom) as "at least one layer after"), relationship directions are kept where the hints allow (if they can't all
hold, the hints win), and ELK runs again with those layers fixed (INTERACTIVE layering and cycle breaking) and its own
crossing minimisation choosing the order within each layer; relationships between two nodes put in one layer are left
out of that run (ELK would split them) and drawn across the layer; (C) `order`, the across-the-flow relations and
`centre` then rearrange the order within layers and ELK runs once more with that order fixed (INTERACTIVE crossing
minimisation) just to place the cards. `pin` is applied last: pinned cards stay, everything else moves by the pinned
cards' median shift and is pushed across the flow until it is clear of them. With no hints it is the plain layered
layout the app always used. Hints the final positions don't meet are returned as `unmet` (checked geometrically).

**Quality report** (`shared/flowQuality.ts`), returned by every arrange call (`quality`) and by `flow_get_graph` with
`include_quality: true` (`layout_quality`): overlapping card pairs; edge crossings; relationships whose line runs more
than 4 px under a card other than its own two; total, mean and longest line length; the bounding box and its aspect
ratio (`aspectRatio`, width:height); and a verdict
("clean", or e.g. "2 overlaps, 5 crossings, 1 edge through cards"). Up to 20 examples of each, by name in MCP. The
geometry is the canvas's own: `shared/flowEdgeRoute.ts` (moved from `src/flow/edgeRoute.ts`, which re-exports it):
the same sides, spread ends, stubs and curve choice, with the same lane offsets for parallel relationships, sampled
as a polyline (24 points per curve). So the crossings are those of the drawn floating edges, not of straight
centre-to-centre lines; approximations: the canvas measures card sizes in the browser while the server estimates
them for cards without a saved size, and above 3 000 relationships the lines are taken as straight port-to-port
segments (`geometry: straight`). Self-loops are left out. Nodes without a saved position are placed the way the app
places them and counted in `estimated_positions`.

**Snapshot.** `flow_snapshot` (read-only, `readOnlyHint`, viewer access) returns an MCP image (PNG) and
`{width, height, verdict}`. `server/flow/snapshot.ts` builds an SVG from the same positions, sizes and edge routes
(cards with type colour, name, description and status dot; lines coloured by type with arrowheads, dashed when
planned; labels when `labels: true`) and renders it with `@resvg/resvg-js` (native, prebuilt per platform; loaded on
first use only) with a bundled font (`dejavu-fonts-ttf`: the server image has no system fonts). Longest side
`max_px`, default 2000, at most 4000, never enlarged more than 2×. Not pixel-identical to the web app, but faithful
in positions, sizes and routes.

**No new routes.** Auto layout is a mode of `PUT /flow/graphs/:gid/arrange` (member); the quality report and the
snapshot are MCP-only reads that call the same service (`graphQuality`, `snapshot`).


## History (v1.5.24 onwards; undo and redo for people and agents)

An agent's `flow_arrange` once overwrote a graph's hand-made positions with no way back. Now every change is kept.

**Revisions** (`server/flow/history.ts`, migration 030 `flow_revisions`). Every committed write to a graph records a
revision in the same transaction: node and relationship edits, batches, layout saves (drags, card sizes, grid),
arrange (positions, patterns, auto layout, clear), renames, and undo/redo/restore themselves. A revision holds the
graph's whole state right after the change (name, description, grid, nodes, relationships and layout rows as stored,
gzipped JSON: a few KB) plus who (`user_id`; `actor_kind` `user` or `agent`, with the AI app's name for changes made
through the connector, set by `flowActor` (AsyncLocalStorage) around the `flow_*` tools), when, a summary (from the
ops: 'Added card “X”', 'Edited card “Y” (status)', 'Auto layout of 16 cards (compact)', or a diff such as
'3 cards moved') and the graph's version numbers. Snapshots rather than inverse operations: restoring one can't drift
when people and agents edit at once, and a graph is small. A graph created before history existed records a `base`
revision (its state before the first change) when it is first changed; a new graph starts with `created`.
Kept per graph: the last 100 revisions, and any younger than 30 days, within 16 MB (never more than 1 000); the
newest two always stay. Pruned on write. The table is new and created `IF NOT EXISTS`; nothing existing changes.

**Restore, undo, redo.** Restoring writes a revision's state back (nodes and relationships made later are deleted,
deleted ones come back with their ids, layout and grid replaced) and records a NEW revision (`restore`, `undo` or
`redo`, with `target_id`): history is never rewound, so a restore can itself be undone. `version` is bumped when the
graph's meaning changed, `layoutVersion` always; live events go out as for any write. The undo stack is derived from
the revisions (`stackOf`): normal changes push, `undo` pops the change it took back onto a redo stack, `redo` pushes
it back, any other change clears redo; the oldest revision kept is the floor. Undo restores the state before the
latest change still in effect, whoever made it; the client passes the revision id it showed (`expectedRevisionId`),
and if the history moved on since, nothing happens (409 `history_changed`).

**REST** (viewer reads, member writes; in `tests/authz-audit.test.ts`): `GET /flow/graphs/:gid/history?limit=`
(`{revisions, undo, redo, canRestore}`; `undo`/`redo` say which revision they'd take back, whose state they'd restore
and whether it was the caller's own), `POST /flow/graphs/:gid/history/:rid/restore`, `POST /flow/graphs/:gid/undo`,
`POST /flow/graphs/:gid/redo`. **MCP**: `flow_history`, `flow_restore`; `flow_arrange` returns `undo_point`.

**Web app.** Undo and Redo buttons in the graph bar and Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z (and Ctrl+Y) outside text
fields; a drag still waiting to be saved is saved first. Undoing or redoing a change made by someone else, or by an
AI app, asks first and names them. A History panel (toggle in the bar) lists revisions newest first with who (a
person, or "Claude (AI, for Devon)"), when and what; members can restore any version (the dialog says how many later
changes it takes back and by whom). Screenshot `18-history`.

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

**Running tests:** `npm ci && npm run typecheck && npm test` (node:test via `tsx`, in-memory SQLite). On the development PC don't run them
(native `better-sqlite3` build + endpoint protection); CI runs them. `CI` (`.github/workflows/ci.yml`) triggers on **pull_request**
and on push to `main`/tags only, so a plain push to `feat/flow` runs nothing: CI needs a (draft) PR against main, which needs the
manager's/Devon's OK. Don't add `feat/**` to its push trigger: the `publish` job runs on any push.
