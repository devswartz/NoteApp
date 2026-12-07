// Demo content for Notivelo Flow: a graph "Notivelo architecture" that models Notivelo itself
// (~20 nodes, ~26 relationships of varied types and statuses, a custom type, two distinct relationships
// between one pair, parent/child grouping). Used by docs screenshots, e2e and local demos.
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
  description: 'How Notivelo fits together: the apps, the server and its parts, storage, hosting and distribution.',
};

/** The demo graph as one batch (camelCase, "$ref" temp ids). */
export function flowDemoOps(): FlowOp[] {
  const n = (ref: string, node: Extract<FlowOp, { op: 'create_node' }>['node']): FlowOp => ({ op: 'create_node', ref, node });
  const e = (edge: Extract<FlowOp, { op: 'create_edge' }>['edge']): FlowOp => ({ op: 'create_edge', edge });
  return [
    // ── Clients ──
    n('$web', { name: 'Web app', type: 'application', status: 'implemented', description: 'React 19 + Vite single-page app: notebooks, canvas pages, tasks.', metadata: { language: 'TypeScript', framework: 'React' }, links: [{ label: 'Open', url: 'https://app.notiveloapp.com' }] }),
    n('$flowui', { name: 'Flow canvas', type: 'module', status: 'in_development', description: 'Architecture maps at /flow (React Flow + elkjs), lazy-loaded.', parentId: '$web' }),
    n('$ios', { name: 'iOS app', type: 'application', status: 'in_development', description: 'Native SwiftUI app on the shared Rust core.', metadata: { language: 'Swift' } }),
    n('$mac', { name: 'Mac app', type: 'application', status: 'in_development', description: 'Native macOS app on the shared Rust core.', metadata: { language: 'Swift' } }),
    n('$win', { name: 'Windows app', type: 'application', status: 'in_development', description: 'Native Windows app on the shared Rust core.', metadata: { language: 'C#' } }),
    n('$electron', { name: 'Electron desktop shell', type: 'application', status: 'deprecated', description: 'The old desktop wrapper around the web app, replaced by the native apps.' }),
    n('$core', { name: 'Rust core', type: 'module', status: 'in_development', description: 'Shared model, sync and offline storage for the native apps.', metadata: { language: 'Rust' } }),
    n('$ai', { name: 'AI assistants', type: 'custom', customType: 'external client', status: 'implemented', description: 'Claude, ChatGPT and other MCP clients the user connects.' }),
    // ── Server ──
    n('$server', { name: 'Express server', type: 'service', status: 'implemented', description: 'Node 22 + Express 5, run from TypeScript with tsx. REST API under /api.', metadata: { language: 'TypeScript', runtime: 'Node 22' } }),
    n('$events', { name: 'Events WebSocket', type: 'service', status: 'implemented', description: '/api/events: live workspace events with replay on reconnect.', parentId: '$server' }),
    n('$collab', { name: 'Collab WebSocket', type: 'service', status: 'implemented', description: '/collab/<page>: Yjs page editing.', parentId: '$server' }),
    n('$mcp', { name: 'MCP connector', type: 'service', status: 'implemented', description: 'Stateless MCP server at /mcp for AI assistants.', parentId: '$server' }),
    n('$oauth', { name: 'OAuth server', type: 'service', status: 'implemented', description: 'Issues connector access tokens after the user consents.', parentId: '$server' }),
    n('$sync', { name: 'Nightly backup job', type: 'process', status: 'planned', description: 'Copies the SQLite file off the box every night.' }),
    // ── Data ──
    n('$db', { name: 'SQLite database', type: 'database', status: 'implemented', description: 'better-sqlite3, WAL, numbered SQL migrations.', metadata: { engine: 'SQLite' } }),
    n('$pages', { name: 'Pages and tasks', type: 'data_entity', status: 'implemented', description: 'Notebooks, sections, pages (Yjs docs) and tasks.', parentId: '$db' }),
    // ── Hosting and distribution ──
    n('$tunnel', { name: 'Cloudflare tunnel', type: 'custom', customType: 'network', status: 'implemented', description: 'Public hostnames to the homelab containers.' }),
    n('$nginx', { name: 'nginx site', type: 'service', status: 'implemented', description: 'Serves the static marketing site.' }),
    n('$marketing', { name: 'Marketing site', type: 'application', status: 'implemented', description: 'notiveloapp.com', links: [{ url: 'https://notiveloapp.com' }] }),
    n('$appstore', { name: 'App Store', type: 'custom', customType: 'store', status: 'implemented', description: 'TestFlight and the App Store for iOS and Mac.' }),
    n('$mail', { name: 'SMTP mail', type: 'custom', customType: 'external service', status: 'implemented', description: 'Verification, invites, reminders and digests.' }),

    // ── Relationships ──
    e({ sourceId: '$web', targetId: '$server', type: 'communicates_with', label: 'REST /api', status: 'implemented' }),
    e({ sourceId: '$web', targetId: '$events', type: 'communicates_with', label: 'live events', status: 'implemented' }),
    e({ sourceId: '$web', targetId: '$collab', type: 'communicates_with', label: 'Yjs sync', status: 'implemented' }),
    e({ sourceId: '$web', targetId: '$pages', type: 'exports', label: 'PDF / Markdown export', status: 'implemented' }),
    e({ sourceId: '$flowui', targetId: '$server', type: 'communicates_with', label: 'Flow API', status: 'in_development' }),
    e({ sourceId: '$ios', targetId: '$core', type: 'depends_on', status: 'in_development' }),
    e({ sourceId: '$mac', targetId: '$core', type: 'depends_on', status: 'in_development' }),
    e({ sourceId: '$win', targetId: '$core', type: 'depends_on', status: 'in_development' }),
    e({ sourceId: '$core', targetId: '$server', type: 'communicates_with', label: 'REST /api', status: 'in_development' }),
    e({ sourceId: '$core', targetId: '$collab', type: 'communicates_with', label: 'Yjs sync', status: 'planned' }),
    e({ sourceId: '$electron', targetId: '$web', type: 'depends_on', label: 'wraps', status: 'deprecated' }),
    e({ sourceId: '$ios', targetId: '$appstore', type: 'custom', customType: 'distributed via', label: 'TestFlight', status: 'implemented' }),
    e({ sourceId: '$mac', targetId: '$appstore', type: 'custom', customType: 'distributed via', status: 'in_development' }),
    // Two distinct relationships between the same pair:
    e({ sourceId: '$server', targetId: '$db', type: 'reads', label: 'queries', status: 'implemented' }),
    e({ sourceId: '$server', targetId: '$db', type: 'writes', label: 'writes and migrations', status: 'implemented' }),
    e({ sourceId: '$db', targetId: '$pages', type: 'contains', status: 'implemented' }),
    e({ sourceId: '$collab', targetId: '$pages', type: 'writes', label: 'page docs', status: 'implemented' }),
    e({ sourceId: '$mcp', targetId: '$pages', type: 'reads', status: 'implemented' }),
    e({ sourceId: '$mcp', targetId: '$pages', type: 'writes', label: 'versioned edits', status: 'implemented' }),
    e({ sourceId: '$mcp', targetId: '$oauth', type: 'depends_on', label: 'access tokens', status: 'implemented' }),
    e({ sourceId: '$oauth', targetId: '$db', type: 'writes', label: 'grants', status: 'implemented' }),
    e({ sourceId: '$ai', targetId: '$mcp', type: 'communicates_with', label: 'MCP over HTTPS', status: 'implemented' }),
    e({ sourceId: '$tunnel', targetId: '$server', type: 'communicates_with', label: 'app.notiveloapp.com', status: 'implemented' }),
    e({ sourceId: '$tunnel', targetId: '$nginx', type: 'communicates_with', label: 'notiveloapp.com', status: 'implemented' }),
    e({ sourceId: '$nginx', targetId: '$marketing', type: 'reads', label: 'static files', status: 'implemented' }),
    e({ sourceId: '$server', targetId: '$mail', type: 'depends_on', label: 'email', status: 'implemented' }),
    e({ sourceId: '$sync', targetId: '$db', type: 'reads', label: 'backup copy', status: 'planned' }),
  ];
}

/** In-process: creates the demo graph in `workspaceId` as `userId` (a member) through the Flow service. */
export async function seedFlowDemo(userId: string, workspaceId: string): Promise<FlowGraphFull> {
  const flow = await import('../server/flow/service.ts');
  const graph = flow.createGraph(userId, workspaceId, FLOW_DEMO_GRAPH);
  flow.batch(userId, graph.id, flowDemoOps());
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
  await call('POST', `/flow/graphs/${graph.id}/batch`, { ops: flowDemoOps() });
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
