// Deleting an account with its password (DELETE /auth/account) never deletes a workspace anyone else is still in,
// viewers included: the same rule as the core erasure (server/data/accounts/repo.ts planOwned). No other owner: the
// longest-standing admin becomes owner, else the longest-standing member; viewers are never promoted, so with only
// viewers left the workspace stays without an owner and one log line (workspace id only) tells the operator. A
// workspace nobody else is in is deleted. The preview shown before deletion says the same.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

const PW = 'password123';
const PG = process.env.DB_DRIVER === 'postgres';
let app: TestApp;
let db: typeof import('../server/db.ts').db;

before(async () => {
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  await app.signUp('Admin'); // the first account: instance admin (not part of these tests)
});
after(() => app.close());

const n = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
const role = (ws: string, userId: string) => (db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ws, userId) as { role: string } | undefined)?.role;
const owners = (ws: string) => n("SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role = 'owner'", ws);
const exists = (ws: string) => n('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', ws) === 1;
const pagesIn = (ws: string) => n('SELECT COUNT(*) AS n FROM pages p JOIN sections s ON s.id = p.section_id JOIN notebooks b ON b.id = s.notebook_id WHERE b.workspace_id = ?', ws);

type Other = { name: string; role: 'admin' | 'member' | 'viewer'; joined: string };
type Preview = {
  deletedWorkspaces: { id: string; name: string; hasOthers?: boolean }[];
  transferredWorkspaces: { id: string; name: string; newOwnerName: string }[];
  sharedOwnership: { id: string }[];
  leftWorkspaces: { id: string }[];
};

/** A password account that is the only owner of a workspace with these other people in it and one shared page. */
async function scenario(name: string, others: Other[]) {
  const u = await app.signUp(name);
  const ws = (await app.call('POST', '/workspaces', u.token, { name: `Shared ${name}` })).data.id as string;
  const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, u.token, { name: 'Notes', visibility: 'shared' })).data.id as string;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name: 'S' })).data.id as string;
  assert.equal((await app.call('POST', `/sections/${sec}/pages`, u.token, { title: 'Kept page' })).status, 200);
  const people: Record<string, TestUser> = {};
  for (const o of others) {
    const p = await app.signUp(`${o.name} of ${name}`);
    assert.equal((await app.call('POST', `/workspaces/${ws}/members`, u.token, { email: p.user.email, role: o.role })).status, 200);
    db.prepare('UPDATE workspace_members SET joined_at = ? WHERE workspace_id = ? AND user_id = ?').run(o.joined, ws, p.user.id);
    people[o.name] = p;
  }
  return { u, ws, people, pages: pagesIn(ws) };
}

const preview = async (u: TestUser) => {
  const r = await app.call<Preview>('GET', '/auth/account/deletion-preview', u.token);
  assert.equal(r.status, 200);
  return r.data;
};
const ids = (list: { id: string }[]) => list.map((w) => w.id);

async function del(u: TestUser) {
  assert.equal((await app.call('DELETE', '/auth/account', u.token, { password: PW })).status, 200);
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', u.user.id), 0, 'the account is gone');
}

/** Everything written to stderr while `fn` runs (the server's warn lines). */
async function stderrDuring(fn: () => Promise<void>): Promise<string> {
  const real = process.stderr.write.bind(process.stderr);
  let out = '';
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return (real as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  try {
    await fn();
  } finally {
    process.stderr.write = real;
  }
  return out;
}

test('owner and several members: the longest-standing member becomes owner, the workspace and its pages stay', async () => {
  const s = await scenario('Olive', [
    { name: 'Newer', role: 'member', joined: '2024-05-01T00:00:00.000Z' },
    { name: 'Oldest', role: 'member', joined: '2023-01-01T00:00:00.000Z' },
    { name: 'Middle', role: 'member', joined: '2023-06-01T00:00:00.000Z' },
  ]);
  // Olive's private notebook: gone with her account; the new owner never sees it.
  const priv = (await app.call('POST', `/workspaces/${s.ws}/notebooks`, s.u.token, { name: 'Private', visibility: 'private' })).data.id as string;

  const p = await preview(s.u);
  assert.ok(!ids(p.deletedWorkspaces).includes(s.ws), 'not listed as deleted');
  assert.deepEqual(p.transferredWorkspaces.filter((w) => w.id === s.ws).map((w) => w.newOwnerName), ['Oldest of Olive']);

  const logged = await stderrDuring(() => del(s.u));
  assert.ok(exists(s.ws));
  assert.equal(pagesIn(s.ws), s.pages);
  assert.equal(role(s.ws, s.people.Oldest.user.id), 'owner');
  assert.equal(role(s.ws, s.people.Middle.user.id), 'member');
  assert.equal(role(s.ws, s.people.Newer.user.id), 'member');
  assert.equal(owners(s.ws), 1);
  assert.equal(n('SELECT COUNT(*) AS n FROM notebooks WHERE id = ?', priv), 0);
  assert.equal(logged.includes('without an owner'), false);
  // The new owner can run it.
  const r = await app.call('PATCH', `/workspaces/${s.ws}/members/${s.people.Newer.user.id}`, s.people.Oldest.token, { role: 'admin' });
  assert.equal(r.status, 200);
});

test('a longer-standing viewer beside a newer member: the member becomes owner, the viewer stays a viewer', async () => {
  const s = await scenario('Vera', [
    { name: 'Viewer', role: 'viewer', joined: '2022-01-01T00:00:00.000Z' },
    { name: 'Member', role: 'member', joined: '2024-01-01T00:00:00.000Z' },
  ]);
  const p = await preview(s.u);
  assert.ok(!ids(p.deletedWorkspaces).includes(s.ws));
  assert.deepEqual(p.transferredWorkspaces.filter((w) => w.id === s.ws).map((w) => w.newOwnerName), ['Member of Vera']);
  await del(s.u);
  assert.ok(exists(s.ws));
  assert.equal(role(s.ws, s.people.Member.user.id), 'owner');
  assert.equal(role(s.ws, s.people.Viewer.user.id), 'viewer');
});

test('an admin beside a longer-standing member: the admin becomes owner, as before', async () => {
  const s = await scenario('Ada', [
    { name: 'Member', role: 'member', joined: '2022-01-01T00:00:00.000Z' },
    { name: 'Admin', role: 'admin', joined: '2024-01-01T00:00:00.000Z' },
  ]);
  const p = await preview(s.u);
  assert.deepEqual(p.transferredWorkspaces.filter((w) => w.id === s.ws).map((w) => w.newOwnerName), ['Admin of Ada']);
  await del(s.u);
  assert.equal(role(s.ws, s.people.Admin.user.id), 'owner');
  assert.equal(role(s.ws, s.people.Member.user.id), 'member');
});

test('viewers only: the workspace stays without an owner, nobody is promoted, one log line names the workspace id only', async () => {
  const s = await scenario('Wendy', [
    { name: 'First', role: 'viewer', joined: '2023-01-01T00:00:00.000Z' },
    { name: 'Second', role: 'viewer', joined: '2024-01-01T00:00:00.000Z' },
  ]);
  const p = await preview(s.u);
  assert.ok(!ids(p.deletedWorkspaces).includes(s.ws), 'not listed as deleted');
  assert.ok(!ids(p.transferredWorkspaces).includes(s.ws), 'nobody to hand it to');
  assert.ok(!ids(p.sharedOwnership).includes(s.ws), 'no other owner carries on');
  assert.ok(ids(p.leftWorkspaces).includes(s.ws), 'listed as a workspace the person leaves');

  const logged = await stderrDuring(() => del(s.u));
  assert.ok(exists(s.ws));
  assert.equal(pagesIn(s.ws), s.pages);
  assert.equal(owners(s.ws), 0);
  assert.equal(role(s.ws, s.people.First.user.id), 'viewer');
  assert.equal(role(s.ws, s.people.Second.user.id), 'viewer');
  // The viewers still read it and still cannot write.
  assert.equal((await app.call('GET', `/workspaces/${s.ws}/tree`, s.people.First.token)).status, 200);
  assert.equal((await app.call('POST', `/workspaces/${s.ws}/notebooks`, s.people.First.token, { name: 'No', visibility: 'shared' })).status, 403);
  const lines = logged.split('\n').filter((l) => l.includes('without an owner'));
  assert.equal(lines.length, 1, logged);
  assert.ok(lines[0].includes(s.ws));
  for (const secret of [s.u.user.email, s.u.user.name, s.u.user.id, s.people.First.user.email, 'Shared Wendy']) {
    assert.equal(lines[0].includes(secret), false, `the log line must not contain ${secret}`);
  }
});

test('the planned new owner is gone by the handover: nothing is deleted and nobody is left without an owner; the next try works', async () => {
  // Postgres runs two deletions side by side; SQLite doesn't, so a trigger plays the other one here: when this
  // deletion removes the person's private notebook (before the handover), the planned new owner's membership goes.
  const s = await scenario('Rita', [{ name: 'Heir', role: 'member', joined: '2023-01-01T00:00:00.000Z' }]);
  const heir = s.people.Heir.user.id;
  const priv = (await app.call('POST', `/workspaces/${s.ws}/notebooks`, s.u.token, { name: 'Mine', visibility: 'private' })).data.id as string;
  assert.ok(priv);
  // The same trigger in each engine's own words (the Postgres one goes past the SQLite-to-Postgres translation).
  const leave = `DELETE FROM workspace_members WHERE workspace_id = '${s.ws}' AND user_id = '${heir}'`;
  const pgRaw = (sql: string) => void (db as unknown as { client: { call(o: { sql: string; mode: 'simple' }): unknown } }).client.call({ sql, mode: 'simple' });
  if (PG) {
    pgRaw(`CREATE FUNCTION heir_leaves_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${leave}; RETURN NULL; END $$;
      CREATE TRIGGER heir_leaves AFTER DELETE ON notebooks FOR EACH ROW EXECUTE FUNCTION heir_leaves_fn();`);
  } else db.exec(`CREATE TRIGGER heir_leaves AFTER DELETE ON notebooks BEGIN ${leave}; END`);
  let logged = '';
  try {
    logged = await stderrDuring(async () => {
      const r = await app.call('DELETE', '/auth/account', s.u.token, { password: PW });
      assert.equal(r.status, 409);
      assert.equal(r.data.code, 'delete_plan_changed');
    });
  } finally {
    if (PG) pgRaw('DROP TRIGGER heir_leaves ON notebooks; DROP FUNCTION heir_leaves_fn();');
    else db.exec('DROP TRIGGER heir_leaves');
  }
  // Every attempt was rolled back whole: the account, its private notebook, the workspace and both roles are as before.
  assert.equal(n('SELECT COUNT(*) AS n FROM users WHERE id = ?', s.u.user.id), 1, 'the account is still there');
  assert.equal(n('SELECT COUNT(*) AS n FROM notebooks WHERE id = ?', priv), 1, 'nothing was deleted');
  assert.equal(pagesIn(s.ws), s.pages);
  assert.equal(role(s.ws, s.u.user.id), 'owner');
  assert.equal(role(s.ws, heir), 'member');
  assert.equal((await app.call('GET', '/workspaces', s.u.token)).status, 200, 'still signed in');
  const lines = logged.split('\n').filter((l) => l.includes('account deletion gave up'));
  assert.equal(lines.length, 1, logged);
  assert.ok(lines[0].includes('"attempts":3'), 'planned afresh before giving up');

  // Without the other deletion in the way, the same request goes through and the member takes over.
  await del(s.u);
  assert.ok(exists(s.ws));
  assert.equal(role(s.ws, heir), 'owner');
  assert.equal(owners(s.ws), 1);
});

test('alone: every workspace the person owns is deleted with the account, and the preview says so', async () => {
  const s = await scenario('Solo', []);
  const p = await preview(s.u);
  assert.deepEqual(ids(p.deletedWorkspaces).sort(), [s.u.wsId, s.ws].sort());
  assert.ok(p.deletedWorkspaces.every((w) => w.hasOthers === false));
  assert.deepEqual(p.transferredWorkspaces, []);
  const logged = await stderrDuring(() => del(s.u));
  assert.equal(exists(s.ws), false);
  assert.equal(exists(s.u.wsId), false);
  assert.equal(pagesIn(s.ws), 0);
  assert.equal(logged.includes('without an owner'), false);
});
