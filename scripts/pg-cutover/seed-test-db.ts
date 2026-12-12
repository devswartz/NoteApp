// A production-shaped SQLite database for rehearsing the cutover (CI and local): the demo workspace (pages with Yjs
// docs, tasks, versions) plus a few users who share notebooks and pages, assign tasks, comment, tag, and draw a
// Flow graph. Usage:
//
//   node --import tsx scripts/pg-cutover/seed-test-db.ts <out.db>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const out = path.resolve(process.argv[2] ?? 'cutover-test.db');
if (fs.existsSync(out)) fs.rmSync(out);
process.env.DB_FILE = out;
process.env.DB_DRIVER = 'sqlite';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-seed-'));
process.env.JWT_SECRET ??= 'seed-secret';
process.env.SIGNUP_MODE = 'open';
process.env.DEMO_PASSWORD ??= 'demo-password-1';

const { seedDemoIfEmpty } = await import('../../server/demo.ts');
await seedDemoIfEmpty();
const { createServer } = await import('../../server/app.ts');
const { server } = createServer({ serveWeb: false });
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, url: string, token?: string, body?: unknown): Promise<any> {
  const r = await fetch(origin + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${url}: ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function signUp(name: string) {
  const r = await call('POST', '/auth/register', undefined, { name, email: `${name.toLowerCase()}@example.com`, password: 'password123' });
  const ws = await call('GET', '/workspaces', r.accessToken);
  return { token: r.accessToken as string, id: r.user.id as string, ws: ws[0].id as string, email: `${name.toLowerCase()}@example.com` };
}

const ana = await signUp('Ana');
const ben = await signUp('Ben');
const cy = await signUp('Cy');

// A shared workspace with members.
const team = await call('POST', '/workspaces', ana.token, { name: 'Team Space' });
for (const u of [ben, cy]) {
  const r = await call('POST', `/workspaces/${team.id}/members`, ana.token, { email: u.email, role: 'member' });
  if (r.status === 'invited') await call('POST', `/invites/${r.inviteUrl.split('/invite/')[1]}/accept`, u.token);
}
const tree = await call('GET', `/workspaces/${team.id}/tree`, ana.token);
const nb = tree.notebooks?.[0] ?? (await call('POST', `/workspaces/${team.id}/notebooks`, ana.token, { name: 'Projects' }));
const sec = tree.sections?.[0] ?? (await call('POST', `/notebooks/${nb.id}/sections`, ana.token, { name: 'Q1' }));
const pages = [];
for (const title of ['Plan — “quotes” & ünïcode', "O'Brien's notes", 'Empty']) pages.push(await call('POST', `/sections/${sec.id}/pages`, ana.token, { title }));

// Tasks: open, done, assigned, on a page, tagged, private.
const tag = await call('POST', `/workspaces/${team.id}/tags`, ana.token, { name: 'Urgent', color: '#ef4444' }).catch(() => null);
for (let i = 0; i < 12; i++) {
  const t = await call('POST', `/workspaces/${team.id}/tasks`, ana.token, {
    title: `Task ${i} ${i % 3 === 0 ? 'with “quotes”' : ''}`,
    description: i % 2 ? 'Some description\nwith lines' : '',
    priority: (i % 4) + 1,
    dueDate: i % 2 ? `2026-12-${String(10 + i).padStart(2, '0')}` : undefined,
    assigneeId: i % 3 === 1 ? ben.id : undefined,
    pageId: i % 4 === 0 ? pages[0].id : undefined,
    tagIds: tag && i % 5 === 0 ? [tag.id] : undefined,
    audience: i === 7 ? 'private' : undefined,
  });
  if (i % 3 === 2) await call('PATCH', `/tasks/${t.id}`, ana.token, { status: 'done' });
}
// Personal tasks for each user.
for (const u of [ana, ben, cy]) for (let i = 0; i < 3; i++) await call('POST', `/workspaces/${u.ws}/tasks`, u.token, { title: `${i} personal` });

// A page share outside the workspace, comments, a Flow graph.
await call('POST', `/pages/${pages[1].id}/shares`, ana.token, { email: cy.email, canEdit: true }).catch(() => null);
await call('POST', `/pages/${pages[0].id}/comments`, ana.token, { quote: 'Plan', body: 'First comment' }).catch(() => null);
const g = await call('POST', `/workspaces/${team.id}/flow/graphs`, ana.token, { name: 'Architecture' }).catch(() => null);
if (g) {
  const a = await call('POST', `/flow/graphs/${g.id}/nodes`, ana.token, { name: 'API', type: 'service' }).catch(() => null);
  const b = await call('POST', `/flow/graphs/${g.id}/nodes`, ana.token, { name: 'DB', type: 'database' }).catch(() => null);
  if (a && b) await call('POST', `/flow/graphs/${g.id}/edges`, ana.token, { sourceId: a.id, targetId: b.id, type: 'reads' }).catch(() => null);
}

// Ties, as prod has them (bulk imports, templates, Flow batches and the demo seed write many rows in the same
// millisecond): without a full ORDER BY tie-break, SQLite and Postgres return tied rows in different orders, and
// verify --api must catch that. Several tags per task, trashed pages, a bigger Flow graph with a saved layout and
// repeated names, then equal timestamps and positions on purpose.
const tags = [tag?.id] as (string | undefined)[];
for (const [name, color] of [['Backend', '#3b82f6'], ['Alpha', '#22c55e'], ['backend-2', '#a855f7']])
  tags.push((await call('POST', `/workspaces/${team.id}/tags`, ana.token, { name, color }).catch(() => null))?.id);
const tagIds = tags.filter(Boolean) as string[];
for (let i = 0; i < 10; i++) {
  // Tags given newest first, so insertion order differs from both id and name order.
  const t = await call('POST', `/workspaces/${team.id}/tasks`, ana.token, {
    title: `Tied task ${i % 3} alpha`,
    tagIds: tagIds.slice(0, 1 + (i % tagIds.length)).reverse(),
    priority: 2,
  });
  if (i % 2) await call('PATCH', `/tasks/${t.id}`, ana.token, { status: 'done' });
}
for (const s of [sec, ...(await call('GET', `/workspaces/${ana.ws}/tree`, ana.token)).sections.slice(0, 2)])
  for (let i = 0; i < 3; i++) {
    const p = await call('POST', `/sections/${s.id}/pages`, ana.token, { title: `Trashed ${i}` });
    await call('DELETE', `/pages/${p.id}`, ana.token);
  }
if (g) {
  const ids: string[] = [];
  for (const [name, type] of [['Gateway', 'service'], ['Auth', 'service'], ['Cache', 'database'], ['Cache', 'database'], ['Queue', 'service'], ['Worker', 'process']])
    ids.push((await call('POST', `/flow/graphs/${g.id}/nodes`, ana.token, { name, type })).id);
  for (let i = 1; i < ids.length; i++) {
    await call('POST', `/flow/graphs/${g.id}/edges`, ana.token, { sourceId: ids[0], targetId: ids[i], type: 'depends_on', label: 'calls api' });
    await call('POST', `/flow/graphs/${g.id}/edges`, ana.token, { sourceId: ids[i], targetId: ids[0], type: 'reads' });
  }
  // Layout saved newest node first (insertion order is not node_id order), then a second save that moves some.
  const positions = ids.map((nodeId, i) => ({ nodeId, x: i * 200, y: 0 })).reverse();
  await call('PUT', `/flow/graphs/${g.id}/layout`, ana.token, { positions });
  await call('PUT', `/flow/graphs/${g.id}/layout`, ana.token, { positions: positions.filter((_, i) => i % 2).map((p) => ({ ...p, y: 100 })) });
}
// Catch up (migration 036): follow levels, a seen page with a binary marker, a moved cursor, settings, and a Yjs
// client id at the top of the uint32 range (bigint on Postgres).
await call('POST', `/pages/${pages[0].id}/comments`, ben.token, { quote: 'Plan', body: 'Ben was here' }).catch(() => null);
await call('PUT', `/follow/${nb.id}`, ben.token, { level: 'muted' });
await call('PUT', `/follow/${nb.id}`, cy.token, { level: 'all' });
await call('PUT', `/follow/${pages[1].id}`, cy.token, { level: 'all' }).catch(() => null); // a page share only when Cy can't see the notebook
await call('POST', '/catchup/seen', ana.token, { items: [{ pageId: pages[0].id, seenAt: new Date().toISOString(), marker: Buffer.from([1, 0, 255, 7, 0]).toString('base64') }] });
await call('POST', '/catchup/read', cy.token, { scope: 'all', upTo: new Date().toISOString() });
await call('PATCH', '/notifications/settings', cy.token, { pushMentions: false, catchUpToast: false });

// Saved task views above workspaces (migration 037): a personal view over all workspaces, one picked across two
// workspaces (tags, base, manual order), a calendar view, a shared one, and one made through the old per-workspace API.
{
  const q = (filters: Record<string, unknown> = {}) => ({ filters: { status: 'open', ...filters }, sort: 'due', group: 'none' });
  await call('POST', '/saved-views', ana.token, { name: 'Everything open', query: q(), workspaces: 'all' });
  await call('POST', '/saved-views', ana.token, { name: 'Two places', query: { ...q({ tagsAny: tagIds.slice(0, 2) }), base: 'my', showCompleted: true, order: [] }, workspaces: [team.id, ana.ws] });
  await call('POST', '/saved-views', ben.token, { name: 'Calendar', query: q(), workspaces: [team.id], presentation: 'calendar', calendarMode: 'month' });
  const board = await call('POST', '/saved-views', ana.token, { name: 'Team board', query: q({ assignee: { values: [ben.id], not: false } }), workspaces: [team.id] });
  await call('PATCH', `/saved-views/${board.id}`, ana.token, { sharedWorkspaceId: team.id });
  await call('POST', `/workspaces/${cy.ws}/task-views`, cy.token, { name: 'Old client view', query: { ...q(), layout: 'list' } });
}

// Search (scripts/pg-cutover/search-parity.ts and the API check's search?q=… queries): stop words ("the", "a",
// "to do"), one-letter and prefix queries ("a", "chu"), stemmed words ("running" → run, runs, ran not), accents
// ("cafe" ⇄ "café"), words inside URLs and e-mail addresses (FTS5 splits them, Postgres does not), and more hits
// than the search LIMIT (20) with ranks that bm25 and ts_rank order differently: titles vs descriptions, short vs long.
{
  const filler = 'and a long description so that the length of this one differs from the others in the list';
  for (let i = 0; i < 26; i++) {
    await call('POST', `/workspaces/${team.id}/tasks`, ana.token, {
      title: [`The church choir ${i}`, `Chunk ${i} of the plan`, `A run to the café ${i}`, `Notes ${i}: what to do`][i % 4],
      description: [
        '',
        `Running the chutney stall at the church fair. ${filler.repeat(i % 3)}`,
        `See https://example.com/chu/${i} and mail ops${i}@chu-corp.example, cafe a la carte`,
        `Plans: a plan, planning, planned. The runner runs. ${'the '.repeat(i % 5)}`,
      ][i % 4],
    });
  }
  for (let i = 0; i < 24; i++)
    await call('POST', `/sections/${sec.id}/pages`, ana.token, { title: [`The church plan ${i}`, `Café ${i} à la carte`, `Chunky notes ${i}`, `A to do list ${i}`][i % 4] });
}
server.close();
const { db } = await import('../../server/db.ts');
{
  const T = '2026-11-30T12:00:00.000Z';
  db.prepare(`UPDATE tasks SET created_at = @T, updated_at = @T WHERE workspace_id = @ws AND title LIKE 'Tied task%'`).run({ T, ws: team.id });
  db.prepare(`UPDATE tasks SET created_at = @T WHERE workspace_id = @ws AND title LIKE 'Task %'`).run({ T, ws: team.id });
  db.prepare(`UPDATE tasks SET completed_at = @T WHERE workspace_id = @ws AND status = 'done'`).run({ T, ws: team.id });
  db.prepare(`UPDATE pages SET deleted_at = @T, position = 0 WHERE deleted_at IS NOT NULL`).run({ T });
  db.prepare(`UPDATE pages SET position = 0 WHERE section_id = ? AND deleted_at IS NULL`).run(sec.id);
  for (const t of ['flow_nodes', 'flow_edges']) db.prepare(`UPDATE ${t} SET created_at = @T, updated_at = @T`).run({ T });
  for (const t of ['tags', 'comment_threads', 'comments', 'page_shares', 'notebook_grants']) db.prepare(`UPDATE ${t} SET created_at = @T`).run({ T });
}
db.prepare('INSERT INTO page_clients (page_id, client_id, user_id, workspace_id, first_seen_at) VALUES (?, ?, ?, ?, ?)').run(
  pages[0].id,
  4294967295,
  ana.id,
  team.id,
  new Date().toISOString(),
);
const counts = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts_%' ORDER BY name")
  .all()
  .map((r) => {
    const n = (r as { name: string }).name;
    return `${n}=${(db.prepare(`SELECT count(*) AS n FROM "${n}"`).get() as { n: number }).n}`;
  });
db.pragma('wal_checkpoint(TRUNCATE)');
db.close();
console.log(`seeded ${out}\n${counts.join(' ')}`);
process.exit(0);
