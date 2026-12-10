// Notivelo Flow (server/flow/service.ts, server/routes/flow.ts, server/flowHost.ts; docs/flow/DESIGN.md):
// validation, permissions, batch atomicity and refs, cascades, traversal, live events, the FLOW_HOST redirect
// and the demo seed. The MCP front door is in tests/mcp.test.ts; every route is also in tests/authz-audit.test.ts.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WS from 'ws';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { FlowBatchResult, FlowEdge, FlowGraph, FlowGraphFull, FlowNode, FlowTraversal } from '../shared/flow.ts';

let app: TestApp;
let owner: TestUser, viewer: TestUser, member: TestUser, stranger: TestUser;
const saved = { PUBLIC_URL: process.env.PUBLIC_URL, FLOW_HOST: process.env.FLOW_HOST };

before(async () => {
  process.env.PUBLIC_URL = 'https://app.example.test';
  process.env.FLOW_HOST = 'flow.example.test';
  app = await startTestApp();
  [owner, viewer, member, stranger] = await Promise.all(['FlowOwner', 'FlowViewer', 'FlowMember', 'FlowStranger'].map((n) => app.signUp(n)));
  await app.call('POST', `/workspaces/${owner.wsId}/members`, owner.token, { email: viewer.user.email, role: 'viewer' });
  await app.call('POST', `/workspaces/${owner.wsId}/members`, owner.token, { email: member.user.email, role: 'member' });
});
after(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await app.close();
});

let seq = 0;
async function newGraph(u: TestUser = owner, ws = owner.wsId): Promise<FlowGraph> {
  const r = await app.call('POST', `/workspaces/${ws}/flow/graphs`, u.token, { name: `Graph ${++seq}` });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
async function node(g: string, body: Record<string, unknown>, u: TestUser = owner): Promise<FlowNode> {
  const r = await app.call('POST', `/flow/graphs/${g}/nodes`, u.token, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
async function edge(g: string, body: Record<string, unknown>): Promise<FlowEdge> {
  const r = await app.call('POST', `/flow/graphs/${g}/edges`, owner.token, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}
const full = async (g: string): Promise<FlowGraphFull> => (await app.call('GET', `/flow/graphs/${g}`, owner.token)).data;

test('validation: bad enums, custom without customType, bad links, oversize metadata, cross-graph edges and parents, cycles → 400', async () => {
  const g = (await newGraph()).id;
  const other = (await newGraph()).id;
  const a = await node(g, { name: 'A', type: 'service' });
  const b = await node(g, { name: 'B', type: 'database', status: 'implemented' });
  const x = await node(other, { name: 'X', type: 'module' });
  const bad = async (path: string, body: unknown, method = 'POST') => {
    const r = await app.call(method, path, owner.token, body);
    assert.equal(r.status, 400, `${method} ${path} ${JSON.stringify(body)} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data.error as string;
  };
  assert.match(await bad(`/flow/graphs/${g}/nodes`, { name: 'N', type: 'spaceship' }), /type/);
  assert.match(await bad(`/flow/graphs/${g}/nodes`, { name: 'N', type: 'service', status: 'done' }), /status/);
  assert.match(await bad(`/flow/graphs/${g}/nodes`, { name: 'N', type: 'custom' }), /customType/);
  await bad(`/flow/graphs/${g}/nodes`, { name: 'N', type: 'service', customType: 'nope' });
  await bad(`/flow/graphs/${g}/nodes`, { name: '', type: 'service' });
  await bad(`/flow/graphs/${g}/nodes`, { name: 'N', type: 'service', links: [{ url: 'javascript:alert(1)' }] });
  await bad(`/flow/graphs/${g}/nodes`, { name: 'N', type: 'service', metadata: { big: 'x'.repeat(17 * 1024) } });
  await bad(`/flow/graphs/${g}/nodes`, { name: 'N', type: 'service', metadata: ['not', 'an', 'object'] });
  await bad(`/flow/graphs/${g}/edges`, { sourceId: a.id, targetId: b.id, type: 'eats' });
  await bad(`/flow/graphs/${g}/edges`, { sourceId: a.id, targetId: b.id, type: 'custom' });
  assert.match(await bad(`/flow/graphs/${g}/edges`, { sourceId: a.id, targetId: x.id, type: 'reads' }), /not a node in this graph/);
  assert.match(await bad(`/flow/graphs/${g}/nodes`, { name: 'C', type: 'module', parentId: x.id }), /not a node in this graph/);
  await bad(`/flow/edges/${(await edge(g, { sourceId: a.id, targetId: b.id, type: 'reads' })).id}`, { targetId: x.id }, 'PATCH');
  // Cycles: B inside A, then A inside B.
  assert.equal((await app.call('PATCH', `/flow/nodes/${b.id}`, owner.token, { parentId: a.id })).status, 200);
  assert.match(await bad(`/flow/nodes/${a.id}`, { parentId: b.id }, 'PATCH'), /cycle/);
  assert.match(await bad(`/flow/nodes/${a.id}`, { parentId: a.id }, 'PATCH'), /own parent/);
  // Valid custom types are kept; changing to a built-in type clears customType.
  const c = await node(g, { name: 'Tunnel', type: 'custom', customType: 'network', links: [{ url: 'https://x.example' }, { label: 'page', url: '/w/abc/p/def' }] });
  assert.equal(c.customType, 'network');
  const c2 = (await app.call('PATCH', `/flow/nodes/${c.id}`, owner.token, { type: 'service' })).data as FlowNode;
  assert.equal(c2.type, 'service');
  assert.equal(c2.customType, null);
  // Several distinct edges between the same two nodes, and self-loops, are allowed.
  await edge(g, { sourceId: a.id, targetId: b.id, type: 'writes' });
  await edge(g, { sourceId: a.id, targetId: b.id, type: 'custom', customType: 'replicates' });
  await edge(g, { sourceId: a.id, targetId: a.id, type: 'depends_on' });
  assert.equal((await full(g)).edges.filter((e) => e.sourceId === a.id && e.targetId === b.id).length, 3);
});

test('permissions: viewers read but get 403 on every write; strangers get 404; members write', async () => {
  const g = (await newGraph()).id;
  const a = await node(g, { name: 'A', type: 'application' });
  const b = await node(g, { name: 'B', type: 'database' });
  const e = await edge(g, { sourceId: a.id, targetId: b.id, type: 'reads' });
  const reads = [
    `/workspaces/${owner.wsId}/flow/graphs`,
    `/workspaces/${owner.wsId}/flow/search?q=A`,
    `/flow/graphs/${g}`,
    `/flow/graphs/${g}/version`,
    `/flow/nodes/${a.id}/relationships`,
    `/flow/nodes/${a.id}/traverse`,
  ];
  const writes: [string, string, unknown][] = [
    ['POST', `/workspaces/${owner.wsId}/flow/graphs`, { name: 'V' }],
    ['PATCH', `/flow/graphs/${g}`, { name: 'Renamed' }],
    ['POST', `/flow/graphs/${g}/nodes`, { name: 'V', type: 'module' }],
    ['PATCH', `/flow/nodes/${a.id}`, { name: 'V' }],
    ['POST', `/flow/graphs/${g}/edges`, { sourceId: a.id, targetId: b.id, type: 'writes' }],
    ['PATCH', `/flow/edges/${e.id}`, { label: 'V' }],
    ['PUT', `/flow/graphs/${g}/layout`, { positions: [{ nodeId: a.id, x: 1, y: 2 }] }],
    ['POST', `/flow/graphs/${g}/batch`, { ops: [{ op: 'create_node', node: { name: 'V', type: 'module' } }] }],
    ['DELETE', `/flow/edges/${e.id}`, undefined],
    ['DELETE', `/flow/nodes/${b.id}`, undefined],
    ['DELETE', `/flow/graphs/${g}`, undefined],
  ];
  for (const p of reads) {
    assert.equal((await app.call('GET', p, viewer.token)).status, 200, `viewer GET ${p}`);
    assert.equal((await app.call('GET', p, stranger.token)).status, 404, `stranger GET ${p}`);
  }
  for (const [m, p, body] of writes) {
    assert.equal((await app.call(m, p, viewer.token, body)).status, 403, `viewer ${m} ${p}`);
    assert.equal((await app.call(m, p, stranger.token, body)).status, 404, `stranger ${m} ${p}`);
  }
  assert.equal((await full(g)).nodes.length, 2, 'nothing changed');
  // The stranger's own workspace doesn't reach into ours either (search is scoped to their memberships).
  assert.deepEqual((await app.call('GET', `/workspaces/${stranger.wsId}/flow/search?q=A`, stranger.token)).data, []);
  // A member writes.
  const n = await node(g, { name: 'By member', type: 'process' }, member);
  assert.equal((await app.call('PATCH', `/flow/nodes/${n.id}`, member.token, { status: 'implemented' })).data.status, 'implemented');
  assert.equal((await app.call('DELETE', `/flow/graphs/${g}`, member.token)).status, 204);
});

test('batch: atomic (a failing op rolls back everything, version unchanged), $refs resolve, expectedVersion → 409', async () => {
  const g = (await newGraph()).id;
  const v0 = (await app.call('GET', `/flow/graphs/${g}/version`, owner.token)).data as { version: number; layoutVersion: number };
  const failing = await app.call('POST', `/flow/graphs/${g}/batch`, owner.token, {
    ops: [
      { op: 'create_node', ref: '$a', node: { name: 'A', type: 'service' } },
      { op: 'create_edge', edge: { sourceId: '$a', targetId: '$a', type: 'depends_on' } },
      { op: 'create_edge', edge: { sourceId: '$a', targetId: '$missing', type: 'reads' } },
    ],
  });
  assert.equal(failing.status, 400);
  assert.equal(failing.data.opIndex, 2);
  assert.match(failing.data.error, /\$missing/);
  const after1 = await full(g);
  assert.equal(after1.nodes.length + after1.edges.length, 0, 'nothing was kept');
  assert.equal(after1.graph.version, v0.version);
  // Invalid shape in a later op: also nothing applied, and the index is reported.
  const shape = await app.call('POST', `/flow/graphs/${g}/batch`, owner.token, { ops: [{ op: 'create_node', node: { name: 'A', type: 'service' } }, { op: 'explode' }] });
  assert.equal(shape.status, 400);
  assert.equal(shape.data.opIndex, 1);
  assert.equal((await full(g)).nodes.length, 0);

  const ok = await app.call('POST', `/flow/graphs/${g}/batch`, owner.token, {
    expectedVersion: v0.version,
    ops: [
      { op: 'create_node', ref: '$sys', node: { name: 'System', type: 'application' } },
      { op: 'create_node', ref: '$api', node: { name: 'API', type: 'service', parentId: '$sys' } },
      { op: 'create_node', ref: '$db', node: { name: 'DB', type: 'database' } },
      { op: 'create_edge', ref: '$r', edge: { sourceId: '$api', targetId: '$db', type: 'reads' } },
      { op: 'create_edge', edge: { sourceId: '$api', targetId: '$db', type: 'writes' } },
      { op: 'update_edge', id: '$r', patch: { label: 'queries' } },
      { op: 'update_node', id: '$db', patch: { status: 'implemented' } },
    ],
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const res = ok.data as FlowBatchResult;
  assert.equal(res.version, v0.version + 1, 'one bump per batch');
  assert.deepEqual(Object.keys(res.refs).sort(), ['$api', '$db', '$r', '$sys']);
  assert.equal(res.results.length, 7);
  const f = await full(g);
  assert.equal(f.nodes.find((n) => n.id === res.refs.$api)!.parentId, res.refs.$sys);
  assert.equal(f.edges.find((e) => e.id === res.refs.$r)!.label, 'queries');
  assert.equal(f.nodes.find((n) => n.id === res.refs.$db)!.status, 'implemented');
  // A stale expectedVersion is a 409 and changes nothing; so for single writes.
  const stale = await app.call('POST', `/flow/graphs/${g}/batch`, owner.token, { expectedVersion: v0.version, ops: [{ op: 'delete_node', id: res.refs.$db }] });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'version_conflict');
  assert.equal((await app.call('PATCH', `/flow/nodes/${res.refs.$db}`, owner.token, { name: 'X', expectedVersion: 1 })).status, 409);
  assert.equal((await full(g)).nodes.length, 3);
  // Too many ops.
  const many = Array.from({ length: 501 }, () => ({ op: 'create_node', node: { name: 'n', type: 'module' } }));
  assert.equal((await app.call('POST', `/flow/graphs/${g}/batch`, owner.token, { ops: many })).status, 400);
});

test('delete cascades: a node takes its edges and layout, children lose their parent; layout bumps only layoutVersion', async () => {
  const g = (await newGraph()).id;
  const a = await node(g, { name: 'A', type: 'service' });
  const b = await node(g, { name: 'B', type: 'database' });
  const c = await node(g, { name: 'C', type: 'module', parentId: a.id });
  await edge(g, { sourceId: a.id, targetId: b.id, type: 'reads' });
  await edge(g, { sourceId: b.id, targetId: c.id, type: 'exports' });
  const before = (await full(g)).graph;
  const lay = await app.call('PUT', `/flow/graphs/${g}/layout`, owner.token, { positions: [{ nodeId: a.id, x: 10, y: 20 }, { nodeId: b.id, x: 30, y: 40, style: { width: 200 } }] });
  assert.equal(lay.status, 200);
  assert.equal(lay.data.layoutVersion, before.layoutVersion + 1);
  const mid = await full(g);
  assert.equal(mid.graph.version, before.version, 'layout does not bump version');
  assert.equal(mid.layout.length, 2);
  assert.deepEqual(mid.layout.find((l) => l.nodeId === b.id)!.style, { width: 200 });
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/layout`, owner.token, { positions: [{ nodeId: 'nope', x: 1, y: 1 }] })).status, 400);

  assert.equal((await app.call('DELETE', `/flow/nodes/${a.id}`, owner.token)).status, 204);
  const f = await full(g);
  assert.deepEqual(f.nodes.map((n) => n.name).sort(), ['B', 'C']);
  assert.equal(f.nodes.find((n) => n.id === c.id)!.parentId, null);
  assert.equal(f.edges.length, 1);
  assert.deepEqual(f.layout.map((l) => l.nodeId), [b.id]);
  assert.equal(f.graph.version, before.version + 1);

  assert.equal((await app.call('DELETE', `/flow/graphs/${g}`, owner.token)).status, 204);
  assert.equal((await app.call('GET', `/flow/graphs/${g}`, owner.token)).status, 404);
  assert.equal((await app.call('GET', `/flow/nodes/${b.id}/relationships`, owner.token)).status, 404);
  const { db } = await import('../server/db.ts');
  for (const t of ['flow_nodes', 'flow_edges', 'flow_layout'])
    assert.equal((db.prepare(`SELECT COUNT(*) AS c FROM ${t} WHERE graph_id = ?`).get(g) as { c: number }).c, 0, t);
});

test('relationships, search and traversal (direction, depth, edge types, parent links)', async () => {
  const g = (await newGraph()).id;
  // web → api → db → backup;  api is inside platform;  cache → api
  const r = (
    await app.call('POST', `/flow/graphs/${g}/batch`, owner.token, {
      ops: [
        { op: 'create_node', ref: '$platform', node: { name: 'Platform', type: 'application' } },
        { op: 'create_node', ref: '$web', node: { name: 'Web', type: 'application' } },
        { op: 'create_node', ref: '$api', node: { name: 'Zebra API', type: 'service', parentId: '$platform', description: 'serves the quokka' } },
        { op: 'create_node', ref: '$db', node: { name: 'DB', type: 'database' } },
        { op: 'create_node', ref: '$backup', node: { name: 'Backup', type: 'process' } },
        { op: 'create_node', ref: '$cache', node: { name: 'Cache', type: 'custom', customType: 'kv store' } },
        { op: 'create_edge', edge: { sourceId: '$web', targetId: '$api', type: 'communicates_with' } },
        { op: 'create_edge', edge: { sourceId: '$api', targetId: '$db', type: 'reads' } },
        { op: 'create_edge', edge: { sourceId: '$api', targetId: '$db', type: 'writes', label: 'quokka writes' } },
        { op: 'create_edge', edge: { sourceId: '$db', targetId: '$backup', type: 'exports' } },
        { op: 'create_edge', edge: { sourceId: '$cache', targetId: '$api', type: 'depends_on' } },
      ],
    })
  ).data as FlowBatchResult;
  const id = r.refs;
  const name = (nid: string) => ({ [id.$platform]: 'Platform', [id.$web]: 'Web', [id.$api]: 'Zebra API', [id.$db]: 'DB', [id.$backup]: 'Backup', [id.$cache]: 'Cache' })[nid];
  const trav = async (nid: string, qs: string) => {
    const t = (await app.call('GET', `/flow/nodes/${nid}/traverse?${qs}`, viewer.token)).data as FlowTraversal;
    return Object.fromEntries(t.nodes.map((n) => [n.name, n.depth]));
  };
  assert.deepEqual(await trav(id.$web, 'direction=down&depth=1'), { Web: 0, 'Zebra API': 1 });
  assert.deepEqual(await trav(id.$web, 'direction=down&depth=3'), { Web: 0, 'Zebra API': 1, DB: 2, Backup: 3 });
  assert.deepEqual(await trav(id.$web, 'direction=down'), { Web: 0, 'Zebra API': 1, DB: 2, Backup: 3 }, 'default depth 3');
  assert.deepEqual(await trav(id.$db, 'direction=up&depth=2'), { DB: 0, 'Zebra API': 1, Web: 2, Cache: 2, Platform: 2 }, 'up follows incoming edges and the parent');
  assert.deepEqual(await trav(id.$platform, 'direction=down&depth=1'), { Platform: 0, 'Zebra API': 1 }, 'down follows children');
  assert.deepEqual(await trav(id.$api, 'direction=both&depth=1'), { 'Zebra API': 0, Web: 1, DB: 1, Cache: 1, Platform: 1 });
  assert.deepEqual(await trav(id.$web, 'direction=down&depth=5&edgeTypes=communicates_with,writes'), { Web: 0, 'Zebra API': 1, DB: 2 });
  assert.equal((await app.call('GET', `/flow/nodes/${id.$web}/traverse?depth=11`, owner.token)).status, 400);
  assert.equal((await app.call('GET', `/flow/nodes/${id.$web}/traverse?direction=sideways`, owner.token)).status, 400);
  const t = (await app.call('GET', `/flow/nodes/${id.$web}/traverse?direction=down&depth=2`, owner.token)).data as FlowTraversal;
  assert.equal(t.edges.length, 3, 'the edges followed (both api→db edges)');

  const rel = (await app.call('GET', `/flow/nodes/${id.$api}/relationships`, viewer.token)).data;
  assert.deepEqual(rel.incoming.map((e: { peer: { id: string } }) => name(e.peer.id)).sort(), ['Cache', 'Web']);
  assert.deepEqual(rel.outgoing.map((e: { type: string }) => e.type).sort(), ['reads', 'writes']);
  assert.equal((await app.call('GET', `/flow/nodes/${id.$api}/relationships?direction=out`, viewer.token)).data.incoming.length, 0);

  const hits = (await app.call('GET', `/workspaces/${owner.wsId}/flow/search?q=QUOKKA`, viewer.token)).data as { kind: string; name: string }[];
  assert.deepEqual(hits.map((h) => `${h.kind}:${h.name}`).sort(), ['edge:quokka writes', 'node:Zebra API']);
  const typed = (await app.call('GET', `/workspaces/${owner.wsId}/flow/search?q=a&graphId=${g}&type=kv%20store`, viewer.token)).data as { name: string; type: string }[];
  assert.deepEqual(typed.map((h) => [h.name, h.type]), [['Cache', 'kv store']]);
  assert.deepEqual((await app.call('GET', `/workspaces/${owner.wsId}/flow/search?q=%25`, viewer.token)).data, [], 'LIKE wildcards are literal');
  assert.equal((await app.call('GET', `/workspaces/${owner.wsId}/flow/search`, viewer.token)).status, 400);
});

test('live: every committed change publishes a flow event to workspace members (not to strangers)', async () => {
  const listen = (u: TestUser) => {
    const got: { type: string; graphId?: string; version?: number; layoutVersion?: number; deleted?: boolean }[] = [];
    const ws = new WS(`${app.wsOrigin}/api/events`, ['noteapp.v1', `bearer.${u.token}`]);
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    return { ws, got, open: new Promise((r) => ws.once('open', r)) };
  };
  const m = listen(viewer);
  const s = listen(stranger);
  await Promise.all([m.open, s.open]);
  await new Promise((r) => setTimeout(r, 100));
  const g = await newGraph();
  const n = await node(g.id, { name: 'Live', type: 'service' });
  await app.call('PUT', `/flow/graphs/${g.id}/layout`, owner.token, { positions: [{ nodeId: n.id, x: 0, y: 0 }] });
  await app.call('DELETE', `/flow/graphs/${g.id}`, owner.token);
  const deadline = Date.now() + 3000;
  while (m.got.filter((e) => e.type === 'flow').length < 4 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  const flows = m.got.filter((e) => e.type === 'flow' && e.graphId === g.id);
  assert.deepEqual(
    flows.map((e) => [e.version, e.layoutVersion, !!e.deleted]),
    [
      [1, 1, false],
      [2, 1, false],
      [2, 2, false],
      [3, 2, true],
    ],
  );
  assert.equal(s.got.filter((e) => e.type === 'flow').length, 0);
  m.ws.close();
  s.ws.close();
});

/** A raw request with an arbitrary Host header (fetch can't set it). */
function request(method: string, path: string, host: string) {
  const { port } = new URL(app.origin);
  return new Promise<{ status: number; location?: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode!, location: res.headers.location }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('FLOW_HOST: page loads 302 to PUBLIC_URL/flow/…; API and the app host are untouched', async () => {
  assert.deepEqual(await request('GET', '/', 'flow.example.test'), { status: 302, location: 'https://app.example.test/flow' });
  assert.deepEqual(await request('GET', '/g/abc?x=1', 'flow.example.test'), { status: 302, location: 'https://app.example.test/flow/g/abc?x=1' });
  assert.deepEqual(await request('GET', '/flow/g/abc', 'FLOW.example.test:443'), { status: 302, location: 'https://app.example.test/flow/g/abc' });
  assert.equal((await request('GET', '/api/health', 'flow.example.test')).status, 200);
  assert.notEqual((await request('GET', '/flow', 'app.example.test')).status, 302);
  assert.notEqual((await request('POST', '/', 'flow.example.test')).status, 302);
});

test('demo seed: "Notivelo architecture" laid out in three columns, varied types, two edges between one pair', async () => {
  const { seedFlowDemo, flowDemoOps } = await import('../scripts/flow-seed.ts');
  const f = await seedFlowDemo(owner.user.id, owner.wsId);
  assert.equal(f.graph.name, 'Notivelo architecture');
  const ops = flowDemoOps();
  assert.equal(f.nodes.length, ops.filter((o) => o.op === 'create_node').length);
  assert.equal(f.edges.length, ops.filter((o) => o.op === 'create_edge').length);
  assert.ok(f.nodes.length >= 15 && f.edges.length >= 20, `${f.nodes.length} nodes, ${f.edges.length} edges`);
  assert.ok(new Set(f.nodes.map((n) => n.type)).size >= 6);
  assert.ok(new Set(f.nodes.map((n) => n.status)).size >= 3);
  assert.equal(f.layout.length, f.nodes.length, 'every node has a position');
  assert.equal(new Set(f.layout.map((l) => l.x)).size, 3, 'three columns');
  assert.ok(f.nodes.some((n) => n.parentId));
  const pairs = new Map<string, number>();
  for (const e of f.edges) pairs.set(`${e.sourceId}>${e.targetId}`, (pairs.get(`${e.sourceId}>${e.targetId}`) ?? 0) + 1);
  assert.ok([...pairs.values()].some((c) => c >= 2));
  // Viewers see it in the list.
  assert.ok(((await app.call('GET', `/workspaces/${owner.wsId}/flow/graphs`, viewer.token)).data as FlowGraph[]).some((g) => g.id === f.graph.id && g.nodeCount === f.nodes.length));
});

test('grid setting is saved per graph with the layout (bumps layoutVersion only), resize style survives a move', async () => {
  const g = (await newGraph()).id;
  const a = await node(g, { name: 'A', type: 'service' });
  const f0 = await full(g);
  assert.equal(f0.snapToGrid, false);
  assert.equal(f0.gridSize, 16);
  const r = await app.call('PUT', `/flow/graphs/${g}/layout`, owner.token, { snapToGrid: true, gridSize: 24 });
  assert.equal(r.status, 200);
  const f1 = await full(g);
  assert.equal(f1.snapToGrid, true);
  assert.equal(f1.gridSize, 24);
  assert.equal(f1.graph.version, f0.graph.version);
  assert.equal(f1.graph.layoutVersion, f0.graph.layoutVersion + 1);
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/layout`, owner.token, { gridSize: 12 })).status, 400);
  await app.call('PUT', `/flow/graphs/${g}/layout`, owner.token, { positions: [{ nodeId: a.id, x: 0, y: 0, style: { w: 300, h: 100 } }] });
  await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { positions: [{ nodeId: a.id, x: 48, y: 48 }] });
  assert.deepEqual((await full(g)).layout[0]!.style, { w: 300, h: 100 });
});

test('arrange is layout only: positions, patterns (row, column, grid, circle), clear; groups are gone', async () => {
  const g = (await newGraph()).id;
  const ids: string[] = [];
  for (const name of ['Core', 'A', 'B', 'C', 'D']) ids.push((await node(g, { name, type: 'service' })).id);
  const before = (await full(g)).graph;
  const at = async () => new Map((await full(g)).layout.map((l) => [l.nodeId, l]));
  const r = await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { pattern: 'circle', centreNodeId: ids[0], nodeIds: ids.slice(1), radius: 300, origin: { x: 1000, y: 500 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.version, before.version, 'layout does not bump version');
  assert.equal(r.data.layoutVersion, before.layoutVersion + 1);
  const m = await at();
  assert.deepEqual([m.get(ids[0]!)!.x, m.get(ids[0]!)!.y], [1000 - 160, 500 - 50], 'the centre node sits at the origin');
  for (const id of ids.slice(1)) {
    const l = m.get(id)!;
    const d = Math.hypot(l.x + 160 - 1000, l.y + 50 - 500);
    assert.ok(Math.abs(d - 300) < 2, `${id} is on the ring (${d})`);
  }
  assert.equal(m.get(ids[1]!)!.x, 1000 - 160, 'the first ring node is straight above the centre');
  await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { pattern: 'row', nodeIds: ids, origin: { x: 0, y: 0 }, spacing: 20 });
  const row = await at();
  assert.deepEqual(ids.map((id) => row.get(id)!.x), [0, 340, 680, 1020, 1360]);
  await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { pattern: 'grid', nodeIds: ids, columns: 2, origin: { x: 0, y: 0 } });
  const grid = await at();
  assert.deepEqual([grid.get(ids[2]!)!.x, grid.get(ids[2]!)!.y], [0, 140]);
  await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { pattern: 'column', nodeIds: ids.slice(0, 2), origin: { x: 0, y: 0 } });
  assert.equal((await at()).get(ids[1]!)!.y, 140);
  // exactly one mode; unknown nodes are rejected; the old group routes are gone
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { clear: true, positions: [] })).status, 400);
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { pattern: 'row', nodeIds: ['nope'] })).status, 400);
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { clear: true })).status, 200);
  assert.equal((await full(g)).layout.length, 0);
});

test('arrange auto (the web Auto layout button): measured sizes, hand-made sizes reset, snapped to the grid, quality back', async () => {
  const g = (await newGraph()).id;
  const a = await node(g, { name: 'Web', type: 'application' });
  const b = await node(g, { name: 'API', type: 'service' });
  const c = await node(g, { name: 'DB', type: 'database' });
  await edge(g, { sourceId: a.id, targetId: b.id, type: 'communicates_with' });
  await edge(g, { sourceId: b.id, targetId: c.id, type: 'writes' });
  await app.call('PUT', `/flow/graphs/${g}/layout`, owner.token, { snapToGrid: true, gridSize: 16, positions: [{ nodeId: a.id, x: 5, y: 5, style: { w: 480, h: 160 } }] });
  const before = (await full(g)).graph;
  const sizes = { [a.id]: { w: 210, h: 80 }, [b.id]: { w: 210, h: 80 }, [c.id]: { w: 210, h: 80 } };
  const r = await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { auto: {}, resetSizes: true, sizes });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.version, before.version, 'layout only');
  assert.equal(r.data.positions.length, 3);
  const p = new Map((r.data.positions as { nodeId: string; x: number; y: number }[]).map((q) => [q.nodeId, q]));
  assert.ok(p.get(a.id)!.x < p.get(b.id)!.x && p.get(b.id)!.x < p.get(c.id)!.x, 'left to right along the relationships');
  for (const q of p.values()) assert.ok(q.x % 16 === 0 && q.y % 16 === 0, 'on the grid');
  assert.equal(r.data.quality.verdict, 'clean');
  assert.equal(r.data.quality.overlaps.count, 0);
  assert.equal((await full(g)).layout.find((l) => l.nodeId === a.id)!.style, undefined, 'the hand-made size is gone');
  // Hints are checked: unknown nodes, pins without a position, sizes without auto.
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { auto: { sameLayer: [[a.id, 'nope']] } })).status, 400);
  await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { clear: true });
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { auto: { pin: [a.id] } })).status, 400);
  assert.equal((await app.call('PUT', `/flow/graphs/${g}/arrange`, owner.token, { pattern: 'row', nodeIds: [a.id], sizes })).status, 400);
  // A viewer can't arrange.
  const v = await app.call('PUT', `/flow/graphs/${g}/arrange`, viewer.token, { auto: {} });
  assert.equal(v.status, 403);
});
