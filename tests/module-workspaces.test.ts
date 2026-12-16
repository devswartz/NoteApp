// The workspace picker props for suite modules (src/modules/workspaces.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULE_PROPS_VERSION, moduleWorkspaces, workspaceTarget } from '../src/modules/workspaces.ts';

const list = [
  { id: 'w1', name: 'Me', orgId: 'org1', kind: 'personal' as const },
  { id: 'w2', name: 'Team', orgId: 'org2', kind: 'team' as const },
  { id: 'w3', name: 'Local', kind: undefined },
];

test('workspaces: every workspace, store order, one current, kind and coreOrgId mapped', () => {
  const r = moduleWorkspaces(list, 'w2');
  assert.deepEqual(r.map((w) => w.id), ['w1', 'w2', 'w3']);
  assert.deepEqual(r.map((w) => w.current), [false, true, false]);
  assert.deepEqual(r.map((w) => w.coreOrgId), ['org1', 'org2', null]);
  assert.deepEqual(r.map((w) => w.kind), ['personal', 'team', 'team']);
});

test('workspaces: current and the id follow together after a switch', () => {
  for (const id of ['w1', 'w2']) assert.equal(moduleWorkspaces(list, id).find((w) => w.current)?.id, id);
  assert.equal(moduleWorkspaces(list, 'nope').some((w) => w.current), false);
});

test('onSelectWorkspace target: same module when available and the workspace has a core org', () => {
  assert.deepEqual(workspaceTarget(list[1], 'docs', true, 'w1'), { to: '/w/w2/docs', module: true });
});

test('onSelectWorkspace target: home when no core org, module unavailable or not known yet, or unknown workspace', () => {
  assert.deepEqual(workspaceTarget(list[2], 'docs', true, 'w1'), { to: '/w/w3', module: false });
  assert.deepEqual(workspaceTarget(list[1], 'docs', false, 'w1'), { to: '/w/w2', module: false });
  assert.deepEqual(workspaceTarget(list[1], 'docs', null, 'w1'), { to: '/w/w2', module: false });
  assert.deepEqual(workspaceTarget(list[1], null, true, 'w1'), { to: '/w/w2', module: false });
  assert.deepEqual(workspaceTarget(undefined, 'docs', true, 'w1'), { to: '/w/w1', module: false });
});

test('props version is documented', () => assert.equal(MODULE_PROPS_VERSION, 2));
