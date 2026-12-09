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
  if (a && b) await call('POST', `/flow/graphs/${g.id}/relationships`, ana.token, { sourceId: a.id, targetId: b.id, type: 'reads' }).catch(() => null);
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

server.close();
const { db } = await import('../../server/db.ts');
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
