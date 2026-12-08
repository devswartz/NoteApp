// Request access (server/routes/accessRequests.ts, migration 033): who may ask, who is told, who decides, what
// approving gives, deduplication, rate limits, the outcome reaching the requester, email only when it is on, and the
// user's own workspace order (PUT /me/workspace-order, GET /tree).
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

let app: TestApp;
let owner: TestUser, manager: TestUser, editor: TestUser, member: TestUser, viewer: TestUser, stranger: TestUser;
let outbox: typeof import('../server/mail.ts').outbox;
let db: typeof import('../server/db.ts').db;
before(async () => {
  process.env.MAIL_QUIET = '1';
  app = await startTestApp();
  [owner, manager, editor, member, viewer, stranger] = await Promise.all(['ArOwner', 'ArManager', 'ArEditor', 'ArMember', 'ArViewer', 'ArStranger'].map((n) => app.signUp(n)));
  outbox = (await import('../server/mail.ts')).outbox;
  db = (await import('../server/db.ts')).db;
});
after(() => app.close());

let seq = 0;
/** A workspace with everyone but the stranger, and a private notebook of the owner's that the manager can manage and the editor edit. */
async function setup() {
  const ws = (await app.call('POST', '/workspaces', owner.token, { name: `AR ${++seq}` })).data.id as string;
  for (const [u, role] of [
    [manager, 'member'],
    [editor, 'member'],
    [member, 'member'],
    [viewer, 'viewer'],
  ] as const)
    assert.equal((await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: u.user.email, role })).status, 200);
  const nb = await notebook(ws, 'Plans');
  await app.call('POST', `/notebooks/${nb}/grants`, owner.token, { principalKind: 'user', principalId: manager.user.id, role: 'manage' });
  await app.call('POST', `/notebooks/${nb}/grants`, owner.token, { principalKind: 'user', principalId: editor.user.id, role: 'edit' });
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, owner.token, { name: 'S' })).data.id as string;
  const page = (await app.call('POST', `/sections/${sec}/pages`, owner.token, { title: 'Secret page' })).data.id as string;
  return { ws, nb, page };
}
const notebook = async (ws: string, name: string) => (await app.call('POST', `/workspaces/${ws}/notebooks`, owner.token, { name, visibility: 'private' })).data.id as string;
const inbox = async (u: TestUser) => (await app.call('GET', '/notifications?limit=100', u.token)).data.items as { kind: string; title: string; link: string | null; data: { requestId?: string } | null }[];
const requestsFor = async (u: TestUser, id: string) => (await inbox(u)).filter((n) => n.kind === 'access_request' && n.data?.requestId === id);
const canOpen = async (u: TestUser, nb: string) => {
  const t = (await app.call('GET', '/tree', u.token)).data as { workspaces: { notebooks: { id: string; myRole: string }[] }[] };
  return t.workspaces.flatMap((w) => w.notebooks).find((n) => n.id === nb)?.myRole ?? null;
};

test('a member asks; the owner and every Manage holder are told; approving with a role creates the grant and tells the requester', async () => {
  const { ws, nb } = await setup();
  assert.equal(await canOpen(member, nb), null);
  const r = await app.call('POST', '/access-requests', member.token, { notebookId: nb, role: 'edit', message: 'For the Q3 plan' });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'pending');
  assert.equal(r.data.notebookName, 'Plans');
  assert.equal(r.data.mine, true);
  assert.equal(r.data.requesterEmail, undefined, 'not sent back to the requester');
  const id = r.data.id as string;

  // Owner and manager are notified with a link to the request; the editor (no Manage) and others are not.
  for (const u of [owner, manager]) {
    const n = await requestsFor(u, id);
    assert.equal(n.length, 1, u.user.name);
    assert.equal(n[0].link, `/w/${ws}/requests/${id}`);
    assert.match(n[0].title, /ArMember asks to open “Plans” \(Edit\)/);
  }
  for (const u of [editor, viewer, member]) assert.equal((await requestsFor(u, id)).length, 0, u.user.name);
  // Email: both have email notifications on by default.
  assert.ok(outbox.some((m) => m.to === owner.user.email && m.text.includes(`/w/${ws}/requests/${id}`)));
  assert.ok(outbox.some((m) => m.to === manager.user.email));

  // Deciders see it as incoming and may decide; the editor can't see it at all.
  const mine = (await app.call('GET', '/access-requests', manager.token)).data;
  assert.ok(mine.incoming.some((x: { id: string; canDecide: boolean; requesterEmail: string }) => x.id === id && x.canDecide && x.requesterEmail === member.user.email));
  assert.equal((await app.call('GET', `/access-requests/${id}`, editor.token)).status, 404);
  assert.equal((await app.call('POST', `/access-requests/${id}/approve`, editor.token, { role: 'manage' })).status, 404);
  assert.equal((await app.call('POST', `/access-requests/${id}/approve`, member.token, { role: 'manage' })).status, 404, 'not by the requester');
  assert.equal((await app.call('POST', `/access-requests/${id}/approve`, manager.token, {})).status, 400, 'a role is required');

  const ok = await app.call('POST', `/access-requests/${id}/approve`, manager.token, { role: 'view' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, 'approved');
  assert.equal(ok.data.role, 'view');
  assert.equal(ok.data.decidedBy, manager.user.id);
  assert.equal(await canOpen(member, nb), 'view');
  const told = (await requestsFor(member, id))[0];
  assert.match(told.title, /ArManager approved your request: you can now view “Plans”/);
  assert.equal(told.link, `/w/${ws}/notes?nb=${nb}`);

  // Settled: a second decision is refused; the owner sees the outcome.
  assert.equal((await app.call('POST', `/access-requests/${id}/decline`, owner.token)).data.code, 'already_decided', 'the owner may decide, but it is settled');
  assert.equal((await app.call('GET', `/access-requests/${id}`, member.token)).data.status, 'approved');
  // Now that they can open it, asking again is a 409.
  const again = await app.call('POST', '/access-requests', member.token, { notebookId: nb });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'has_access');
});

test('asking twice returns the open request without telling anyone again; withdrawing is the requester’s alone', async () => {
  const { nb } = await setup();
  const first = await app.call('POST', '/access-requests', member.token, { notebookId: nb });
  const second = await app.call('POST', '/access-requests', member.token, { notebookId: nb, message: 'again' });
  assert.equal(second.status, 200);
  assert.equal(second.data.id, first.data.id);
  assert.equal(second.data.deduped, true);
  assert.equal((await requestsFor(owner, first.data.id)).length, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM access_requests WHERE notebook_id = ?').get(nb) as { n: number }).n, 1);

  assert.equal((await app.call('DELETE', `/access-requests/${first.data.id}`, owner.token)).status, 404);
  assert.equal((await app.call('DELETE', `/access-requests/${first.data.id}`, member.token)).status, 200);
  assert.equal((await app.call('GET', `/access-requests/${first.data.id}`, member.token)).data.status, 'cancelled');
  assert.equal((await app.call('POST', `/access-requests/${first.data.id}/approve`, owner.token, { role: 'edit' })).status, 409);
  // A new request may follow a withdrawn one.
  assert.equal((await app.call('POST', '/access-requests', member.token, { notebookId: nb })).data.deduped, undefined);
});

test('declining tells the requester, and they cannot ask again for a day', async () => {
  const { nb } = await setup();
  const r = await app.call('POST', '/access-requests', member.token, { notebookId: nb });
  const before = outbox.length;
  const d = await app.call('POST', `/access-requests/${r.data.id}/decline`, owner.token);
  assert.equal(d.data.status, 'declined');
  assert.match((await requestsFor(member, r.data.id))[0].title, /ArOwner declined your request to open “Plans”/);
  assert.ok(outbox.slice(before).some((m) => m.to === member.user.email));
  assert.equal(await canOpen(member, nb), null);
  const again = await app.call('POST', '/access-requests', member.token, { notebookId: nb });
  assert.equal(again.status, 429);
  assert.equal(again.data.code, 'recently_declined');
  // A day later they may.
  db.prepare('UPDATE access_requests SET decided_at = ? WHERE id = ?').run(new Date(Date.now() - 25 * 3_600_000).toISOString(), r.data.id);
  assert.equal((await app.call('POST', '/access-requests', member.token, { notebookId: nb })).status, 200);
});

test('no email for people who turned email notifications off', async () => {
  const { nb } = await setup();
  await app.call('PATCH', '/notifications/settings', manager.token, { emailEnabled: false });
  try {
    const before = outbox.length;
    const r = await app.call('POST', '/access-requests', member.token, { notebookId: nb });
    assert.equal((await requestsFor(manager, r.data.id)).length, 1, 'still notified in the app');
    const sent = outbox.slice(before);
    assert.ok(sent.some((m) => m.to === owner.user.email));
    assert.ok(!sent.some((m) => m.to === manager.user.email));
  } finally {
    await app.call('PATCH', '/notifications/settings', manager.token, { emailEnabled: true });
  }
});

test('who may ask: workspace members without access, by notebook or page; nobody else learns anything', async () => {
  const { ws, nb, page } = await setup();
  // A stranger: 404, as for a notebook that doesn't exist.
  for (const body of [{ notebookId: nb }, { pageId: page }, { notebookId: 'no-such-notebook' }])
    assert.equal((await app.call('POST', '/access-requests', stranger.token, body)).status, 404);
  assert.equal((await app.call('POST', '/access-requests', member.token, {})).status, 400);
  // Those who can already open it: 409.
  assert.equal((await app.call('POST', '/access-requests', editor.token, { notebookId: nb })).status, 409);
  assert.equal((await app.call('POST', '/access-requests', owner.token, { notebookId: nb })).status, 409);
  // By page (a link to a page you can't open): the page's notebook.
  const byPage = await app.call('POST', '/access-requests', viewer.token, { pageId: page, role: 'edit' });
  assert.equal(byPage.status, 200);
  assert.equal(byPage.data.notebookId, nb);
  // A viewer approved with Edit is still capped at View by their workspace role.
  await app.call('POST', `/access-requests/${byPage.data.id}/approve`, owner.token, { role: 'edit' });
  assert.equal(await canOpen(viewer, nb), 'view');
  assert.match((await requestsFor(viewer, byPage.data.id))[0].title, /you can now view/);
  // The request page is 404 for people outside it.
  assert.equal((await app.call('GET', `/access-requests/${byPage.data.id}`, stranger.token)).status, 404);
  assert.equal((await app.call('GET', `/access-requests/${byPage.data.id}`, member.token)).status, 404);
  // Someone who left the workspace: approving their request is refused and it is closed.
  const r = await app.call('POST', '/access-requests', member.token, { notebookId: nb });
  await app.call('DELETE', `/workspaces/${ws}/members/${member.user.id}`, owner.token);
  const late = await app.call('POST', `/access-requests/${r.data.id}/approve`, owner.token, { role: 'edit' });
  assert.equal(late.status, 409);
  assert.equal(late.data.code, 'not_member');
  assert.equal((db.prepare('SELECT status FROM access_requests WHERE id = ?').pluck().get(r.data.id) as string), 'cancelled');
});

test('rate limit: at most 10 new requests an hour per person', async () => {
  const ws = (await app.call('POST', '/workspaces', owner.token, { name: `AR rate ${++seq}` })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/members`, owner.token, { email: member.user.email, role: 'member' });
  // Earlier tests' requests by this member in the last hour count too: start from a clean hour.
  db.prepare('UPDATE access_requests SET created_at = ? WHERE requester_id = ?').run('2000-01-01T00:00:00.000Z', member.user.id);
  const nbs = await Promise.all(Array.from({ length: 11 }, (_, i) => notebook(ws, `Rate ${i}`)));
  for (const nb of nbs.slice(0, 10)) assert.equal((await app.call('POST', '/access-requests', member.token, { notebookId: nb })).status, 200);
  const over = await app.call('POST', '/access-requests', member.token, { notebookId: nbs[10] });
  assert.equal(over.status, 429);
  assert.equal(over.data.code, 'rate_limited');
  // Asking again for one already open is not a new request: still answered.
  assert.equal((await app.call('POST', '/access-requests', member.token, { notebookId: nbs[0] })).data.deduped, true);
});

test('approving keeps a better grant the requester was given meanwhile', async () => {
  const { nb } = await setup();
  db.prepare('UPDATE access_requests SET created_at = ? WHERE requester_id = ?').run('2000-01-01T00:00:00.000Z', member.user.id); // past the rate limit test
  const r = await app.call('POST', '/access-requests', member.token, { notebookId: nb });
  // Meanwhile the owner shared it with them directly (Manage). The request is then moot: approving keeps Manage.
  db.prepare("INSERT INTO notebook_grants (notebook_id, principal_kind, principal_id, role, created_by, created_at) VALUES (?, 'user', ?, 'manage', ?, ?)").run(
    nb,
    member.user.id,
    owner.user.id,
    new Date().toISOString(),
  );
  const ok = await app.call('POST', `/access-requests/${r.data.id}/approve`, owner.token, { role: 'view' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.role, 'manage');
  assert.equal(await canOpen(member, nb), 'manage');
});

test('PUT /me/workspace-order is the caller’s own; GET /tree returns it', async () => {
  const t0 = (await app.call('GET', '/tree', stranger.token)).data;
  assert.equal(t0.workspaceOrder, null, 'never set');
  assert.equal((await app.call('PUT', '/me/workspace-order', stranger.token, { order: 'nope' })).status, 400);
  assert.equal((await app.call('PUT', '/me/workspace-order', stranger.token, { order: [1, 2] })).status, 400);
  const put = await app.call('PUT', '/me/workspace-order', stranger.token, { order: ['b', 'a', 'b'] });
  assert.deepEqual(put.data.order, ['b', 'a']);
  assert.deepEqual((await app.call('GET', '/tree', stranger.token)).data.workspaceOrder, ['b', 'a']);
  assert.equal((await app.call('GET', '/tree', member.token)).data.workspaceOrder, null, 'nobody else’s');
});
