// Workspace icons (migration 033, docs/design/workspace-icons.md): set on create and by owners/admins on PATCH,
// validated (preset or one emoji, "#rrggbb"), returned by GET /workspaces and GET /tree; existing workspaces read null.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { isWorkspaceIcon } from '../shared/workspaceIcons.ts';

let app: TestApp;
let owner: TestUser, admin: TestUser, member: TestUser, stranger: TestUser;
before(async () => {
  app = await startTestApp();
  [owner, admin, member, stranger] = await Promise.all(['WiOwner', 'WiAdmin', 'WiMember', 'WiStranger'].map((n) => app.signUp(n)));
});
after(() => app.close());

type Ws = { id: string; name: string; icon: string | null; iconColor: string | null };
const listed = async (u: TestUser, id: string) => ((await app.call('GET', '/workspaces', u.token)).data as Ws[]).find((w) => w.id === id);
const inTree = async (u: TestUser, id: string) => ((await app.call('GET', '/tree', u.token)).data.workspaces as Ws[]).find((w) => w.id === id);

test('icon values: presets and single emoji only', () => {
  for (const ok of ['folder', 'church', 'emoji:🎸', 'emoji:👨‍👩‍👧', 'emoji:🇳🇴', 'emoji:👍🏽', 'emoji:❤️']) assert.ok(isWorkspaceIcon(ok), ok);
  for (const bad of ['', 'rocket', 'emoji:', 'emoji:a', 'emoji:🎸🎸', 'emoji:hi🎸', 'emoji:<b>', '🎸', 7, null]) assert.ok(!isWorkspaceIcon(bad), String(bad));
});

test('a new workspace has no icon until one is picked; create can set one', async () => {
  const plain = (await app.call('POST', '/workspaces', owner.token, { name: 'Plain' })).data.id as string;
  assert.deepEqual([(await listed(owner, plain))!.icon, (await listed(owner, plain))!.iconColor], [null, null]);
  const r = await app.call('POST', '/workspaces', owner.token, { name: 'Church', icon: 'church', iconColor: '#10B981' });
  assert.equal(r.status, 200);
  const w = (await inTree(owner, r.data.id))!;
  assert.equal(w.icon, 'church');
  assert.equal(w.iconColor, '#10b981');
  assert.equal((await app.call('POST', '/workspaces', owner.token, { name: 'Bad', icon: 'rocket' })).status, 400);
  assert.equal((await app.call('POST', '/workspaces', owner.token, { name: 'Bad', iconColor: 'red' })).status, 400);
});

test('owners and admins set the icon and colour; members and outsiders cannot', async () => {
  const ws = (await app.call('POST', '/workspaces', owner.token, { name: 'Work' })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: admin.user.email, role: 'admin' });
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: member.user.email, role: 'member' });

  assert.equal((await app.call('PATCH', `/workspaces/${ws}`, owner.token, { icon: 'briefcase', iconColor: '#0ea5e9' })).status, 200);
  assert.deepEqual(await listed(member, ws).then((w) => [w!.name, w!.icon, w!.iconColor]), ['Work', 'briefcase', '#0ea5e9'], 'name kept, members see it');

  assert.equal((await app.call('PATCH', `/workspaces/${ws}`, admin.token, { icon: 'emoji:🎸', iconColor: null })).status, 200);
  assert.deepEqual(await inTree(member, ws).then((w) => [w!.icon, w!.iconColor]), ['emoji:🎸', null]);

  assert.equal((await app.call('PATCH', `/workspaces/${ws}`, member.token, { icon: 'star' })).status, 403);
  assert.notEqual((await app.call('PATCH', `/workspaces/${ws}`, stranger.token, { icon: 'star' })).status, 200);
  assert.equal((await app.call('PATCH', `/workspaces/${ws}`, owner.token, { icon: 'emoji:🎸🎸' })).status, 400);
  assert.equal((await listed(owner, ws))!.icon, 'emoji:🎸', 'unchanged by refused calls');

  // Renaming alone leaves the icon; an empty body is still refused (name required when nothing else is sent).
  assert.equal((await app.call('PATCH', `/workspaces/${ws}`, owner.token, { name: 'Work 2' })).status, 200);
  assert.equal((await listed(owner, ws))!.icon, 'emoji:🎸');
  assert.equal((await app.call('PATCH', `/workspaces/${ws}`, owner.token, {})).status, 400);
  // null puts back the default folder.
  assert.equal((await app.call('PATCH', `/workspaces/${ws}`, owner.token, { icon: null })).status, 200);
  assert.equal((await listed(owner, ws))!.icon, null);
});
