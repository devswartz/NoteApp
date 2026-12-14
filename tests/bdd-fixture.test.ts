// The BDD fixture route (server/bddFixture.ts, docs/testing/bdd.md section 6): it exists only with E2E_TEST_HOOKS=1 and a
// non-production NODE_ENV (never in production, even on a server built while it was allowed), and it seeds exactly the
// sample data of features/fixtures/sample-data.json into a fresh account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DB_FILE = ':memory:';
process.env.JWT_SECRET ??= 'test-secret';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-bdd-'));
process.env.MAIL_QUIET = '1';
process.env.NV_BDD_FIXTURES = path.resolve('features/fixtures');
delete process.env.E2E_TEST_HOOKS;

const { createServer } = await import('../server/app.ts');

async function serve() {
  const { server } = createServer({ serveWeb: false });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, close: () => new Promise<void>((res) => (server.closeAllConnections(), server.close(() => res()))) };
}

const env = { hooks: process.env.E2E_TEST_HOOKS, node: process.env.NODE_ENV };
function restore() {
  if (env.hooks === undefined) delete process.env.E2E_TEST_HOOKS;
  else process.env.E2E_TEST_HOOKS = env.hooks;
  if (env.node === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = env.node;
}

test('the BDD fixture route is not there without E2E_TEST_HOOKS=1, nor in production', async () => {
  try {
    delete process.env.E2E_TEST_HOOKS;
    process.env.NODE_ENV = 'test';
    let s = await serve();
    assert.notEqual((await fetch(`${s.origin}/api/__test/bdd-fixture`, { method: 'POST' })).status, 200, 'no hooks: not mounted');
    await s.close();

    process.env.E2E_TEST_HOOKS = '1';
    process.env.NODE_ENV = 'production';
    s = await serve();
    assert.notEqual((await fetch(`${s.origin}/api/__test/bdd-fixture`, { method: 'POST' })).status, 200, 'production: not mounted');
    await s.close();

    // Built while allowed, then NODE_ENV flips to production: every request is refused.
    process.env.NODE_ENV = 'test';
    s = await serve();
    process.env.NODE_ENV = 'production';
    assert.equal((await fetch(`${s.origin}/api/__test/bdd-fixture`, { method: 'POST' })).status, 404);
    assert.equal((await fetch(`${s.origin}/api/__test/bdd-page/x`)).status, 404);
    await s.close();
  } finally {
    restore();
  }
});

test('POST /api/__test/bdd-fixture seeds the sample data into a fresh account', async () => {
  process.env.E2E_TEST_HOOKS = '1';
  process.env.NODE_ENV = 'test';
  const s = await serve();
  try {
    const res = await fetch(`${s.origin}/api/__test/bdd-fixture`, { method: 'POST' });
    assert.equal(res.status, 200, await res.clone().text());
    const fx = (await res.json()) as { accessToken: string; refreshToken: string; workspaceId: string; ids: Record<string, string>; user: { email: string } };
    assert.ok(fx.refreshToken && fx.accessToken);
    const get = async <T>(p: string): Promise<T> => {
      const r = await fetch(`${s.origin}/api${p}`, { headers: { authorization: `Bearer ${fx.accessToken}` } });
      assert.equal(r.status, 200, `${p}: ${await r.clone().text()}`);
      return (await r.json()) as T;
    };

    const ws = await get<{ id: string; name: string }[]>('/workspaces');
    assert.deepEqual(ws.map((w) => w.name), ['Sample Team']);

    const tree = await get<{ notebooks: { name: string }[]; sections: { id: string; name: string; parentId?: string | null }[]; pages: { id: string; title: string; locked?: boolean }[] }>(`/workspaces/${fx.workspaceId}/tree`);
    assert.deepEqual(tree.notebooks.map((n) => n.name), ['Sample notebook']);
    assert.deepEqual(tree.sections.map((x) => x.name).sort(), ['Private', 'Projects', 'Work']);
    assert.equal(tree.sections.find((x) => x.name === 'Projects')?.parentId, fx.ids['s-work']);
    assert.ok(tree.pages.some((p) => p.title === 'Task page'));
    assert.equal(tree.pages.find((p) => p.title === 'Locked page')?.locked, true);

    const tasks = await get<{ title: string; status: string; pageId: string | null }[]>(`/workspaces/${fx.workspaceId}/tasks`);
    assert.equal(tasks.filter((t) => t.status === 'open').length, 5);
    assert.equal(tasks.filter((t) => t.status === 'open' && t.pageId === fx.ids['p-tasks']).length, 2);

    const inbox = await get<{ items: { title: string; readAt: string | null }[]; unread: number }>('/notifications');
    assert.equal(inbox.unread, 2);
    assert.deepEqual(inbox.items.map((n) => n.title), ['Ana Lima mentioned you on Task page', 'Ben Okafor assigned you Draft release notes', 'Chen Wei replied on Welcome']);

    const counts = (await (await fetch(`${s.origin}/api/__test/bdd-page/${fx.ids['p-welcome']}`)).json()) as { boxes: number; ink: number };
    assert.deepEqual(counts, { ink: 0, boxes: 1, printouts: 0 });

    // A second call is a second, separate account.
    const again = (await (await fetch(`${s.origin}/api/__test/bdd-fixture`, { method: 'POST' })).json()) as { user: { email: string }; workspaceId: string };
    assert.notEqual(again.user.email, fx.user.email);
    assert.notEqual(again.workspaceId, fx.workspaceId);
  } finally {
    await s.close();
    restore();
  }
});
