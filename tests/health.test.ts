import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startTestApp, type TestApp } from './helpers/app.ts';

let app: TestApp;
before(async () => {
  process.env.GIT_SHA = 'abc1234';
  app = await startTestApp();
});
after(() => app.close());

test('GET /api/health reports ok and the build version without auth', async () => {
  const r = await app.call('GET', '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true, version: 'abc1234', features: ['unified', 'tasks2', 'access-requests', 'workspace-order', 'saved-views', 'clientIds', 'feed'] });
});

test('GET /api/health lists module:<id> only for the suite modules in SUITE_MODULES (prod: none)', async () => {
  const feats = async () => (await app.call('GET', '/health')).data.features as string[];
  assert.ok(!(await feats()).some((f) => f.startsWith('module:')), 'none by default');
  process.env.SUITE_MODULES = ' Files, ,files,../x,docs ';
  try {
    const f = await feats();
    assert.deepEqual(f.filter((x) => x.startsWith('module:')), ['module:files', 'module:docs']);
    assert.ok(f.includes('unified') && f.includes('feed'), 'the other features stay');
  } finally {
    delete process.env.SUITE_MODULES;
  }
  assert.ok(!(await feats()).some((f) => f.startsWith('module:')));
});

test('suiteModules parses SUITE_MODULES strictly', async () => {
  // Imported here, not at the top: a static import would load server/config.ts (VERSION) before before() sets GIT_SHA.
  const { suiteModules } = await import('../server/routes/health.ts');
  assert.deepEqual(suiteModules(undefined), []);
  assert.deepEqual(suiteModules(''), []);
  assert.deepEqual(suiteModules('files'), ['files']);
  assert.deepEqual(suiteModules('files,FILES, docs'), ['files', 'docs']);
  assert.deepEqual(suiteModules('module:files,/x/files,1files,a b'), []);
});

function nextMessage(ws: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    ws.once('message', (d) => resolve(JSON.parse(String(d))));
    ws.once('error', reject);
  });
}

test('/api/events WebSocket pushes task changes to workspace members', async () => {
  const alice = await app.signUp('Alice');
  const ws = new WebSocket(`${app.wsOrigin}/api/events`, ['noteapp.v1', `bearer.${alice.token}`]);
  await new Promise((r) => ws.once('open', r));
  assert.equal(ws.protocol, 'noteapp.v1', 'server never echoes the token protocol');
  const msg = nextMessage(ws);
  const created = await app.call('POST', `/workspaces/${alice.wsId}/tasks`, alice.token, { title: 'Live' });
  const ev = (await msg) as { type: string; task: { id: string } };
  assert.equal(ev.type, 'task');
  assert.equal(ev.task.id, created.data.id);
  ws.close();
});

test('/api/events rejects a missing token', async () => {
  const ws = new WebSocket(`${app.wsOrigin}/api/events`);
  const code = await new Promise<number>((r) => ws.once('close', (c) => r(c)));
  assert.equal(code, 4401);
});

test('/collab/<pageId> authenticates with the bearer subprotocol', async () => {
  const u = await app.signUp('Cleo');
  const tree = await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token);
  const pageId = tree.data.pages[0].id;
  const ok = new WebSocket(`${app.wsOrigin}/collab/${pageId}`, ['noteapp.v1', `bearer.${u.token}`]);
  await new Promise((r) => ok.once('message', r)); // server sends sync step 1
  ok.close();
  const bad = new WebSocket(`${app.wsOrigin}/collab/${pageId}`, ['noteapp.v1', 'bearer.not-a-token']);
  assert.equal(await new Promise<number>((r) => bad.once('close', (c) => r(c))), 4401);
});
