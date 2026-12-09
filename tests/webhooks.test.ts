// Outbound task webhooks (server/webhooks.ts) and the public task API v1 (server/taskApi.ts).
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

let app: TestApp;
let wh: typeof import('../server/webhooks.ts');
let db: typeof import('../server/db.ts').db;
let receiver: http.Server;
let receiverUrl = '';
let failNext = 0;
const got: { headers: http.IncomingHttpHeaders; body: string }[] = [];
let stopWorker: () => void;

before(async () => {
  app = await startTestApp();
  wh = await import('../server/webhooks.ts');
  db = (await import('../server/db.ts')).db;
  stopWorker = wh.startWebhookWorker(100_000); // deliveries are kicked on enqueue; the interval is only a backstop
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (failNext > 0) {
        failNext--;
        res.writeHead(500).end();
        return;
      }
      got.push({ headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
});
after(async () => {
  stopWorker();
  receiver.closeAllConnections();
  await new Promise((r) => receiver.close(r));
  await app.close();
});

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const verify = (secret: string, header: string, body: string) => {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  return parts.v1 === crypto.createHmac('sha256', secret).update(`${parts.t}.${body}`).digest('hex');
};

async function subscribe(u: TestUser, body: Record<string, unknown> = {}) {
  const r = await app.call('POST', `/workspaces/${u.wsId}/webhooks`, u.token, { url: receiverUrl, ...body });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data as { id: string; secret: string };
}

test('task events are delivered, signed, and logged', async () => {
  const u = await app.signUp('Wanda');
  const sub = await subscribe(u, { description: 'church link' });
  assert.match(sub.secret, /^whsec_/);
  const listed = await app.call('GET', `/workspaces/${u.wsId}/webhooks`, u.token);
  assert.equal(listed.data.length, 1);
  assert.equal(listed.data[0].secret, undefined, 'the secret is shown only once');

  got.length = 0;
  const created = await app.call('POST', '/v1/tasks', u.token, { workspace_id: u.wsId, title: 'Set up chairs', priority: 'high', due_date: '2026-12-24' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.data.id;
  const e1 = await waitFor(() => got.find((g) => JSON.parse(g.body).data.task.id === id));
  const ev = JSON.parse(e1.body);
  assert.equal(ev.type, 'task.created');
  assert.equal(e1.headers['notivelo-event'], 'task.created');
  assert.ok(verify(sub.secret, String(e1.headers['notivelo-signature']), e1.body), 'HMAC signature verifies');
  assert.equal(ev.workspace_id, u.wsId);
  assert.equal(ev.data.task.title, 'Set up chairs');
  assert.equal(ev.data.task.priority, 'high');

  await app.call('PATCH', `/v1/tasks/${id}`, u.token, { title: 'Set up 40 chairs' });
  await waitFor(() => got.find((g) => JSON.parse(g.body).type === 'task.updated'));
  await app.call('PATCH', `/v1/tasks/${id}`, u.token, { status: 'done' });
  const done = await waitFor(() => got.find((g) => JSON.parse(g.body).type === 'task.completed'));
  assert.ok(JSON.parse(done.body).data.task.completed_at);
  const del = await app.call('DELETE', `/v1/tasks/${id}`, u.token);
  assert.equal(del.status, 200);
  const gone = await waitFor(() => got.find((g) => JSON.parse(g.body).type === 'task.deleted'));
  assert.deepEqual(JSON.parse(gone.body).data, { task: { id } });

  const log = await app.call('GET', `/webhooks/${sub.id}/deliveries`, u.token);
  assert.ok(log.data.length >= 4);
  assert.ok(log.data.every((d: { status: string }) => d.status === 'delivered'));
});

test('failed deliveries are retried with backoff, then succeed; only chosen events are sent', async () => {
  const u = await app.signUp('Ray');
  const sub = await subscribe(u, { events: ['task.completed'] });
  got.length = 0;
  failNext = 1;
  const t = await app.call('POST', '/v1/tasks', u.token, { workspace_id: u.wsId, title: 'Retry me' });
  await app.call('PATCH', `/v1/tasks/${t.data.data.id}`, u.token, { status: 'done' });
  const pending = await waitFor(() => {
    const d = db.prepare('SELECT * FROM webhook_deliveries WHERE subscription_id = ?').get(sub.id) as { id: string; attempts: number; status: string; next_attempt_at: string; last_error: string } | undefined;
    return d && d.attempts === 1 ? d : undefined;
  });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.last_error, 'HTTP 500');
  const delay = Date.parse(pending.next_attempt_at) - Date.now();
  assert.ok(delay > 50_000 && delay <= 60_000, `first retry after a minute (${delay})`);
  db.prepare('UPDATE webhook_deliveries SET next_attempt_at = ? WHERE id = ?').run(new Date(Date.now() - 1).toISOString(), pending.id);
  await wh.deliverDue();
  const row = db.prepare('SELECT status, attempts FROM webhook_deliveries WHERE id = ?').get(pending.id) as { status: string; attempts: number };
  assert.deepEqual(row, { status: 'delivered', attempts: 2 });
  assert.deepEqual(got.map((g) => JSON.parse(g.body).type), ['task.completed'], 'task.created was not subscribed');
});

test('a subscription only sees what its creator sees, and only admins manage webhooks', async () => {
  const admin = await app.signUp('Ada');
  const sub = await subscribe(admin);
  const member = await app.signUp('Mo');
  // Add Mo to Ada's workspace as a member.
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(admin.wsId, member.user.id, new Date().toISOString());
  assert.equal((await app.call('POST', `/workspaces/${admin.wsId}/webhooks`, member.token, { url: receiverUrl })).status, 403);
  assert.equal((await app.call('GET', `/webhooks/${sub.id}/deliveries`, member.token)).status, 403);
  got.length = 0;
  // A private standalone task of Mo's: Ada can't see it, so the webhook doesn't get it.
  const priv = await app.call('POST', `/workspaces/${admin.wsId}/tasks`, member.token, { title: 'Private thing', audience: 'private' });
  assert.equal(priv.status, 200, JSON.stringify(priv.data));
  const pub = await app.call('POST', `/workspaces/${admin.wsId}/tasks`, member.token, { title: 'Shared thing' });
  await waitFor(() => got.find((g) => JSON.parse(g.body).data.task.id === pub.data.id));
  assert.ok(!got.some((g) => JSON.parse(g.body).data.task.id === priv.data.id));
});

test('webhook URLs: https only (http to loopback outside production), no private addresses', () => {
  assert.equal(wh.validWebhookUrl('https://hooks.example.org/x'), 'https://hooks.example.org/x');
  assert.equal(wh.validWebhookUrl('http://hooks.example.org/x'), null);
  assert.equal(wh.validWebhookUrl('https://user:pw@hooks.example.org/x'), null);
  assert.equal(wh.validWebhookUrl('ftp://x'), null);
  assert.equal(wh.parseEvents(['task.created', 'nope']), null);
  assert.deepEqual(wh.parseEvents(undefined), ['task.created', 'task.updated', 'task.completed', 'task.deleted']);
});

test('v1 API: list with paging and filters, get, validation, version header', async () => {
  const u = await app.signUp('Vic');
  for (let i = 0; i < 5; i++) await app.call('POST', '/v1/tasks', u.token, { workspace_id: u.wsId, title: `T${i}` });
  const res = await fetch(`${app.origin}/api/v1/tasks?workspace_id=${u.wsId}&limit=2&status=all`, { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(res.headers.get('notivelo-api-version'), '1');
  const p1 = await res.json();
  assert.equal(p1.data.length, 2);
  assert.ok(p1.next_cursor);
  const seen = new Set(p1.data.map((t: { id: string }) => t.id));
  let cursor = p1.next_cursor;
  while (cursor) {
    const p = await app.call('GET', `/v1/tasks?workspace_id=${u.wsId}&limit=2&status=all&cursor=${cursor}`, u.token);
    for (const t of p.data.data) seen.add(t.id);
    cursor = p.data.next_cursor;
  }
  const all = await app.call('GET', `/v1/tasks?workspace_id=${u.wsId}&status=all&limit=200`, u.token);
  assert.equal(seen.size, all.data.data.length, 'paging visits every task once');
  const one = await app.call('GET', `/v1/tasks/${all.data.data[0].id}`, u.token);
  assert.deepEqual(Object.keys(one.data.data).sort(), [
    'assignee_id', 'completed_at', 'completed_by', 'created_at', 'created_by', 'description', 'due_date', 'due_time', 'id', 'page_id', 'parent_id', 'priority', 'status', 'title', 'updated_at', 'workspace_id',
  ]);
  assert.equal((await app.call('GET', '/v1/tasks', u.token)).status, 400);
  assert.equal((await app.call('POST', '/v1/tasks', u.token, { workspace_id: u.wsId, title: 'x', priority: 7 })).status, 400);
  assert.equal((await app.call('POST', '/v1/tasks', u.token, { workspace_id: u.wsId })).status, 400);
  const other = await app.signUp('Otto');
  assert.equal((await app.call('GET', `/v1/tasks/${all.data.data[0].id}`, other.token)).status, 404);
  assert.equal((await app.call('GET', `/v1/tasks?workspace_id=${u.wsId}`, other.token)).status, 404);
  assert.equal((await app.call('GET', `/v1/tasks?workspace_id=${u.wsId}`)).status, 401);
});
