// Notivelo Flow graph history (server/flow/history.ts, migration 030): every change records a revision; undo, redo
// and restore put a revision's state back as a NEW revision (layout included), by people and agents; viewers see the
// history, members restore. Routes are also in tests/authz-audit.test.ts; the MCP tools in tests/mcp.test.ts.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import type { FlowArrangeResult, FlowGraphFull, FlowHistory, FlowRestoreResult } from '../shared/flow.ts';

let app: TestApp;
let owner: TestUser, viewer: TestUser, member: TestUser;

before(async () => {
  app = await startTestApp();
  [owner, viewer, member] = await Promise.all(['HistOwner', 'HistViewer', 'HistMember'].map((n) => app.signUp(n)));
  await app.call('POST', `/workspaces/${owner.wsId}/members`, owner.token, { email: viewer.user.email, role: 'viewer' });
  await app.call('POST', `/workspaces/${owner.wsId}/members`, owner.token, { email: member.user.email, role: 'member' });
});
after(() => app.close());

const ok = async <T>(method: string, path: string, u: TestUser, body?: unknown): Promise<T> => {
  const r = await app.call(method, path, u.token, body);
  assert.ok(r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data as T;
};
const full = (g: string) => ok<FlowGraphFull>('GET', `/flow/graphs/${g}`, owner);
const hist = (g: string, u: TestUser = owner) => ok<FlowHistory>('GET', `/flow/graphs/${g}/history`, u);
const posOf = (f: FlowGraphFull) => Object.fromEntries(f.layout.map((l) => [l.nodeId, [l.x, l.y]]));

async function graphWithCards() {
  const g = (await ok<{ id: string }>('POST', `/workspaces/${owner.wsId}/flow/graphs`, owner, { name: 'History' })).id;
  const { refs } = await ok<{ refs: Record<string, string> }>('POST', `/flow/graphs/${g}/batch`, owner, {
    ops: [
      { op: 'create_node', ref: '$a', node: { name: 'Alpha', type: 'service' } },
      { op: 'create_node', ref: '$b', node: { name: 'Beta', type: 'database' } },
      { op: 'create_edge', edge: { sourceId: '$a', targetId: '$b', type: 'reads' } },
    ],
  });
  await ok('PUT', `/flow/graphs/${g}/arrange`, owner, { positions: [{ nodeId: refs.$a, x: 10, y: 20 }, { nodeId: refs.$b, x: 400, y: 20 }] });
  return { g, a: refs.$a!, b: refs.$b! };
}

test('every change records a revision with who, what and when; the list is newest first', async () => {
  const { g, a } = await graphWithCards();
  await ok('PATCH', `/flow/nodes/${a}`, member, { status: 'implemented' });
  const h = await hist(g);
  assert.deepEqual(h.revisions.map((r) => r.kind), ['edit', 'arrange', 'batch', 'created']);
  assert.match(h.revisions[0]!.summary, /Edited card “Alpha” \(status\)/);
  assert.equal(h.revisions[0]!.actor.name, 'HistMember');
  assert.equal(h.revisions[0]!.actor.kind, 'user');
  assert.equal(h.revisions[0]!.current, true);
  assert.match(h.revisions[2]!.summary, /added card “Alpha”/i);
  // Undo would take back the member's edit: not mine for the owner, mine for the member.
  assert.equal(h.undo!.revision.id, h.revisions[0]!.id);
  assert.equal(h.undo!.mine, false);
  assert.equal((await hist(g, member)).undo!.mine, true);
  assert.equal(h.canRestore, true);
  assert.equal((await hist(g, viewer)).canRestore, false);
});

test('undo of an arrange brings the old positions back; redo puts the arrange back; a new change clears redo', async () => {
  const { g, a, b } = await graphWithCards();
  const before = posOf(await full(g));
  const arr = await ok<FlowArrangeResult>('PUT', `/flow/graphs/${g}/arrange`, owner, { auto: {} });
  assert.ok(arr.revisionId && arr.undoRevisionId, 'arrange reports its revision and the undo point');
  const after = posOf(await full(g));
  assert.notDeepEqual(after, before);

  const h = await hist(g);
  assert.equal(h.undo!.revision.id, arr.revisionId);
  assert.equal(h.undo!.restoresId, arr.undoRevisionId);
  const u = await ok<FlowRestoreResult>('POST', `/flow/graphs/${g}/undo`, owner, { expectedRevisionId: arr.revisionId });
  assert.equal(u.revision.kind, 'undo');
  assert.deepEqual(posOf(await full(g)), before);

  const h2 = await hist(g);
  assert.equal(h2.redo!.revision.id, arr.revisionId);
  await ok('POST', `/flow/graphs/${g}/redo`, owner, {});
  assert.deepEqual(posOf(await full(g)), after);
  // Undo twice: the arrange, then the earlier manual positions.
  await ok('POST', `/flow/graphs/${g}/undo`, owner, {});
  await ok('POST', `/flow/graphs/${g}/undo`, owner, {});
  assert.equal((await full(g)).layout.length, 0, 'before the first arrange there were no positions');
  // A new change clears redo.
  await ok('PUT', `/flow/graphs/${g}/layout`, owner, { positions: [{ nodeId: a, x: 1, y: 1 }, { nodeId: b, x: 300, y: 1 }] });
  assert.equal((await hist(g)).redo, null);
  // A stale expected id is refused: nothing changes.
  const stale = await app.call('POST', `/flow/graphs/${g}/undo`, owner.token, { expectedRevisionId: arr.revisionId });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'history_changed');
});

test('restore any revision: nodes, relationships, positions and sizes come back with their ids; restoring adds a revision', async () => {
  const { g, a, b } = await graphWithCards();
  await ok('PUT', `/flow/graphs/${g}/layout`, owner, { positions: [{ nodeId: a, x: 10, y: 20, style: { w: 260, h: 90 } }] });
  const good = (await hist(g)).revisions[0]!.id;
  const snapshot = await full(g);
  await ok('DELETE', `/flow/nodes/${a}`, owner);
  await ok('PATCH', `/flow/nodes/${b}`, owner, { name: 'Renamed' });
  await ok('PUT', `/flow/graphs/${g}/layout`, owner, { snapToGrid: true, gridSize: 24 });
  const n = (await hist(g)).revisions.length;
  const r = await ok<FlowRestoreResult>('POST', `/flow/graphs/${g}/history/${good}/restore`, member);
  assert.equal(r.revision.kind, 'restore');
  assert.equal(r.revision.targetId, good);
  assert.match(r.summary, /1 card added/);
  const now = await full(g);
  assert.deepEqual(now.nodes.map((x) => [x.id, x.name]), snapshot.nodes.map((x) => [x.id, x.name]));
  assert.deepEqual(now.edges.map((x) => [x.id, x.sourceId, x.targetId]), snapshot.edges.map((x) => [x.id, x.sourceId, x.targetId]));
  assert.deepEqual(now.layout.find((l) => l.nodeId === a)?.style, { w: 260, h: 90 });
  assert.equal(now.snapToGrid, false);
  assert.ok(now.graph.version > snapshot.graph.version, 'a restore that changes the graph bumps its version');
  assert.equal((await hist(g)).revisions.length, n + 1, 'restoring adds a revision; nothing is removed');
});

test('permissions: viewers read history, only members restore; a revision of another graph is a 404', async () => {
  const { g } = await graphWithCards();
  const other = await graphWithCards();
  const rev = (await hist(g, viewer)).revisions[0]!.id;
  assert.equal((await app.call('POST', `/flow/graphs/${g}/history/${rev}/restore`, viewer.token)).status, 403);
  assert.equal((await app.call('POST', `/flow/graphs/${g}/undo`, viewer.token, {})).status, 403);
  assert.equal((await app.call('POST', `/flow/graphs/${other.g}/history/${rev}/restore`, owner.token)).status, 404);
});

test('the undo stack is worked out from the revisions (undo, redo, new change, pruned target)', async () => {
  // Imported here: the server modules must load after startTestApp has pointed the database at :memory:.
  const { stackOf } = await import('../server/flow/history.ts');
  const r = (id: number, kind: string, target_id: number | null = null) => ({ id, kind: kind as never, target_id });
  assert.deepEqual(stackOf([r(1, 'created'), r(2, 'edit'), r(3, 'layout')]), { applied: [1, 2, 3], redo: [] });
  assert.deepEqual(stackOf([r(1, 'created'), r(2, 'edit'), r(3, 'layout'), r(4, 'undo', 3)]), { applied: [1, 2], redo: [3] });
  assert.deepEqual(stackOf([r(1, 'created'), r(2, 'edit'), r(3, 'undo', 2), r(4, 'redo', 2)]), { applied: [1, 2], redo: [] });
  assert.deepEqual(stackOf([r(1, 'created'), r(2, 'edit'), r(3, 'undo', 2), r(4, 'edit')]), { applied: [1, 4], redo: [] });
  // The oldest kept revision is the floor, whatever its kind.
  assert.deepEqual(stackOf([r(5, 'undo', 4), r(6, 'edit')]), { applied: [5, 6], redo: [] });
  assert.deepEqual(stackOf([r(5, 'edit'), r(6, 'undo', 99)]), { applied: [5, 6], redo: [] });
});
