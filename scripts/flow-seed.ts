// Demo content for Notivelo Flow: a graph "Notivelo architecture" that models Notivelo itself, arranged the way
// Devon reads it: an Interfaces group (web, iOS/iPadOS, macOS, Windows, Android, Flow, AI agents) calling into the
// Core (the server: API, sync, auth, MCP, notes/tasks/workspaces), with Data & infrastructure behind it.
// Sync, Auth and the MCP connector are parts of the API server (parentId: drawn stacked under it). 16 nodes,
// 24 relationships of varied types and statuses, custom types, two distinct relationships between one pair, three
// groups. The overview draws it as Interfaces → Core → Data with two bundled lines. Used by docs screenshots, e2e and local demos.
//
// Three ways in:
//   seedFlowDemo(userId, workspaceId)            in-process, through server/flow/service.ts (tests, this CLI)
//   seedFlowDemoViaApi(origin, token, workspaceId) over REST, as a signed-in user (Playwright e2e: no server import)
//   CLI:  DB_FILE=./data/noteapp.db FLOW_SEED_EMAIL=you@example.com [FLOW_SEED_WORKSPACE_ID=…] npx tsx scripts/flow-seed.ts
//         (the CLI writes to the database directly: stop the server first, or run it against a copy; never production)
// Each call creates a NEW graph (nothing is matched or overwritten).
import { pathToFileURL } from 'node:url';
import type { FlowGraphFull, FlowOp } from '../shared/flow.ts';

export const FLOW_DEMO_GRAPH = {
  name: 'Notivelo architecture',
  description: 'How Notivelo fits together: the interfaces people and agents use, the server core they call, and the data and infrastructure behind it.',
};

/** The demo graph as one batch (camelCase, "$ref" temp ids). */
export function flowDemoOps(): FlowOp[] {
  const n = (ref: string, node: Extract<FlowOp, { op: 'create_node' }>['node']): FlowOp => ({ op: 'create_node', ref, node });
  const e = (edge: Extract<FlowOp, { op: 'create_edge' }>['edge']): FlowOp => ({ op: 'create_edge', edge });
  return [
    // ── Interfaces: what people and agents use ──
    n('$web', { name: 'Web app', type: 'application', status: 'implemented', description: 'React single-page app at app.notiveloapp.com.', metadata: { language: 'TypeScript', framework: 'React' }, links: [{ label: 'Open', url: 'https://app.notiveloapp.com' }] }),
    n('$ios', { name: 'iOS & iPadOS app', type: 'application', status: 'in_development', description: 'Native SwiftUI app on the shared Rust core.', metadata: { language: 'Swift' } }),
    n('$mac', { name: 'macOS app', type: 'application', status: 'in_development', description: 'Native macOS app on the shared Rust core.', metadata: { language: 'Swift' } }),
    n('$win', { name: 'Windows app', type: 'application', status: 'in_development', description: 'Native Windows app on the shared Rust core.', metadata: { language: 'C#' } }),
    n('$android', { name: 'Android app', type: 'application', status: 'planned', description: 'Native Android app on the shared Rust core.', metadata: { language: 'Kotlin' } }),
    n('$flow', { name: 'Flow', type: 'module', status: 'in_development', description: 'Architecture maps at /flow (React Flow + elkjs).' }),
    n('$agents', { name: 'AI agents (MCP)', type: 'custom', customType: 'external client', status: 'implemented', description: 'Claude, ChatGPT and other MCP clients the user connects.' }),
    // ── Core: the server ──
    n('$api', { name: 'API server', type: 'service', status: 'implemented', description: 'Node + Express REST API under /api.', metadata: { language: 'TypeScript', runtime: 'Node 22' } }),
    n('$sync', { name: 'Sync', type: 'service', status: 'implemented', description: 'Yjs page editing and live workspace events over WebSockets.', parentId: '$api' }),
    n('$auth', { name: 'Auth', type: 'service', status: 'implemented', description: 'Sessions, passwords, email verification and OAuth for connectors.', parentId: '$api' }),
    n('$mcp', { name: 'MCP connector', type: 'service', status: 'implemented', description: 'Stateless MCP server at /mcp for AI agents.', parentId: '$api' }),
    n('$notes', { name: 'Notes, tasks & workspaces', type: 'data_entity', status: 'implemented', description: 'Workspaces, notebooks, sections, pages (Yjs docs) and tasks.' }),
    // ── Data and infrastructure ──
    n('$db', { name: 'SQLite database', type: 'database', status: 'implemented', description: 'better-sqlite3, WAL, numbered SQL migrations.', metadata: { engine: 'SQLite' } }),
    n('$media', { name: 'Media storage', type: 'custom', customType: 'file storage', status: 'implemented', description: 'Uploaded images and files.' }),
    n('$homelab', { name: 'Homelab & Cloudflare', type: 'custom', customType: 'hosting', status: 'implemented', description: 'Containers on the homelab behind a Cloudflare tunnel.' }),
    n('$push', { name: 'Push services', type: 'custom', customType: 'external service', status: 'in_development', description: 'APNs, WNS and FCM notifications to the native apps.' }),

    // ── Interfaces into the core ──
    e({ sourceId: '$web', targetId: '$api', type: 'communicates_with', label: 'REST /api', status: 'implemented' }),
    e({ sourceId: '$web', targetId: '$sync', type: 'communicates_with', label: 'Yjs + live events', status: 'implemented' }),
    e({ sourceId: '$web', targetId: '$auth', type: 'depends_on', label: 'sign in', status: 'implemented' }),
    e({ sourceId: '$ios', targetId: '$api', type: 'communicates_with', label: 'REST /api', status: 'in_development' }),
    e({ sourceId: '$ios', targetId: '$sync', type: 'communicates_with', label: 'Yjs sync', status: 'in_development' }),
    e({ sourceId: '$mac', targetId: '$api', type: 'communicates_with', label: 'REST /api', status: 'in_development' }),
    e({ sourceId: '$mac', targetId: '$sync', type: 'communicates_with', label: 'Yjs sync', status: 'in_development' }),
    e({ sourceId: '$win', targetId: '$api', type: 'communicates_with', label: 'REST /api', status: 'in_development' }),
    e({ sourceId: '$win', targetId: '$sync', type: 'communicates_with', label: 'Yjs sync', status: 'in_development' }),
    e({ sourceId: '$android', targetId: '$api', type: 'communicates_with', label: 'REST /api', status: 'planned' }),
    e({ sourceId: '$flow', targetId: '$api', type: 'communicates_with', label: 'Flow API', status: 'in_development' }),
    e({ sourceId: '$agents', targetId: '$mcp', type: 'communicates_with', label: 'MCP over HTTPS', status: 'implemented' }),
    // ── Inside the core ──
    e({ sourceId: '$mcp', targetId: '$auth', type: 'depends_on', label: 'access tokens', status: 'implemented' }),
    e({ sourceId: '$mcp', targetId: '$notes', type: 'writes', label: 'versioned edits', status: 'implemented' }),
    e({ sourceId: '$api', targetId: '$notes', type: 'writes', label: 'reads and writes', status: 'implemented' }),
    e({ sourceId: '$sync', targetId: '$notes', type: 'writes', label: 'page docs', status: 'implemented' }),
    // ── Core onto data and infrastructure ──
    // Two distinct relationships between the same pair:
    e({ sourceId: '$api', targetId: '$db', type: 'reads', label: 'queries', status: 'implemented' }),
    e({ sourceId: '$api', targetId: '$db', type: 'writes', label: 'writes and migrations', status: 'implemented' }),
    e({ sourceId: '$notes', targetId: '$db', type: 'custom', customType: 'stored in', status: 'implemented' }),
    e({ sourceId: '$auth', targetId: '$db', type: 'writes', label: 'sessions and grants', status: 'implemented' }),
    e({ sourceId: '$api', targetId: '$media', type: 'writes', label: 'uploads', status: 'implemented' }),
    e({ sourceId: '$api', targetId: '$push', type: 'communicates_with', label: 'notifications', status: 'in_development' }),
    e({ sourceId: '$api', targetId: '$homelab', type: 'depends_on', label: 'hosted on', status: 'implemented' }),
    e({ sourceId: '$sync', targetId: '$homelab', type: 'depends_on', label: 'hosted on', status: 'implemented' }),
  ];
}

/**
 * Where the demo graph's cards sit: three columns read left to right (interfaces, the server, data and
 * infrastructure). Positions are layout only; nothing in the graph says which column a node is in.
 */
export function flowDemoPositions(refs: Record<string, string>): { nodeId: string; x: number; y: number }[] {
  const cols = [
    ['$web', '$ios', '$mac', '$win', '$android', '$flow', '$agents'],
    ['$api', '$sync', '$auth', '$mcp', '$notes'],
    ['$db', '$media', '$homelab', '$push'],
  ];
  const longest = Math.max(...cols.map((c) => c.length));
  return cols.flatMap((c, i) =>
    c.map((r, j) => ({ nodeId: refs[r]!, x: i * (232 + 150), y: Math.round(((longest - c.length) * (76 + 36)) / 2 + j * (76 + 36)) })),
  );
}

/** In-process: creates the demo graph in `workspaceId` as `userId` (a member) through the Flow service. */
export async function seedFlowDemo(userId: string, workspaceId: string): Promise<FlowGraphFull> {
  const flow = await import('../server/flow/service.ts');
  const graph = await flow.createGraph(userId, workspaceId, FLOW_DEMO_GRAPH);
  const { refs } = await flow.batch(userId, graph.id, flowDemoOps());
  await flow.arrange(userId, graph.id, { positions: flowDemoPositions(refs) });
  return flow.getGraph(userId, graph.id);
}

/** Over REST as a signed-in user (`token` = an access token, `origin` like http://localhost:4417). */
export async function seedFlowDemoViaApi(origin: string, token: string, workspaceId: string): Promise<FlowGraphFull> {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${origin.replace(/\/+$/, '')}/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
    return data;
  };
  const graph = await call('POST', `/workspaces/${workspaceId}/flow/graphs`, FLOW_DEMO_GRAPH);
  const { refs } = await call('POST', `/flow/graphs/${graph.id}/batch`, { ops: flowDemoOps() });
  await call('PUT', `/flow/graphs/${graph.id}/arrange`, { positions: flowDemoPositions(refs) });
  return (await call('GET', `/flow/graphs/${graph.id}`)) as FlowGraphFull;
}

async function main() {
  const email = process.env.FLOW_SEED_EMAIL;
  if (!process.env.DB_FILE || !email) {
    console.error('Usage: DB_FILE=… FLOW_SEED_EMAIL=… [FLOW_SEED_WORKSPACE_ID=…] npx tsx scripts/flow-seed.ts');
    process.exit(1);
  }
  const { db } = await import('../server/db.ts');
  const user = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email) as { id: string } | undefined;
  if (!user) throw new Error('No account with that email in this database');
  const wsId =
    process.env.FLOW_SEED_WORKSPACE_ID ||
    (db.prepare("SELECT workspace_id FROM workspace_members WHERE user_id = ? AND role IN ('owner','admin','member') ORDER BY joined_at LIMIT 1").get(user.id) as { workspace_id: string } | undefined)
      ?.workspace_id;
  if (!wsId) throw new Error('That account is not a member of any workspace');
  const full = await seedFlowDemo(user.id, wsId);
  console.log(`Created "${full.graph.name}" (${full.graph.id}): ${full.nodes.length} nodes, ${full.edges.length} relationships, workspace ${wsId}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
