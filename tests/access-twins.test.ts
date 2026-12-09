// The async access checks (server/data/access/repo.ts) agree with the synchronous ones (server/access.ts) on every
// user × page / notebook / section / task / workspace of a mixed fixture: private and shared notebooks, a page
// share to an outsider, a viewer, a page in Trash.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

let app: TestApp;
let owner: TestUser, member: TestUser, viewer: TestUser, outsider: TestUser;
before(async () => {
  app = await startTestApp();
  [owner, member, viewer, outsider] = await Promise.all(['AtOwner', 'AtMember', 'AtViewer', 'AtOutsider'].map((n) => app.signUp(n)));
});
after(() => app.close());

test('async access twins match the sync helpers', async () => {
  const o = owner.token;
  const ws = (await app.call('POST', '/workspaces', o, { name: 'Twins' })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/members`, o, { email: member.user.email, role: 'member' });
  await app.call('POST', `/workspaces/${ws}/members`, o, { email: viewer.user.email, role: 'viewer' });
  const priv = (await app.call('POST', `/workspaces/${ws}/notebooks`, o, { name: 'Private', visibility: 'private' })).data.id as string;
  const shared = (await app.call('POST', `/workspaces/${ws}/notebooks`, o, { name: 'Shared' })).data.id as string;
  const secP = (await app.call('POST', `/notebooks/${priv}/sections`, o, { name: 'S1' })).data.id as string;
  const secS = (await app.call('POST', `/notebooks/${shared}/sections`, o, { name: 'S2' })).data.id as string;
  const pPriv = (await app.call('POST', `/sections/${secP}/pages`, o, { title: 'P1' })).data.id as string;
  const pShared = (await app.call('POST', `/sections/${secS}/pages`, o, { title: 'P2' })).data.id as string;
  const pTrash = (await app.call('POST', `/sections/${secS}/pages`, o, { title: 'P3' })).data.id as string;
  await app.call('POST', `/pages/${pPriv}/shares`, o, { email: outsider.user.email, canEdit: true });
  await app.call('DELETE', `/pages/${pTrash}`, o);
  const tasks = [
    (await app.call('POST', `/workspaces/${ws}/tasks`, o, { title: 'on private page', pageId: pPriv })).data.id as string,
    (await app.call('POST', `/workspaces/${ws}/tasks`, o, { title: 'on shared page', pageId: pShared })).data.id as string,
    (await app.call('POST', `/workspaces/${ws}/tasks`, o, { title: 'standalone' })).data.id as string,
  ];

  const sync = await import('../server/access.ts');
  const twin = await import('../server/data/access/repo.ts');
  const { withSystemScope } = await import('../server/data/db.ts');
  await withSystemScope('test', async (db) => {
    for (const u of [owner, member, viewer, outsider]) {
      const id = u.user.id;
      assert.deepEqual(await twin.roleIn(db, ws, id), sync.roleIn(ws, id));
      for (const nb of [priv, shared]) {
        assert.deepEqual(await twin.notebookAccess(db, nb, id), sync.notebookAccess(nb, id), `notebook ${nb} for ${u.user.name}`);
        assert.deepEqual(await twin.notebookAccessAny(db, nb, id), sync.notebookAccessAny(nb, id));
        assert.deepEqual(await twin.notebookGrant(db, nb, id), sync.notebookGrant(nb, id));
        assert.deepEqual(await twin.isSharedWith(db, nb, id), sync.isSharedWith(nb, id));
      }
      for (const s of [secP, secS]) assert.deepEqual(await twin.sectionAccess(db, s, id), sync.sectionAccess(s, id));
      for (const p of [pPriv, pShared, pTrash]) {
        assert.deepEqual(await twin.pageAccess(db, p, id), sync.pageAccess(p, id), `page ${p} for ${u.user.name}`);
        assert.deepEqual(await twin.pageShare(db, p, id), sync.pageShare(p, id));
      }
      for (const t of tasks) {
        assert.equal(await twin.taskVisible(db, t, id), sync.taskVisible(t, id));
        assert.equal(await twin.taskVisibleNoLocked(db, t, id), sync.taskVisibleNoLocked(t, id));
      }
    }
    for (const p of [pPriv, pShared, pTrash]) assert.deepEqual(await twin.pagePeople(db, p), sync.pagePeople(p));
    await assert.rejects(twin.requireRole(db, ws, outsider.user.id, 'viewer'), /Workspace not found/);
    await assert.rejects(twin.requireRole(db, ws, viewer.user.id, 'member'), /permission/);
    assert.equal(await twin.requireRole(db, ws, member.user.id, 'member'), 'member');
  });
});
