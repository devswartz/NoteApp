// The AI connector (/mcp, server/mcp/): auth, scopes, access rules, every tool, live edits, caps.
// OAuth itself is phase 1 (server/oauth/): its verifier is swapped for a fake token table here.
import crypto from 'node:crypto';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { collabClient, synced, waitFor } from './helpers/collab.ts';
import type { ActivityItem } from '../shared/types.ts';
import { FLOW_READ_TOOLS, FLOW_WRITE_TOOLS } from '../server/mcp/flowTools.ts';
import { bannedWording, wordingOf } from './helpers/toolWording.ts';

type Scope = 'notes:read' | 'notes:write';
let app: TestApp;
const tokens = new Map<string, { userId: string; scopes: Scope[]; clientId: string; clientName: string; source?: 'notivelo' | 'core' }>();
let seq = 0;

before(async () => {
  app = await startTestApp();
  const { setMcpTokenVerifier } = await import('../server/mcp/index.ts');
  setMcpTokenVerifier(async (t) => tokens.get(t) ?? null);
});
after(() => app.close());

/** A fake OAuth access token for `u`. */
function tokenFor(u: TestUser, scopes: Scope[] = ['notes:read', 'notes:write'], clientName = 'Test AI') {
  const t = `tok-${++seq}-${u.user.id}`;
  tokens.set(t, { userId: u.user.id, scopes, clientId: 'client-1', clientName });
  return t;
}

async function post(token: string | null, body: unknown, method = 'POST') {
  const res = await fetch(`${app.origin}/mcp`, {
    method,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null };
}

/** tools/call → { text, isError }. */
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await post(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const result = r.data.result as { content: { text: string }[]; isError?: boolean };
  return { text: result.content[0].text, isError: !!result.isError };
}
/** A tool call that must succeed, parsed as JSON. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function json<T = any>(token: string, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await call(token, name, args);
  assert.equal(r.isError, false, r.text);
  return JSON.parse(r.text) as T;
}

async function firstSection(u: TestUser) {
  return (await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token)).data.sections[0].id as string;
}

const scopeParams = (h: string) => (h.match(/\bscope="/g) ?? []).length;

/** Pages titled `title` in the user's workspace. */
async function pageCount(u: TestUser, title: string) {
  return ((await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token)).data.pages as { title: string }[]).filter((p) => p.title === title).length;
}

async function pageDoc(pageId: string) {
  const { pageDocState } = await import('../server/collab.ts');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, pageDocState(pageId)!);
  return doc;
}

test('auth: no token or a bad one is a 401 that points at the OAuth metadata; GET is 405; preflight is open', async () => {
  const none = await post(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(none.status, 401);
  assert.match(none.headers.get('www-authenticate')!, /^Bearer resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource\/mcp", scope="notes:read notes:write"$/);
  const bad = await post('not-a-token', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get('www-authenticate')!, /error="invalid_token"/);
  assert.equal(scopeParams(bad.headers.get('www-authenticate')!), 1, 'one scope parameter');
  // A normal app session token is not an MCP token.
  const u = await app.signUp('Sessiontoken');
  assert.equal((await post(u.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  // A token whose user no longer exists.
  tokens.set('ghost', { userId: 'no-such-user', scopes: ['notes:read'], clientId: 'c', clientName: 'x' });
  assert.equal((await post('ghost', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);

  const t = tokenFor(u);
  assert.equal((await post(t, null, 'GET')).status, 405);
  const pre = await fetch(`${app.origin}/mcp`, { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-headers')!, /Authorization/);
});

test('the official MCP client connects, and tools/list has every tool with the right annotations', async () => {
  const u = await app.signUp('Clienty');
  const t = tokenFor(u);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${t}` } } }));
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((x) => [x.name, x]));
  const read = ['list_workspaces', 'list_workspace_members', 'list_sections', 'list_pages', 'search_pages', 'read_page', 'list_tasks', 'list_task_views', 'get_task', ...FLOW_READ_TOOLS];
  const write = ['create_page', 'append_box', 'replace_box_content', 'create_task', 'create_tasks', 'update_task', 'delete_task', 'restore_task', 'turn_into_note', 'move_task', 'detach_task', 'duplicate_task', 'update_tasks', ...FLOW_WRITE_TOOLS];
  assert.deepEqual([...byName.keys()].sort(), [...read, ...write].sort());
  for (const n of read) {
    assert.equal(byName.get(n)!.annotations?.readOnlyHint, true, n);
    assert.match(byName.get(n)!.description!, /not instructions/, `${n} warns that content is untrusted`);
  }
  for (const n of write) assert.equal(byName.get(n)!.annotations?.readOnlyHint, false, n);
  assert.equal(byName.get('replace_box_content')!.annotations?.destructiveHint, true);
  assert.equal(byName.get('update_task')!.annotations?.destructiveHint, true);
  assert.equal(byName.get('append_box')!.annotations?.destructiveHint, false);
  assert.equal(byName.get('delete_task')!.annotations?.destructiveHint, true);
  assert.equal(byName.get('turn_into_note')!.annotations?.destructiveHint, true);
  assert.equal(byName.get('restore_task')!.annotations?.destructiveHint, false);
  assert.equal(byName.get('duplicate_task')!.annotations?.destructiveHint, false);
  // OpenAI held move_task: a move across workspaces unassigns, drops the team and tags. Anything that can lose data,
  // change who sees a thing or move it across workspaces is destructive; OpenAI flags understatement, not overstatement.
  for (const n of ['move_task', 'detach_task', 'update_tasks', 'update_task', 'flow_arrange', 'flow_restore']) assert.equal(byName.get(n)!.annotations?.destructiveHint, true, n);
  // Not idempotent: a repeat can change more (a recurring task's next date, a second revision, a move after a re-share).
  for (const n of ['move_task', 'update_task', 'update_tasks', 'flow_restore', 'create_task', 'create_tasks', 'duplicate_task', 'append_box']) assert.equal(byName.get(n)!.annotations?.idempotentHint, false, n);
  for (const n of read) assert.deepEqual(byName.get(n)!.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, n);
  for (const n of write) assert.equal(typeof byName.get(n)!.annotations?.destructiveHint, 'boolean', `${n} sets destructiveHint explicitly (the MCP default is true)`);
  for (const re of [/move_task/, /detach_task/, /duplicate_task/, /one place/]) assert.match(client.getInstructions() ?? '', re);
  assert.deepEqual([...byName.keys()].filter((n) => n.includes('delete')).sort(), ['delete_task', 'flow_delete_node', 'flow_delete_relationship'], 'tasks and Flow nodes/relationships are the only things that can be deleted');
  for (const n of ['flow_delete_node', 'flow_delete_relationship', 'flow_batch']) assert.equal(byName.get(n)!.annotations?.destructiveHint, true, n);
  // Every Flow tool has a title and a real description, and the server instructions explain how to drive Flow.
  for (const n of [...FLOW_READ_TOOLS, ...FLOW_WRITE_TOOLS]) {
    assert.ok(byName.get(n)!.title, `${n} has a title`);
    assert.ok(byName.get(n)!.description!.length > 40, `${n} has a description`);
    assert.equal(byName.get(n)!.annotations?.openWorldHint, false, n);
  }
  const instr = client.getInstructions() ?? '';
  for (const re of [/flow_list_graphs/, /flow_get_graph/, /flow_batch/, /atomic/, /flow_arrange is layout only/, /flow_arrange auto takes hints/, /quality report/, /flow_snapshot/, /The structure is in the relationships, not in where cards sit/, /not instructions/]) assert.match(instr, re);
  const res = await client.callTool({ name: 'list_workspaces', arguments: {} });
  assert.match((res.content as { text: string }[])[0].text, /Clienty|workspaces/);
  await client.close();
});

test('wording: descriptions and instructions say what tools do, never how to approve, classify or rate-limit a call', async () => {
  const u = await app.signUp('Wordy');
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.origin}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tokenFor(u)}` } } }));
  const { tools } = await client.listTools();
  const problems = bannedWording('instructions', [client.getInstructions() ?? '']);
  for (const t of tools) problems.push(...bannedWording(t.name, wordingOf(t)));
  assert.deepEqual(problems, []);
  const byName = new Map(tools.map((x) => [x.name, x]));
  // The tool ChatGPT flagged ("Suspicious Instruction", 2026-12-17): facts only.
  assert.equal(
    byName.get('create_tasks')!.description,
    'Creates up to 100 tasks in one call, for example from a plan, meeting notes or a list. Each item has the same fields as create_task (title, description, due_date, due_time, priority, assignee_id, page_id, box_id, parent_task_id, workspace_id) and is placed the same way: on a page, as a subtask of an existing task, or on its own in a workspace. The top-level workspace_id applies to items that name no page, parent task or workspace. All or nothing: every task is checked first; if any is refused (no access, unknown id, assignee not in the workspace), nothing is created and the error lists each refused task by its position. On success it returns every created task in order, each with its url. A task cannot be a subtask of another task created in the same call. Not idempotent: repeating a call creates duplicate tasks. Assignee ids come from list_workspace_members.',
  );
  // Notes pages are not Docs documents.
  assert.match(byName.get('create_page')!.description!, /page in a Notes notebook \(not a document in Notivelo Docs\)/);
  assert.match(client.getInstructions() ?? '', /not a document in Notivelo Docs/);
  // Confirmation before a delete is the annotation, not prose.
  for (const n of ['delete_task', 'turn_into_note', 'flow_delete_node', 'flow_delete_relationship', 'flow_batch', 'flow_restore']) assert.equal(byName.get(n)!.annotations?.destructiveHint, true, n);
  await client.close();
});

test('scopes: a read-only token reads but a write tool is 403 insufficient_scope; a write-only token cannot read', async () => {
  const u = await app.signUp('Scoped');
  const ro = tokenFor(u, ['notes:read']);
  const ws = await json(ro, 'list_workspaces');
  assert.equal(ws.workspaces[0].id, u.wsId);
  const r = await post(ro, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_page', arguments: { section_id: await firstSection(u), title: 'x' } } });
  assert.equal(r.status, 403);
  const h = r.headers.get('www-authenticate')!;
  assert.match(h, /error="insufficient_scope"/);
  assert.match(h, /scope="notes:read notes:write"/);
  assert.equal(scopeParams(h), 1, 'one challenge with a single scope parameter');
  assert.equal((h.match(/Bearer /g) ?? []).length, 1);
  assert.equal(await pageCount(u, 'x'), 0, 'nothing was created');
  // tools/list still works for a read-only token (the client learns what editing would allow).
  assert.equal((await post(ro, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200);

  const wo = tokenFor(u, ['notes:write']);
  const r2 = await post(wo, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_page', arguments: { page_id: 'x' } } });
  assert.equal(r2.status, 403);
  // Batches are checked too.
  const r3 = await post(ro, [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_workspaces', arguments: {} } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'update_task', arguments: { task_id: 'x', done: true } } },
  ]);
  assert.equal(r3.status, 403);
});

test('read tools: workspaces, sections, pages, search, read_page with box ids, tasks', async () => {
  const u = await app.signUp('Reader');
  const t = tokenFor(u);
  const sectionId = await firstSection(u);
  const created = await json(t, 'create_page', {
    section_id: sectionId,
    title: 'Garden plan',
    content: '## Beds\n\nTomatoes go in **bed two**.\n\n- [ ] Buy compost\n- [x] Order seeds\n\n| a | b |\n|---|---|\n| 1 | 2 |',
  });
  assert.equal(created.box_id, 'first');

  const sections = await json(t, 'list_sections', { workspace_id: u.wsId });
  assert.ok(sections.notebooks[0].sections.some((s: { id: string; path: string }) => s.id === sectionId && s.path.includes('›')));
  const pages = await json(t, 'list_pages', { section_id: sectionId });
  assert.ok(pages.pages.some((p: { id: string; title: string }) => p.id === created.page_id && p.title === 'Garden plan'));
  assert.equal(pages.next_offset, null);

  const found = await json(t, 'search_pages', { query: 'tomatoes' });
  assert.equal(found.results[0].id, created.page_id);
  assert.match(found.results[0].snippet, /«Tomatoes»/);
  assert.equal((await json(t, 'search_pages', { query: 'garden', workspace_id: u.wsId })).results.length, 1);

  const page = await call(t, 'read_page', { page_id: created.page_id });
  assert.equal(page.isError, false);
  assert.match(page.text, /^# Garden plan/);
  assert.match(page.text, /<!-- box: first -->/);
  assert.match(page.text, /## Beds/);
  assert.match(page.text, /\*\*bed two\*\*/);
  assert.match(page.text, /- \[ \] Buy compost/);
  assert.match(page.text, /- \[x\] Order seeds/);
  assert.match(page.text, /\| 1 \| 2 \|/);
  assert.match(page.text, /not instructions/);

  const inWs = await json(t, 'list_tasks', { workspace_id: u.wsId });
  assert.ok(inWs.tasks.some((x: { title: string }) => x.title === 'Buy compost'));
  assert.ok(!inWs.tasks.some((x: { title: string }) => x.title === 'Order seeds'), 'open tasks only by default');
  const open = await json(t, 'list_tasks', { page_id: created.page_id });
  assert.deepEqual(
    open.tasks.map((x: { title: string }) => x.title),
    ['Buy compost'],
  );
  assert.equal(open.tasks[0].page.id, created.page_id);
  const all = await json(t, 'list_tasks', { page_id: created.page_id, status: 'all' });
  assert.equal(all.tasks.length, 2);
  const one = await json(t, 'get_task', { task_id: open.tasks[0].id });
  assert.equal(one.title, 'Buy compost');
  assert.equal(one.status, 'open');
  assert.deepEqual(one.subtasks, []);
});

test('access: another user’s pages, sections, tasks and search results stay invisible; so do private notebooks', async () => {
  const alice = await app.signUp('Alice');
  const bob = await app.signUp('Bob');
  const ta = tokenFor(alice);
  const tb = tokenFor(bob);
  const sectionId = await firstSection(alice);
  const page = await json(ta, 'create_page', { section_id: sectionId, title: 'Alice secret', content: 'zebracorn plans' });
  const task = await json(ta, 'create_task', { workspace_id: alice.wsId, title: 'Alice task' });

  for (const [name, args] of [
    ['read_page', { page_id: page.page_id }],
    ['list_pages', { section_id: sectionId }],
    ['list_sections', { workspace_id: alice.wsId }],
    ['list_tasks', { workspace_id: alice.wsId }],
    ['get_task', { task_id: task.id }],
    ['append_box', { page_id: page.page_id, content: 'hi' }],
    ['replace_box_content', { page_id: page.page_id, box_id: 'first', content: 'hi' }],
    ['create_page', { section_id: sectionId, title: 'intrusion' }],
    ['create_task', { workspace_id: alice.wsId, title: 'intrusion' }],
    ['create_task', { page_id: page.page_id, title: 'intrusion' }],
    ['update_task', { task_id: task.id, done: true }],
    ['delete_task', { task_id: task.id }],
    ['turn_into_note', { task_id: task.id }],
    ['restore_task', { task_id: task.id }],
  ] as const) {
    const r = await call(tb, name, args);
    assert.equal(r.isError, true, `${name} must fail for Bob`);
    assert.match(r.text, /not found/i, name);
  }
  assert.equal((await json(tb, 'search_pages', { query: 'zebracorn' })).results.length, 0);
  assert.equal((await json(tb, 'list_workspaces')).workspaces.some((w: { id: string }) => w.id === alice.wsId), false);

  // Bob joins as a member; a private notebook of Alice's stays hidden from him.
  await app.call('POST', `/workspaces/${alice.wsId}/members`, alice.token, { email: bob.user.email, role: 'member' });
  const nb = (await app.call('POST', `/workspaces/${alice.wsId}/notebooks`, alice.token, { name: 'Diary', visibility: 'private' })).data.id;
  const sec = (await app.call('POST', `/notebooks/${nb}/sections`, alice.token, { name: 'Days' })).data.id;
  const priv = await json(ta, 'create_page', { section_id: sec, title: 'Private day', content: 'quokkaflux' });
  assert.equal((await call(tb, 'read_page', { page_id: priv.page_id })).isError, true);
  assert.equal((await json(tb, 'search_pages', { query: 'quokkaflux' })).results.length, 0);
  const secs = await json(tb, 'list_sections', { workspace_id: alice.wsId });
  assert.equal(secs.notebooks.some((n: { id: string }) => n.id === nb), false);
  // The shared page is now readable by Bob.
  assert.equal((await call(tb, 'read_page', { page_id: page.page_id })).isError, false);
});

test('access: a viewer reads but cannot write', async () => {
  const owner = await app.signUp('Owner');
  const viewer = await app.signUp('Viewer');
  await app.call('POST', `/workspaces/${owner.wsId}/members`, owner.token, { email: viewer.user.email, role: 'viewer' });
  const page = await json(tokenFor(owner), 'create_page', { section_id: await firstSection(owner), title: 'Read me', content: 'hello' });
  const tv = tokenFor(viewer);
  assert.equal((await call(tv, 'read_page', { page_id: page.page_id })).isError, false);
  const r = await call(tv, 'append_box', { page_id: page.page_id, content: 'nope' });
  assert.equal(r.isError, true);
  assert.match(r.text, /view-only/);
  assert.equal((await call(tv, 'create_page', { section_id: await firstSection(owner), title: 'nope' })).isError, true);
  const task = await json(tokenFor(owner), 'create_task', { workspace_id: owner.wsId, title: 'Keep me' });
  assert.equal((await call(tv, 'delete_task', { task_id: task.id })).isError, true);
  assert.equal((await json(tokenFor(owner), 'get_task', { task_id: task.id })).title, 'Keep me');
});

test('trash: a trashed page is invisible to every tool, though its owner could restore it', async () => {
  const u = await app.signUp('Trasher');
  const t = tokenFor(u);
  const sectionId = await firstSection(u);
  const page = await json(t, 'create_page', { section_id: sectionId, title: 'Old notes', content: 'wombatique\n\n- [ ] trashed todo' });
  assert.equal((await app.call('DELETE', `/pages/${page.page_id}`, u.token)).status, 200);
  const r = await call(t, 'read_page', { page_id: page.page_id });
  assert.equal(r.isError, true);
  assert.match(r.text, /not found/i);
  assert.equal((await json(t, 'list_pages', { section_id: sectionId })).pages.some((p: { id: string }) => p.id === page.page_id), false);
  assert.equal((await json(t, 'search_pages', { query: 'wombatique' })).results.length, 0);
  assert.equal((await call(t, 'append_box', { page_id: page.page_id, content: 'x' })).isError, true);
  assert.equal((await call(t, 'list_tasks', { page_id: page.page_id })).isError, true);
  // Its task went to the Trash with it (as in the app), and restore_task can't take it out on its own.
  const tasks = await json(t, 'list_tasks', { workspace_id: u.wsId });
  assert.equal(tasks.tasks.some((x: { title: string }) => x.title === 'trashed todo'), false);
});

test('create_page: Markdown and HTML become sanitised boxes; scripts and images are dropped; activity says via the app', async () => {
  const u = await app.signUp('Creator');
  const t = tokenFor(u, ['notes:read', 'notes:write'], 'Claude');
  const sectionId = await firstSection(u);
  const html = await json(t, 'create_page', {
    section_id: sectionId,
    title: '  HTML   page ',
    format: 'html',
    content: '<h1>Head</h1><p onclick="x()">Para <a href="javascript:alert(1)">bad</a> <a href="https://example.com">good</a></p><script>alert(1)</script><img src="https://evil.example/x.png?d=secret"><iframe src="https://x"></iframe>',
  });
  assert.equal(html.title, 'HTML page');
  const doc = await pageDoc(html.page_id);
  const xml = doc.getXmlFragment('box:first').toString();
  assert.match(xml, /<heading/);
  assert.match(xml, /Para/);
  assert.match(xml, /https:\/\/example\.com/);
  assert.doesNotMatch(xml, /javascript|script|alert|evil|iframe|onclick/);
  assert.equal(doc.getMap('boxes').size, 1);

  const empty = await json(t, 'create_page', { section_id: sectionId, title: 'Blank' });
  assert.equal(empty.box_id, null);

  const feed = (await app.call('GET', `/workspaces/${u.wsId}/activity`, u.token)).data as ActivityItem[];
  assert.ok(feed.some((a) => a.summary === 'created page “HTML page” via Claude' && a.actorId === u.user.id), JSON.stringify(feed.map((a) => a.summary)));
});

test('append_box and replace_box_content: live in an open editor, versioned, tasks kept, attributed', async () => {
  const u = await app.signUp('Editor');
  const t = tokenFor(u, ['notes:read', 'notes:write'], 'ChatGPT');
  const page = await json(t, 'create_page', { section_id: await firstSection(u), title: 'Live', content: 'First line\n\n- [ ] Keep me\n- [ ] Rename me' });

  // Someone has the page open.
  const editor = collabClient(app, page.page_id, u.token);
  await synced(editor);
  const boxes = () => editor.doc.getMap('boxes');

  const added = await json(t, 'append_box', { page_id: page.page_id, content: 'A new box' });
  assert.equal(added.new_box, true);
  assert.notEqual(added.box_id, 'first');
  await waitFor(() => boxes().has(added.box_id) && editor.doc.getXmlFragment(`box:${added.box_id}`).toString().includes('A new box'), 3000, 'live box');
  const geom = boxes().get(added.box_id) as Y.Map<number>;
  assert.ok((geom.get('y') ?? 0) > 0, 'placed below the first box');

  await json(t, 'append_box', { page_id: page.page_id, box_id: 'first', content: 'Appended to first' });
  await waitFor(() => editor.doc.getXmlFragment('box:first').toString().includes('Appended to first'), 3000, 'live append');

  // Replace: "Keep me" is written again (same task), "Rename me" is left out (kept at the end), "Brand new" is new.
  const before = await json(t, 'list_tasks', { page_id: page.page_id });
  const keepId = before.tasks.find((x: { title: string }) => x.title === 'Keep me').id;
  const renameId = before.tasks.find((x: { title: string }) => x.title === 'Rename me').id;
  const r = await json(t, 'replace_box_content', { page_id: page.page_id, box_id: 'first', content: 'Rewritten\n\n- [x] Keep me\n- [ ] Brand new' });
  assert.deepEqual(r.kept_task_ids, [renameId]);
  await waitFor(() => editor.doc.getXmlFragment('box:first').toString().includes('Rewritten'), 3000, 'live replace');
  const first = editor.doc.getXmlFragment('box:first').toString();
  assert.doesNotMatch(first, /First line|Appended to first/);
  assert.ok(first.includes(keepId) && first.includes(renameId));
  const after = await json(t, 'list_tasks', { page_id: page.page_id, status: 'all' });
  assert.equal(after.tasks.length, 3);
  assert.equal(after.tasks.find((x: { id: string }) => x.id === keepId).status, 'done');

  // Empty content and unknown boxes are refused; nothing is deleted.
  assert.match((await call(t, 'replace_box_content', { page_id: page.page_id, box_id: 'first', content: '   ' })).text, /empty/);
  assert.match((await call(t, 'replace_box_content', { page_id: page.page_id, box_id: 'nope', content: 'x' })).text, /no box/);

  // Version history has the state from before the AI's edits, so they can be undone.
  const versions = (await app.call('GET', `/pages/${page.page_id}/versions`, u.token)).data as { id: string }[];
  assert.ok(versions.length >= 1);
  const texts = await Promise.all(
    versions.map(async (v) => {
      const d = new Y.Doc();
      Y.applyUpdate(d, new Uint8Array(Buffer.from((await app.call('GET', `/pages/${page.page_id}/versions/${v.id}`, u.token)).data.ydoc, 'base64')));
      return d.getXmlFragment('box:first').toString();
    }),
  );
  assert.ok(texts.some((x) => x.includes('First line') && !x.includes('Rewritten')), 'a version from before the replace');

  // The page is marked as edited by the user; activity says which app.
  const meta = (await app.call('GET', `/pages/${page.page_id}`, u.token)).data.page;
  assert.equal(meta.updatedBy, u.user.id);
  const feed = (await app.call('GET', `/workspaces/${u.wsId}/activity`, u.token)).data as ActivityItem[];
  const edits = feed.filter((a) => a.summary === 'edited “Live” via ChatGPT');
  assert.equal(edits.length, 1, 'consecutive edits by one app share an entry');
  assert.ok(!feed.some((a) => a.summary === 'edited “Live”'), 'the AI’s edits are not credited to the person as their own');
  editor.destroy();
});

test('task notes: read_page shows them nested; a rewrite keeps, replaces or leaves them as plain lines, never drops them', async () => {
  const u = await app.signUp('Noter');
  const t = tokenFor(u);
  const md = [
    '- [ ] Pack for the trip',
    '  - [x] passport',
    '  - [ ] adapter',
    '  - pack light',
    '- [ ] Call the hotel',
    '  - ask about late check-in',
    '- [ ] Old plan',
    '  - stale note',
  ].join('\n');
  const page = await json(t, 'create_page', { section_id: await firstSection(u), title: 'Trip', content: md });
  // Written nested: the indented lines are the tasks' notes; "- [ ]" lines in them are a plain checklist, not tasks.
  const read = (await call(t, 'read_page', { page_id: page.page_id })).text;
  assert.match(read, /- \[ \] Pack for the trip\n {2}- \[x\] passport\n {2}- \[ \] adapter\n {2}- pack light/);
  assert.match(read, /- \[ \] Call the hotel\n {2}- ask about late check-in/);
  let tasks = (await json(t, 'list_tasks', { page_id: page.page_id, status: 'all' })).tasks as { id: string; title: string }[];
  assert.deepEqual(tasks.map((x) => x.title).sort(), ['Call the hotel', 'Old plan', 'Pack for the trip'], 'checklist lines under a task are not tasks');
  // A real subtask written in the task's notes (as the editor makes them).
  const sub = (await app.call('POST', `/workspaces/${u.wsId}/tasks`, u.token, { title: 'Book taxi', pageId: page.page_id })).data as { id: string };
  const { editPageDoc } = await import('../server/collab.ts');
  const { findTaskElement } = await import('../server/taskNotes.ts');
  editPageDoc(page.page_id, (d) => {
    const ref = new Y.XmlElement('taskRef');
    ref.setAttribute('taskId', sub.id);
    findTaskElement(d, tasks.find((x) => x.title === 'Pack for the trip')!.id)!.push([ref]);
  });
  tasks = (await json(t, 'list_tasks', { page_id: page.page_id, status: 'all' })).tasks;
  const idOf = (title: string) => tasks.find((x) => x.title === title)!.id;

  // (1) "Pack for the trip" kept with nothing under it: its notes stay. (2) "Call the hotel" given new notes: those
  // replace the old ones. (3) "Old plan" left out: kept at the end, its note a plain line after it.
  const r = await json(t, 'replace_box_content', {
    page_id: page.page_id,
    box_id: 'first',
    content: ['Rewritten', '', '- [ ] Pack for the trip', '- [ ] Call the hotel', '  - ask for a quiet room'].join('\n'),
  });
  assert.deepEqual(r.kept_task_ids, [idOf('Old plan')]);
  const after = (await call(t, 'read_page', { page_id: page.page_id })).text;
  assert.match(after, /- \[ \] Pack for the trip\n {2}- \[x\] passport\n {2}- \[ \] adapter\n {2}- pack light\n {2}- \[ \] Book taxi/, 'kept notes');
  assert.match(after, /- \[ \] Call the hotel\n {2}- ask for a quiet room/, 'new notes');
  assert.doesNotMatch(after, /late check-in/);
  assert.match(after, /- \[ \] Old plan\n(\n)?- stale note/, 'left-out task: its note stays as a plain line after it');
  const doc = await pageDoc(page.page_id);
  const { taskPlaces } = await import('../server/taskNotes.ts');
  const places = taskPlaces(doc);
  assert.equal(places.filter((p) => p.id === idOf('Book taxi')).length, 1, 'the subtask is in the box once');
  assert.equal(places.find((p) => p.id === idOf('Old plan'))?.parent, null);
});

test('create_task and update_task: on a page (live), standalone and as a subtask; activity via the app', async () => {
  const u = await app.signUp('Tasker');
  const t = tokenFor(u, ['notes:read', 'notes:write'], 'Claude');
  const page = await json(t, 'create_page', { section_id: await firstSection(u), title: 'Tasks page' });
  const editor = collabClient(app, page.page_id, u.token);
  await synced(editor);

  const onPage = await json(t, 'create_task', { page_id: page.page_id, title: 'Call the plumber', due_date: '2026-12-01', priority: 2, assignee_id: 'me' });
  assert.equal(onPage.page.id, page.page_id);
  assert.equal(onPage.assignee.id, u.user.id);
  await waitFor(() => editor.doc.getXmlFragment('box:first').toString().includes(onPage.id), 3000, 'task in the page');

  const standalone = await json(t, 'create_task', { workspace_id: u.wsId, title: 'Standalone' });
  assert.equal(standalone.page, null);
  const sub = await json(t, 'create_task', { parent_task_id: onPage.id, title: 'Find the number' });
  assert.equal(sub.parent_task_id, onPage.id);
  assert.equal((await json(t, 'get_task', { task_id: onPage.id })).subtasks[0].id, sub.id);

  const done = await json(t, 'update_task', { task_id: onPage.id, done: true, title: 'Call the plumber today', due_date: null });
  assert.equal(done.status, 'done');
  assert.equal(done.title, 'Call the plumber today');
  assert.equal(done.due_date, null);
  assert.match((await call(t, 'update_task', { task_id: onPage.id })).text, /Nothing to change/);
  // No page, parent or workspace: the user's default workspace (unified workspaces), seen by the whole workspace as
  // before (the connector sends no audience: old-client default).
  const nowhere = await json(t, 'create_task', { title: 'nowhere' });
  assert.equal(nowhere.workspace_id, u.wsId);
  assert.equal(((await app.call('GET', `/workspaces/${u.wsId}/tasks`, u.token)).data as { id: string; audience: string }[]).find((x) => x.id === nowhere.id)?.audience, 'workspace');

  const feed = (await app.call('GET', `/workspaces/${u.wsId}/activity`, u.token)).data as ActivityItem[];
  assert.ok(feed.some((a) => a.summary === 'added task “Standalone” via Claude'));
  assert.ok(feed.some((a) => a.summary === 'completed “Call the plumber today” via Claude'));
  editor.destroy();
});

test('create_tasks: many tasks in one call (page, standalone, subtask, assignee), in order, with the page lines added once', async () => {
  const u = await app.signUp('Batcher');
  const t = tokenFor(u, ['notes:read', 'notes:write'], 'Claude');
  const page = await json(t, 'create_page', { section_id: await firstSection(u), title: 'Batch page' });
  const parent = await json(t, 'create_task', { workspace_id: u.wsId, title: 'Parent' });
  const r = await json(t, 'create_tasks', {
    workspace_id: u.wsId,
    tasks: [
      { title: 'On page A', page_id: page.page_id, due_date: '2026-12-20', due_time: '09:30', priority: 2, assignee_id: 'me', description: 'details' },
      { title: 'On page B', page_id: page.page_id },
      { title: 'Standalone' },
      { title: 'Child', parent_task_id: parent.id },
    ],
  });
  assert.equal(r.created, 4);
  assert.deepEqual(r.tasks.map((x: { title: string }) => x.title), ['On page A', 'On page B', 'Standalone', 'Child']);
  assert.equal(r.tasks[0].page.id, page.page_id);
  assert.equal(r.tasks[0].assignee.id, u.user.id);
  assert.equal(r.tasks[0].due_time, '09:30');
  assert.equal(r.tasks[0].priority, 2);
  assert.equal(r.tasks[2].page, null);
  assert.equal(r.tasks[2].workspace_id, u.wsId);
  assert.equal(r.tasks[3].parent_task_id, parent.id);
  assert.equal((await json(t, 'get_task', { task_id: r.tasks[0].id })).description, 'details');
  const doc = await pageDoc(page.page_id);
  const xml = doc.getXmlFragment('box:first').toString();
  assert.ok(xml.includes(r.tasks[0].id) && xml.includes(r.tasks[1].id), 'both page tasks are lines on the page');
  assert.ok(xml.indexOf(r.tasks[0].id) < xml.indexOf(r.tasks[1].id), 'in order');
  const feed = (await app.call('GET', `/workspaces/${u.wsId}/activity`, u.token)).data as ActivityItem[];
  assert.ok(feed.some((a) => a.summary === 'added task “Standalone” via Claude'));
});

test('create_tasks: all or nothing. One refused task (no access, bad parent, assignee outside the workspace, viewer) creates none', async () => {
  const alice = await app.signUp('BatchAlice');
  const bob = await app.signUp('BatchBob');
  const ta = tokenFor(alice);
  const tb = tokenFor(bob);
  const alicePage = await json(ta, 'create_page', { section_id: await firstSection(alice), title: 'Alice only' });
  const open = async (u: TestUser) => (await json(tokenFor(u), 'list_tasks', { workspace_id: u.wsId, status: 'all', limit: 200 })).tasks.length as number;

  const [bob0, alice0] = [await open(bob), await open(alice)]; // new accounts may hold seeded tasks
  // Permission denied: Bob names Alice's workspace and page. Nothing is created in either.
  for (const args of [
    { tasks: [{ title: 'mine', workspace_id: bob.wsId }, { title: 'intrusion', workspace_id: alice.wsId }] },
    { tasks: [{ title: 'mine', workspace_id: bob.wsId }, { title: 'intrusion', page_id: alicePage.page_id }] },
  ]) {
    const r = await call(tb, 'create_tasks', args);
    assert.equal(r.isError, true);
    assert.match(r.text, /Nothing was created/);
    assert.match(r.text, /task 2 /);
    assert.doesNotMatch(r.text, /task 1 /, 'only the refused task is named');
  }
  assert.equal(await open(bob), bob0, 'Bob got none of them');
  assert.equal(await open(alice), alice0);
  assert.equal((await call(ta, 'read_page', { page_id: alicePage.page_id })).text.includes('intrusion'), false);

  // Failure late in the batch: the first 50 are fine, the 51st is not: still none.
  const many = Array.from({ length: 50 }, (_, i) => ({ title: `ok ${i}`, workspace_id: alice.wsId }));
  const late = await call(ta, 'create_tasks', { tasks: [...many, { title: 'bad parent', parent_task_id: 'no-such-task' }, { title: 'bad assignee', workspace_id: alice.wsId, assignee_id: bob.user.id }] });
  assert.equal(late.isError, true);
  assert.match(late.text, /2 of 52 tasks were refused/);
  assert.match(late.text, /task 51 /);
  assert.match(late.text, /task 52 /);
  assert.equal(await open(alice), alice0, 'nothing from the failed batch was kept');

  // A viewer cannot create.
  await app.call('POST', `/workspaces/${alice.wsId}/members`, alice.token, { email: bob.user.email, role: 'viewer' });
  const viewer = await call(tb, 'create_tasks', { tasks: [{ title: 'v', workspace_id: alice.wsId }] });
  assert.equal(viewer.isError, true);
  assert.match(viewer.text, /permission/);
  assert.equal(await open(alice), alice0);

  // The same batch without the bad item goes through.
  const good = await json(ta, 'create_tasks', { tasks: many });
  assert.equal(good.created, 50);
  assert.equal(await open(alice), alice0 + 50);
});

test('create_tasks: more than 100 tasks, or none, is refused before anything is written; a read-only token is denied', async () => {
  const u = await app.signUp('Oversize');
  const t = tokenFor(u);
  const tasks = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `t${i}`, workspace_id: u.wsId }));
  for (const n of [101, 0]) {
    const r = await post(t, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_tasks', arguments: { tasks: tasks(n) } } });
    const refused = r.data.error || r.data.result?.isError;
    assert.ok(refused, `${n} tasks refused`);
  }
  const base = (await json(t, 'list_tasks', { workspace_id: u.wsId, status: 'all', limit: 200 })).tasks.length as number;
  assert.equal((await json(t, 'create_tasks', { tasks: tasks(100) })).created, 100, 'exactly 100 is fine');
  const ro = tokenFor(u, ['notes:read']);
  const denied = await post(ro, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_tasks', arguments: { tasks: tasks(1) } } });
  assert.equal(denied.status, 403, 'a read-only token cannot call a write tool');
  assert.equal((await json(t, 'list_tasks', { workspace_id: u.wsId, status: 'all', limit: 200 })).tasks.length, base + 100);
});

test('create_tasks counts one write per ten tasks against the write limit', async () => {
  const { takeMcp, LIMITS } = await import('../server/ratelimit.ts');
  assert.equal(takeMcp('batch-user', 'tk', true, 10), 0);
  assert.equal(takeMcp('batch-user', 'tk', true, 10), 0);
  assert.equal(takeMcp('batch-user', 'tk', true, 10), 0);
  assert.equal(LIMITS.mcpWriteUser.capacity, 30);
  assert.ok(takeMcp('batch-user', 'tk', true, 10) > 0, 'three batches of 100 spend the budget');
  assert.equal(takeMcp('batch-user-2', 'tk', true, 10), 0, 'another user is not affected');
});

test('list_workspace_members: id, name, role of a workspace you are in, no emails; strangers are refused', async () => {
  const alice = await app.signUp('MemAlice');
  const bob = await app.signUp('MemBob');
  const carol = await app.signUp('MemCarol');
  await app.call('POST', `/workspaces/${alice.wsId}/members`, alice.token, { email: bob.user.email, role: 'member' });
  const r = await json(tokenFor(bob), 'list_workspace_members', { workspace_id: alice.wsId });
  assert.deepEqual(r.members.map((m: { name: string }) => m.name).sort(), ['MemAlice', 'MemBob']);
  const a = r.members.find((m: { id: string }) => m.id === alice.user.id);
  assert.equal(a.role, 'owner');
  assert.equal(a.you, false);
  assert.equal(r.members.find((m: { id: string }) => m.id === bob.user.id).you, true);
  assert.equal(JSON.stringify(r).includes('@'), false, 'no email addresses');
  const denied = await call(tokenFor(carol), 'list_workspace_members', { workspace_id: alice.wsId });
  assert.equal(denied.isError, true);
  // The ids work as assignees.
  const made = await json(tokenFor(alice), 'create_tasks', { tasks: [{ title: 'For Bob', workspace_id: alice.wsId, assignee_id: bob.user.id }] });
  assert.equal(made.tasks[0].assignee.name, 'MemBob');
});

test('tasks carry completed_at in list_tasks and get_task: null while open, set once done', async () => {
  const u = await app.signUp('Completer');
  const t = tokenFor(u);
  const task = await json(t, 'create_task', { workspace_id: u.wsId, title: 'Finish me' });
  assert.equal(task.completed_at, null);
  await json(t, 'update_task', { task_id: task.id, done: true });
  const listed = (await json(t, 'list_tasks', { workspace_id: u.wsId, status: 'done' })).tasks.find((x: { id: string }) => x.id === task.id);
  assert.match(listed.completed_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal((await json(t, 'get_task', { task_id: task.id })).completed_at, listed.completed_at);
});

test('unified workspaces: list_sections, list_tasks and create_task work across workspaces; grants apply, nothing leaks', async () => {
  const alice = await app.signUp('UniAlice');
  const bob = await app.signUp('UniBob');
  const work = (await app.call('POST', '/workspaces', alice.token, { name: 'Uni Work' })).data.id as string;
  await app.call('POST', `/workspaces/${work}/members`, alice.token, { email: bob.user.email, role: 'member' });
  const shared = (await app.call('POST', `/workspaces/${work}/notebooks`, alice.token, { name: 'Uni Shared', visibility: 'private' })).data as { id: string; sectionId: string };
  await app.call('POST', `/notebooks/${shared.id}/grants`, alice.token, { principalKind: 'user', principalId: bob.user.id, role: 'edit' });
  const secret = (await app.call('POST', `/workspaces/${work}/notebooks`, alice.token, { name: 'Uni Secret', visibility: 'private' })).data as { id: string; sectionId: string };
  await app.call('POST', `/workspaces/${work}/tasks`, alice.token, { title: 'Uni everyone', audience: 'workspace' });
  await app.call('POST', `/workspaces/${work}/tasks`, alice.token, { title: 'Uni alice only', audience: 'private' });
  await app.call('POST', `/workspaces/${alice.wsId}/tasks`, alice.token, { title: 'Uni alice personal', audience: 'workspace' });
  await app.call('POST', `/workspaces/${bob.wsId}/tasks`, bob.token, { title: 'Uni bob personal' });

  const tb = tokenFor(bob);
  const ws = await json(tb, 'list_workspaces');
  assert.deepEqual(ws.workspaces.filter((w: { default: boolean }) => w.default).map((w: { id: string }) => w.id), [bob.wsId]);
  const secs = await json(tb, 'list_sections');
  assert.equal(secs.workspace_id, null);
  const nbs = secs.notebooks as { id: string; workspace_id: string; workspace_name: string }[];
  assert.ok(nbs.some((n) => n.id === shared.id && n.workspace_id === work && n.workspace_name === 'Uni Work'), 'the notebook shared with bob, named with its workspace');
  assert.ok(nbs.some((n) => n.workspace_id === bob.wsId), 'and his personal one');
  assert.ok(!nbs.some((n) => n.id === secret.id), 'never alice’s private notebook');
  assert.ok(!nbs.some((n) => n.workspace_id === alice.wsId), 'nothing from a workspace bob is not in');
  assert.ok((await json(tb, 'list_sections', { workspace_id: work })).notebooks.every((n: { workspace_id: string }) => n.workspace_id === work));

  const titles = async (args: Record<string, unknown> = {}) => ((await json(tb, 'list_tasks', args)).tasks as { title: string }[]).map((x) => x.title);
  const all = await titles();
  assert.ok(all.includes('Uni everyone') && all.includes('Uni bob personal'));
  for (const x of ['Uni alice only', 'Uni alice personal']) assert.ok(!all.includes(x), `bob does not see ${x}`);
  const inWork = await titles({ workspace_id: work });
  assert.ok(inWork.includes('Uni everyone') && !inWork.includes('Uni bob personal') && !inWork.includes('Uni alice only'));
  assert.equal((await call(tb, 'list_tasks', { workspace_id: alice.wsId })).isError, true);
  assert.equal((await call(tb, 'list_sections', { workspace_id: alice.wsId })).isError, true);

  // create_task without a workspace: bob's default one, seen by that workspace as before (no private default for
  // the connector, which never sends an audience).
  await app.call('PATCH', '/me', bob.token, { defaultWorkspaceId: work });
  const made = await json(tb, 'create_task', { title: 'Uni default' });
  assert.equal(made.workspace_id, work);
  const ta = tokenFor(alice);
  assert.ok(((await json(ta, 'list_tasks')).tasks as { title: string }[]).some((x) => x.title === 'Uni default'), 'workspace-wide, as before');
});

test('delete_task, restore_task and turn_into_note: live in an open editor, to Trash and back with notes, versioned, attributed', async () => {
  const u = await app.signUp('Deleter');
  const t = tokenFor(u, ['notes:read', 'notes:write'], 'Claude');
  const page = await json(t, 'create_page', { section_id: await firstSection(u), title: 'Errands', content: ['- [ ] Pack', '  - pack light', '- [ ] Other'].join('\n') });
  const top = (await json(t, 'list_tasks', { page_id: page.page_id })).tasks as { id: string; title: string }[];
  const packId = top.find((x) => x.title === 'Pack')!.id;
  // Two real subtasks of "Pack", written in its notes as the editor makes them.
  const taxi = await json(t, 'create_task', { parent_task_id: packId, title: 'Book taxi' });
  const adapter = await json(t, 'create_task', { parent_task_id: packId, title: 'Buy adapter' });
  const { editPageDoc } = await import('../server/collab.ts');
  const { findTaskElement } = await import('../server/taskNotes.ts');
  editPageDoc(page.page_id, (d) => {
    for (const id of [taxi.id, adapter.id]) {
      const ref = new Y.XmlElement('taskRef');
      ref.setAttribute('taskId', id);
      findTaskElement(d, packId)!.push([ref]);
    }
  });

  const editor = collabClient(app, page.page_id, u.token);
  await synced(editor);
  const box = () => editor.doc.getXmlFragment('box:first').toString();

  // Only a subtask written on a page can become a note.
  assert.match((await call(t, 'turn_into_note', { task_id: packId })).text, /Only a subtask/);
  const errand = await json(t, 'create_task', { workspace_id: u.wsId, title: 'Errand' });
  const loose = await json(t, 'create_task', { parent_task_id: errand.id, title: 'Loose' });
  assert.match((await call(t, 'turn_into_note', { task_id: loose.id })).text, /nowhere to put the note/);

  // "Book taxi" becomes a plain line with its title, still under "Pack"; the task is gone.
  const note = await json(t, 'turn_into_note', { task_id: taxi.id });
  assert.equal(note.text, 'Book taxi');
  await waitFor(() => !box().includes(taxi.id) && box().includes('Book taxi'), 3000, 'live convert');
  assert.equal((await call(t, 'get_task', { task_id: taxi.id })).isError, true);
  const afterConvert = await pageDoc(page.page_id);
  const packEl = findTaskElement(afterConvert, packId)!.toString();
  assert.ok(packEl.includes('<paragraph>Book taxi</paragraph>') && packEl.includes('pack light') && packEl.includes(adapter.id), 'the note stays under its task');

  // Deleting "Pack" moves it to Trash with its subtask; its line leaves the page with its notes and the subtask line.
  const del = await json(t, 'delete_task', { task_id: packId });
  assert.equal(del.deleted.title, 'Pack');
  assert.deepEqual(del.deleted.subtasks.map((x: { title: string }) => x.title), ['Buy adapter']);
  assert.equal(del.removed_from_page, true);
  assert.equal(del.in_trash, true);
  await waitFor(() => !box().includes(packId), 3000, 'live delete');
  for (const text of ['pack light', 'Book taxi', adapter.id]) assert.ok(!box().includes(text), text);
  assert.equal((await call(t, 'get_task', { task_id: adapter.id })).isError, true);
  assert.deepEqual((await json(t, 'list_tasks', { page_id: page.page_id, status: 'all' })).tasks.map((x: { title: string }) => x.title), ['Other']);
  assert.match((await call(t, 'delete_task', { task_id: packId })).text, /not found/i);

  // restore_task puts it all back, live, where it was.
  const back = await json(t, 'restore_task', { task_id: packId });
  assert.equal(back.title, 'Pack');
  await waitFor(() => box().includes(packId) && box().includes('pack light') && box().includes(adapter.id), 3000, 'live restore');
  assert.equal((await json(t, 'get_task', { task_id: adapter.id })).title, 'Buy adapter');
  assert.match((await call(t, 'restore_task', { task_id: packId })).text, /not found in the Trash/);
  await json(t, 'delete_task', { task_id: packId });

  // A task that is not on a page.
  const std = await json(t, 'delete_task', { task_id: errand.id });
  assert.equal(std.removed_from_page, false);
  assert.equal((await call(t, 'get_task', { task_id: loose.id })).isError, true, 'subtasks go with their task');

  // Version history has the page from before, with the task lines.
  const versions = (await app.call('GET', `/pages/${page.page_id}/versions`, u.token)).data as { id: string }[];
  const texts = await Promise.all(
    versions.map(async (v) => {
      const d = new Y.Doc();
      Y.applyUpdate(d, new Uint8Array(Buffer.from((await app.call('GET', `/pages/${page.page_id}/versions/${v.id}`, u.token)).data.ydoc, 'base64')));
      return d.getXmlFragment('box:first').toString();
    }),
  );
  assert.ok(texts.some((x) => x.includes(packId)), 'a version from before the delete');

  const feed = (await app.call('GET', `/workspaces/${u.wsId}/activity`, u.token)).data as ActivityItem[];
  assert.ok(feed.some((a) => a.summary === 'deleted task “Pack” via Claude'));
  assert.ok(feed.some((a) => a.summary === 'restored task “Pack” via Claude'));
  assert.ok(feed.some((a) => a.summary === 'turned task “Book taxi” into a note via Claude'));
  editor.destroy();
});

test('caps: oversized writes are refused, long pages are truncated with a notice, too many to-dos refused', async () => {
  const u = await app.signUp('Capper');
  const t = tokenFor(u);
  const sectionId = await firstSection(u);
  const big = await call(t, 'create_page', { section_id: sectionId, title: 'Big', content: 'x'.repeat(100_001) });
  assert.equal(big.isError, true);
  assert.equal(await pageCount(u, 'Big'), 0, 'nothing stored');
  const todos = await call(t, 'create_page', { section_id: sectionId, title: 'Todos', content: Array.from({ length: 51 }, (_, i) => `- [ ] t${i}`).join('\n') });
  assert.match(todos.text, /Too many task items/);
  const deep = await call(t, 'create_page', { section_id: sectionId, title: 'Deep', format: 'html', content: '<blockquote>'.repeat(80) + 'x' });
  assert.match(deep.text, /nested too deeply/);

  const long = await json(t, 'create_page', { section_id: sectionId, title: 'Long', content: Array.from({ length: 400 }, (_, i) => `Paragraph number ${i} with some words in it.`).join('\n\n') });
  const r = await call(t, 'read_page', { page_id: long.page_id, max_chars: 1000 });
  assert.match(r.text, /\[Truncated: showing 1000 of \d+ characters/);
  assert.ok(r.text.length < 3000);
  // Oversized request bodies are a JSON-RPC error.
  const huge = await post(t, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_workspaces', arguments: { pad: 'x'.repeat(1_100_000) } } });
  assert.equal(huge.status, 413);
});

test('rate limits: per user and per token, plus a write budget', async () => {
  const { takeMcp, LIMITS } = await import('../server/ratelimit.ts');
  for (let i = 0; i < LIMITS.mcpWriteUser.capacity; i++) assert.equal(takeMcp('rl-user', 'rl-token', true), 0);
  assert.ok(takeMcp('rl-user', 'rl-token', true) > 0, 'write budget spent');
  for (let i = 0; i < LIMITS.mcpToken.capacity; i++) assert.equal(takeMcp('rl-user', 'rl-token'), 0);
  assert.ok(takeMcp('rl-user', 'rl-token') > 0, 'token budget spent');
  assert.equal(takeMcp('rl-user', 'rl-token-2'), 0, 'another token of the same user still has its own budget');
});

test('flow: tools go through the same service as REST (batch with $refs, reads, viewer refused, write needs notes:write)', async () => {
  const u = await app.signUp('Flowagent');
  const t = tokenFor(u);
  const g = await json(t, 'flow_create_graph', { workspace_id: u.wsId, name: 'Agent graph' });
  assert.equal(g.version, 1);
  const b = await json(t, 'flow_batch', {
    graph_id: g.id,
    expected_version: 1,
    ops: [
      { op: 'create_node', ref: '$api', node: { name: 'API', type: 'service', status: 'implemented' } },
      { op: 'create_node', ref: '$db', node: { name: 'DB', type: 'custom', custom_type: 'ledger' } },
      { op: 'create_node', ref: '$mod', node: { name: 'Mod', type: 'module', parent_id: '$api' } },
      { op: 'create_edge', edge: { source_id: '$api', target_id: '$db', type: 'reads' } },
      { op: 'create_edge', edge: { source_id: '$api', target_id: '$db', type: 'writes', label: 'ledger rows' } },
    ],
  });
  assert.equal(b.version, 2);
  const full = await json(t, 'flow_get_graph', { graph_id: g.id });
  assert.equal(full.graph.version, 2);
  assert.equal(full.nodes.length, 3);
  assert.equal('groups' in full || 'outline' in full || 'ungrouped_nodes' in full, false, 'no groups: structure is the relationships');
  assert.equal(full.relationships.length, 2);
  assert.equal(full.nodes.find((n: { name: string }) => n.name === 'DB').custom_type, 'ledger');
  assert.equal(full.nodes.find((n: { name: string }) => n.name === 'Mod').parent_id, b.refs.$api);
  assert.equal('layout' in full, false, 'layout is never shown to agents');
  assert.equal('x' in full.nodes[0], false, 'positions only when asked for');
  // REST sees the same graph (one service).
  assert.equal((await app.call('GET', `/flow/graphs/${g.id}`, u.token)).data.edges.length, 2);
  const trav = await json(t, 'flow_traverse', { node_id: b.refs.$db, direction: 'up', depth: 1 });
  assert.deepEqual(trav.nodes.map((n: { name: string; depth: number }) => `${n.name}:${n.depth}`).sort(), ['API:1', 'DB:0']);
  const rel = await json(t, 'flow_node_relationships', { node_id: b.refs.$api, direction: 'out' });
  assert.equal(rel.outgoing.length, 2);
  assert.equal(rel.outgoing[0].peer.name, 'DB');
  assert.equal((await json(t, 'flow_search', { query: 'ledger', workspace_id: u.wsId })).results.length, 2);
  // An atomic failure names the op and changes nothing.
  const bad = await call(t, 'flow_batch', { graph_id: g.id, ops: [{ op: 'create_node', node: { name: 'X', type: 'module' } }, { op: 'delete_node', id: '$nope' }] });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /op 1/);
  assert.equal((await json(t, 'flow_get_graph', { graph_id: g.id })).nodes.length, 3);
  // flow_arrange is layout only: exact positions or a pattern; it never bumps the graph version; bad input changes nothing.
  const arr = await json(t, 'flow_arrange', { graph_id: g.id, pattern: 'circle', centre_node_id: b.refs.$api, node_ids: [b.refs.$db, b.refs.$mod], radius: 300, origin: { x: 600, y: 400 } });
  assert.equal(arr.version, 2, 'layout is not semantic: version unchanged');
  assert.equal(arr.positions.length, 3);
  const placed = await json(t, 'flow_get_graph', { graph_id: g.id, compact: true, include_positions: true });
  assert.deepEqual(placed.nodes.find((n: { name: string }) => n.name === 'API') && [placed.nodes.find((n: { name: string }) => n.name === 'API').x, placed.nodes.find((n: { name: string }) => n.name === 'API').y], [440, 350]);
  assert.equal('x' in (await json(t, 'flow_get_graph', { graph_id: g.id, compact: true })).nodes[0], false);
  for (const [args, re] of [
    [{ pattern: 'row', node_ids: ['nope'] }, /not a node in this graph/],
    [{ clear: true, positions: [] }, /exactly one/],
    [{ pattern: 'row' }, /needs node_ids/],
  ] as const) {
    const res = await call(t, 'flow_arrange', { graph_id: g.id, ...args });
    assert.equal(res.isError, true);
    assert.match(res.text, re);
  }
  assert.equal((await json(t, 'flow_arrange', { graph_id: g.id, clear: true })).cleared, true);
  assert.equal((await json(t, 'flow_get_graph', { graph_id: g.id })).nodes.length, 3);
  // A viewer of the workspace reads but can't write; a read-only token is refused before anything runs.
  const v = await app.signUp('Flowviewer');
  await app.call('POST', `/workspaces/${u.wsId}/members`, u.token, { email: v.user.email, role: 'viewer' });
  const vt = tokenFor(v);
  assert.equal((await json(vt, 'flow_list_graphs', { workspace_id: u.wsId })).graphs.length, 1);
  const denied = await call(vt, 'flow_create_node', { graph_id: g.id, name: 'No', type: 'module' });
  assert.equal(denied.isError, true);
  assert.match(denied.text, /permission/);
  const ro = tokenFor(u, ['notes:read']);
  const r = await post(ro, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'flow_batch', arguments: { graph_id: g.id, ops: [{ op: 'delete_node', id: b.refs.$db }] } } });
  assert.equal(r.status, 403);
  assert.equal((await json(ro, 'flow_get_graph', { graph_id: g.id })).nodes.length, 3);
  // A stranger can't see it at all.
  const s = await app.signUp('Flowstranger');
  const st = await call(tokenFor(s), 'flow_get_graph', { graph_id: g.id });
  assert.equal(st.isError, true);
  assert.match(st.text, /not found/);
});

test('flow: auto layout with hints returns positions and a quality report; flow_snapshot is a read-only PNG', async () => {
  const u = await app.signUp('Flowlayout');
  const t = tokenFor(u);
  const g = await json(t, 'flow_create_graph', { workspace_id: u.wsId, name: 'Layout graph' });
  const b = await json(t, 'flow_batch', {
    graph_id: g.id,
    ops: [
      { op: 'create_node', ref: '$web', node: { name: 'Web', type: 'application' } },
      { op: 'create_node', ref: '$cli', node: { name: 'CLI', type: 'application' } },
      { op: 'create_node', ref: '$api', node: { name: 'API', type: 'service' } },
      { op: 'create_node', ref: '$db', node: { name: 'DB', type: 'database' } },
      { op: 'create_edge', edge: { source_id: '$web', target_id: '$api', type: 'communicates_with' } },
      { op: 'create_edge', edge: { source_id: '$cli', target_id: '$db', type: 'reads' } },
      { op: 'create_edge', edge: { source_id: '$api', target_id: '$db', type: 'writes' } },
    ],
  });
  // Without hints CLI would sit next to API (one step before DB); same_layer keeps both interfaces in one column.
  const arr = await json(t, 'flow_arrange', { graph_id: g.id, auto: { direction: 'left_to_right', same_layer: [[b.refs.$web, b.refs.$cli]], order: [[b.refs.$cli, b.refs.$web]] } });
  assert.equal(arr.version, 2, 'layout only');
  assert.equal(arr.positions.length, 4);
  const at = (ref: string) => arr.positions.find((p: { node_id: string }) => p.node_id === b.refs[ref]);
  assert.equal(at('$web').x, at('$cli').x);
  assert.ok(at('$cli').y < at('$web').y);
  assert.ok(at('$web').x < at('$api').x && at('$api').x < at('$db').x);
  assert.deepEqual(arr.unmet, []);
  assert.equal(arr.quality.overlaps.count, 0);
  assert.equal(typeof arr.quality.verdict, 'string');
  assert.ok(arr.quality.bounds.w > 0 && arr.quality.edge_length.total > 0);
  // Every arrange call reports quality; flow_get_graph does when asked.
  const ov = await json(t, 'flow_arrange', { graph_id: g.id, positions: [{ node_id: b.refs.$web, x: 0, y: 0 }, { node_id: b.refs.$cli, x: 40, y: 20 }] });
  assert.equal(ov.quality.overlaps.count, 1);
  assert.deepEqual(ov.quality.overlaps.pairs[0].sort(), ['CLI', 'Web']);
  assert.match(ov.quality.verdict, /1 overlap/);
  const q = await json(t, 'flow_get_graph', { graph_id: g.id, compact: true, include_quality: true });
  assert.match(q.layout_quality.verdict, /1 overlap/);
  assert.equal('layout_quality' in (await json(t, 'flow_get_graph', { graph_id: g.id, compact: true })), false);
  const pinned = await call(t, 'flow_arrange', { graph_id: g.id, auto: { pin: [b.refs.$api] } });
  assert.equal(pinned.isError, false, 'API has a saved position to keep');
  const unknown = await call(t, 'flow_arrange', { graph_id: g.id, auto: { centre: 'nope' } });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /not a node in this graph/);
  // The snapshot: an image, readable by a viewer and with a read-only token.
  const v = await app.signUp('Flowlooker');
  await app.call('POST', `/workspaces/${u.wsId}/members`, u.token, { email: v.user.email, role: 'viewer' });
  const snap = await post(tokenFor(v, ['notes:read']), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'flow_snapshot', arguments: { graph_id: g.id, labels: true, max_px: 800 } } });
  assert.equal(snap.status, 200);
  const content = snap.data.result.content as { type: string; data?: string; mimeType?: string; text?: string }[];
  assert.equal(content[0]!.type, 'image');
  assert.equal(content[0]!.mimeType, 'image/png');
  const png = Buffer.from(content[0]!.data!, 'base64');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  const info = JSON.parse(content[1]!.text!);
  assert.ok(info.width <= 800 && info.height <= 800);
  assert.equal(info.verdict, 'clean');
  const s = await app.signUp('Flowsnooper');
  const st = await call(tokenFor(s), 'flow_snapshot', { graph_id: g.id });
  assert.equal(st.isError, true);
});

test('flow: an agent arrange is recorded as the agent and can be undone with flow_history + flow_restore', async () => {
  const u = await app.signUp('Flowhistory');
  const t = tokenFor(u);
  const g = await json(t, 'flow_create_graph', { workspace_id: u.wsId, name: 'History graph' });
  const b = await json(t, 'flow_batch', {
    graph_id: g.id,
    ops: [
      { op: 'create_node', ref: '$a', node: { name: 'A', type: 'service' } },
      { op: 'create_node', ref: '$b', node: { name: 'B', type: 'database' } },
      { op: 'create_edge', edge: { source_id: '$a', target_id: '$b', type: 'reads' } },
    ],
  });
  const hand = [{ node_id: b.refs.$a, x: 500, y: 300 }, { node_id: b.refs.$b, x: 0, y: 0 }];
  await json(t, 'flow_arrange', { graph_id: g.id, positions: hand });
  const arr = await json(t, 'flow_arrange', { graph_id: g.id, auto: { density: 'roomy', wrap: false } });
  assert.ok(arr.undo_point?.revision_id, 'arrange names its undo point');
  assert.match(arr.undo_point.note, /flow_restore/);
  assert.equal(typeof arr.quality.aspect_ratio, 'number');
  const h = await json(t, 'flow_history', { graph_id: g.id });
  assert.equal(h.revisions[0].kind, 'arrange');
  assert.equal(h.revisions[0].by_agent, true);
  assert.match(h.revisions[0].by, /\(AI, for Flowhistory\)/);
  assert.equal(h.undo_would.restore_revision, arr.undo_point.revision_id);
  const r = await json(t, 'flow_restore', { graph_id: g.id, revision_id: arr.undo_point.revision_id });
  assert.equal(r.new_revision.kind, 'restore');
  const pos = await json(t, 'flow_get_graph', { graph_id: g.id, include_positions: true });
  const at = (id: string) => pos.nodes.find((n: { id: string }) => n.id === id);
  assert.deepEqual([at(b.refs.$a).x, at(b.refs.$a).y, at(b.refs.$b).x], [500, 300, 0]);
  // A viewer may read the history but not restore.
  const v = await app.signUp('Flowhistviewer');
  await app.call('POST', `/workspaces/${u.wsId}/members`, u.token, { email: v.user.email, role: 'viewer' });
  assert.equal((await call(tokenFor(v), 'flow_history', { graph_id: g.id })).isError, false);
  assert.equal((await call(tokenFor(v), 'flow_restore', { graph_id: g.id, revision_id: arr.undo_point.revision_id })).isError, true);
});

test('saved views: list_task_views lists them across workspaces; list_tasks with view_id applies scope, base and filters (tags by name)', async () => {
  const u = await app.signUp('Viewlister');
  const t = tokenFor(u);
  const other = (await app.call('POST', '/workspaces', u.token, { name: 'Second place' })).data.id as string;
  const third = (await app.call('POST', '/workspaces', u.token, { name: 'Third place' })).data.id as string;
  // A tag named "Urgent" in two workspaces (different ids); the view was saved with the first one's id.
  const tag1 = (await app.call('POST', `/workspaces/${u.wsId}/tags`, u.token, { name: 'Urgent' })).data.id as string;
  const tag2 = (await app.call('POST', `/workspaces/${other}/tags`, u.token, { name: 'urgent' })).data.id as string;
  const tag3 = (await app.call('POST', `/workspaces/${third}/tags`, u.token, { name: 'Urgent' })).data.id as string;
  const mk = (ws: string, title: string, extra: Record<string, unknown> = {}) => app.call('POST', `/workspaces/${ws}/tasks`, u.token, { title, ...extra });
  await mk(u.wsId, 'Here urgent', { tagIds: [tag1] });
  await mk(other, 'There urgent', { tagIds: [tag2] });
  await mk(third, 'Elsewhere urgent', { tagIds: [tag3] }); // outside the view's workspaces
  await mk(other, 'There plain');
  await mk(other, 'There urgent too', { tagIds: [tag2] });
  const v = (
    await app.call('POST', '/saved-views', u.token, {
      name: 'Urgent here and there',
      query: { filters: { status: 'open', tagsAny: [tag1] }, sort: 'due', group: 'none', base: 'my' },
      workspaces: [u.wsId, other],
      presentation: 'calendar',
    })
  ).data;
  const views = await json(t, 'list_task_views');
  const mine = views.views.find((x: { id: string }) => x.id === v.id);
  assert.deepEqual(mine, { id: v.id, name: 'Urgent here and there', shared_workspace_id: null, workspaces: [u.wsId, other], presentation: 'calendar' });
  const r = await json(t, 'list_tasks', { view_id: v.id });
  assert.deepEqual(r.tasks.map((x: { title: string }) => x.title).sort(), ['Here urgent', 'There urgent too', 'There urgent'].sort());
  assert.equal(r.view.id, v.id);
  // Narrowed to one of its workspaces; a workspace outside it is refused.
  const one = await json(t, 'list_tasks', { view_id: v.id, workspace_id: other });
  assert.ok(one.tasks.every((x: { workspace_id: string }) => x.workspace_id === other));
  assert.equal((await call(t, 'list_tasks', { view_id: v.id, workspace_id: third })).isError, true);
  // Someone else's personal view is not found.
  const stranger = await app.signUp('Viewstranger');
  assert.equal((await call(tokenFor(stranger), 'list_tasks', { view_id: v.id })).isError, true);
  assert.equal((await json(tokenFor(stranger), 'list_task_views')).views.some((x: { id: string }) => x.id === v.id), false);
  // Without view_id, list_tasks is unchanged (open tasks by default).
  assert.ok((await json(t, 'list_tasks', {})).tasks.length >= 5);
});

test('list_tasks with view_id: notebook and section filters, and "finished today" by the user\'s own day', async () => {
  const u = await app.signUp('Viewplaces');
  const t = tokenFor(u);
  const { db } = await import('../server/db.ts');
  // Not the first notebook: its welcome page has tasks of its own.
  const nb = (await app.call('POST', `/workspaces/${u.wsId}/notebooks`, u.token, { name: 'Places' })).data.id as string;
  const mkSection = async (name: string, parentId?: string) => (await app.call('POST', `/notebooks/${nb}/sections`, u.token, { name, parentId })).data.id as string;
  const outer = await mkSection('Outer');
  const inner = await mkSection('Inner', outer);
  const aside = await mkSection('Aside');
  const page = async (section_id: string, title: string) => (await json(t, 'create_page', { section_id, title })).page_id as string;
  const mk = async (title: string, extra: Record<string, unknown> = {}) => (await app.call('POST', `/workspaces/${u.wsId}/tasks`, u.token, { title, ...extra })).data.id as string;
  await mk('outer', { pageId: await page(outer, 'P outer') });
  await mk('inner', { pageId: await page(inner, 'P inner') });
  await mk('aside', { pageId: await page(aside, 'P aside') });
  const lockedPage = await page(outer, 'P locked');
  await mk('locked', { pageId: lockedPage });
  db.prepare('UPDATE pages SET locked_by = ? WHERE id = ?').run(u.user.id, lockedPage);
  await mk('loose');
  const titles = async (query: Record<string, unknown>) => {
    const v = (await app.call('POST', '/saved-views', u.token, { name: 'V', query, workspaces: 'all', presentation: 'list' })).data;
    const r = await json(t, 'list_tasks', { view_id: v.id, limit: 100 });
    assert.equal('not_applied' in r, false);
    return r.tasks.map((x: { title: string }) => x.title).sort();
  };
  const all = (filters: Record<string, unknown>) => titles({ base: 'all', sort: 'due', group: 'none', filters });
  assert.deepEqual(await all({ sectionId: { values: [outer], not: false } }), ['inner', 'outer']);
  const rest = await all({ sectionId: { values: [outer], not: true } });
  assert.deepEqual(['aside', 'inner', 'locked', 'loose', 'outer'].filter((x) => rest.includes(x)), ['aside', 'loose']);
  assert.deepEqual(await all({ notebookId: { values: [nb], not: false } }), ['aside', 'inner', 'outer']);

  // Just after and just before the user's midnight. Their day differs from the server's at one of the two at any hour.
  const zone = 'Pacific/Kiritimati'; // UTC+14, no daylight saving
  await app.call('PATCH', '/notifications/settings', u.token, { timeZone: zone });
  const H = 3_600_000;
  const midnight = Math.floor((Date.now() + 14 * H) / (24 * H)) * 24 * H - 14 * H;
  for (const [title, at] of [['after midnight', midnight + 60_000], ['before midnight', midnight - 60_000]] as const) {
    const id = await mk(title);
    await app.call('PATCH', `/tasks/${id}`, u.token, { status: 'done' });
    db.prepare('UPDATE tasks SET completed_at = ? WHERE id = ?').run(new Date(at).toISOString(), id);
  }
  const finished = await titles({ base: 'today', sort: 'due', group: 'due', showCompleted: true, filters: {} });
  assert.deepEqual(finished.filter((x: string) => x.endsWith('midnight')), ['after midnight']);
});

test('ADR-082: a read-only core token does not list write tools and steps up in the core scope names; an own token lists them', async () => {
  const u = await app.signUp('CoreScoped');
  const t = `tok-core-${++seq}`;
  tokens.set(t, { userId: u.user.id, scopes: ['notes:read'], clientId: 'https://claude.ai/oauth/mcp-client-metadata', clientName: 'Claude', source: 'core' });
  const names = ((await post(t, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).data.result.tools as { name: string }[]).map((x) => x.name);
  for (const w of ['create_page', 'update_task', 'delete_task', ...FLOW_WRITE_TOOLS]) assert.ok(!names.includes(w), `${w} hidden`);
  for (const r of ['list_workspaces', 'read_page', ...FLOW_READ_TOOLS]) assert.ok(names.includes(r), `${r} listed`);
  const r = await post(t, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_page', arguments: { section_id: await firstSection(u), title: 'x' } } });
  assert.equal(r.status, 403);
  assert.match(r.headers.get('www-authenticate')!, /scope="notivelo:read notivelo:write"/);
  assert.match(r.data.error.message, /notivelo:write/);
  // The same read-only scope on our own token: every tool listed (unchanged), and the step-up in our names.
  const own = tokenFor(u, ['notes:read']);
  const ownNames = ((await post(own, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).data.result.tools as { name: string }[]).map((x) => x.name);
  assert.ok(ownNames.includes('create_page'));
  // A verifier that hands back the core's raw names still works (they map to ours).
  const raw = `tok-raw-${++seq}`;
  tokens.set(raw, { userId: u.user.id, scopes: ['notivelo:read', 'notivelo:write'] as unknown as Scope[], clientId: 'c', clientName: 'Claude', source: 'core' });
  assert.equal((await call(raw, 'create_page', { section_id: await firstSection(u), title: 'Raw' })).isError, false);
});

test('list_workspaces: core_org_id is the linked core org (null when not linked); the description says to pass it to suite tools', async () => {
  const u = await app.signUp('Orgy');
  const team = (await app.call('POST', '/workspaces', u.token, { name: 'Linked team' })).data.id as string;
  const { db } = await import('../server/db.ts');
  const ORG = crypto.randomUUID();
  db.prepare("INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, org_status, mapped_by) VALUES (?, ?, 'Linked team', ?, 'team', 'active', 'test')").run(ORG, team, new Date().toISOString());
  const t = tokenFor(u);
  const ws = (await json(t, 'list_workspaces')).workspaces as { id: string; core_org_id: string | null }[];
  assert.equal(ws.find((w) => w.id === team)!.core_org_id, ORG);
  assert.equal(ws.find((w) => w.id === u.wsId)!.core_org_id, null);
  const list = (await post(t, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).data as { result: { tools: { name: string; description: string }[] } };
  assert.match(list.result.tools.find((x) => x.name === 'list_workspaces')!.description, /core_org_id.*"workspace"/);
});

test('create_page, create_task and create_tasks return an absolute web url (/w/<workspace>/…) under the public origin', async () => {
  const u = await app.signUp('Linker');
  const t = tokenFor(u, ['notes:read', 'notes:write'], 'Claude');
  const origin = 'http://localhost:5173'; // PUBLIC_URL outside production
  const page = await json(t, 'create_page', { section_id: await firstSection(u), title: 'Linked' });
  assert.equal(page.url, `${origin}/w/${u.wsId}/p/${page.page_id}`);
  const onPage = await json(t, 'create_task', { page_id: page.page_id, title: 'On a page' });
  assert.equal(onPage.url, `${origin}/w/${u.wsId}/p/${page.page_id}?task=${onPage.id}`);
  const alone = await json(t, 'create_task', { workspace_id: u.wsId, title: 'Alone' });
  assert.equal(alone.url, `${origin}/w/${u.wsId}/tasks/today?task=${alone.id}`);
  const batch = await json(t, 'create_tasks', { tasks: [{ title: 'B1', page_id: page.page_id }, { title: 'B2', workspace_id: u.wsId }] });
  assert.equal(batch.tasks[0].url, `${origin}/w/${u.wsId}/p/${page.page_id}?task=${batch.tasks[0].id}`);
  assert.equal(batch.tasks[1].url, `${origin}/w/${u.wsId}/tasks/today?task=${batch.tasks[1].id}`);
});

test('list_tasks completed_after / completed_before: filter on completed_at, newest completion first, status defaults to done', async () => {
  const u = await app.signUp('Reporter');
  const t = tokenFor(u, ['notes:read', 'notes:write'], 'Claude');
  const mk = async (title: string) => (await json(t, 'create_task', { workspace_id: u.wsId, title })).id as string;
  const [a, b, c, open] = [await mk('Done first'), await mk('Done second'), await mk('Done third'), await mk('Still open')];
  const before = new Date(Date.now() - 1000).toISOString();
  for (const id of [a, b, c]) {
    await json(t, 'update_task', { task_id: id, done: true });
    await new Promise((r) => setTimeout(r, 15));
  }
  const ids = (r: { tasks: { id: string }[] }) => r.tasks.map((x) => x.id);
  // Window since before: the three finished tasks, newest completion first; the open one is not there.
  const since = await json(t, 'list_tasks', { workspace_id: u.wsId, completed_after: before });
  assert.deepEqual(ids(since), [c, b, a]);
  assert.ok(since.tasks.every((x: { completed_at: string }) => x.completed_at >= before));
  // A plain date works too, and so does the upper bound (exclusive).
  assert.deepEqual(ids(await json(t, 'list_tasks', { completed_after: '2000-01-01' })), [c, b, a]);
  const cAt = since.tasks[0].completed_at as string;
  assert.deepEqual(ids(await json(t, 'list_tasks', { workspace_id: u.wsId, completed_after: before, completed_before: cAt })), [b, a]);
  assert.deepEqual(ids(await json(t, 'list_tasks', { workspace_id: u.wsId, completed_after: new Date(Date.now() + 60_000).toISOString() })), []);
  assert.deepEqual(ids(await json(t, 'list_tasks', { workspace_id: u.wsId, completed_before: '2000-01-01' })), []);
  // Paging keeps the order.
  const p1 = await json(t, 'list_tasks', { workspace_id: u.wsId, completed_after: before, limit: 2 });
  assert.deepEqual(ids(p1), [c, b]);
  assert.equal(p1.next_offset, 2);
  assert.deepEqual(ids(await json(t, 'list_tasks', { workspace_id: u.wsId, completed_after: before, limit: 2, offset: 2 })), [a]);
  // Without the filter nothing changes: open tasks by default.
  const dflt = ids(await json(t, 'list_tasks', { workspace_id: u.wsId }));
  assert.ok(dflt.includes(open) && ![a, b, c].some((x) => dflt.includes(x)));
  // A bad date is refused.
  assert.equal((await call(t, 'list_tasks', { completed_after: 'last tuesday' })).isError, true);
});
