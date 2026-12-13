// N1 import tooling (scripts/core-import, docs/design/core-org-import.md) against a mocked core: export and personal
// classification (solo, shared, pending invites, ambiguous cases, overrides), dry run / real run receipts without
// emails, load-mapping (needs migration 039; checked at run time) and the local vs core diff; export-accounts (the
// core's account import file, notivelo-account-import/1); membership conflicts and --on-conflict keep_higher.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';

process.env.DB_FILE = ':memory:';
const { db, loadMigrations, migrate } = await import('../server/db.ts');
const { buildPlan, coreRole, inviteKey, PlanError } = await import('../scripts/core-import/plan.ts');
const { buildAccounts, normalizeEmail } = await import('../scripts/core-import/accounts.ts');
const { CoreClient, coreTarget } = await import('../scripts/core-import/core-client.ts');
const { runPlan } = await import('../scripts/core-import/run.ts');
const { summaryLines } = await import('../scripts/core-import/summary.ts');
const { loadMapping, restoreMapping, LEFTOVER_REASON } = await import('../scripts/core-import/load-mapping.ts');
const { diffAll } = await import('../scripts/core-import/diff.ts');
const { main } = await import('../scripts/core-import/cli.ts');
type Plan = import('../scripts/core-import/plan.ts').Plan;
type Receipt = import('../scripts/core-import/run.ts').Receipt;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'core-import-'));

// ───────────── Fixtures ─────────────
// u = user id; every user except frank has external_sub = "sub-<name>" (frank was never linked: sub = his id).
const U = { alice: 'u-alice', bob: 'u-bob', carol: 'u-carol', dave: 'u-dave', erin: 'u-erin', frank: 'u-frank', gina: 'u-gina' } as const;
const SUB = (id: string) => (id === U.frank ? U.frank : `sub-${id.slice(2)}`);
const W = {
  a1: '11111111-1111-4111-8111-000000000001', // alice, solo, oldest → personal
  a2: '11111111-1111-4111-8111-000000000002', // alice, solo, newer → team (not_oldest_solo)
  shared: '11111111-1111-4111-8111-000000000003', // alice owner + bob member + carol viewer + frank member → team
  b1: '11111111-1111-4111-8111-000000000004', // bob, solo, pending invite → team (pending_invites)
  c1: '11111111-1111-4111-8111-000000000005', // carol, solo, same created_at as c2 → ambiguous tie
  c2: '11111111-1111-4111-8111-000000000006',
  d1: '11111111-1111-4111-8111-000000000007', // created by alice, only member dave → ambiguous solo_not_creator
  e1: '11111111-1111-4111-8111-000000000008', // created by the deleted user, only member erin → ambiguous creator_unknown
};
const EMAIL = { invite: 'pending.person@example.test', expired: 'expired.person@example.test' };

before(() => {
  const addUser = db.prepare('INSERT INTO users (id, email, name, password_hash, color, created_at, external_sub) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const [name, id] of Object.entries(U))
    addUser.run(id, `${name}@example.test`, `${name[0].toUpperCase()}${name.slice(1)} Realname`, 'x', '#000000', '2025-01-01T00:00:00.000Z', id === U.frank ? null : SUB(id));
  addUser.run('deleted-user', 'deleted@example.invalid', 'Deleted user', 'x', '#000000', '2025-01-01T00:00:00.000Z', null);
  const addWs = db.prepare('INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)');
  const addM = db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
  const ws = (id: string, name: string, by: string, at: string, members: [string, string][]) => {
    addWs.run(id, name, by, at);
    for (const [u, role] of members) addM.run(id, u, role, at);
  };
  ws(W.a1, 'Alice notes', U.alice, '2025-01-02T00:00:00.000Z', [[U.alice, 'owner']]);
  ws(W.a2, 'Alice side project', U.alice, '2025-03-01T00:00:00.000Z', [[U.alice, 'owner']]);
  ws(W.shared, 'Design team', U.alice, '2025-02-01T00:00:00.000Z', [[U.alice, 'owner'], [U.bob, 'member'], [U.carol, 'viewer'], [U.frank, 'admin']]);
  ws(W.b1, 'Bob notes', U.bob, '2025-01-05T00:00:00.000Z', [[U.bob, 'owner']]);
  ws(W.c1, 'Carol one', U.carol, '2025-01-07T00:00:00.000Z', [[U.carol, 'owner']]);
  ws(W.c2, 'Carol two', U.carol, '2025-01-07T00:00:00.000Z', [[U.carol, 'owner']]);
  ws(W.d1, 'Handed to Dave', U.alice, '2025-01-08T00:00:00.000Z', [[U.dave, 'owner']]);
  ws(W.e1, 'Erin inherited', 'deleted-user', '2025-01-09T00:00:00.000Z', [[U.erin, 'owner']]);
  const addInv = db.prepare('INSERT INTO workspace_invites (workspace_id, email, role, invited_by, created_at, token_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  addInv.run(W.b1, EMAIL.invite, 'viewer', U.bob, '2026-12-01T00:00:00.000Z', 'h1', '2099-01-01T00:00:00.000Z');
  addInv.run(W.shared, EMAIL.expired, 'member', U.alice, '2025-01-01T00:00:00.000Z', 'h2', '2025-01-15T00:00:00.000Z');
  // A pending invite for someone who is already a member (bob, other case and spaces): dropped from the plan.
  addInv.run(W.shared, ' Bob@Example.TEST', 'viewer', U.alice, '2026-12-01T00:00:00.000Z', 'h3', '2099-01-01T00:00:00.000Z');
});

// ───────────── Mock core (contract §7, §13.3 imports; §3.3 members) ─────────────
interface Org {
  kind: string;
  name: string;
  source: string;
  source_ref: string;
}
interface State {
  orgs: Map<string, Org>;
  members: Map<string, Map<string, { org_role: string; status: string; roles?: string[] }>>;
  personal: Map<string, string>; // sub → personal org id
  map: Map<string, string>; // notivelo ws id → org
  invitations: Map<string, Record<string, unknown>>;
}
const accounts = new Set([...Object.values(U)].map(SUB));
const clone = (s: State): State => ({
  orgs: new Map(s.orgs),
  members: new Map([...s.members].map(([k, v]) => [k, new Map(v)])),
  personal: new Map(s.personal),
  map: new Map(s.map),
  invitations: new Map(s.invitations),
});
let state: State;
const requests: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
let server: http.Server;
let api = '';

function freshCore() {
  state = { orgs: new Map(), members: new Map(), personal: new Map(), map: new Map(), invitations: new Map() };
  // Every account has a minted personal org (P0) with itself as owner.
  for (const [i, sub] of [...accounts].entries()) {
    const org = `01900000-0000-7000-8000-${String(i + 1).padStart(12, '0')}`;
    state.personal.set(sub, org);
    state.orgs.set(org, { kind: 'personal', name: 'Personal', source: 'core', source_ref: `personal:${sub}` });
    state.members.set(org, new Map([[sub, { org_role: 'owner', status: 'active' }]]));
  }
  // The v1.1 import already made the kept-id team orgs of the workspaces that existed then (a1, shared).
  for (const [id, name] of [[W.a1, 'Alice notes'], [W.shared, 'Design team (old name)']]) {
    state.orgs.set(id, { kind: 'team', name, source: 'notivelo', source_ref: `workspace:${id}` });
    state.members.set(id, new Map());
  }
  // As v1.1 wrote them: org role owner, app role notivelo.owner (core.app_role_assignments app notivelo, role owner).
  state.members.get(W.a1)!.set(SUB(U.alice), { org_role: 'owner', status: 'active', roles: ['notivelo.owner'] });
  state.members.get(W.shared)!.set(SUB(U.alice), { org_role: 'owner', status: 'active', roles: ['notivelo.owner'] });
}

function handle(method: string, url: URL, auth: string, body: Record<string, unknown>): { status: number; json: unknown } {
  const p = url.pathname.replace(/^\/v1/, '').split('/').filter(Boolean);
  if (p[0] === 'imports') {
    if (auth !== 'op-token') return { status: 401, json: { code: 'invalid_token' } };
    const dry = url.searchParams.get('dry_run') === 'true';
    const s = dry ? clone(state) : state;
    const done = (status: number, json: Record<string, unknown>) => {
      if (!dry) state = s;
      return { status, json: dry ? { ...json, dry_run: true } : json };
    };
    if (method !== 'PUT') return { status: 405, json: {} };
    if (p[1] === 'orgs') {
      const id = p[2];
      const cur = s.orgs.get(id);
      if (body.kind === 'personal') return done(409, { code: 'personal_org' });
      if (!cur) {
        s.orgs.set(id, { kind: String(body.kind), name: String(body.name), source: String(body.source), source_ref: String(body.source_ref) });
        s.members.set(id, new Map());
        return done(201, { id, result: 'created' });
      }
      if (cur.source !== body.source || cur.source_ref !== body.source_ref || cur.kind !== body.kind) return done(409, { code: 'import_conflict', existing_source: cur.source });
      if (cur.name !== body.name) {
        if (url.searchParams.get('on_conflict') !== 'update_name') return done(409, { code: 'import_conflict' });
        s.orgs.set(id, { ...cur, name: String(body.name) });
        return done(200, { id, result: 'updated' });
      }
      return done(200, { id, result: 'exists_same' });
    }
    if (p[1] === 'app-workspaces') {
      const ws = p[3];
      const sub = String(body.owner_sub);
      if (body.kind !== 'personal' || !accounts.has(sub)) return done(422, { code: accounts.has(sub) ? 'validation_failed' : 'unknown_account' });
      const org = s.personal.get(sub)!;
      const prev = s.map.get(ws);
      if (prev && prev !== org) return done(409, { code: 'import_conflict' });
      s.map.set(ws, org);
      return done(prev ? 200 : 201, { app: 'notivelo', app_ws_id: ws, org, result: prev ? 'exists_same' : 'mapped_existing' });
    }
    if (p[1] === 'memberships') {
      const [org, sub] = [p[2], p[3]];
      const o = s.orgs.get(org);
      if (!o) return done(404, { code: 'not_found' });
      if (o.kind === 'personal') return done(409, { code: 'personal_org' });
      if (!accounts.has(sub)) return done(422, { code: 'unknown_account' });
      const m = s.members.get(org)!;
      const cur = m.get(sub);
      const want = [...new Set((body.roles as string[] | undefined) ?? [])].sort();
      const status = String(body.status ?? 'active');
      if (cur) {
        // Core v1.10: exists_same only when org_role, status AND the exact app-role set match.
        const have = [...(cur.roles ?? [])].sort();
        if (cur.org_role === body.org_role && cur.status === status && have.join(' ') === want.join(' '))
          return done(200, { org, sub, org_role: cur.org_role, result: 'exists_same' });
        if (url.searchParams.get('on_conflict') !== 'keep_higher')
          return done(409, { code: 'import_conflict', detail: 'differs', org, current_org_role: cur.org_role, current_status: cur.status });
        const RANK: Record<string, number> = { guest: 1, member: 2, admin: 3, owner: 4 };
        const role = (RANK[String(body.org_role)] ?? 0) > (RANK[cur.org_role] ?? 0) ? String(body.org_role) : cur.org_role;
        const next = { org_role: role, status: cur.status === 'active' || status === 'active' ? 'active' : status, roles: [...new Set([...have, ...want])].sort() };
        if (next.org_role === cur.org_role && next.status === cur.status && next.roles.length === have.length)
          return done(200, { org, sub, org_role: cur.org_role, result: 'exists_same' });
        m.set(sub, next);
        return done(200, { org, sub, org_role: role, result: 'updated' });
      }
      m.set(sub, { org_role: String(body.org_role), status, roles: want });
      return done(201, { org, sub, org_role: body.org_role, result: 'created' });
    }
    if (p[1] === 'invitations') {
      const [org, key] = [p[2], p[3]];
      const o = s.orgs.get(org);
      if (!o) return done(404, { code: 'not_found' });
      if (o.kind === 'personal') return done(409, { code: 'personal_org' });
      const k = `${org}/${key}`;
      if (s.invitations.has(k)) return done(200, { result: 'exists_same' });
      s.invitations.set(k, body);
      return done(201, { result: 'created' });
    }
    return { status: 404, json: { code: 'not_found' } };
  }
  if (method === 'GET' && p[0] === 'orgs' && p[2] === 'members') {
    if (auth !== 'svc-token') return { status: 401, json: { code: 'invalid_token' } };
    const m = state.members.get(p[1]);
    if (!m) return { status: 404, json: { code: 'not_found' } };
    // Two members per page, to exercise the cursor.
    const all = [...m].sort(([a], [b]) => a.localeCompare(b));
    const start = Number(url.searchParams.get('cursor') ?? 0);
    const page = all.slice(start, start + 2).map(([sub, v]) => ({ sub, display_name: null, ...v, roles: [], membership_version: 1 }));
    return { status: 200, json: { org: p[1], org_version: 1, members: page, ...(start + 2 < all.length ? { next_cursor: String(start + 2) } : {}), sync_token: 's_1' } };
  }
  return { status: 404, json: { code: 'not_found' } };
}

before(async () => {
  freshCore();
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: raw });
      const auth = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      const r = handle(req.method ?? 'GET', new URL(req.url ?? '/', 'http://x'), auth, raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      res.writeHead(r.status, { 'content-type': 'application/json', 'x-request-id': `req-${requests.length}` });
      res.end(JSON.stringify(r.json));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
after(() => server?.close());

const opCore = () => new CoreClient(coreTarget({ coreUrl: api, internal: '' }, {}), async () => 'op-token', async () => {});
const svcCore = () => new CoreClient(coreTarget({ coreUrl: api, internal: '' }, {}), async () => 'svc-token', async () => {});
const ws = (p: Plan, id: string) => p.workspaces.find((w) => w.id === id)!;
const noEmail = (s: string) => !/@example\.(test|invalid)/.test(s) && !s.includes(EMAIL.invite);
/** Resolve the fixture's ambiguous cases the way an owner would. */
const resolved = { team: [W.c1, W.c2, W.d1, W.e1] };

// ───────────── Tests ─────────────

test('classification: oldest solo self-created workspace without invites is personal; shared, invites and ambiguous cases are not', () => {
  const p = buildPlan(db, { now: new Date('2026-12-12T00:00:00Z') });
  assert.equal(ws(p, W.a1).classification, 'personal');
  assert.equal(ws(p, W.a1).reason, 'oldest_solo');
  assert.equal(ws(p, W.a1).owner_sub, SUB(U.alice));
  assert.deepEqual([ws(p, W.a2).classification, ws(p, W.a2).reason], ['team', 'not_oldest_solo']);
  assert.deepEqual([ws(p, W.shared).classification, ws(p, W.shared).reason], ['team', 'shared']);
  assert.deepEqual([ws(p, W.b1).classification, ws(p, W.b1).reason], ['team', 'pending_invites']);
  assert.deepEqual([ws(p, W.c1).classification, ws(p, W.c1).reason], ['ambiguous', 'created_at_tie']);
  assert.deepEqual([ws(p, W.c2).classification, ws(p, W.c2).reason], ['ambiguous', 'created_at_tie']);
  assert.deepEqual([ws(p, W.d1).classification, ws(p, W.d1).reason], ['ambiguous', 'solo_not_creator']);
  assert.deepEqual([ws(p, W.e1).classification, ws(p, W.e1).reason], ['ambiguous', 'creator_unknown']);
  // Ambiguous ones are imported as team only if the operator allows it.
  assert.equal(ws(p, W.c1).effective, 'team');
  // At most one personal workspace per user.
  const personal = p.workspaces.filter((w) => w.effective === 'personal');
  assert.equal(new Set(personal.map((w) => w.owner_sub)).size, personal.length);
  // Users: alice has one; bob has no candidate; carol only ambiguous ones; gina is in no workspace.
  const user = (id: string) => p.users.find((u) => u.user_id === id)!;
  assert.equal(user(U.alice).personal_workspace, W.a1);
  assert.equal(user(U.bob).note, 'no_candidate');
  assert.equal(user(U.carol).note, 'ambiguous_candidate');
  assert.equal(user(U.gina).note, 'no_workspaces');
  assert.ok(!p.users.some((u) => u.user_id === 'deleted-user'));
  // Members: viewer → guest; frank (no external_sub) keeps sub = user id and is flagged.
  const shared = ws(p, W.shared);
  assert.equal(shared.members.find((m) => m.user_id === U.carol)!.org_role, 'guest');
  assert.equal(shared.members.find((m) => m.user_id === U.frank)!.sub, U.frank);
  assert.ok(shared.warnings.includes('member_not_linked'));
  // Expired invites are skipped (counted), pending ones kept with their hash key.
  assert.equal(shared.invites.length, 0);
  assert.equal(shared.expired_invites, 1);
  // An invite to someone already a member (matched on the normalized email of local users) is dropped and counted.
  assert.equal(shared.invites_dropped_already_member, 1);
  assert.ok(!JSON.stringify(p).toLowerCase().includes('bob@example.test'), 'the dropped invite email is not in the plan');
  assert.match(summaryLines(p).join('\n'), /invites_dropped_already_member 1/);
  assert.equal(ws(p, W.b1).invites[0].key, inviteKey(W.b1, EMAIL.invite));
});

test('operations follow spec §7 N1: kept-id team orgs, personal maps, memberships (no personal members), invitations by hash', () => {
  const p = buildPlan(db, resolved);
  const kinds = p.ops.map((o) => o.kind);
  // Orgs and maps first, then memberships, then invitations.
  assert.ok(kinds.lastIndexOf('org') < kinds.indexOf('membership') && kinds.lastIndexOf('membership') < kinds.indexOf('invitation'));
  const org = p.ops.find((o) => o.kind === 'org' && o.workspace_id === W.shared)!;
  assert.equal(org.path, `/imports/orgs/${W.shared}`);
  assert.deepEqual(org.body, { kind: 'team', name: 'Design team', source: 'notivelo', source_ref: `workspace:${W.shared}`, created_at: '2025-02-01T00:00:00.000Z', apps: ['notivelo'] });
  const map = p.ops.find((o) => o.kind === 'personal_map')!;
  assert.equal(map.path, `/imports/app-workspaces/notivelo/${W.a1}`);
  assert.deepEqual(map.body, { kind: 'personal', owner_sub: SUB(U.alice), name: 'Alice notes', source_ref: `workspace:${W.a1}` });
  assert.ok(!p.ops.some((o) => o.kind === 'org' && o.workspace_id === W.a1), 'a personal workspace gets no kept-id org');
  assert.ok(!p.ops.some((o) => o.kind === 'membership' && o.workspace_id === W.a1), 'a personal org takes no imported members');
  const carol = p.ops.find((o) => o.kind === 'membership' && o.workspace_id === W.shared && o.ref === SUB(U.carol))!;
  assert.equal(carol.path, `/imports/memberships/${W.shared}/${SUB(U.carol)}`);
  assert.equal(carol.body.org_role, 'guest');
  assert.deepEqual(carol.body.roles, ['notivelo.viewer']);
  assert.deepEqual(buildPlan(db, { ...resolved, appRoles: 'none' }).ops.find((o) => o.kind === 'membership')!.body.roles, []);
  const inv = p.ops.find((o) => o.kind === 'invitation')!;
  assert.equal(inv.path, `/imports/invitations/${W.b1}/notivelo:${inviteKey(W.b1, EMAIL.invite)}`);
  assert.equal(inv.body.email, EMAIL.invite);
  assert.equal(inv.body.org_role, 'guest');
  assert.equal(inv.body.invited_by_sub, SUB(U.bob));
  assert.equal(inv.ref, inviteKey(W.b1, EMAIL.invite));
  assert.ok(noEmail(inv.path));
});

test('overrides: --personal picks another workspace of the user, --team keeps one team, refusals for shared or invited workspaces', () => {
  const p = buildPlan(db, { personal: [W.a2], team: resolved.team });
  assert.deepEqual([ws(p, W.a2).classification, ws(p, W.a2).reason], ['personal', 'override_personal']);
  assert.deepEqual([ws(p, W.a1).classification, ws(p, W.a1).reason], ['team', 'other_personal_override']);
  assert.equal(p.workspaces.filter((w) => w.classification === 'ambiguous').length, 0);
  const t = buildPlan(db, { team: [W.a1] });
  assert.deepEqual([ws(t, W.a1).classification, ws(t, W.a1).reason], ['team', 'override_team']);
  // A tie resolved by naming one of the two.
  const tie = buildPlan(db, { personal: [W.c2] });
  assert.equal(ws(tie, W.c2).classification, 'personal');
  assert.equal(ws(tie, W.c1).classification, 'ambiguous');
  assert.throws(() => buildPlan(db, { personal: [W.shared] }), PlanError);
  assert.throws(() => buildPlan(db, { personal: [W.b1] }), /pending invites/);
  assert.throws(() => buildPlan(db, { personal: [W.a1, W.a2] }), /two workspaces of the same user/);
  assert.throws(() => buildPlan(db, { personal: [W.a1], team: [W.a1] }), /both/);
  assert.throws(() => buildPlan(db, { team: ['nope'] }), /unknown workspace/);
});

test('summary shows names, ids, counts, classification and reasons, never an email or a user name', () => {
  const p = buildPlan(db);
  const text = summaryLines(p).join('\n');
  assert.ok(text.includes(W.a1) && text.includes('"Design team"'));
  assert.match(text, /AMBIGUOUS/);
  assert.match(text, /ACTION: 4 ambiguous/);
  assert.ok(noEmail(text), 'no email in the summary');
  assert.ok(!/Realname/.test(text), 'no user names in the summary');
});

test('dry run against the core: 0 conflicts, nothing written, Idempotency-Key on every call; the real run needs a clean dry run of the same plan', async () => {
  freshCore();
  const before = JSON.stringify([...state.orgs.keys(), [...state.members].map(([k, v]) => [k, v.size])]);
  const p = buildPlan(db, resolved);
  requests.length = 0;
  const dry = await runPlan(p, opCore(), { dryRun: true });
  assert.equal(dry.aborted, null);
  assert.equal(dry.totals.conflicts, 0);
  assert.equal(dry.totals.unknown_account, 0);
  assert.equal(dry.totals.errors, 0);
  // Members of orgs the same dry run would create answer 404 (rolled back): counted apart, not as errors.
  assert.ok(dry.totals.dry_run_dependent > 0);
  assert.equal(JSON.stringify([...state.orgs.keys(), [...state.members].map(([k, v]) => [k, v.size])]), before, 'dry run wrote nothing');
  assert.ok(requests.every((r) => r.url.includes('dry_run=true') && /^notivelo-import:[0-9a-f]{48}$/.test(String(r.headers['idempotency-key']))));
  assert.equal(dry.rows.find((r) => r.kind === 'personal_map')!.org, state.personal.get(SUB(U.alice)));
  assert.ok(noEmail(JSON.stringify(dry)), 'no email in the receipt');

  await assert.rejects(runPlan(p, opCore(), { dryRun: false }), /needs --dry-run-receipt/);
  await assert.rejects(runPlan(buildPlan(db), opCore(), { dryRun: false, dryRunReceipt: dry }), /ambiguous/);
  await assert.rejects(runPlan(buildPlan(db, { team: [...resolved.team, W.a2] }), opCore(), { dryRun: false, dryRunReceipt: dry }), /another plan/);

  const real = await runPlan(p, opCore(), { dryRun: false, dryRunReceipt: dry });
  assert.equal(real.mode, 'real');
  assert.equal(real.totals.conflicts + real.totals.unknown_account + real.totals.errors + real.totals.dry_run_dependent, 0);
  assert.equal(real.totals.per_kind.org.updated, 1); // shared, from the v1.1 import, renamed since: name synced
  assert.equal(state.orgs.get(W.shared)!.name, 'Design team');
  assert.ok(requests.some((r) => r.url.startsWith(`/v1/imports/orgs/${W.shared}?on_conflict=update_name`)));
  assert.equal(real.totals.per_kind.personal_map.mapped_existing, 1);
  assert.ok(noEmail(JSON.stringify(real)));
  assert.equal(state.members.get(W.shared)!.get(SUB(U.carol))!.org_role, 'guest');
  assert.equal(state.invitations.size, 1);
  // Re-running is idempotent.
  const again = await runPlan(p, opCore(), { dryRun: false, dryRunReceipt: dry });
  assert.equal(again.totals.ok, again.totals.calls);
  assert.ok(again.rows.every((r) => r.outcome === 'exists_same'));
  fs.writeFileSync(path.join(tmp, 'real.json'), JSON.stringify(real));
});

test('conflicts and unknown accounts are reported (and block the real run)', async () => {
  freshCore();
  state.orgs.set(W.b1, { kind: 'team', name: 'Lists thing', source: 'lists', source_ref: 'lists:9' }); // another app's id
  state.members.set(W.b1, new Map());
  accounts.delete(SUB(U.dave));
  try {
    const p = buildPlan(db, resolved);
    const dry = await runPlan(p, opCore(), { dryRun: true });
    assert.equal(dry.totals.conflicts, 1);
    assert.equal(dry.totals.unknown_account, 1);
    const text = summaryLines(p, [{ file: 'r.json', receipt: dry }]).join('\n');
    assert.match(text, /conflict: org workspace 11111111-1111-4111-8111-000000000004 → 409 import_conflict/);
    // dave's membership is in an org the dry run would create (404, rolled back): the account probe finds him missing.
    assert.match(text, /unknown_account: account_probe workspace 11111111-1111-4111-8111-000000000007 → 422 unknown_account/);
    await assert.rejects(runPlan(p, opCore(), { dryRun: false, dryRunReceipt: dry }), /1 conflicts, 1 unknown_account/);
  } finally {
    accounts.add(SUB(U.dave));
  }
});

test('a wrong token aborts the run', async () => {
  const bad = new CoreClient(coreTarget({ coreUrl: api, internal: '' }, {}), async () => 'nope', async () => {});
  const r = await runPlan(buildPlan(db, resolved), bad, { dryRun: true });
  assert.match(r.aborted ?? '', /401/);
  assert.equal(r.rows.length, 1);
});

test('load-mapping refuses without migration 039', () => {
  const old = new Database(':memory:');
  migrate(old, loadMigrations().filter((m) => m.version <= 37));
  const p = buildPlan(db, resolved);
  const receipt = { format: 'notivelo-core-import-receipt/1', mode: 'real', plan_sha256: p.plan_sha256, rows: [] } as unknown as Receipt;
  assert.throws(() => loadMapping(old, p, receipt, { backupDir: tmp }), /migration 039.*missing org_workspaces\.kind, org_workspaces\.mapped_by, core_ignored_orgs/);
});

test('load-mapping: one org_workspaces row per workspace, personal → personal org, leftover kept id ignored, backup first, idempotent; then diff = 0', async () => {
  // Migration 039 (N0) may not be on this branch yet: add its columns the way it does when missing.
  const cols = (db.pragma('table_info(org_workspaces)') as { name: string }[]).map((c) => c.name);
  if (!cols.includes('kind')) db.exec("ALTER TABLE org_workspaces ADD COLUMN kind TEXT NOT NULL DEFAULT 'team'");
  if (!cols.includes('mapped_by')) db.exec('ALTER TABLE org_workspaces ADD COLUMN mapped_by TEXT');
  db.exec('CREATE TABLE IF NOT EXISTS core_ignored_orgs (org_id TEXT PRIMARY KEY, reason TEXT NOT NULL, created_at TEXT NOT NULL)');
  // An earlier identity mapping (core-links) for a1, which becomes personal.
  db.prepare('INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at) VALUES (?, ?, ?, ?)').run(W.a1, W.a1, 'Alice notes', '2026-12-08T00:00:00.000Z');

  freshCore();
  const p = buildPlan(db, resolved);
  const dry = await runPlan(p, opCore(), { dryRun: true });
  const real = await runPlan(p, opCore(), { dryRun: false, dryRunReceipt: dry });
  assert.throws(() => loadMapping(db, p, dry, { backupDir: tmp }), /REAL/);

  const backupDir = path.join(tmp, 'backups');
  const r = loadMapping(db, p, real, { backupDir });
  assert.equal(r.skipped.length, 0);
  assert.deepEqual(r.unmapped, []);
  assert.equal(r.inserted + r.updated, Object.keys(W).length);
  const rows = db.prepare('SELECT org_id, workspace_id, kind, mapped_by FROM org_workspaces ORDER BY workspace_id').all() as { org_id: string; workspace_id: string; kind: string; mapped_by: string }[];
  assert.equal(rows.length, Object.keys(W).length);
  const a1 = rows.find((x) => x.workspace_id === W.a1)!;
  assert.deepEqual([a1.org_id, a1.kind, a1.mapped_by], [state.personal.get(SUB(U.alice)), 'personal', 'personal_map']);
  const shared = rows.find((x) => x.workspace_id === W.shared)!;
  assert.deepEqual([shared.org_id, shared.kind, shared.mapped_by], [W.shared, 'team', 'kept']);
  // frank (member_not_linked, sub = his id) is linked now: the real receipt confirms his core account.
  assert.deepEqual([r.users_linked, r.users_already_linked, r.users_unconfirmed, r.users_link_conflict], [1, 0, 0, 0]);
  const extSub = (id: string) => (db.prepare('SELECT external_sub FROM users WHERE id = ?').get(id) as { external_sub: string | null }).external_sub;
  assert.equal(extSub(U.frank), U.frank);
  const ign = db.prepare('SELECT org_id, reason FROM core_ignored_orgs').all() as { org_id: string; reason: string }[];
  assert.deepEqual(ign, [{ org_id: W.a1, reason: LEFTOVER_REASON }]);
  // The backup holds the row from before.
  const backup = JSON.parse(fs.readFileSync(r.backup_file, 'utf8')) as { org_workspaces: { org_id: string }[] };
  assert.deepEqual(backup.org_workspaces.map((x) => x.org_id), [W.a1]);

  const again = loadMapping(db, p, real, { backupDir });
  assert.deepEqual([again.inserted, again.updated, again.ignored_added, again.unchanged], [0, 0, 0, Object.keys(W).length]);
  assert.deepEqual([again.users_linked, again.users_already_linked], [0, 1]);

  const d = await diffAll(db, svcCore());
  assert.equal(d.total_difference, 0, JSON.stringify(d.workspaces.filter((x) => x.difference)));
  assert.equal(d.workspaces.find((x) => x.workspace_id === W.a1)!.org_id, state.personal.get(SUB(U.alice)));

  // A membership the core lost and one it has extra are differences.
  state.members.get(W.shared)!.delete(SUB(U.bob));
  state.members.get(W.a2)!.set(SUB(U.gina), { org_role: 'member', status: 'active' });
  const d2 = await diffAll(db, svcCore());
  assert.equal(d2.total_difference, 2);
  assert.equal(d2.workspaces.find((x) => x.workspace_id === W.shared)!.missing_in_core, 1);
  assert.equal(d2.workspaces.find((x) => x.workspace_id === W.a2)!.extra_in_core, 1);

  // Rollback restores the pre-N1 rows exactly, then load-mapping again brings the N1 rows back.
  const restored = restoreMapping(db, JSON.parse(fs.readFileSync(r.backup_file, 'utf8')));
  assert.deepEqual(restored, { org_workspaces: 1, core_ignored_orgs: 0, users_unlinked: 1 });
  assert.equal(extSub(U.frank), null, 'rollback unlinks frank again');
  // Without a receipt row confirming frank's account, he is not linked (counted as unconfirmed).
  const doctored = { ...real, rows: real.rows.filter((x) => x.ref !== U.frank) };
  const unconf = loadMapping(db, p, doctored, { backupDir });
  assert.deepEqual([unconf.users_linked, unconf.users_unconfirmed], [0, 1]);
  assert.equal(extSub(U.frank), null);
  restoreMapping(db, JSON.parse(fs.readFileSync(unconf.backup_file, 'utf8')));
  assert.deepEqual(db.prepare('SELECT org_id, workspace_id FROM org_workspaces').all(), [{ org_id: W.a1, workspace_id: W.a1 }]);
  assert.equal(Number((db.prepare('SELECT count(*) AS n FROM core_ignored_orgs').get() as { n: number }).n), 0);
  assert.throws(() => restoreMapping(db, { format: 'x' }), /not a load-mapping backup/);
  const back = loadMapping(db, p, real, { backupDir });
  assert.deepEqual([back.skipped.length, back.unmapped.length, back.ignored_added, back.users_linked], [0, 0, 1, 1]);
  assert.equal(extSub(U.frank), U.frank);
});

test('CLI: export writes a 0600 plan and prints no email; summary, import and diff exit codes', async () => {
  const lines: string[] = [];
  const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), openDb: () => ({ db, driver: 'test', close: () => {} }), env: {} };
  const planFile = path.join(tmp, 'cli', 'plan.json');
  assert.equal(await main(['export', '--out', planFile, ...resolved.team.flatMap((t) => ['--team', t])], io), 0);
  if (process.platform !== 'win32') assert.equal(fs.statSync(planFile).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(planFile, 'utf8').includes(EMAIL.invite), 'the plan holds the invite email (for the core)');
  assert.equal(await main(['export', '--out', planFile], io), 2, 'never overwrites without --force');
  assert.equal(await main(['summary', '--plan', planFile], io), 0);

  freshCore();
  const tokenFile = path.join(tmp, 'op-token');
  fs.writeFileSync(tokenFile, 'op-token\n');
  const receipts = path.join(tmp, 'cli', 'receipts');
  assert.equal(await main(['import', '--plan', planFile, '--receipts', receipts, '--dry-run', '--core-url', api, '--token-file', tokenFile], io), 0);
  const dryFile = path.join(receipts, fs.readdirSync(receipts).find((f) => f.startsWith('receipt-dry-run-'))!);
  assert.equal(await main(['import', '--plan', planFile, '--receipts', receipts, '--core-url', api, '--token-file', tokenFile], io), 2);
  assert.equal(await main(['import', '--plan', planFile, '--receipts', receipts, '--dry-run-receipt', dryFile, '--core-url', api, '--token-file', tokenFile], io), 0);

  // A tampered plan is refused.
  const tampered = JSON.parse(fs.readFileSync(planFile, 'utf8')) as Plan;
  tampered.ops[0].body.name = 'Changed';
  const tamperedFile = path.join(tmp, 'cli', 'tampered.json');
  fs.writeFileSync(tamperedFile, JSON.stringify(tampered));
  assert.equal(await main(['summary', '--plan', tamperedFile], io), 2);

  const svcToken = path.join(tmp, 'svc-token');
  fs.writeFileSync(svcToken, 'svc-token\n');
  // Mapping rows are already loaded by the previous test (same database): the core state matches again after this import.
  assert.equal(await main(['diff', '--core-url', api, '--token-file', svcToken], io), 0);
  state.members.get(W.shared)!.delete(SUB(U.bob));
  assert.equal(await main(['diff', '--core-url', api, '--token-file', svcToken], io), 1);
  assert.equal(await main(['nope'], io), 2);
  assert.equal(await main(['import', '--plan', planFile, '--receipts', receipts, '--dry-run', '--core-url', api], io), 2, 'a token is required');

  const all = lines.join('\n');
  assert.ok(noEmail(all), 'nothing printed holds an email');
  assert.ok(!all.includes('op-token') && !all.includes('svc-token'), 'tokens are never printed');
  assert.ok(!/Realname/.test(all));
});

test('roles: org_role and app roles are exactly what the v1.1 account import wrote (core CORE_MEMBERSHIP_ROLE, app role = Notivelo role)', () => {
  // Church Platform core/service/src/import/schema.ts CORE_MEMBERSHIP_ROLE; notivelo.ts writes app_role_assignments
  // (app notivelo, role = the Notivelo role), which the imports API reads back as "notivelo.<role>".
  const V11 = { owner: 'owner', admin: 'admin', member: 'member', viewer: 'guest' } as const;
  for (const [nv, core] of Object.entries(V11)) assert.equal(coreRole(nv), core);
  const p = buildPlan(db, resolved);
  for (const op of p.ops.filter((o) => o.kind === 'membership')) {
    const m = ws(p, op.workspace_id).members.find((x) => x.sub === op.ref)!;
    assert.deepEqual(op.body.roles, [`notivelo.${m.role}`]);
    assert.equal(op.body.org_role, V11[m.role]);
    assert.equal(op.body.status, 'active');
  }
});

test('membership conflicts: summary lists workspace and old/new role only; --on-conflict keep_higher (off by default) merges on a re-run', async () => {
  freshCore();
  // The core has bob as admin in the shared team org (higher than his Notivelo member role).
  state.members.get(W.shared)!.set(SUB(U.bob), { org_role: 'admin', status: 'active', roles: ['notivelo.admin'] });
  const p = buildPlan(db, resolved);
  requests.length = 0;
  const dry = await runPlan(p, opCore(), { dryRun: true });
  assert.equal(dry.totals.conflicts, 1);
  assert.equal(dry.on_conflict, null);
  assert.ok(requests.every((r) => !r.url.includes('keep_higher')), 'keep_higher is off by default');
  const row = dry.rows.find((r) => r.kind === 'membership' && r.outcome === 'conflict')!;
  assert.deepEqual([row.current_org_role, row.current_status, row.plan_org_role], ['admin', 'active', 'member']);
  const text = summaryLines(p, [{ file: 'dry.json', receipt: dry }]).join('\n');
  assert.match(text, new RegExp(`membership conflicts 1 .*\\n    workspace ${W.shared}: admin → member\\n`));
  assert.ok(!text.includes(SUB(U.bob)) && noEmail(text), 'no sub or email in the conflict lines');
  await assert.rejects(runPlan(p, opCore(), { dryRun: false, dryRunReceipt: dry }), /1 conflicts/);

  requests.length = 0;
  const dryK = await runPlan(p, opCore(), { dryRun: true, onConflict: 'keep_higher' });
  assert.equal(dryK.totals.conflicts, 0);
  assert.equal(dryK.on_conflict, 'keep_higher');
  assert.ok(requests.filter((r) => r.url.includes('/imports/memberships/')).every((r) => r.url.includes('on_conflict=keep_higher')));
  assert.ok(requests.filter((r) => !r.url.includes('/imports/memberships/')).every((r) => !r.url.includes('keep_higher')));
  // The real run must use the same option as its dry run.
  await assert.rejects(runPlan(p, opCore(), { dryRun: false, dryRunReceipt: dryK }), /keep_higher/);
  await assert.rejects(runPlan(p, opCore(), { dryRun: true, onConflict: 'overwrite' }), /keep_higher/);
  const real = await runPlan(p, opCore(), { dryRun: false, onConflict: 'keep_higher', dryRunReceipt: dryK });
  assert.equal(real.totals.conflicts + real.totals.errors, 0);
  assert.equal(real.totals.per_kind.membership.updated, 1);
  assert.deepEqual(state.members.get(W.shared)!.get(SUB(U.bob)), { org_role: 'admin', status: 'active', roles: ['notivelo.admin', 'notivelo.member'] });
});

// ───────────── export-accounts (core format notivelo-account-import/1) ─────────────
// Key sets of Church Platform core/service/src/import/sample-notivelo-import.json (and schema.ts, which refuses any
// other key as unknown_field).
const SAMPLE_TOP_KEYS = ['users', 'workspaces'];
const SAMPLE_USER_KEYS = ['bcrypt_hash', 'display_name', 'email', 'user_id', 'verified', 'workspace_ids'];
const CORE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CORE_BCRYPT_10 = /^\$2[ab]\$10\$[./A-Za-z0-9]{53}$/;
const fakeHash = (v: '2a' | '2b', c: string, cost = '10') => `$${v}$${cost}$${c.repeat(53)}`;
const A = {
  plain: '22222222-2222-4222-8222-000000000001', // verified, bcrypt, never linked (external_sub NULL) → exported
  linked: '22222222-2222-4222-8222-000000000002', // external_sub = id (v1.1) → exported
  other: '22222222-2222-4222-8222-000000000003', // external_sub = another sub (core-created) → skipped
  unverified: '22222222-2222-4222-8222-000000000004',
  nopass: '22222222-2222-4222-8222-000000000005',
  cost12: '22222222-2222-4222-8222-000000000006',
  dup1: '22222222-2222-4222-8222-000000000007',
  dup2: '22222222-2222-4222-8222-000000000008',
  bademail: '22222222-2222-4222-8222-000000000009',
};
const ACC_NAME = 'Zed Accountname';

function accountsDb(): Database.Database {
  const adb = new Database(':memory:');
  migrate(adb, loadMigrations());
  const add = adb.prepare('INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at, external_sub) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const t = '2026-12-01T00:00:00.000Z';
  add.run(A.plain, ' Zed.Plain@Example.TEST ', `  ${ACC_NAME}  `, fakeHash('2b', 'a'), '#000', t, t, null);
  add.run(A.linked, 'linked@example.test', 'Linked Accountname', fakeHash('2a', 'b'), '#000', t, t, A.linked);
  add.run(A.other, 'other@example.test', 'Other Accountname', fakeHash('2b', 'c'), '#000', t, t, '01900000-0000-7000-8000-00000000abcd');
  add.run(A.unverified, 'unverified@example.test', 'Unverified Accountname', fakeHash('2b', 'd'), '#000', t, null, null);
  add.run(A.nopass, 'nopass@example.test', 'Nopass Accountname', 'x', '#000', t, t, null);
  add.run(A.cost12, 'cost12@example.test', 'Cost Accountname', fakeHash('2b', 'e', '12'), '#000', t, t, null);
  add.run(A.dup1, 'dup@example.test', 'Dup Accountname', fakeHash('2b', 'f'), '#000', t, t, null);
  add.run(A.dup2, 'ｄup@example.test', 'Dup Two Accountname', fakeHash('2b', 'g'), '#000', t, t, null); // NFKC → dup@…
  add.run(A.bademail, 'no-at-sign', 'Bad Accountname', fakeHash('2b', 'h'), '#000', t, t, null);
  add.run('u-legacy', 'legacy@example.test', 'Legacy Accountname', fakeHash('2b', 'i'), '#000', t, t, null);
  add.run('deleted-user', 'deleted@example.invalid', 'Deleted user', 'x', '#000', t, null, null);
  return adb;
}

test('export-accounts: exactly the core format (sample keys, core validation rules), skips with reasons, counts', () => {
  const adb = accountsDb();
  const { file, counts } = buildAccounts(adb);
  assert.deepEqual(Object.keys(file).sort(), SAMPLE_TOP_KEYS);
  assert.deepEqual(file.workspaces, [], 'accounts only: orgs and memberships come from the N1 plan');
  assert.deepEqual(file.users.map((u) => u.user_id).sort(), [A.plain, A.linked].sort());
  const emails = new Set<string>();
  for (const u of file.users) {
    assert.deepEqual(Object.keys(u).sort(), SAMPLE_USER_KEYS);
    assert.match(u.user_id, CORE_UUID);
    assert.match(u.bcrypt_hash, CORE_BCRYPT_10);
    assert.equal(u.verified, true);
    assert.deepEqual(u.workspace_ids, []);
    assert.ok(typeof u.display_name === 'string' && u.display_name.length <= 200);
    assert.equal(normalizeEmail(u.email), u.email, 'email already normalized as the core does');
    assert.ok(!emails.has(u.email));
    emails.add(u.email);
  }
  const plain = file.users.find((u) => u.user_id === A.plain)!;
  assert.deepEqual([plain.email, plain.display_name, plain.bcrypt_hash], ['zed.plain@example.test', ACC_NAME, fakeHash('2b', 'a')]);
  assert.deepEqual(counts, {
    total: 11,
    exported: 2,
    with_password: 8,
    without_password: 3,
    already_linked: 1,
    not_linked_exported: 1,
    not_linked_skipped: 7,
    skipped: {
      deleted_user_placeholder: 1,
      id_not_canonical_uuid: 1,
      linked_to_other_sub: 1,
      email_not_verified: 1,
      invalid_email: 1,
      duplicate_email: 2,
      no_password: 2,
    },
    // Never linked and skipped: no core account, so no sign-in after the switch to Notivelo ID (AUTH_MODE=oidc).
    no_core_account: {
      deleted_user_placeholder: 0,
      id_not_canonical_uuid: 1,
      linked_to_other_sub: 0,
      email_not_verified: 1,
      invalid_email: 1,
      duplicate_email: 2,
      no_password: 2,
    },
  });
  // The shared fixture DB (SQLite or Postgres job): ids are not UUIDs, so nothing is exported, nothing fails.
  const onMain = buildAccounts(db);
  assert.equal(onMain.counts.exported, 0);
  assert.equal(onMain.counts.skipped.id_not_canonical_uuid, Object.keys(U).length);
});

test('CLI export-accounts: 0600, never overwrites, prints counts only (no email, name, id or hash)', async () => {
  const adb = accountsDb();
  const lines: string[] = [];
  const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), openDb: () => ({ db: adb, driver: 'test', close: () => {} }), env: {} };
  const out = path.join(tmp, 'accounts', 'users.json');
  assert.equal(await main(['export-accounts', '--out', out], io), 0);
  if (process.platform !== 'win32') assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  const first = fs.readFileSync(out, 'utf8');
  assert.equal((JSON.parse(first) as { users: unknown[] }).users.length, 2);
  assert.equal(await main(['export-accounts', '--out', out], io), 2, 'refuses to overwrite');
  assert.equal(await main(['export-accounts', '--out', out, '--force'], io), 2, 'no --force either');
  assert.equal(fs.readFileSync(out, 'utf8'), first, 'the file is unchanged');
  assert.equal(await main(['export-accounts'], io), 2, '--out is required');
  const all = lines.join('\n');
  assert.match(all, /users 11: with password 8, without password 3/);
  assert.match(all, /exported 2 \(already linked with sub = id 1, never linked 1\), skipped 9: .*duplicate_email 2/);
  assert.match(all, /never linked \(external_sub empty\): exported 1, skipped 7/);
  assert.match(all, /RISK after the switch to Notivelo ID sign-in: 7 user\(s\) get no core account and cannot sign in \(id_not_canonical_uuid 1, email_not_verified 1, invalid_email 1, duplicate_email 2, no_password 2\)/);
  assert.ok(!all.includes('@'), 'no email printed');
  assert.ok(!all.includes('$2'), 'no hash printed');
  assert.ok(!/Accountname/.test(all), 'no name printed');
  assert.ok(!Object.values(A).some((id) => all.includes(id)), 'no user id printed');
});

test('CLI argument parsing: every subcommand reads its documented options (load-mapping --plan/--receipt, summary with one and two --receipt, import --dry-run-receipt, restore-mapping --backup, diff --out)', async () => {
  const lines: string[] = [];
  const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), openDb: () => ({ db, driver: 'test', close: () => {} }), env: {} };
  const dir = path.join(tmp, 'cli-args');
  const planFile = path.join(dir, 'plan.json');
  const receipts = path.join(dir, 'receipts');
  const backupDir = path.join(dir, 'backups');
  const tokenFile = path.join(tmp, 'args-token');
  fs.writeFileSync(tokenFile, 'op-token\n');
  freshCore();
  assert.equal(await main(['export', '--out', planFile, ...resolved.team.flatMap((t) => ['--team', t])], io), 0);
  assert.equal(await main(['import', '--plan', planFile, '--receipts', receipts, '--dry-run', '--core-url', api, '--token-file', tokenFile], io), 0);
  const dryFile = path.join(receipts, fs.readdirSync(receipts).find((f) => f.startsWith('receipt-dry-run-'))!);
  assert.equal(await main(['import', '--plan', planFile, '--receipts', receipts, '--dry-run-receipt', dryFile, '--core-url', api, '--token-file', tokenFile], io), 0);
  const realFile = path.join(receipts, fs.readdirSync(receipts).find((f) => f.startsWith('receipt-real-'))!);

  // summary: one --receipt, and two.
  assert.equal(await main(['summary', '--plan', planFile, '--receipt', dryFile], io), 0);
  assert.equal(await main(['summary', '--plan', planFile, '--receipt', dryFile, '--receipt', realFile], io), 0);
  assert.ok(!lines.some((l) => /is required|needs a value|unexpected argument/.test(l)), lines.join('\n'));

  // load-mapping: --plan, --receipt (a single file) and --backup-dir; the missing ones are still refused (exit 2).
  const code = await main(['load-mapping', '--plan', planFile, '--receipt', realFile, '--backup-dir', backupDir], io);
  assert.ok(code === 0 || code === 1, `load-mapping exit ${code}: ${lines.join('\n')}`);
  assert.equal(await main(['load-mapping', '--plan', planFile, '--backup-dir', backupDir], io), 2, '--receipt is required');
  assert.equal(await main(['load-mapping', '--plan', planFile, '--receipt', realFile], io), 2, '--backup-dir is required');

  // restore-mapping --backup, then load-mapping again to leave the mapping as it was.
  const backup = path.join(backupDir, fs.readdirSync(backupDir).find((f) => f.endsWith('.json'))!);
  assert.equal(await main(['restore-mapping', '--backup', backup], io), 0);
  assert.equal(await main(['restore-mapping'], io), 2, '--backup is required');
  const again = await main(['load-mapping', '--plan', planFile, '--receipt', realFile, '--backup-dir', backupDir], io);
  assert.ok(again === 0 || again === 1);

  // diff --out writes the report.
  const report = path.join(dir, 'diff.json');
  const d = await main(['diff', '--out', report, '--core-url', api, '--token-file', tokenFile], io);
  assert.ok(d === 0 || d === 1, `diff exit ${d}`);
  assert.ok(fs.existsSync(report));
  assert.ok(!lines.some((l) => /is required|needs a value|unexpected argument/.test(l) && !/--receipt|--backup/.test(l)), 'only the deliberate refusals appear');
});

// ───────────── accounts-receipt (the core's notivelo-account-import-receipt/1) ─────────────
function coreReceipt(over: Record<string, unknown> = {}, accounts = { created: 1, exists_same: 1, conflict: 0, failed: 0 }, problems: { kind: string; id: string; code: string }[] = []) {
  const t = () => ({ created: 0, exists_same: 0, conflict: 0, failed: 0 });
  return {
    format: 'notivelo-account-import-receipt/1',
    source: 'notivelo',
    dryRun: true,
    status: problems.length ? 'completed_with_conflicts' : 'completed',
    refusal: null,
    inputSha256: '0'.repeat(64),
    cohortId: 'notivelo-topup-2026-12-14',
    cohortSha256: '1'.repeat(64),
    attestation: 'created',
    startedAt: '2026-12-14T00:00:00.000Z',
    finishedAt: '2026-12-14T00:00:01.000Z',
    input: { workspaces: 0, users: 2, memberships: 0 },
    counts: { organizations: t(), accounts, memberships: t(), installations: t() },
    problems,
    validationErrors: [],
    ...over,
  };
}

test('accounts-receipt: clean top-up (new user created, imported one exists_same), conflicts, password_drift, refusals; counts only', async () => {
  const adb = accountsDb();
  const lines: string[] = [];
  const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), openDb: () => ({ db: adb, driver: 'test', close: () => {} }), env: {} };
  const dir = path.join(tmp, 'acc-receipts');
  fs.mkdirSync(dir, { recursive: true });
  const put = (name: string, r: unknown) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, JSON.stringify(r));
    return f;
  };

  // Clean: the never-linked user is created, the v1.1 one is exists_same. The drift caveat is always shown.
  assert.equal(await main(['accounts-receipt', '--receipt', put('clean.json', coreReceipt())], io), 0);
  let all = lines.join('\n');
  assert.match(all, /DRY RUN, status completed, cohort notivelo-topup-2026-12-14, attestation created/);
  assert.match(all, /input users 2; this database exports 2 now\n/);
  assert.match(all, /accounts: created 1, exists_same 1, conflict 0, failed 0/);
  assert.match(all, /password_drift 0: .*does not compare hashes/);
  assert.match(all, /CLEAN: completed, 0 conflicts, 0 failed/);

  // An email conflict (never overwritten) and a hash conflict (a core that compares hashes): counted by kind.
  lines.length = 0;
  const conflicted = coreReceipt({}, { created: 0, exists_same: 0, conflict: 2, failed: 0 }, [
    { kind: 'account', id: A.plain, code: 'import_conflict' },
    { kind: 'account', id: A.linked, code: 'password_differs' },
  ]);
  assert.equal(await main(['accounts-receipt', '--receipt', put('conflict.json', conflicted)], io), 1);
  all = lines.join('\n');
  assert.match(all, /account conflicts 1 \(already linked 0, never linked 1, not in this export 0\)/);
  assert.match(all, /password_drift 1 \(already linked 1, never linked 0, not in this export 0\)/);
  assert.match(all, /NOT CLEAN/);

  // Refusals with what to do.
  lines.length = 0;
  const refused = coreReceipt({ status: 'refused', refusal: 'cohort_changed', attestation: null }, { created: 0, exists_same: 0, conflict: 0, failed: 0 });
  assert.equal(await main(['accounts-receipt', '--receipt', put('refused.json', refused)], io), 1);
  assert.match(lines.join('\n'), /REFUSED: .*NEW --cohort id/);

  // Another file: wrong format, or a different user count.
  lines.length = 0;
  assert.equal(await main(['accounts-receipt', '--receipt', put('other.json', { format: 'x' })], io), 1);
  assert.equal(await main(['accounts-receipt', '--receipt', put('more.json', coreReceipt({ input: { workspaces: 0, users: 3, memberships: 0 } }))], io), 1);
  all = lines.join('\n');
  assert.match(all, /not a core account import receipt/);
  assert.match(all, /DIFFERENT/);
  assert.equal(await main(['accounts-receipt'], io), 2, '--receipt is required');

  // Two receipts (dry run and real) in one call.
  lines.length = 0;
  assert.equal(await main(['accounts-receipt', '--receipt', path.join(dir, 'clean.json'), '--receipt', put('real.json', coreReceipt({ dryRun: false }))], io), 0);
  assert.equal(lines.filter((l) => l.includes('CLEAN: completed')).length, 2);

  all = lines.join('\n');
  assert.ok(!all.includes('@') && !/Accountname/.test(all) && !Object.values(A).some((id) => all.includes(id)), 'no email, name or id printed');
});

// ───────────── Re-sync after N1 (fresh export while still in local authority) ─────────────
test('re-sync: mapped workspaces keep their class, new ones are classified, promotions merge with keep_higher, load-mapping again and diff = 0', async () => {
  // N1 as done: the plan of today's data imported for real and mapped (the load-mapping test left the mapping).
  freshCore();
  const n1 = buildPlan(db, resolved);
  const n1Dry = await runPlan(n1, opCore(), { dryRun: true });
  const n1Real = await runPlan(n1, opCore(), { dryRun: false, dryRunReceipt: n1Dry });
  loadMapping(db, n1, n1Real, { backupDir: path.join(tmp, 'resync-backups') });

  // Changes since N1 (in local authority).
  const NEW = { team: '11111111-1111-4111-8111-000000000101', aliceSolo: '11111111-1111-4111-8111-000000000102', ginaSolo: '11111111-1111-4111-8111-000000000103' };
  const addWs = db.prepare('INSERT INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)');
  const addM = db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
  const t = '2026-12-14T00:00:00.000Z';
  addWs.run(NEW.team, 'New team', U.bob, t);
  addM.run(NEW.team, U.bob, 'owner', t);
  addM.run(NEW.team, U.gina, 'member', t);
  addWs.run(NEW.aliceSolo, 'Alice newer solo', U.alice, t);
  addM.run(NEW.aliceSolo, U.alice, 'owner', t);
  addWs.run(NEW.ginaSolo, 'Gina notes', U.gina, t);
  addM.run(NEW.ginaSolo, U.gina, 'owner', t);
  const setRole = db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?');
  setRole.run('admin', W.shared, U.bob); // promotion: member → admin
  addM.run(W.a1, U.dave, 'member', t); // someone joined a workspace mapped to a personal org

  try {
    // The mapped personal workspace with a new member: ambiguous, but stays personal (no kept-id team org), and
    // neither override can move a mapped workspace.
    let p = buildPlan(db, resolved);
    assert.deepEqual([ws(p, W.a1).classification, ws(p, W.a1).reason, ws(p, W.a1).effective], ['ambiguous', 'mapped_personal_not_solo', 'personal']);
    assert.equal(ws(p, W.a1).owner_sub, SUB(U.alice));
    assert.ok(!p.ops.some((o) => o.kind === 'org' && o.workspace_id === W.a1), 'no kept-id org call for a mapped personal workspace');
    assert.throws(() => buildPlan(db, { team: [...resolved.team, W.a1] }), /mapped to a personal org/);
    assert.throws(() => buildPlan(db, { ...resolved, personal: [W.a2] }), /already mapped/);
    assert.match(summaryLines(p).join('\n'), /mapped to a personal org, but now has other members/);
    db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(W.a1, U.dave); // the owner's decision

    p = buildPlan(db, resolved);
    const cls = (id: string) => [ws(p, id).classification, ws(p, id).reason];
    assert.deepEqual(cls(W.a1), ['personal', 'mapped_personal']);
    assert.deepEqual(cls(W.a2), ['team', 'mapped_team'], 'a mapped kept-id org stays team even though it is solo');
    assert.deepEqual(cls(W.c1), ['team', 'mapped_team'], 'the N1 --team override is kept by the mapping (passing it again is harmless)');
    assert.deepEqual(cls(NEW.team), ['team', 'shared']);
    assert.deepEqual(cls(NEW.aliceSolo), ['team', 'owner_has_personal']);
    assert.deepEqual(cls(NEW.ginaSolo), ['personal', 'oldest_solo']);

    // Dry run: the promotion is a 409 conflict (core member → plan admin); new team members are dry-run dependent.
    const dry = await runPlan(p, opCore(), { dryRun: true });
    assert.equal(dry.totals.conflicts, 1);
    assert.equal(dry.totals.unknown_account + dry.totals.errors, 0);
    assert.match(summaryLines(p, [{ file: 'dry.json', receipt: dry }]).join('\n'), new RegExp(`workspace ${W.shared}: member → admin\n`));
    // Promotions only: keep_higher (dry run and real run alike).
    const dryK = await runPlan(p, opCore(), { dryRun: true, onConflict: 'keep_higher' });
    assert.equal(dryK.totals.conflicts + dryK.totals.errors + dryK.totals.unknown_account, 0);
    const real = await runPlan(p, opCore(), { dryRun: false, onConflict: 'keep_higher', dryRunReceipt: dryK });
    assert.equal(real.totals.conflicts + real.totals.errors + real.totals.unknown_account, 0);
    assert.equal(state.orgs.get(NEW.team)?.kind, 'team');
    assert.equal(state.members.get(W.shared)!.get(SUB(U.bob))!.org_role, 'admin');

    // load-mapping again: the new workspaces are inserted, everything else unchanged; then diff = 0.
    const r = loadMapping(db, p, real, { backupDir: path.join(tmp, 'resync-backups') });
    assert.deepEqual([r.inserted, r.updated, r.skipped.length, r.unmapped.length], [3, 0, 0, 0]);
    const row = db.prepare('SELECT org_id, kind, mapped_by FROM org_workspaces WHERE workspace_id = ?');
    assert.deepEqual(row.get(NEW.ginaSolo), { org_id: state.personal.get(SUB(U.gina)), kind: 'personal', mapped_by: 'personal_map' });
    assert.deepEqual(row.get(NEW.team), { org_id: NEW.team, kind: 'team', mapped_by: 'kept' });
    const d = await diffAll(db, svcCore());
    assert.equal(d.total_difference, 0, JSON.stringify(d.workspaces.filter((x) => x.difference)));
  } finally {
    db.prepare('DELETE FROM workspace_members WHERE workspace_id IN (?, ?, ?) OR (workspace_id = ? AND user_id = ?)').run(NEW.team, NEW.aliceSolo, NEW.ginaSolo, W.a1, U.dave);
    db.prepare('DELETE FROM org_workspaces WHERE workspace_id IN (?, ?, ?)').run(NEW.team, NEW.aliceSolo, NEW.ginaSolo);
    db.prepare('DELETE FROM workspaces WHERE id IN (?, ?, ?)').run(NEW.team, NEW.aliceSolo, NEW.ginaSolo);
    setRole.run('member', W.shared, U.bob);
  }
});
