// The tag editor (Settings → Workspaces → Tags, docs/design/tag-editor.md): the list's task counts, deleting a tag
// takes it off its tasks, roles (viewers look, members add, admins rename/recolour/delete), duplicate names; and the
// pure name rules the editor shares with the server. Runs on both drivers.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { cleanTagName, tagNameProblem, tagUsageKey } from '../src/lib/tagEditor.ts';
import type { Tag } from '../shared/types.ts';

let app: TestApp;
let owner: TestUser, admin: TestUser, member: TestUser, viewer: TestUser;
let ws: string;

before(async () => {
  app = await startTestApp();
  [owner, admin, member, viewer] = await Promise.all(['TeOwner', 'TeAdmin', 'TeMember', 'TeViewer'].map((n) => app.signUp(n)));
  ws = (await app.call('POST', '/workspaces', owner.token, { name: 'Tag editor WS' })).data.id;
  for (const [u, role] of [[admin, 'admin'], [member, 'member'], [viewer, 'viewer']] as const)
    assert.equal((await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: u.user.email, role })).status, 200);
});
after(() => app.close());

const tagsOf = async (u: TestUser) => (await app.call<Tag[]>('GET', `/workspaces/${ws}/tags`, u.token)).data;
const task = async (title: string, tagIds: string[]) => (await app.call('POST', `/workspaces/${ws}/tasks`, owner.token, { title, tagIds, audience: 'workspace' })).data.id as string;

test('the list carries each tag with how many tasks have it (done ones too, the Trash not)', async () => {
  const a = (await app.call<Tag>('POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Counted', color: '#ef4444' })).data;
  const b = (await app.call<Tag>('POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Unused' })).data;
  const t1 = await task('one', [a.id]);
  await task('two', [a.id]);
  const t3 = await task('three', [a.id]);
  await app.call('PATCH', `/tasks/${t1}`, owner.token, { status: 'done' });
  assert.equal((await app.call('DELETE', `/tasks/${t3}`, owner.token)).status, 200);
  const list = await tagsOf(viewer);
  assert.equal(list.find((t) => t.id === a.id)?.taskCount, 2);
  assert.equal(list.find((t) => t.id === a.id)?.color, '#ef4444');
  assert.equal(list.find((t) => t.id === b.id)?.taskCount, 0);
});

test('delete removes the tag from its tasks and says how many', async () => {
  const tag = (await app.call<Tag>('POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Doomed' })).data;
  const t1 = await task('doomed 1', [tag.id]);
  await task('doomed 2', [tag.id]);
  const r = await app.call('DELETE', `/tags/${tag.id}`, admin.token);
  assert.equal(r.status, 200);
  assert.equal(r.data.removedFrom, 2);
  assert.equal((await tagsOf(owner)).some((t) => t.id === tag.id), false);
  const got = ((await app.call('GET', '/tasks', owner.token)).data as { id: string; tagIds?: string[] }[]).find((t) => t.id === t1)!;
  assert.deepEqual(got.tagIds ?? [], []);
});

test('roles: viewers look, members add, only owners and admins rename, recolour and delete', async () => {
  assert.equal((await app.call('POST', `/workspaces/${ws}/tags`, viewer.token, { name: 'ViewerTag' })).status, 403);
  const made = await app.call<Tag>('POST', `/workspaces/${ws}/tags`, member.token, { name: 'MemberTag', color: '#10b981' });
  assert.equal(made.status, 200);
  for (const u of [viewer, member]) {
    assert.equal((await app.call('PATCH', `/tags/${made.data.id}`, u.token, { name: 'Nope' })).status, 403);
    assert.equal((await app.call('DELETE', `/tags/${made.data.id}`, u.token)).status, 403);
  }
  const renamed = await app.call<Tag>('PATCH', `/tags/${made.data.id}`, admin.token, { name: 'Renamed', color: '#0ea5e9' });
  assert.equal(renamed.data.name, 'Renamed');
  assert.equal(renamed.data.color, '#0ea5e9');
});

test('a duplicate name (any case) is refused on rename, and "creating" it returns the existing tag', async () => {
  const x = (await app.call<Tag>('POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Alpha' })).data;
  const y = (await app.call<Tag>('POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Beta' })).data;
  assert.equal((await app.call('PATCH', `/tags/${y.id}`, owner.token, { name: 'alpha' })).status, 409);
  assert.equal((await app.call<Tag>('POST', `/workspaces/${ws}/tags`, owner.token, { name: 'ALPHA' })).data.id, x.id);
  // Its own name in another case is fine.
  assert.equal((await app.call('PATCH', `/tags/${y.id}`, owner.token, { name: 'BETA' })).status, 200);
});

test('editor name rules: # dropped, empty, 40 characters, duplicates in any case except the tag itself', () => {
  const tags = [{ id: '1', name: 'Waiting' }, { id: '2', name: 'Home' }] as Tag[];
  assert.equal(cleanTagName('  ##Later '), 'Later');
  assert.equal(tagNameProblem('  ', tags), 'empty');
  assert.equal(tagNameProblem('#', tags), 'empty');
  assert.equal(tagNameProblem('x'.repeat(41), tags), 'tooLong');
  assert.equal(tagNameProblem('x'.repeat(40), tags), null);
  assert.equal(tagNameProblem('#waiting', tags), 'duplicate');
  assert.equal(tagNameProblem('WAITING', tags, '1'), null);
  assert.equal(tagNameProblem('home', tags, '1'), 'duplicate');
  assert.equal(tagUsageKey(0), 'tagEditor.usedNone');
  assert.equal(tagUsageKey(undefined), 'tagEditor.usedNone');
  assert.equal(tagUsageKey(1), 'tagEditor.usedOne');
  assert.equal(tagUsageKey(5), 'tagEditor.usedMany');
});
