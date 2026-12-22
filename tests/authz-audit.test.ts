// Authorization audit: EVERY REST route and both WebSockets, as
//   anon     – no token
//   stranger – signed in, not a member of the workspace
//   viewer   – workspace viewer
//   member   – workspace member
//   private  – the same member, against resources in the owner's PRIVATE notebook
//   pageshare – signed in, NOT a member, holding a view-only page share (#98) on the
//              private notebook's page: that page and what's on it, nothing else
//   pageedit – the same, with an EDIT page share: may change that page's content (text,
//              title, comments, uploads into it) and nothing else; tasks stay member-only
// Each cell runs against resources nothing has touched: a fixture is reused only while the database has not
// changed since it was built (untouchedFixture), so no cell sees another's writes and the order of the tests
// doesn't matter. A coverage check fails if a route is
// registered that this table doesn't list, so new routes must be audited here.
// (Owner/admin rules are covered in tests/permissions.test.ts.)
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import WS from 'ws';
import crypto from 'node:crypto';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

type Who = 'anon' | 'stranger' | 'viewer' | 'member' | 'private' | 'pageshare' | 'pageedit';
const WHO: Who[] = ['anon', 'stranger', 'viewer', 'member', 'private', 'pageshare', 'pageedit'];

let app: TestApp;
let owner: TestUser, stranger: TestUser, viewer: TestUser, member: TestUser, target: TestUser, sharee: TestUser, editee: TestUser;
before(async () => {
  // Admin routes: with ADMIN_EMAILS unset the first account would be admin, so name an address no persona uses.
  process.env.ADMIN_EMAILS = 'site-admin@example.com';
  // OneNote import (#117) is hidden without these; turn it on so its routes are audited (no Graph call is made here).
  process.env.MS_CLIENT_ID = 'audit-client-id';
  process.env.MS_CLIENT_SECRET = 'audit-client-secret';
  // The personas sign in once, here; on a slow runner (Postgres in CI) this file runs past the default
  // 15-minute access token and every later cell fails with 401. Read when the server modules load.
  process.env.ACCESS_TOKEN_TTL_S = String(6 * 3600);
  app = await startTestApp();
  [owner, stranger, viewer, member, target, sharee, editee] = await Promise.all(
    ['Owner', 'Stranger', 'Viewer', 'Member', 'Target', 'Sharee', 'Editee'].map((n) => app.signUp(`Az${n}`)),
  );
});
after(() => app.close());

interface Fx {
  /** A saved version of `page` (when the versions routes exist). */
  version: string;
  /** The owner's own reminder on `task` (reminders are personal). */
  reminder: string;
  /** Comment thread + its first comment on `page` (when the comments routes exist). */
  thread: string;
  comment: string;
  /** The owner's template saved from `page` (visible to everyone for the shared notebook, owner-only for the private one). */
  template: string;
  ws: string;
  nb: string;
  sec: string;
  page: string;
  task: string;
  /** A task on `page` the owner deleted: in Trash (migration 031). */
  trashedTask: string;
  file: string;
  target: string;
  email: string;
  invite: string;
  /** A tag, a team and a shared saved task view, all made by the owner (migration 014). */
  tag: string;
  team: string;
  view: string;
  /** Notivelo Flow (migration 025): a graph made by the owner, two nodes and an edge between them. Graphs are workspace-wide. */
  graph: string;
  node: string;
  node2: string;
  edge: string;
  /** A revision in the graph's history (migration 030): the oldest one, "Created the graph". */
  revision: string;
  /** A pending access request (migration 033) by `target` for the PRIVATE notebook (the same id in both fixtures). */
  request: string;
}

let seq = 0;
const upload = async (token: string, ws: string, pageId: string | null) => {
  const r = await fetch(`${app.origin}/api/workspaces/${ws}/files${pageId ? `?pageId=${pageId}` : ''}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain', 'x-filename': 'note.txt' },
    body: 'hello',
  });
  return { status: r.status, data: await r.json().catch(() => null) };
};

/** A workspace with viewer + member, and the same resource set in a shared and in a private (owner's) notebook. */
async function fixture(): Promise<{ shared: Fx; priv: Fx }> {
  const o = owner.token;
  const n = ++seq;
  const ws = (await app.call('POST', '/workspaces', o, { name: `Audit ${n}` })).data.id as string;
  await app.call('POST', `/workspaces/${ws}/members`, o, { email: viewer.user.email, role: 'viewer' });
  await app.call('POST', `/workspaces/${ws}/members`, o, { email: member.user.email, role: 'member' });
  await app.call('POST', `/workspaces/${ws}/members`, o, { email: target.user.email, role: 'member' });
  const email = `pending-${n}@example.com`;
  const invite = (await app.call('POST', `/workspaces/${ws}/members`, o, { email, role: 'member' })).data.inviteUrl.split('/invite/')[1] as string;
  const make = async (visibility: 'shared' | 'private'): Promise<Fx> => {
    const nb = (await app.call('POST', `/workspaces/${ws}/notebooks`, o, { name: `NB ${visibility}`, visibility })).data.id;
    const sec = (await app.call('POST', `/notebooks/${nb}/sections`, o, { name: 'Sec' })).data.id;
    const page = (await app.call('POST', `/sections/${sec}/pages`, o, { title: 'Page' })).data.id;
    const task = (await app.call('POST', `/workspaces/${ws}/tasks`, o, { title: 'Task', pageId: page })).data.id;
    const trashedTask = (await app.call('POST', `/workspaces/${ws}/tasks`, o, { title: 'Trashed task', pageId: page })).data.id;
    await app.call('DELETE', `/tasks/${trashedTask}`, o);
    const file = (await upload(o, ws, page)).data.id;
    let thread = 'no-comments-route';
    let comment = 'no-comments-route';
    if ((await registeredRoutes()).has('POST /pages/:id/comments')) {
      const t = await app.call('POST', `/pages/${page}/comments`, o, { threadId: crypto.randomUUID(), quote: 'q', body: 'Owner comment' });
      thread = t.data.id;
      comment = t.data.comments[0].id;
    }
    const reminder = (await app.call('POST', `/tasks/${task}/reminders`, o, { kind: 'before', minutes: 10 })).data?.id ?? 'no-reminders-route';
    let version = 'no-versions-route';
    if ((await registeredRoutes()).has('POST /pages/:id/versions')) {
      // Versions snapshot real content, so give the page some first.
      const { seedPageDoc } = await import('../server/collab.ts');
      const Y = await import('yjs');
      seedPageDoc(page, (frag) => {
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText('Versioned content')]);
        frag.insert(0, [p]);
      });
      version = (await app.call('POST', `/pages/${page}/versions`, o, {})).data?.id ?? 'no-version';
    }
    let template = 'no-templates-route';
    if ((await registeredRoutes()).has('POST /pages/:id/templates')) {
      template = (await app.call('POST', `/pages/${page}/templates`, o, { name: 'Tpl', content: { type: 'doc', content: [{ type: 'paragraph' }] } })).data?.id ?? 'no-template';
    }
    if ((await registeredRoutes()).has('POST /pages/:id/shares')) {
      // `target` (a member) holds an edit share on both pages; the pageshare persona a view share on the
      // private one, the pageedit persona (also outside the workspace) an edit share on it.
      await app.call('POST', `/pages/${page}/shares`, o, { userId: target.user.id, canEdit: true });
      if (visibility === 'private') {
        await app.call('POST', `/pages/${page}/shares`, o, { email: sharee.user.email, canEdit: false });
        await app.call('POST', `/pages/${page}/shares`, o, { email: editee.user.email, canEdit: true });
      }
    }
    const tag = (await app.call('POST', `/workspaces/${ws}/tags`, o, { name: `Tag ${visibility}` })).data?.id ?? 'no-tag';
    const team = (await app.call('POST', `/workspaces/${ws}/teams`, o, { name: `Team ${visibility}` })).data?.id ?? 'no-team';
    const view = (await app.call('POST', `/workspaces/${ws}/task-views`, o, { name: `View ${visibility}`, shared: true, query: { filters: {}, sort: 'due', group: 'none' } })).data?.id ?? 'no-view';
    let graph = 'no-flow-route', node = 'no-flow-route', node2 = 'no-flow-route', edge = 'no-flow-route', revision = '0';
    if ((await registeredRoutes()).has('POST /workspaces/:id/flow/graphs')) {
      graph = (await app.call('POST', `/workspaces/${ws}/flow/graphs`, o, { name: `Graph ${visibility}` })).data.id;
      const refs = (
        await app.call('POST', `/flow/graphs/${graph}/batch`, o, {
          ops: [
            { op: 'create_node', ref: '$a', node: { name: 'A', type: 'service' } },
            { op: 'create_node', ref: '$b', node: { name: 'B', type: 'database' } },
            { op: 'create_edge', ref: '$e', edge: { sourceId: '$a', targetId: '$b', type: 'reads' } },
          ],
        })
      ).data.refs;
      [node, node2, edge] = [refs.$a, refs.$b, refs.$e];
      const revs = (await app.call('GET', `/flow/graphs/${graph}/history`, o)).data?.revisions as { id: number }[] | undefined;
      if (revs?.length) revision = String(revs[revs.length - 1]!.id);
    }
    return { ws, nb, sec, page, task, trashedTask, file, thread, comment, template, reminder, version, target: target.user.id, email, invite, tag, team, view, graph, node, node2, edge, revision, request: '' };
  };
  const shared = await make('shared');
  const priv = await make('private');
  // `target` (a member without a grant on the private notebook) asked to open it. Inserted directly: the API's
  // per-person rate limit would stop a fixture made for every cell.
  let request = 'no-access-requests-table';
  const { db } = await import('../server/db.ts');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'access_requests'").get()) {
    request = crypto.randomUUID();
    db.prepare("INSERT INTO access_requests (id, notebook_id, workspace_id, requester_id, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)").run(
      request,
      priv.nb,
      ws,
      target.user.id,
      new Date().toISOString(),
    );
  }
  return { shared: { ...shared, request }, priv: { ...priv, request } };
}

/**
 * A counter that moves whenever a row is inserted, updated or deleted in this process's database (any table, by any
 * code, committed or rolled back). Only equality means anything.
 * Not seen: TRUNCATE on Postgres (its statistics skip it; no server code uses it), and a write that a request leaves
 * for after its response, if it lands between this count and the next request. It counts from the next cell on.
 */
async function writeCount(): Promise<string> {
  const { db } = await import('../server/db.ts');
  if (process.env.DB_DRIVER !== 'postgres') return String((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
  // Each test process has its own schema, so its table statistics count only its own writes. Postgres reports a
  // session's counts with a delay unless told to flush them, which it then does as this statement ends.
  db.prepare('SELECT pg_stat_force_next_flush()').get();
  const r = db.prepare('SELECT CAST(SUM(n_tup_ins + n_tup_upd + n_tup_del) AS TEXT) AS n FROM pg_stat_user_tables WHERE schemaname = current_schema()').get() as { n: string | null };
  assert.ok(r.n && r.n !== '0', 'Postgres table statistics are on (track_counts): without them a used fixture would look untouched');
  return r.n;
}

let last: { fx: { shared: Fx; priv: Fx }; writes: string } | undefined;
/**
 * The last fixture if the database is still exactly as it was when that fixture was finished, else a new one.
 * Building one takes dozens of requests, and most cells (reads, refusals) write nothing. This asks the database rather
 * than trusting the method or the status, so a GET that records something, a refusal that writes anyway and a
 * background write all cost a new fixture instead of leaking into the next cell.
 */
async function untouchedFixture(): Promise<{ shared: Fx; priv: Fx }> {
  if (!last || last.writes !== (await writeCount())) {
    const fx = await fixture();
    last = { fx, writes: await writeCount() };
  }
  return last.fx;
}

type Expect = Partial<Record<Who, number>>;
interface Row {
  /** Known hole, routed to the owning area: reported as a TODO instead of failing CI. */
  known?: string;
  method: string;
  /** Route path exactly as registered (used for the coverage check). */
  route: string;
  /** Fill in the path for a fixture. */
  path: (f: Fx) => string;
  body?: (f: Fx) => unknown;
  raw?: boolean;
  /** Response isn't JSON: only the status is checked. */
  plain?: boolean;
  expect: Expect;
}

// Shorthands: defaults are anon 401, stranger 404, private = member, pageshare = stranger.
const READ: Expect = { viewer: 200, member: 200 };
const WRITE: Expect = { viewer: 403, member: 200 };
const ADMIN: Expect = { viewer: 403, member: 403 };
/** Needs Manage on the notebook (migration 029): the owner has it, the member (Edit through the workspace grant) not. */
const MANAGE: Expect = { viewer: 403, member: 403 };
const inPrivate = (e: Expect, p = 404): Expect => ({ ...e, private: p });
/**
 * For a page-scoped row: what the view-only page share (outside the workspace) gets, and what an
 * edit page share from outside gets when that differs (defaults to the view-only result).
 */
const shared = (e: Expect, ps: number, pe?: number): Expect => ({ ...e, pageshare: ps, ...(pe === undefined ? {} : { pageedit: pe }) });

const ROWS: Row[] = [
  // ── Public (no token needed; identical for everyone) ──
  { method: 'GET', route: '/health', path: () => '/health', expect: { anon: 200, stranger: 200, viewer: 200, member: 200, private: 200 } },
  { method: 'POST', route: '/auth/register', path: () => '/auth/register', body: () => ({ name: 'New', email: `reg-${++seq}@example.com`, password: 'password123' }), expect: { anon: 200, stranger: 200, viewer: 200, member: 200, private: 200 } },
  { method: 'POST', route: '/auth/login', path: () => '/auth/login', body: () => ({ email: 'nobody@example.com', password: 'wrong-password' }), expect: { anon: 401, stranger: 401, viewer: 401, member: 401, private: 401 } },
  { method: 'POST', route: '/auth/refresh', path: () => '/auth/refresh', body: () => ({ refreshToken: 'not-a-token' }), expect: { anon: 401, stranger: 401, viewer: 401, member: 401, private: 401 } },
  { method: 'POST', route: '/auth/fork', path: () => '/auth/fork', body: () => ({ refreshToken: 'not-a-token' }), expect: { anon: 401, stranger: 401, viewer: 401, member: 401, private: 401 } },
  { method: 'POST', route: '/auth/logout', path: () => '/auth/logout', body: () => ({ refreshToken: 'not-a-token' }), expect: { anon: 200, stranger: 200, viewer: 200, member: 200, private: 200 } },
  { method: 'GET', route: '/auth/config', path: () => '/auth/config', expect: { anon: 200, stranger: 200, viewer: 200, member: 200, private: 200 } },
  { method: 'POST', route: '/auth/forgot', path: () => '/auth/forgot', body: () => ({ email: 'nobody@example.com' }), expect: { anon: 200, stranger: 200, viewer: 200, member: 200, private: 200 } }, // never reveals whether the email exists
  { method: 'POST', route: '/auth/reset', path: () => '/auth/reset', body: () => ({ token: 'not-a-token', password: 'password1234' }), expect: { anon: 400, stranger: 400, viewer: 400, member: 400, private: 400 } },
  { method: 'GET', route: '/invites/:token', path: (f) => `/invites/${f.invite}`, expect: { anon: 200, stranger: 200, viewer: 200, member: 200, private: 200 } },
  { method: 'POST', route: '/client-errors', path: () => '/client-errors', body: () => ({ kind: 'error', message: 'audit probe' }), expect: { anon: 204, stranger: 204, viewer: 204, member: 204, private: 204 } }, // public by design: logs only, rate limited, 16 KB cap
  { method: 'POST', route: '/internal/session/verify', path: () => '/internal/session/verify', body: () => ({ session: 'x' }), expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // core service token only (tests/session-verify-csrf.test.ts); off here (no SESSION_VERIFY_CLIENT_IDS): 404
  { method: 'POST', route: '/internal/org/members', path: () => '/internal/org/members', body: () => ({ org_id: 'x', sub: 'x' }), expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // core service token only (tests/session-verify-csrf.test.ts); off here: 404
  { method: 'GET', route: '/admin/metrics', path: () => '/admin/metrics', expect: { anon: 403, stranger: 403, viewer: 403, member: 403, private: 403 } }, // core service token only (tests/admin-metrics.test.ts); off here (no METRICS_API): 403 metrics_disabled, a user token never counts
  { method: 'POST', route: '/auth/verify-email', path: () => '/auth/verify-email', body: () => ({ token: 'not-a-token' }), expect: { anon: 400, stranger: 400, viewer: 400, member: 400, private: 400 } },

  // ── The signed-in user ──
  { method: 'GET', route: '/me', path: () => '/me', expect: { stranger: 200, ...READ } },
  { method: 'PATCH', route: '/me', path: () => '/me', body: () => ({ name: 'Same Name' }), expect: { stranger: 200, viewer: 200, member: 200 } },
  // Everyone in this table is verified (no SMTP), so resend is a no-op 200 for them; an unverified user is covered below.
  { method: 'POST', route: '/auth/resend-verification', path: () => '/auth/resend-verification', expect: { stranger: 200, viewer: 200, member: 200 } },
  // Confirming by code, or by the emailed invite link's proof: verified users get a no-op 200; unverified: see UNVERIFIED_OK.
  { method: 'POST', route: '/auth/verify-code', path: () => '/auth/verify-code', body: () => ({ code: '000000' }), expect: { stranger: 200, viewer: 200, member: 200 } },
  { method: 'POST', route: '/auth/verify-invite', path: () => '/auth/verify-invite', body: () => ({ token: 'not-a-token-0123456789', proof: '0'.repeat(32) }), expect: { stranger: 200, viewer: 200, member: 200 } },
  { method: 'GET', route: '/workspaces', path: () => '/workspaces', expect: { stranger: 200, ...READ } },
  // Changing your own password needs the current one (wrong here, so 400 for every signed-in user).
  { method: 'POST', route: '/me/password', path: () => '/me/password', body: () => ({ currentPassword: 'wrong-current', newPassword: 'another-password-1' }), expect: { stranger: 400, viewer: 400, member: 400 } },
  // Account deletion: the wrong password is a 401 for everyone (and deletes nothing), so the table can reuse the same personas.
  { method: 'GET', route: '/auth/account/deletion-preview', path: () => '/auth/account/deletion-preview', expect: { stranger: 200, ...READ } },
  { method: 'DELETE', route: '/auth/account', path: () => '/auth/account', body: () => ({ password: 'wrong-password-123' }), expect: { stranger: 401, viewer: 401, member: 401 } },
  { method: 'POST', route: '/workspaces', path: () => '/workspaces', body: () => ({ name: 'Mine' }), expect: { stranger: 200, viewer: 200, member: 200 } },
  { method: 'POST', route: '/uploads', path: () => '/uploads', raw: true, expect: { stranger: 200, viewer: 200, member: 200 } }, // personal, unscoped upload
  // Invite acceptance requires the invited email: nobody in this table has it.
  { method: 'POST', route: '/invites/:token/accept', path: (f) => `/invites/${f.invite}/accept`, expect: { stranger: 403, viewer: 403, member: 403 } },

  // ── Site admin (ADMIN_EMAILS): nobody in this table is one ──
  { method: 'GET', route: '/admin/stats', path: () => '/admin/stats', expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'GET', route: '/admin/me', path: () => '/admin/me', expect: { stranger: 403, viewer: 403, member: 403 } },
  // Universal Core cutover switch (server/routes/admin.ts): site admins only.
  { method: 'GET', route: '/admin/auth-mode', path: () => '/admin/auth-mode', expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'PUT', route: '/admin/auth-mode', path: () => '/admin/auth-mode', body: () => ({ mode: 'local' }), expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'POST', route: '/admin/core-links', path: () => '/admin/core-links', body: () => ({ accounts: [] }), expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'GET', route: '/admin/core-issuer', path: () => '/admin/core-issuer', expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'PUT', route: '/admin/core-issuer', path: () => '/admin/core-issuer', body: () => ({ issuer: null }), expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'GET', route: '/admin/workspace-authority', path: () => '/admin/workspace-authority', expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'PUT', route: '/admin/workspace-authority', path: () => '/admin/workspace-authority', body: () => ({ mode: 'local' }), expect: { stranger: 403, viewer: 403, member: 403 } },

  // ── Workspace ──
  { method: 'PATCH', route: '/workspaces/:id', path: (f) => `/workspaces/${f.ws}`, body: () => ({ name: 'Renamed' }), expect: ADMIN },
  { method: 'DELETE', route: '/workspaces/:id', path: (f) => `/workspaces/${f.ws}`, expect: ADMIN },
  { method: 'GET', route: '/workspaces/:id/members', path: (f) => `/workspaces/${f.ws}/members`, expect: READ },
  { method: 'POST', route: '/workspaces/:id/members', path: (f) => `/workspaces/${f.ws}/members`, body: () => ({ email: `x${++seq}@example.com` }), expect: ADMIN },
  { method: 'PATCH', route: '/workspaces/:id/members/:userId', path: (f) => `/workspaces/${f.ws}/members/${f.target}`, body: () => ({ role: 'viewer' }), expect: ADMIN },
  { method: 'DELETE', route: '/workspaces/:id/members/:userId', path: (f) => `/workspaces/${f.ws}/members/${f.target}`, expect: ADMIN },
  { method: 'POST', route: '/workspaces/:id/invites/:email/resend', path: (f) => `/workspaces/${f.ws}/invites/${encodeURIComponent(f.email)}/resend`, expect: ADMIN },
  // Core-first writes only (docs/design/core-org-authority.md): 404 for everyone while WORKSPACE_AUTHORITY=local; owners only otherwise.
  { method: 'POST', route: '/workspaces/:id/transfer-ownership', path: (f) => `/workspaces/${f.ws}/transfer-ownership`, body: (f) => ({ userId: f.target }), expect: { viewer: 404, member: 404 } },
  { method: 'DELETE', route: '/workspaces/:id/invites/:email', path: (f) => `/workspaces/${f.ws}/invites/${encodeURIComponent(f.email)}`, expect: ADMIN },
  // Export is owner/admin only; import makes a new workspace for whoever uploads (garbage here, so 400 once signed in).
  { method: 'GET', route: '/workspaces/:id/export', path: (f) => `/workspaces/${f.ws}/export`, expect: ADMIN },
  // Export my data: anyone signed in, their own data only (scoping: tests/user-export.test.ts).
  { method: 'GET', route: '/me/export', path: () => '/me/export', plain: true, expect: { stranger: 200, viewer: 200, member: 200 } },
  { method: 'POST', route: '/workspaces/import', raw: true, path: () => '/workspaces/import', expect: { stranger: 400, viewer: 400, member: 400 } },
  { method: 'GET', route: '/workspaces/:id/tree', path: (f) => `/workspaces/${f.ws}/tree`, expect: READ },
  // Trash (server/trash.ts): the list is everyone's to ask for (viewers get an empty one); restoring and deleting forever
  // act on a Trash entry, and a live page isn't one (the real permissions are in tests/trash.test.ts); emptying is for admins.
  { method: 'GET', route: '/workspaces/:id/trash', path: (f) => `/workspaces/${f.ws}/trash`, expect: READ },
  { method: 'POST', route: '/trash/:kind/:id/restore', path: (f) => `/trash/page/${f.page}/restore`, expect: { viewer: 404, member: 404 } },
  { method: 'DELETE', route: '/trash/:kind/:id', path: (f) => `/trash/page/${f.page}`, expect: { viewer: 404, member: 404 } },
  // A task in Trash (server/taskTrash.ts): whoever could change it before it went may restore it or delete it forever:
  // members (not viewers) where they can see it, and an edit page share on its page; nobody else learns it exists.
  { method: 'POST', route: '/trash/:kind/:id/restore', path: (f) => `/trash/task/${f.trashedTask}/restore`, expect: shared(inPrivate({ viewer: 404, member: 200 }), 404, 200) },
  { method: 'DELETE', route: '/trash/:kind/:id', path: (f) => `/trash/task/${f.trashedTask}`, expect: shared(inPrivate({ viewer: 404, member: 200 }), 404, 200) },
  { method: 'DELETE', route: '/workspaces/:id/trash', path: (f) => `/workspaces/${f.ws}/trash`, expect: ADMIN },
  { method: 'GET', route: '/workspaces/:id/search', path: (f) => `/workspaces/${f.ws}/search?q=page`, expect: READ },
  { method: 'GET', route: '/workspaces/:id/tasks', path: (f) => `/workspaces/${f.ws}/tasks`, expect: READ },
  { method: 'GET', route: '/workspaces/:id/tasks/completed', path: (f) => `/workspaces/${f.ws}/tasks/completed`, expect: READ },
  { method: 'POST', route: '/workspaces/:id/tasks', path: (f) => `/workspaces/${f.ws}/tasks`, body: () => ({ title: 'New' }), expect: WRITE },
  // Tags (anyone who can edit creates; owners/admins rename/delete), teams (owners/admins), saved views (personal for anyone; shared ones owners/admins).
  { method: 'GET', route: '/workspaces/:id/tags', path: (f) => `/workspaces/${f.ws}/tags`, expect: READ },
  { method: 'POST', route: '/workspaces/:id/tags', path: (f) => `/workspaces/${f.ws}/tags`, body: () => ({ name: `T${++seq}` }), expect: WRITE },
  { method: 'PATCH', route: '/tags/:id', path: (f) => `/tags/${f.tag}`, body: () => ({ color: '#123456' }), expect: ADMIN },
  { method: 'DELETE', route: '/tags/:id', path: (f) => `/tags/${f.tag}`, expect: ADMIN },
  { method: 'GET', route: '/workspaces/:id/teams', path: (f) => `/workspaces/${f.ws}/teams`, expect: READ },
  { method: 'POST', route: '/workspaces/:id/teams', path: (f) => `/workspaces/${f.ws}/teams`, body: () => ({ name: 'New team' }), expect: ADMIN },
  { method: 'PATCH', route: '/teams/:id', path: (f) => `/teams/${f.team}`, body: () => ({ name: 'Renamed' }), expect: ADMIN },
  { method: 'DELETE', route: '/teams/:id', path: (f) => `/teams/${f.team}`, expect: ADMIN },
  { method: 'PUT', route: '/teams/:id/members', path: (f) => `/teams/${f.team}/members`, body: () => ({ userIds: [] }), expect: ADMIN },
  { method: 'GET', route: '/workspaces/:id/task-views', path: (f) => `/workspaces/${f.ws}/task-views`, expect: READ },
  { method: 'POST', route: '/workspaces/:id/task-views', path: (f) => `/workspaces/${f.ws}/task-views`, body: () => ({ name: 'Mine', query: { filters: {}, sort: 'due', group: 'none' } }), expect: READ },
  { method: 'PATCH', route: '/task-views/:id', path: (f) => `/task-views/${f.view}`, body: () => ({ name: 'Renamed' }), expect: ADMIN },
  { method: 'DELETE', route: '/task-views/:id', path: (f) => `/task-views/${f.view}`, expect: ADMIN },
  // Saved views above workspaces (migration 037): account-wide; `view` is a shared view of the workspace, so changing it
  // needs owner/admin there, and anyone outside it gets a 404.
  { method: 'GET', route: '/saved-views', path: () => '/saved-views', expect: { stranger: 200, ...READ } },
  { method: 'POST', route: '/saved-views', path: () => '/saved-views', body: () => ({ name: 'Mine', query: { filters: {}, sort: 'due', group: 'none' }, workspaces: 'all' }), expect: { stranger: 200, ...READ } },
  { method: 'PATCH', route: '/saved-views/:id', path: (f) => `/saved-views/${f.view}`, body: () => ({ name: 'Renamed' }), expect: ADMIN },
  { method: 'DELETE', route: '/saved-views/:id', path: (f) => `/saved-views/${f.view}`, expect: ADMIN },
  // Unified workspaces (migration 029): owners and admins list every notebook's name, creator and grants, never content.
  { method: 'GET', route: '/workspaces/:id/notebooks/all', path: (f) => `/workspaces/${f.ws}/notebooks/all`, expect: ADMIN },
  { method: 'POST', route: '/workspaces/:id/notebooks', path: (f) => `/workspaces/${f.ws}/notebooks`, body: () => ({ name: 'New' }), expect: WRITE },
  // Unified workspaces, phase 2: account-wide calls. Everyone signed in gets their own (the content checks are in
  // tests/unified-phase2.test.ts); a ?workspace= they are not in is a 404.
  { method: 'GET', route: '/tree', path: () => '/tree', expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/tasks', path: () => '/tasks', expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/tasks/completed', path: () => '/tasks/completed', expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/search', path: () => '/search?q=page', expect: { stranger: 200, ...READ } },
  // The account-wide change feed (migration 034): everyone signed in reads their own; what it carries is checked in
  // 'authz: GET /changes only carries what each user may read' below and in tests/feed.test.ts.
  { method: 'GET', route: '/changes', path: () => '/changes?since=head', expect: { stranger: 200, pageshare: 200, pageedit: 200, ...READ } },
  { method: 'GET', route: '/tasks', path: (f) => `/tasks?workspace=${f.ws}`, expect: READ }, // with a workspace filter
  // Notebook grants: Manage only (the member edits the shared notebook through the workspace grant, without Manage).
  { method: 'GET', route: '/notebooks/:id/grants', path: (f) => `/notebooks/${f.nb}/grants`, expect: inPrivate(MANAGE) },
  { method: 'PUT', route: '/notebooks/:id/grants', path: (f) => `/notebooks/${f.nb}/grants`, body: () => ({ grants: [{ principalKind: 'user', principalId: member.user.id, role: 'manage' }] }), expect: inPrivate(MANAGE) },
  { method: 'POST', route: '/notebooks/:id/grants', path: (f) => `/notebooks/${f.nb}/grants`, body: () => ({ principalKind: 'user', principalId: member.user.id, role: 'manage' }), expect: inPrivate(MANAGE) },
  { method: 'DELETE', route: '/notebooks/:id/grants/:kind/:principalId', path: (f) => `/notebooks/${f.nb}/grants/user/${owner.user.id}`, expect: inPrivate(MANAGE) },
  // Take-over: owners and admins, of a notebook nobody can manage (the fixture's have a manager: 409 even for them).
  { method: 'POST', route: '/notebooks/:id/take-over', path: (f) => `/notebooks/${f.nb}/take-over`, expect: ADMIN },
  // Request access (migration 033). Asking: a member of the workspace who can't open the notebook (the member against
  // the private one); those who can already open it get 409, everyone else 404 (as if it didn't exist).
  { method: 'POST', route: '/access-requests', path: () => '/access-requests', body: (f) => ({ notebookId: f.nb }), expect: inPrivate({ viewer: 409, member: 409 }, 200) },
  // Your own requests and those you can decide: everyone signed in gets their own lists.
  { method: 'GET', route: '/access-requests', path: () => '/access-requests', expect: { stranger: 200, ...READ } },
  // One request (by `target`, for the private notebook): its requester and its notebook's Manage holders only.
  { method: 'GET', route: '/access-requests/:id', path: (f) => `/access-requests/${f.request}`, expect: { viewer: 404, member: 404 } },
  { method: 'POST', route: '/access-requests/:id/approve', path: (f) => `/access-requests/${f.request}/approve`, body: () => ({ role: 'manage' }), expect: { viewer: 404, member: 404 } },
  { method: 'POST', route: '/access-requests/:id/decline', path: (f) => `/access-requests/${f.request}/decline`, expect: { viewer: 404, member: 404 } },
  { method: 'DELETE', route: '/access-requests/:id', path: (f) => `/access-requests/${f.request}`, expect: { viewer: 404, member: 404 } },
  // The user's own workspace order (stored with the account).
  { method: 'PUT', route: '/me/workspace-order', path: () => '/me/workspace-order', body: () => ({ order: [] }), expect: { stranger: 200, viewer: 200, member: 200 } },
  // Notivelo Flow (server/flow/service.ts): workspace-wide graphs, viewers read, members write (details: tests/flow.test.ts).
  { method: 'GET', route: '/workspaces/:id/flow/graphs', path: (f) => `/workspaces/${f.ws}/flow/graphs`, expect: READ },
  { method: 'POST', route: '/workspaces/:id/flow/graphs', path: (f) => `/workspaces/${f.ws}/flow/graphs`, body: () => ({ name: 'New graph' }), expect: WRITE },
  { method: 'GET', route: '/workspaces/:id/flow/search', path: (f) => `/workspaces/${f.ws}/flow/search?q=A`, expect: READ },
  { method: 'GET', route: '/flow/graphs/:gid', path: (f) => `/flow/graphs/${f.graph}`, expect: READ },
  { method: 'GET', route: '/flow/graphs/:gid/version', path: (f) => `/flow/graphs/${f.graph}/version`, expect: READ },
  { method: 'PATCH', route: '/flow/graphs/:gid', path: (f) => `/flow/graphs/${f.graph}`, body: () => ({ name: 'Renamed' }), expect: WRITE },
  { method: 'DELETE', route: '/flow/graphs/:gid', path: (f) => `/flow/graphs/${f.graph}`, expect: { viewer: 403, member: 204 } },
  { method: 'POST', route: '/flow/graphs/:gid/nodes', path: (f) => `/flow/graphs/${f.graph}/nodes`, body: () => ({ name: 'N', type: 'module' }), expect: WRITE },
  { method: 'PATCH', route: '/flow/nodes/:nid', path: (f) => `/flow/nodes/${f.node}`, body: () => ({ status: 'implemented' }), expect: WRITE },
  { method: 'DELETE', route: '/flow/nodes/:nid', path: (f) => `/flow/nodes/${f.node}`, expect: { viewer: 403, member: 204 } },
  { method: 'GET', route: '/flow/nodes/:nid/relationships', path: (f) => `/flow/nodes/${f.node}/relationships`, expect: READ },
  { method: 'GET', route: '/flow/nodes/:nid/traverse', path: (f) => `/flow/nodes/${f.node}/traverse?direction=both`, expect: READ },
  { method: 'POST', route: '/flow/graphs/:gid/edges', path: (f) => `/flow/graphs/${f.graph}/edges`, body: (f) => ({ sourceId: f.node, targetId: f.node2, type: 'writes' }), expect: WRITE },
  { method: 'PATCH', route: '/flow/edges/:eid', path: (f) => `/flow/edges/${f.edge}`, body: () => ({ label: 'L' }), expect: WRITE },
  { method: 'DELETE', route: '/flow/edges/:eid', path: (f) => `/flow/edges/${f.edge}`, expect: { viewer: 403, member: 204 } },
  { method: 'PUT', route: '/flow/graphs/:gid/layout', path: (f) => `/flow/graphs/${f.graph}/layout`, body: (f) => ({ positions: [{ nodeId: f.node, x: 1, y: 2 }] }), expect: WRITE },
  { method: 'PUT', route: '/flow/graphs/:gid/arrange', path: (f) => `/flow/graphs/${f.graph}/arrange`, body: (f) => ({ positions: [{ nodeId: f.node, x: 1, y: 2 }] }), expect: WRITE },
  // History (server/flow/history.ts): viewers see it, members restore / undo / redo (each a new revision).
  { method: 'GET', route: '/flow/graphs/:gid/history', path: (f) => `/flow/graphs/${f.graph}/history`, expect: READ },
  { method: 'POST', route: '/flow/graphs/:gid/history/:rid/restore', path: (f) => `/flow/graphs/${f.graph}/history/${f.revision}/restore`, expect: WRITE },
  { method: 'POST', route: '/flow/graphs/:gid/undo', path: (f) => `/flow/graphs/${f.graph}/undo`, body: () => ({}), expect: WRITE },
  // A fresh graph has nothing undone, so a member gets 409 nothing_to_redo (past the permission check).
  { method: 'POST', route: '/flow/graphs/:gid/redo', path: (f) => `/flow/graphs/${f.graph}/redo`, body: () => ({}), expect: { viewer: 403, member: 409 } },
  { method: 'POST', route: '/flow/graphs/:gid/batch', path: (f) => `/flow/graphs/${f.graph}/batch`, body: () => ({ ops: [{ op: 'create_node', node: { name: 'N', type: 'process' } }] }), expect: WRITE },

  // ── Notebook-scoped (private: the member can't see the owner's private notebook → 404) ──
  { method: 'PATCH', route: '/notebooks/:id', path: (f) => `/notebooks/${f.nb}`, body: () => ({ name: 'Renamed' }), expect: inPrivate(WRITE) },
  { method: 'DELETE', route: '/notebooks/:id', path: (f) => `/notebooks/${f.nb}`, expect: inPrivate(MANAGE) }, // Manage holders only (migration 029)
  // Moving to another workspace needs Manage on the notebook (and member or above in the target: tests/move-notebook-workspace.test.ts).
  { method: 'POST', route: '/notebooks/:id/move-workspace', path: (f) => `/notebooks/${f.nb}/move-workspace`, body: (f) => ({ workspaceId: f.ws, dryRun: true }), expect: inPrivate(MANAGE) },
  { method: 'POST', route: '/notebooks/:id/move', path: (f) => `/notebooks/${f.nb}/move`, body: () => ({ index: 0 }), expect: inPrivate(WRITE) },
  { method: 'POST', route: '/notebooks/:id/sections', path: (f) => `/notebooks/${f.nb}/sections`, body: () => ({ name: 'S2' }), expect: inPrivate(WRITE) },
  { method: 'GET', route: '/notebooks/:id/shares', path: (f) => `/notebooks/${f.nb}/shares`, expect: inPrivate(READ) },
  { method: 'PUT', route: '/notebooks/:id/shares', path: (f) => `/notebooks/${f.nb}/shares`, body: () => ({ userIds: [] }), expect: inPrivate(MANAGE) }, // Manage holders only (migration 029)
  { method: 'PATCH', route: '/sections/:id', path: (f) => `/sections/${f.sec}`, body: () => ({ name: 'Renamed' }), expect: inPrivate(WRITE) },
  { method: 'DELETE', route: '/sections/:id', path: (f) => `/sections/${f.sec}`, expect: inPrivate(WRITE) },
  { method: 'POST', route: '/sections/:id/move', path: (f) => `/sections/${f.sec}/move`, body: () => ({ index: 0 }), expect: inPrivate(WRITE) },
  { method: 'POST', route: '/sections/:id/copy', path: (f) => `/sections/${f.sec}/copy`, body: () => ({}), expect: inPrivate(WRITE) },
  { method: 'POST', route: '/sections/:id/pages', path: (f) => `/sections/${f.sec}/pages`, body: () => ({ title: 'P2' }), expect: inPrivate(WRITE) },
  { method: 'GET', route: '/pages/:id', path: (f) => `/pages/${f.page}`, expect: shared(inPrivate(READ), 200) },
  { method: 'GET', route: '/pages/:id/versions', path: (f) => `/pages/${f.page}/versions`, expect: shared(inPrivate(READ), 200) },
  { method: 'GET', route: '/pages/:id/versions/:vid', path: (f) => `/pages/${f.page}/versions/${f.version}`, expect: shared(inPrivate(READ), 200) },
  { method: 'POST', route: '/pages/:id/versions', path: (f) => `/pages/${f.page}/versions`, body: () => ({}), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'GET', route: '/pages/:id/doc', path: (f) => `/pages/${f.page}/doc`, expect: shared(inPrivate(READ), 200) },
  { method: 'GET', route: '/pages/:id/backlinks', path: (f) => `/pages/${f.page}/backlinks`, expect: shared(inPrivate(READ), 200) },
  { method: 'PATCH', route: '/pages/:id', path: (f) => `/pages/${f.page}`, body: () => ({ title: 'Renamed' }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'POST', route: '/pages/:id/convert', path: (f) => `/pages/${f.page}/convert`, body: () => ({ kind: 'canvas' }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'POST', route: '/pages/move', path: () => '/pages/move', body: (f) => ({ pageIds: [f.page], sectionId: f.sec }), expect: shared(inPrivate(WRITE), 403) },
  { method: 'POST', route: '/pages/:id/move', path: (f) => `/pages/${f.page}/move`, body: () => ({ index: 0 }), expect: shared(inPrivate(WRITE), 403) },
  { method: 'POST', route: '/pages/:id/copy', path: (f) => `/pages/${f.page}/copy`, body: () => ({}), expect: shared(inPrivate(WRITE), 403) },
  { method: 'DELETE', route: '/pages/:id', path: (f) => `/pages/${f.page}`, expect: shared(inPrivate(WRITE), 403) },
  // The task lives on the shared page: an edit page share covers it, a view share sees it but can't change it (#98 follow-up).
  { method: 'PATCH', route: '/tasks/:id', path: (f) => `/tasks/${f.task}`, body: () => ({ title: 'Renamed' }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'DELETE', route: '/tasks/:id', path: (f) => `/tasks/${f.task}`, expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'GET', route: '/tasks/:id/notes', path: (f) => `/tasks/${f.task}/notes`, expect: shared(inPrivate(READ), 200) }, // the notes under it in its (shared) page
  // Task placement (server/taskPlacement.ts, migration 032). Notes on the row are only for tasks off any page: `task` is on
  // `page`, so even its editors get 409 (the check after the permission checks).
  { method: 'PUT', route: '/tasks/:id/notes', path: (f) => `/tasks/${f.task}/notes`, body: () => ({ notes: [] }), expect: shared(inPrivate({ viewer: 403, member: 409 }), 403, 409) },
  // Moving / detaching are for workspace members who can edit where the task is and where it goes; page shares from
  // outside never move tasks (as canMoveTask). Here: `task` to the end of its own page.
  { method: 'POST', route: '/tasks/move', path: () => '/tasks/move', body: (f) => ({ ids: [f.task], to: { pageId: f.page } }), expect: shared(inPrivate(WRITE), 403) },
  { method: 'POST', route: '/tasks/attach', path: () => '/tasks/attach', body: (f) => ({ ids: [f.task], to: { pageId: f.page } }), expect: shared(inPrivate(WRITE), 403) },
  { method: 'POST', route: '/tasks/detach', path: () => '/tasks/detach', body: (f) => ({ ids: [f.task] }), expect: shared(inPrivate(WRITE), 403) },
  // A copy needs to see the source and be a member who can edit where the copy goes (next to it, on `page`).
  { method: 'POST', route: '/tasks/duplicate', path: () => '/tasks/duplicate', body: (f) => ({ ids: [f.task] }), expect: shared(inPrivate(WRITE), 403) },
  // Bulk field changes follow PATCH /tasks/:id (an edit page share may tick tasks on its page); all or nothing.
  { method: 'POST', route: '/tasks/batch', path: () => '/tasks/batch', body: (f) => ({ ids: [f.task], action: 'complete' }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'POST', route: '/tasks/batch', path: () => '/tasks/batch', body: (f) => ({ ids: [f.task], action: 'delete' }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'POST', route: '/workspaces/:id/files', path: (f) => `/workspaces/${f.ws}/files?pageId=${f.page}`, raw: true, expect: shared(inPrivate(WRITE), 403, 200) },
  // Direct uploads (docs/design/file-storage.md): presigning is an upload, with the same rules; the commit token names the
  // user, workspace and page and is re-checked at commit (a made-up token is 400 for everyone); the store kind is public to users.
  { method: 'POST', route: '/workspaces/:id/files/presign', path: (f) => `/workspaces/${f.ws}/files/presign`, body: (f) => ({ name: 'a.txt', size: 1, sha256: 'a'.repeat(64), pageId: f.page }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'POST', route: '/files/commit', path: () => '/files/commit', body: () => ({ commitToken: 'not-a-token' }), expect: { stranger: 400, viewer: 400, member: 400 } },
  { method: 'GET', route: '/files/storage', path: () => '/files/storage', expect: { stranger: 200, viewer: 200, member: 200 } },
  // ── Reminders & notification settings (#4). Reminders and settings are personal. ──
  { method: 'POST', route: '/reminders/snooze', path: () => '/reminders/snooze', body: () => ({ token: 'not-a-token', option: '1h' }), expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // public: the token is the credential
  { method: 'GET', route: '/calendar/:file', plain: true, path: () => '/calendar/not-a-feed.ics', expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // public: the token is the credential
  { method: 'GET', route: '/notifications/settings', path: () => '/notifications/settings', expect: { stranger: 200, ...READ } },
  { method: 'PATCH', route: '/notifications/settings', path: () => '/notifications/settings', body: () => ({}), expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/notifications/push', path: () => '/notifications/push', expect: { stranger: 200, ...READ } },
  { method: 'POST', route: '/notifications/push-subscriptions', path: () => '/notifications/push-subscriptions', body: () => ({ endpoint: 'https://push.example.com/x' }), expect: { stranger: 400, viewer: 400, member: 400 } }, // auth first, then validation
  { method: 'DELETE', route: '/notifications/push-subscriptions', path: () => '/notifications/push-subscriptions', body: () => ({ endpoint: 'https://push.example.com/x' }), expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/calendar-feed', path: () => '/calendar-feed', expect: { stranger: 200, ...READ } },
  { method: 'POST', route: '/calendar-feed', path: () => '/calendar-feed', expect: { stranger: 200, ...READ } },
  { method: 'DELETE', route: '/calendar-feed', path: () => '/calendar-feed', expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/notifications/quiet-hours', path: () => '/notifications/quiet-hours', expect: { stranger: 200, ...READ } },
  { method: 'PUT', route: '/workspaces/:id/quiet-hours', path: (f) => `/workspaces/${f.ws}/quiet-hours`, body: () => ({ start: '22:00', end: '07:00' }), expect: READ },
  { method: 'DELETE', route: '/workspaces/:id/quiet-hours', path: (f) => `/workspaces/${f.ws}/quiet-hours`, expect: READ },
  { method: 'POST', route: '/notifications/devices', path: () => '/notifications/devices', body: () => ({ platform: 'ios', token: 'x' }), expect: { stranger: 400, viewer: 400, member: 400 } }, // auth first, then validation
  { method: 'DELETE', route: '/notifications/devices', path: () => '/notifications/devices', body: () => ({ token: 'x' }), expect: { stranger: 200, ...READ } },
  // Its own per-user 10 s limit: `private` is the member again, so it gets 429.
  { method: 'POST', route: '/notifications/test', path: () => '/notifications/test', expect: { stranger: 200, ...READ, private: 429 } },
  { method: 'GET', route: '/workspaces/:id/reminders', path: (f) => `/workspaces/${f.ws}/reminders`, expect: READ },
  { method: 'GET', route: '/tasks/:id/reminders', path: (f) => `/tasks/${f.task}/reminders`, expect: shared(inPrivate(READ), 200) }, // the task is on the shared page
  { method: 'POST', route: '/tasks/:id/reminders', path: (f) => `/tasks/${f.task}/reminders`, body: () => ({ kind: 'before', minutes: 5 }), expect: shared(inPrivate(READ), 200) }, // personal: anyone who sees the task may set their own
  // Someone else's reminder (the owner's): nobody else can touch it.
  { method: 'PATCH', route: '/reminders/:id', path: (f) => `/reminders/${f.reminder}`, body: () => ({ kind: 'before', minutes: 5 }), expect: { viewer: 404, member: 404 } },
  { method: 'DELETE', route: '/reminders/:id', path: (f) => `/reminders/${f.reminder}`, expect: { viewer: 404, member: 404 } },
  // Team view (#18), comments (#28), notifications (#29), activity (#33): audited as soon as they're registered.
  { method: 'GET', route: '/workspaces/:id/team', path: (f) => `/workspaces/${f.ws}/team`, expect: READ },
  { method: 'GET', route: '/workspaces/:id/activity', path: (f) => `/workspaces/${f.ws}/activity`, expect: READ },
  { method: 'GET', route: '/notifications', path: () => '/notifications', expect: { stranger: 200, ...READ } },
  { method: 'POST', route: '/notifications/read-all', path: () => '/notifications/read-all', expect: { stranger: 200, ...READ } },
  // ── Catch up (account-wide lists; page routes need read access to the page) ──
  { method: 'GET', route: '/catchup', path: () => '/catchup', expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/catchup/count', path: () => '/catchup/count', expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/follow', path: () => '/follow', expect: { stranger: 200, ...READ } },
  { method: 'PUT', route: '/follow/:id', path: (f) => `/follow/${f.nb}`, body: () => ({ level: 'catchup' }), expect: { ...READ, private: 404 } },
  { method: 'POST', route: '/catchup/read', path: () => '/catchup/read', body: () => ({ scope: 'all', upTo: new Date().toISOString() }), expect: { stranger: 200, ...READ } },
  { method: 'POST', route: '/catchup/seen', path: () => '/catchup/seen', body: (f) => ({ items: [{ pageId: f.page, seenAt: new Date().toISOString() }] }), expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/catchup/pages/:id/edits', path: (f) => `/catchup/pages/${f.page}/edits`, expect: shared(inPrivate(READ), 200) },
  { method: 'GET', route: '/pages/:id/seen', path: (f) => `/pages/${f.page}/seen`, expect: shared(inPrivate(READ), 200) },
  { method: 'POST', route: '/notifications/:id/read', path: () => `/notifications/${crypto.randomUUID()}/read`, expect: { stranger: 200, ...READ } }, // only ever touches your own
  { method: 'POST', route: '/notifications/:id/dismiss', path: () => `/notifications/${crypto.randomUUID()}/dismiss`, expect: { stranger: 200, ...READ } }, // only ever touches your own
  { method: 'POST', route: '/notifications/clear-read', path: () => '/notifications/clear-read', expect: { stranger: 200, ...READ } },
  { method: 'GET', route: '/pages/:id/comments', path: (f) => `/pages/${f.page}/comments`, expect: shared(inPrivate(READ), 200) },
  { method: 'POST', route: '/pages/:id/comments', path: (f) => `/pages/${f.page}/comments`, body: () => ({ threadId: crypto.randomUUID(), body: 'Hi' }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'POST', route: '/comment-threads/:id/replies', path: (f) => `/comment-threads/${f.thread}/replies`, body: () => ({ body: 'Reply' }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'PATCH', route: '/comment-threads/:id', path: (f) => `/comment-threads/${f.thread}`, body: () => ({ resolved: true }), expect: shared(inPrivate(WRITE), 403, 200) },
  { method: 'DELETE', route: '/comment-threads/:id', path: (f) => `/comment-threads/${f.thread}`, expect: shared(inPrivate(ADMIN), 403) }, // creator or admin
  { method: 'PATCH', route: '/comments/:id', path: (f) => `/comments/${f.comment}`, body: () => ({ body: 'Edit' }), expect: shared(inPrivate(ADMIN), 403) }, // author only
  { method: 'DELETE', route: '/comments/:id', path: (f) => `/comments/${f.comment}`, expect: shared(inPrivate(ADMIN), 403) }, // author or admin
  { method: 'GET', route: '/files/:id', path: (f) => `/files/${f.file}`, expect: shared(inPrivate(READ), 200) }, // AUTHZ-1, fixed in #52
  // Your own upload-link key: any signed-in user (the bytes are checked per file: tests/file-access.test.ts).
  { method: 'GET', route: '/files/key', path: () => '/files/key', expect: { stranger: 200, viewer: 200, member: 200 } },
  // User templates: workspace members list them; a template saved from a private page is visible to its creator (the owner) only.
  { method: 'GET', route: '/workspaces/:id/templates', path: (f) => `/workspaces/${f.ws}/templates`, expect: READ },
  { method: 'POST', route: '/pages/:id/templates', path: (f) => `/pages/${f.page}/templates`, body: () => ({ name: 'T', content: { type: 'doc', content: [] } }), expect: shared(inPrivate(WRITE), 403) },
  { method: 'PATCH', route: '/templates/:id', path: (f) => `/templates/${f.template}`, body: () => ({ name: 'Renamed' }), expect: inPrivate(ADMIN) }, // creator or admin only
  { method: 'DELETE', route: '/templates/:id', path: (f) => `/templates/${f.template}`, expect: inPrivate(ADMIN) }, // creator or admin only
  { method: 'POST', route: '/templates/:id/use', path: (f) => `/templates/${f.template}/use`, body: (f) => ({ pageId: f.page }), expect: shared(inPrivate(WRITE), 404) },
  // Section default template: editors of the notebook only. Claiming a page's pending template: editors with notebook access, never a page share.
  { method: 'PUT', route: '/sections/:id/default-template', path: (f) => `/sections/${f.sec}/default-template`, body: () => ({ templateId: null }), expect: inPrivate(WRITE) },
  { method: 'POST', route: '/pages/:id/pending-template', path: (f) => `/pages/${f.page}/pending-template`, expect: shared(inPrivate(WRITE), 403) },
  // Sharing one page (#98). Managing shares needs Manage on the page's notebook (migration 029; before it any member
  // could in a shared notebook): the fixture's member only has Edit. `target` holds a share on both fixture pages.
  // /shared-pages is the caller's own list.
  { method: 'GET', route: '/pages/:id/shares', path: (f) => `/pages/${f.page}/shares`, expect: shared(inPrivate(MANAGE), 403) },
  // Members share with members (sharing outside the workspace is for admins: tests/page-shares.test.ts).
  { method: 'POST', route: '/pages/:id/shares', path: (f) => `/pages/${f.page}/shares`, body: (f) => ({ userId: f.target, canEdit: false }), expect: shared(inPrivate(MANAGE), 403) },
  { method: 'PATCH', route: '/pages/:id/shares/:userId', path: (f) => `/pages/${f.page}/shares/${f.target}`, body: () => ({ canEdit: false }), expect: shared(inPrivate(MANAGE), 403) },
  { method: 'DELETE', route: '/pages/:id/shares/:userId', path: (f) => `/pages/${f.page}/shares/${f.target}`, expect: shared(inPrivate(MANAGE), 403) },
  // Share links ("anyone with the link can view"): the same people who may share the page with others.
  { method: 'GET', route: '/pages/:id/link', path: (f) => `/pages/${f.page}/link`, expect: shared(inPrivate(MANAGE), 403) },
  { method: 'PUT', route: '/pages/:id/link', path: (f) => `/pages/${f.page}/link`, expect: shared(inPrivate(MANAGE), 403) },
  { method: 'DELETE', route: '/pages/:id/link', path: (f) => `/pages/${f.page}/link`, expect: shared(inPrivate(MANAGE), 403) },
  { method: 'DELETE', route: '/pages/:id/invites/:email', path: (f) => `/pages/${f.page}/invites/${encodeURIComponent(f.email)}`, expect: shared(inPrivate(MANAGE), 403) },
  { method: 'GET', route: '/pages/:id/tasks', path: (f) => `/pages/${f.page}/tasks`, expect: shared(inPrivate(READ), 200) },
  { method: 'GET', route: '/shared-pages', path: () => '/shared-pages', expect: { stranger: 200, ...READ, pageshare: 200 } },
  { method: 'GET', route: '/pages/:id/people', path: (f) => `/pages/${f.page}/people`, expect: shared(inPrivate(READ), 200) },
  { method: 'GET', route: '/shared-tasks', path: () => '/shared-tasks', expect: { stranger: 200, ...READ, pageshare: 200 } }, // only my own assigned tasks
  // Import from OneNote (#117). The two browser redirects are public (no bearer token on a navigation): a bad ticket or state is a 400 for everyone.
  { method: 'GET', route: '/import/onenote/authorize', plain: true, path: () => '/import/onenote/authorize?ticket=not-a-ticket', expect: { anon: 400, stranger: 400, viewer: 400, member: 400, private: 400 } },
  { method: 'GET', route: '/import/onenote/callback', plain: true, path: () => '/import/onenote/callback?code=c&state=not-a-state', expect: { anon: 400, stranger: 400, viewer: 400, member: 400, private: 400 } },
  { method: 'GET', route: '/import/onenote', path: () => '/import/onenote', expect: { stranger: 200, viewer: 200, member: 200 } },
  { method: 'POST', route: '/import/onenote/start', path: () => '/import/onenote/start', body: (f) => ({ workspaceId: f.ws }), expect: WRITE }, // importing writes notebooks into the workspace
  // Connections and jobs are personal (random ids, checked against the user): nobody else's is reachable.
  { method: 'GET', route: '/import/onenote/connections/:id/notebooks', path: () => `/import/onenote/connections/${crypto.randomUUID()}/notebooks`, expect: { viewer: 404, member: 404 } },
  { method: 'POST', route: '/import/onenote/connections/:id/import', path: () => `/import/onenote/connections/${crypto.randomUUID()}/import`, body: () => ({ notebookIds: ['x'] }), expect: { viewer: 404, member: 404 } },
  { method: 'POST', route: '/import/onenote/jobs/:id/cancel', path: () => `/import/onenote/jobs/${crypto.randomUUID()}/cancel`, expect: { viewer: 404, member: 404 } },
  { method: 'GET', route: '/import/onenote/jobs/:id', path: () => `/import/onenote/jobs/${crypto.randomUUID()}`, expect: { viewer: 404, member: 404 } },
  // Import from Evernote (.enex). Starting writes notebooks into the workspace: members only, checked before anything
  // else (here a member gets 413, the files being too large, so no job is left running). Jobs belong to whoever started them.
  { method: 'POST', route: '/import/evernote', path: () => '/import/evernote', body: (f) => ({ workspaceId: f.ws, files: [{ name: 'a.enex', size: 2 ** 40 }] }), expect: { viewer: 403, member: 413 } },
  { method: 'POST', route: '/import/evernote/jobs/:id/files/:n', path: () => `/import/evernote/jobs/${crypto.randomUUID()}/files/0?offset=0`, expect: { viewer: 404, member: 404 } },
  { method: 'GET', route: '/import/evernote/jobs/:id', path: () => `/import/evernote/jobs/${crypto.randomUUID()}`, expect: { viewer: 404, member: 404 } },
  { method: 'POST', route: '/import/evernote/jobs/:id/cancel', path: () => `/import/evernote/jobs/${crypto.randomUUID()}/cancel`, expect: { viewer: 404, member: 404 } },
  { method: 'GET', route: '/mcp-gateway/authorize', plain: true, path: () => '/mcp-gateway/authorize?ticket=not-a-ticket', expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // MCP gateway D′: off here (no MCP_GATEWAY), 404 for everyone (tests/mcp-gateway.test.ts covers it on)
  { method: 'GET', route: '/mcp-gateway/callback', plain: true, path: () => '/mcp-gateway/callback?code=c&state=not-a-state', expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // MCP gateway D′: off here (no MCP_GATEWAY), 404 for everyone (tests/mcp-gateway.test.ts covers it on)
  { method: 'GET', route: '/mcp-gateway', path: () => '/mcp-gateway', expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // MCP gateway D′: off here (no MCP_GATEWAY), 404 for everyone (tests/mcp-gateway.test.ts covers it on)
  { method: 'POST', route: '/mcp-gateway/start', path: () => '/mcp-gateway/start', expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // MCP gateway D′: off here (no MCP_GATEWAY), 404 for everyone (tests/mcp-gateway.test.ts covers it on)
  { method: 'DELETE', route: '/mcp-gateway', path: () => '/mcp-gateway', expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } }, // MCP gateway D′: off here (no MCP_GATEWAY), 404 for everyone (tests/mcp-gateway.test.ts covers it on)
  // Feedback to the admins: any verified, signed-in user (not tied to a workspace).
  { method: 'POST', route: '/feedback', path: () => '/feedback', body: () => ({ message: 'Audit feedback', page: '/w/x/tasks/today', client: { version: 'test', platform: 'web' } }), expect: { stranger: 200, viewer: 200, member: 200 } },
  // AI connector consent and Connected apps (server/oauth/routes.ts): personal, not tied to a workspace. Requests are
  // random ids (anyone signed in who has the link may answer one, like an /oauth/authorize link); full flow in tests/oauth.test.ts.
  { method: 'GET', route: '/oauth/requests/:id', path: () => `/oauth/requests/${crypto.randomUUID()}`, expect: { stranger: 404, viewer: 404, member: 404 } },
  { method: 'POST', route: '/oauth/requests/:id', path: () => `/oauth/requests/${crypto.randomUUID()}`, body: () => ({ allow: true }), expect: { stranger: 404, viewer: 404, member: 404 } },
  // Universal Core sign-in (server/identity/routes.ts): 404 for everyone while AUTH_MODE=local (the default, and this
  // file); with OIDC on, the flows and their refusals are in tests/core-auth.test.ts and tests/core-auth-mcp.test.ts.
  ...(['GET /auth/oidc/login', 'GET /auth/oidc/callback', 'POST /auth/oidc/logout', 'POST /auth/oidc/backchannel-logout', 'POST /auth/oidc/link', 'POST /core/webhooks'].map((mr) => {
    const [method, route] = mr.split(' ');
    return { method, route, path: () => route, body: method === 'POST' ? () => ({}) : undefined, expect: { anon: 404, stranger: 404, viewer: 404, member: 404, private: 404 } } satisfies Row;
  })),
  // Outbound webhooks (server/routes/webhooks.ts): workspace owners and admins only; full flow in tests/webhooks.test.ts.
  { method: 'GET', route: '/workspaces/:id/webhooks', path: (f) => `/workspaces/${f.ws}/webhooks`, expect: ADMIN },
  { method: 'POST', route: '/workspaces/:id/webhooks', path: (f) => `/workspaces/${f.ws}/webhooks`, body: () => ({ url: 'https://hooks.example.org/x' }), expect: ADMIN },
  { method: 'PATCH', route: '/webhooks/:id', path: () => `/webhooks/${crypto.randomUUID()}`, body: () => ({ active: false }), expect: { viewer: 404, member: 404 } },
  { method: 'DELETE', route: '/webhooks/:id', path: () => `/webhooks/${crypto.randomUUID()}`, expect: { viewer: 404, member: 404 } },
  { method: 'POST', route: '/webhooks/:id/rotate-secret', path: () => `/webhooks/${crypto.randomUUID()}/rotate-secret`, expect: { viewer: 404, member: 404 } },
  { method: 'GET', route: '/webhooks/:id/deliveries', path: () => `/webhooks/${crypto.randomUUID()}/deliveries`, expect: { viewer: 404, member: 404 } },
  { method: 'POST', route: '/webhooks/:id/deliveries/:deliveryId/redeliver', path: () => `/webhooks/${crypto.randomUUID()}/deliveries/${crypto.randomUUID()}/redeliver`, expect: { viewer: 404, member: 404 } },
  // Public task API v1 (server/taskApi.ts, mounted at /api/v1): the same rules as the app's task routes (tests/webhooks.test.ts).
  { method: 'GET', route: '/tasks/:id', path: (f) => `/v1/tasks/${f.task}`, expect: shared(inPrivate(READ), 200) }, // the task is on the shared page
  { method: 'POST', route: '/tasks', path: (f) => `/v1/tasks`, body: (f) => ({ workspace_id: f.ws, title: 'Via API' }), expect: { viewer: 403, member: 201 } },
  { method: 'GET', route: '/me/connected-apps', path: () => '/me/connected-apps', expect: { stranger: 200, viewer: 200, member: 200 } },
  { method: 'DELETE', route: '/me/connected-apps/:clientId', path: () => `/me/connected-apps/${crypto.randomUUID()}`, expect: { stranger: 404, viewer: 404, member: 404 } },
  // Locked pages (server/locks.ts; the content gate itself: tests/locked-pages.test.ts). The locked-notes password and
  // unlocks are personal. Nobody here has a locked-notes password, so unlocking is a 409 and a device needs an unlock.
  { method: 'GET', route: '/locked-notes', path: () => '/locked-notes', expect: { stranger: 200, ...READ } },
  { method: 'POST', route: '/locked-notes/password', path: () => '/locked-notes/password', body: () => ({ password: 'abc' }), expect: { stranger: 400, viewer: 400, member: 400 } }, // too short
  { method: 'POST', route: '/locked-notes/unlock', path: () => '/locked-notes/unlock', body: () => ({ password: 'whatever' }), expect: { stranger: 409, viewer: 409, member: 409 } },
  { method: 'POST', route: '/locked-notes/lock', path: () => '/locked-notes/lock', expect: { stranger: 200, ...READ } },
  // Upload-link key for an unlocked sign-in: nobody here is unlocked.
  { method: 'GET', route: '/locked-notes/file-key', path: () => '/locked-notes/file-key', expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'POST', route: '/locked-notes/keepalive', path: () => '/locked-notes/keepalive', expect: { stranger: 200, ...READ } },
  { method: 'POST', route: '/locked-notes/devices', path: () => '/locked-notes/devices', body: () => ({ label: 'Phone' }), expect: { stranger: 403, viewer: 403, member: 403 } },
  { method: 'DELETE', route: '/locked-notes/devices/:id', path: () => `/locked-notes/devices/${crypto.randomUUID()}`, expect: { stranger: 404, viewer: 404, member: 404 } },
  { method: 'POST', route: '/locked-notes/reset/start', path: () => '/locked-notes/reset/start', body: () => ({ password: 'wrong-login-password' }), expect: { stranger: 400, viewer: 400, member: 400 } },
  { method: 'POST', route: '/locked-notes/reset', path: () => '/locked-notes/reset', body: () => ({ code: '000000', newPassword: 'new-lock-pass' }), expect: { stranger: 400, viewer: 400, member: 400 } },
  // Locking: only a page nobody else can see, so never one in a shared notebook or reached through a share (403).
  { method: 'POST', route: '/pages/:id/lock', path: (f) => `/pages/${f.page}/lock`, expect: shared(inPrivate({ viewer: 403, member: 403 }), 403) },
  // Removing a lock: its owner only (the fixture page isn't locked, so 404 for everyone).
  { method: 'POST', route: '/pages/:id/lock/remove', path: (f) => `/pages/${f.page}/lock/remove`, body: () => ({ password: 'x' }), expect: { viewer: 404, member: 404 } },
];

const tokenOf = (who: Who) =>
  who === 'anon'
    ? undefined
    : who === 'stranger'
      ? stranger.token
      : who === 'viewer'
        ? viewer.token
        : who === 'pageshare'
          ? sharee.token
          : who === 'pageedit'
            ? editee.token
            : member.token;
const expected = (r: Row, who: Who): number =>
  r.expect[who] ??
  (who === 'anon'
    ? 401
    : who === 'stranger'
      ? 404
      : who === 'private'
        ? (r.expect.member ?? 404)
        : who === 'pageshare'
          ? expected(r, 'stranger')
          : who === 'pageedit'
            ? expected(r, 'pageshare')
            : 404);

async function runWith(r: Row, f: Fx, token: string | undefined): Promise<{ status: number; code?: string }> {
  if (r.raw) {
    const res = await fetch(`${app.origin}/api${r.path(f)}`, {
      method: r.method,
      headers: { 'content-type': 'text/plain', 'x-filename': 'a.txt', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: 'data',
    });
    return { status: res.status, code: (await res.json().catch(() => null))?.code };
  }
  if (r.plain) {
    const res = await fetch(`${app.origin}/api${r.path(f)}`, { method: r.method, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.status, code: res.headers.get('content-type')?.includes('json') ? (await res.json())?.code : (await res.arrayBuffer(), undefined) };
  }
  const res = await app.call(r.method, r.path(f), token, r.body?.(f));
  return { status: res.status, code: res.data?.code };
}
const run = async (r: Row, f: Fx, who: Who) => (await runWith(r, f, tokenOf(who))).status;

/** Every (METHOD path) registered on the real /api router, walking mounted routers recursively. */
async function registeredRoutes(): Promise<Set<string>> {
  const { api } = await import('../server/routes/index.ts');
  type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };
  const out = new Set<string>();
  const walk = (stack: Layer[]) => {
    for (const layer of stack) {
      if (layer.route) for (const m of Object.keys(layer.route.methods)) out.add(`${m.toUpperCase()} ${layer.route.path}`);
      else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk((api as unknown as { stack: Layer[] }).stack);
  return out;
}

for (const r of ROWS) {
  test(`authz: ${r.method} ${r.route}`, { todo: r.known }, async (t) => {
    if (!(await registeredRoutes()).has(`${r.method} ${r.route}`)) return t.skip('route not registered on this branch');
    const got: string[] = [];
    for (const who of WHO) {
      const { shared, priv } = await untouchedFixture();
      const f = who === 'private' || who === 'pageshare' || who === 'pageedit' ? priv : shared;
      const status = await run(r, f, who);
      got.push(`${who}=${status}`);
      assert.equal(status, expected(r, who), `${r.method} ${r.route} as ${who}: expected ${expected(r, who)}, got ${status}  [${got.join(' ')}]`);
    }
    // Node 24's fetch closes the connection after a DELETE with a body, and after two in a row it opens a new connection
    // for every request until it has been idle for a moment: thousands of them, enough to run a PC out of ports.
    if (r.method === 'DELETE' && r.body) await new Promise((done) => setTimeout(done, 50));
  });
}

test('authz: every route registered on the /api router is in the audit table', async () => {
  const registered = await registeredRoutes();
  const audited = new Set(ROWS.map((r) => `${r.method} ${r.route}`));
  const missing = [...registered].filter((r) => !audited.has(r));
  assert.deepEqual(missing, [], `routes missing from the authorization audit: ${missing.join(', ')}`);
  assert.ok(registered.size >= 45, `found ${registered.size} routes`);
});

// ── Unverified email ──
// A signed-in user whose email isn't confirmed gets 403 `email_unverified` on every authenticated route, even
// as a member of the workspace (worst case: a membership that predates the check), except the allowlist below.
// Public rows behave as for everyone (anon expectation).

/** Registers a user while mail is "configured", so the account starts unverified. */
async function signUpUnverified(): Promise<TestUser> {
  const { setMailTransport } = await import('../server/mail.ts');
  const nodemailer = (await import('nodemailer')).default;
  process.env.SMTP_HOST = 'smtp.example.test';
  const t = nodemailer.createTransport({ jsonTransport: true });
  setMailTransport(t);
  try {
    // (app.signUp would fail: it lists workspaces, which an unverified user may not.)
    const r = await app.call('POST', '/auth/register', undefined, { name: 'AzUnverified', email: `az-unverified-${++seq}@example.com`, password: 'password123' });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.emailVerified, false, 'the persona must be unverified');
    return { token: r.data.accessToken, refreshToken: r.data.refreshToken, user: r.data.user, wsId: '', fileKey: r.data.fileKey };
  } finally {
    delete process.env.SMTP_HOST;
    setMailTransport(undefined);
  }
}
const UNVERIFIED_OK = new Set(['GET /me', 'POST /auth/resend-verification', 'POST /auth/verify-code', 'POST /auth/verify-invite']);
/** Allowlisted routes that answer an unverified user with something other than 200 here (a wrong code or proof: 400, not the gate's 403). */
const UNVERIFIED_STATUS: Record<string, number> = { 'POST /auth/verify-code': 400, 'POST /auth/verify-invite': 400 };

test('authz: an unverified user is denied on every authenticated route, and only the allowlist works', async (t) => {
  const unv = await signUpUnverified();
  const { db } = await import('../server/db.ts');
  const { shared } = await fixture();
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(shared.ws, unv.user.id, new Date().toISOString());
  const registered = await registeredRoutes();
  const got: string[] = [];
  let denied = 0;
  for (const r of ROWS) {
    const key = `${r.method} ${r.route}`;
    if (!registered.has(key)) continue;
    const isPublic = r.expect.anon !== undefined; // only public rows spell out the anonymous result
    const { status, code } = await runWith(r, shared, unv.token);
    if (isPublic) {
      assert.equal(status, r.expect.anon, `${key} (public) as unverified`);
    } else if (UNVERIFIED_OK.has(key)) {
      assert.equal(status, UNVERIFIED_STATUS[key] ?? 200, `${key} (allowlisted) as unverified`);
    } else {
      assert.equal(status, 403, `${key} as unverified: expected 403 email_unverified, got ${status}  [${got.join(' ')}]`);
      assert.equal(code, 'email_unverified', `${key} as unverified: error code`);
      denied++;
    }
    got.push(`${key}=${status}`);
  }
  assert.ok(denied >= 60, `denied ${denied} routes`);
  t.diagnostic(`${denied} authenticated routes denied to an unverified user`);

  // The sign-in routes are public, so an unverified user can always get a session and end it.
  const login = await app.call('POST', '/auth/login', undefined, { email: unv.user.email, password: 'password123' });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.emailVerified, false);
});

test('authz: sockets refuse an unverified user (4403), including for a page they are a member of', async () => {
  const unv = await signUpUnverified();
  const { db } = await import('../server/db.ts');
  const { shared } = await fixture();
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(shared.ws, unv.user.id, new Date().toISOString());
  for (const path of ['/api/events', `/collab/${shared.page}`]) {
    const r = await connect(path, unv.token);
    assert.equal(r.code, 4403, path);
    r.ws.terminate();
  }
  // Uploads too: a correctly signed link from an unverified member is refused.
  const { ext } = db.prepare('SELECT ext FROM files WHERE id = ?').get(shared.file) as { ext: string };
  assert.equal((await app.fetchFile(`/uploads/${shared.file}${ext}`, unv)).status, 403, 'uploads');
});

test('authz: nothing is mounted outside the audited /api router except uploads, /.well-known, /oauth, /mcp and /s', async () => {
  // Express layers on the app itself. A new top-level mount fails here, so it has to be looked at: unverified
  // users must not reach it. /uploads/* checks its own signed links (tests/file-access.test.ts),
  // /.well-known/* is public app-link and OAuth metadata with no user data, and /oauth/* is the public half of the
  // OAuth server (register, authorize, token, revoke): only a code the user approved through /api yields a token
  // (tests/oauth.test.ts). /mcp takes only OAuth access tokens, refuses unverified users and checks every tool
  // through server/access.ts (tests/mcp.test.ts). /s/<token> serves only a page whose share link is live and whose
  // link creator can still open it, read-only and with no scripts (tests/page-links.test.ts). redirectOldHosts only 301s page loads on REDIRECT_HOSTS (tests/redirect-hosts.test.ts); flowHostRedirect only 302s page loads on FLOW_HOST to PUBLIC_URL/flow (tests/flow.test.ts). serveLocalStorage takes only the disk store's own signed URLs (an HMAC per key, method, expiry and checksum), and only PUTs into the staging area (tests/object-store.test.ts, tests/file-storage.test.ts).
  // refuseSuiteInternal only ever refuses: /x/<app>/internal/* (the suite apps' LAN-only endpoints) gets a 404 and goes
  // nowhere else; every other request passes through untouched (server/internalPaths.ts, tests/suite-internal.test.ts).
  const { createServer } = await import('../server/app.ts');
  const { app: express, server } = createServer({ serveWeb: false });
  try {
    const names = (express as unknown as { router: { stack: { name: string }[] } }).router.stack.map((l) => l.name);
    // The third 'router' is /auth (GET /auth/callback only: the Universal Core's redirect after a web sign-in; 404 unless
    // AUTH_MODE enables OIDC; it creates a session only for a valid, browser-bound, single-use login state: tests/core-auth.test.ts).
    assert.deepEqual(names, ['refuseSuiteInternal', 'securityHeaders', 'redirectOldHosts', 'flowHostRedirect', 'requestLog', '<anonymous>', 'serveLocalStorage', 'router', 'router', 'router', 'requestLog', 'router', 'errorHandler', 'serveUploads', 'requestLog', 'router', 'requestLog', 'router']);
  } finally {
    server.close();
  }
});

// ── WebSockets ──

function connect(path: string, token?: string): Promise<{ code: number | null; ws: WS }> {
  return new Promise((resolve) => {
    const ws = new WS(`${app.wsOrigin}${path}`, token ? ['noteapp.v1', `bearer.${token}`] : ['noteapp.v1']);
    let opened = false;
    ws.on('open', () => {
      opened = true;
      setTimeout(() => resolve({ code: null, ws }), 150); // still open after the auth check
    });
    ws.on('close', (code) => resolve({ code, ws }));
    ws.on('error', () => !opened && resolve({ code: -1, ws }));
  });
}

test('authz: /collab/<page> socket', async () => {
  const { shared, priv } = await fixture();
  const cases: [Who, string, number | null][] = [
    ['anon', shared.page, 4401],
    ['stranger', shared.page, 4403],
    ['viewer', shared.page, null], // connects (read-only: updates dropped, covered in collab tests)
    ['member', shared.page, null],
    ['private', priv.page, 4403],
    ['pageshare', priv.page, null], // the page shared with them (view-only)
    ['pageshare', shared.page, 4403], // not shared with them
    ['pageedit', priv.page, null], // the page shared with them to edit
    ['pageedit', shared.page, 4403],
  ];
  for (const [who, page, code] of cases) {
    const r = await connect(`/collab/${page}`, tokenOf(who));
    assert.equal(r.code, code, `/collab as ${who}`);
    r.ws.terminate();
  }
  const bad = await connect(`/collab/${shared.page}`, 'garbage');
  assert.equal(bad.code, 4401);
  bad.ws.terminate();
});

test('authz: /api/events socket only delivers what each user may see', async () => {
  const { shared, priv } = await fixture();
  const anon = await connect('/api/events');
  assert.equal(anon.code, 4401);
  const listeners = await Promise.all((['stranger', 'viewer', 'member', 'pageshare'] as Who[]).map(async (who) => {
    const r = await connect('/api/events', tokenOf(who));
    assert.equal(r.code, null, `events as ${who}`);
    const msgs: { type: string; task?: { id: string }; id?: string }[] = [];
    r.ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    return { who, ws: r.ws, msgs };
  }));
  // Owner edits a task in the shared notebook and one in the private notebook.
  await app.call('PATCH', `/tasks/${shared.task}`, owner.token, { title: 'Shared edit' });
  await app.call('PATCH', `/tasks/${priv.task}`, owner.token, { title: 'Private edit' });
  await new Promise((r) => setTimeout(r, 300));
  const by = Object.fromEntries(listeners.map((l) => [l.who, l.msgs]));
  const sawTask = (who: string, id: string) => by[who].some((m) => m.type === 'task' && m.task?.id === id);
  assert.equal(by.stranger.filter((m) => m.type !== 'hello').length, 0, 'stranger gets nothing');
  assert.ok(sawTask('viewer', shared.task) && sawTask('member', shared.task));
  assert.ok(!sawTask('viewer', priv.task) && !sawTask('member', priv.task), 'private task never sent');
  // The page share holder gets the task on the page shared with them, and nothing else from the workspace.
  assert.ok(sawTask('pageshare', priv.task), 'task on the shared page reaches its page share holder');
  assert.deepEqual(by.pageshare.filter((m) => m.type !== 'hello' && !(m.type === 'task' && m.task?.id === priv.task)), [], 'pageshare gets nothing else');
  for (const l of listeners) l.ws.terminate();
});

test('authz: GET /changes only carries what each user may read', async () => {
  const heads = Object.fromEntries(
    await Promise.all(WHO.filter((w) => w !== 'anon').map(async (w) => [w, (await app.call('GET', '/changes?since=head', tokenOf(w))).data.cursor as string])),
  );
  const { shared, priv } = await fixture();
  await app.call('PATCH', `/tasks/${priv.task}`, owner.token, { title: 'Private edit' });
  await app.call('PATCH', `/pages/${priv.page}`, owner.token, { title: 'Private page renamed' });
  await app.call('DELETE', `/pages/${shared.page}`, owner.token);
  await app.call('POST', `/trash/page/${shared.page}/restore`, owner.token);
  for (const who of WHO.filter((w) => w !== 'anon' && w !== 'private')) {
    const token = tokenOf(who);
    const entries: { kind: string; id: string; op: string; workspaceId: string; data?: Record<string, unknown> }[] = [];
    let cursor = heads[who];
    for (;;) {
      const r = await app.call('GET', `/changes?since=${encodeURIComponent(cursor)}&limit=7`, token);
      assert.equal(r.status, 200, `feed as ${who}`);
      entries.push(...r.data.changes);
      cursor = r.data.cursor;
      if (!r.data.hasMore) break;
    }
    // Every record it hands out is one GET /tree or GET /tasks hands this user too, field for field.
    const tree = (await app.call('GET', '/tree', token)).data;
    const tasks = (await app.call('GET', '/tasks', token)).data as { id: string }[];
    const readable = new Map<string, unknown>([
      ...tree.workspaces.map((w: { id: string; notebooks: unknown; otherNotebooks?: unknown }) => {
        const { notebooks: _n, otherNotebooks: _o, ...head } = w;
        return [`workspace:${w.id}`, head] as [string, unknown];
      }),
      ...tree.workspaces.flatMap((w: { notebooks: { id: string }[] }) => w.notebooks.map((n) => [`notebook:${n.id}`, n] as [string, unknown])),
      ...tree.sections.map((x: { id: string }) => [`section:${x.id}`, x] as [string, unknown]),
      ...tree.pages.map((x: { id: string }) => [`page:${x.id}`, x] as [string, unknown]),
      ...tasks.map((x) => [`task:${x.id}`, x] as [string, unknown]),
    ]);
    const last = new Map(entries.map((e) => [`${e.kind}:${e.id}`, e]));
    for (const [key, e] of last) if (e.op === 'upsert') assert.deepEqual(e.data, readable.get(key), `${who}: ${key} as the feed has it`);
    const text = JSON.stringify(entries);
    if (who === 'stranger' || who === 'pageshare' || who === 'pageedit') assert.ok(!text.includes(shared.ws), `${who} hears nothing of a workspace they are not in`);
    if (who !== 'pageshare' && who !== 'pageedit') {
      for (const id of [priv.nb, priv.sec]) assert.ok(!text.includes(id), `${who}: nothing of the private notebook`);
      assert.ok(!text.includes('Private page renamed') && !text.includes('Private edit'), `${who}: no private titles`);
    }
  }
});

test('authz: a member with a view-only page share cannot change, delete or take over tasks on that page', async () => {
  // #98 review: seeing a task through a view-only share isn't edit access to it.
  const { priv } = await fixture();
  await app.call('POST', `/pages/${priv.page}/shares`, owner.token, { userId: member.user.id, canEdit: false });
  assert.equal((await app.call('GET', `/pages/${priv.page}`, member.token)).data.canEdit, false);
  assert.ok(((await app.call('GET', `/workspaces/${priv.ws}/tasks`, member.token)).data as { id: string }[]).some((t) => t.id === priv.task), 'the task is visible');
  for (const body of [{ title: 'Hijacked' }, { assigneeId: member.user.id }, { pageId: null }, { status: 'done' }, { dueDate: '2030-01-01' }])
    assert.equal((await app.call('PATCH', `/tasks/${priv.task}`, member.token, body)).status, 403, JSON.stringify(body));
  assert.equal((await app.call('DELETE', `/tasks/${priv.task}`, member.token)).status, 403);
  assert.equal((await app.call('POST', `/workspaces/${priv.ws}/tasks`, member.token, { title: 'Sub', parentId: priv.task })).status, 400, 'no subtasks either');
  // Unchanged after all that.
  const { getTask } = await import('../server/tasks.ts');
  const t = getTask(priv.task)!;
  assert.deepEqual([t.title, t.assigneeId, t.pageId, t.status], ['Task', null, priv.page, 'open']);
});

test('authz: the configured site admin can use the admin routes', async () => {
  const admin = await app.signUp('SiteAdmin', 'site-admin@example.com');
  assert.equal((await app.call('GET', '/admin/me', admin.token)).status, 200);
  assert.equal((await app.call('GET', '/admin/stats', admin.token)).status, 200);
  assert.equal((await app.call('GET', '/admin/auth-mode', admin.token)).data.mode, 'local');
  assert.equal((await app.call('PUT', '/admin/auth-mode', admin.token, { mode: 'oidc' })).status, 409, 'OIDC not configured here');
});
