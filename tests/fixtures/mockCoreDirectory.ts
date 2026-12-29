// The core's /v1 organizations and memberships API (Church Platform core-v18-orgs-contract v0.4.1 §3, §4, §14) for
// tests/fixtures/mockCore.ts. In memory; for tests only. Covers:
//   reads   GET /v1/orgs/{id}, /v1/orgs/{id}/members (paged, status=all), /v1/orgs/{id}/members/{sub} (§3.5),
//           /v1/memberships?changed_since= (deltas: pages, one sync_token per listing, orgs[] with a cap and
//           orgs_complete, ended rows with reason, 410 sync_token_expired, 400 on a malformed token)
//   writes  POST /v1/orgs, PATCH /v1/orgs/{id}, POST|GET /v1/orgs/{id}/invitations, DELETE …/invitations/{id},
//           PATCH|DELETE /v1/orgs/{id}/members/{sub}, DELETE …/members/me, with Idempotency-Key (required, 24 h
//           replay, Idempotent-Replayed, 422 idempotency_key_reused) and If-Match (428 missing, 412 stale)
//   the §4.1 matrix (owners only for admin/owner changes), last_owner, personal_org.
import crypto from 'node:crypto';
import type http from 'node:http';

export interface DirOrg {
  id: string;
  kind: 'team' | 'personal' | 'church' | 'business' | string;
  name: string;
  status: 'active' | 'suspended' | 'closing' | 'closed' | string;
  version: number;
  installed: boolean;
  /** Change sequence of the org row's last write (rename, status, install). */
  seq: number;
  /** Sent as closed_at in the org read when set (core-v1.18's full read of a closed org has none). */
  closed_at?: string | null;
}

export interface DirMember {
  org: string;
  sub: string;
  status: 'active' | 'suspended' | 'ended' | string;
  org_role: string;
  version: number;
  display_name: string | null;
  reason: string | null;
  seq: number;
  joined_at: string;
}

interface Invitation {
  id: string;
  org: string;
  email: string;
  org_role: string;
  status: 'pending' | 'revoked' | 'accepted';
  expires_at: string;
  created_at: string;
}

export interface Caller {
  clientId: string;
  sub: string;
  scopes: string[];
  /** A user-bound token (sub = an account). */
  user: boolean;
}

const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  res.writeHead(status, { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json', 'cache-control': 'no-store', ...headers }).end(body === undefined ? undefined : JSON.stringify(body));
const problem = (res: http.ServerResponse, status: number, code: string, extra: Record<string, unknown> = {}) => json(res, status, { type: `https://core.test/problems/${code}`, title: code, status, code, request_id: `req_${crypto.randomBytes(6).toString('hex')}`, ...extra });

export function createDirectory(opts: { emailOf?: (sub: string) => string | null } = {}) {
  let seq = 0;
  const orgs = new Map<string, DirOrg>();
  const members = new Map<string, DirMember>();
  const invitations = new Map<string, Invitation>();
  const idem = new Map<string, { hash: string; status: number; body: unknown }>();
  const key = (org: string, sub: string) => `${org}|${sub}`;
  const state = {
    /** Tokens older than this sequence answer 410 (the retention purge; s_0 never expires). */
    minToken: 0,
    /** orgs[] cap per delta page (contract: 1000). */
    orgsCap: 1000,
    /** Send orgs_complete (core-v1.9). False: the old core-v1.8 shape without the field. */
    sendOrgsComplete: true,
    /** Every /v1 path answers 404 (the core's API switched off). */
    apiOff: false,
    /** Answer every write (POST/PATCH/DELETE) with this status (e.g. 503), without doing it. 0 = off. */
    failWrites: 0,
    /** Every write seen (method path), for tests. */
    writes: [] as string[],
    /** Answer GET /v1/orgs/{id} with this status (e.g. 503) for every org. 0 = off. */
    failOrgReads: 0,
    /** GET /v1/orgs/{id} per org id: this status and body instead of the directory's (a purged org's short form, a body without a status, …). */
    orgReads: new Map<string, { status: number; body: unknown }>(),
    /** How often GET /v1/orgs/{id} was asked, per org id. */
    orgReadCount: new Map<string, number>(),
  };

  function upsertOrg(o: Partial<DirOrg> & { id: string }): DirOrg {
    const cur = orgs.get(o.id);
    const next: DirOrg = {
      kind: 'team',
      name: 'Org',
      status: 'active',
      installed: true,
      ...(cur ?? {}),
      ...o,
      version: (cur?.version ?? 0) + 1,
      seq: ++seq,
    };
    orgs.set(o.id, next);
    return next;
  }

  /** Set (org, sub)'s membership: active/suspended with a role, or ended (with a reason). Bumps the version. */
  function setMember(org: string, sub: string, m: { status?: string; org_role?: string; display_name?: string | null; reason?: string | null }): DirMember {
    const cur = members.get(key(org, sub));
    const next: DirMember = {
      org,
      sub,
      status: m.status ?? 'active',
      org_role: m.org_role ?? cur?.org_role ?? 'member',
      display_name: m.display_name !== undefined ? m.display_name : (cur?.display_name ?? null),
      reason: m.status === 'ended' ? (m.reason ?? 'removed') : null,
      version: (cur?.version ?? 0) + 1,
      seq: ++seq,
      joined_at: cur?.joined_at ?? new Date().toISOString(),
    };
    members.set(key(org, sub), next);
    return next;
  }

  const endMember = (org: string, sub: string, reason = 'removed') => setMember(org, sub, { status: 'ended', reason });

  /** The app is disabled in the org: every member ends (app_disabled), the org disappears from reads. */
  function uninstall(org: string) {
    for (const m of members.values()) if (m.org === org && m.status !== 'ended') endMember(org, m.sub, 'app_disabled');
    const o = orgs.get(org)!;
    orgs.set(org, { ...o, installed: false, seq: ++seq });
  }

  /** Re-enable: every member of the org shows up again in the next delta (current state). */
  function install(org: string) {
    const o = orgs.get(org)!;
    orgs.set(org, { ...o, installed: true, seq: ++seq });
    for (const m of members.values()) if (m.org === org) members.set(key(org, m.sub), { ...m, seq: ++seq });
  }

  const visible = (org: string) => {
    const o = orgs.get(org);
    return o && o.installed ? o : null;
  };
  const orgJson = (o: DirOrg) => ({
    id: o.id,
    kind: o.kind,
    name: o.name,
    status: o.status,
    version: o.version,
    ...(o.closed_at ? { closed_at: o.closed_at } : {}),
    installation: { app: 'notivelo', status: 'enabled', plan: 'free' },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: new Date().toISOString(),
  });
  const memberJson = (m: DirMember) => ({ sub: m.sub, display_name: m.display_name, status: m.status, org_role: m.org_role, roles: [], membership_version: m.version, joined_at: m.joined_at });

  /** ?sub= rows for a sub (§3.2), from the directory. */
  function membershipsOf(sub: string) {
    return [...members.values()]
      .filter((m) => m.sub === sub && (m.status === 'active' || m.status === 'suspended') && visible(m.org))
      .map((m) => {
        const o = orgs.get(m.org)!;
        return { org: m.org, org_kind: o.kind, org_name: o.name, org_version: o.version, status: m.status, org_role: m.org_role, roles: [], membership_version: m.version, app_installation: 'enabled' };
      });
  }
  const hasSub = (sub: string) => [...members.values()].some((m) => m.sub === sub);

  // ── Deltas ──

  const parseToken = (t: string): number | null => {
    const m = /^s_(\d+)$/.exec(t);
    return m ? Number(m[1]) : null;
  };
  const encodeCursor = (c: { snap: number; since: number; off: number }) => Buffer.from(JSON.stringify(c)).toString('base64url');
  const decodeCursor = (c: string) => {
    try {
      return JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as { snap: number; since: number; off: number };
    } catch {
      return null;
    }
  };

  function delta(res: http.ServerResponse, url: URL) {
    const since = parseToken(url.searchParams.get('changed_since') ?? '');
    if (since === null) return problem(res, 400, 'invalid_request');
    if (since !== 0 && since < state.minToken) return problem(res, 410, 'sync_token_expired');
    const limit = Math.min(Number(url.searchParams.get('limit')) || 500, 1000);
    const rawCursor = url.searchParams.get('cursor');
    const cur = rawCursor ? decodeCursor(rawCursor) : { snap: seq, since, off: 0 };
    if (!cur || cur.since !== since) return problem(res, 400, 'invalid_request');
    const all = [...members.values()].filter((m) => m.seq > since && m.seq <= cur.snap && orgs.has(m.org)).sort((a, b) => a.seq - b.seq);
    const page = all.slice(cur.off, cur.off + limit);
    const named = new Set(page.map((m) => m.org));
    if (!rawCursor) for (const o of orgs.values()) if (o.installed && o.seq > since && o.seq <= cur.snap) named.add(o.id);
    const list = [...named].map((id) => orgs.get(id)!).filter((o) => o.installed).sort((a, b) => (a.id < b.id ? -1 : 1));
    const cut = list.length > state.orgsCap;
    const next = cur.off + limit < all.length ? encodeCursor({ ...cur, off: cur.off + limit }) : null;
    return json(res, 200, {
      changes: page.map((m) => ({ org: m.org, sub: m.sub, status: m.status, org_role: m.org_role, roles: [], membership_version: m.version, ...(m.reason ? { reason: m.reason } : {}) })),
      orgs: list.slice(0, state.orgsCap).map((o) => ({ id: o.id, name: o.name, status: o.status, version: o.version })),
      ...(state.sendOrgsComplete ? { orgs_complete: !cut } : {}),
      next_cursor: next,
      sync_token: `s_${cur.snap}`,
    });
  }

  // ── Writes ──

  async function readBody(req: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }

  const roleOf = (org: string, sub: string) => {
    const m = members.get(key(org, sub));
    return m && m.status === 'active' ? m.org_role : null;
  };
  const activeOwners = (org: string) => [...members.values()].filter((m) => m.org === org && m.status === 'active' && m.org_role === 'owner').length;

  function ifMatch(req: http.IncomingMessage, res: http.ServerResponse, current: number): boolean {
    const h = req.headers['if-match'];
    if (!h) {
      problem(res, 428, 'precondition_required');
      return false;
    }
    if (String(h).replace(/"/g, '') !== String(current)) {
      problem(res, 412, 'version_conflict', { current_version: current });
      return false;
    }
    return true;
  }

  /** The write itself (after the idempotency check). */
  function write(req: http.IncomingMessage, res: http.ServerResponse, url: URL, caller: Caller, body: Record<string, unknown>) {
    const p = url.pathname;
    if (req.method === 'POST' && p === '/v1/orgs') {
      if (!caller.user && !caller.scopes.includes('core:orgs.write')) return problem(res, 403, 'insufficient_scope');
      if ('id' in body) return problem(res, 422, 'validation_failed', { errors: [{ path: '/id', code: 'not_allowed' }] });
      const owner = caller.user ? caller.sub : String(body.owner_sub ?? '');
      if (!owner) return problem(res, 422, 'unknown_account');
      const o = upsertOrg({ id: crypto.randomUUID(), kind: String(body.kind ?? 'team'), name: String(body.name ?? 'Org') });
      setMember(o.id, owner, { org_role: 'owner' });
      return json(res, 201, orgJson(o), { location: `/v1/orgs/${o.id}` });
    }
    if (!caller.user) return problem(res, 403, 'insufficient_scope');
    let m = /^\/v1\/orgs\/([^/]+)$/.exec(p);
    if (m && req.method === 'PATCH') {
      const o = visible(m[1]);
      const mine = o && roleOf(o.id, caller.sub);
      if (!o || !mine) return problem(res, 404, 'not_found');
      if (mine !== 'owner' && mine !== 'admin') return problem(res, 403, 'forbidden_role');
      if (!ifMatch(req, res, o.version)) return;
      return json(res, 200, orgJson(upsertOrg({ id: o.id, name: String(body.name ?? o.name) })));
    }
    m = /^\/v1\/orgs\/([^/]+)\/invitations(?:\/([^/]+))?$/.exec(p);
    if (m) {
      const o = visible(m[1]);
      const mine = o && roleOf(o.id, caller.sub);
      if (!o || !mine) return problem(res, 404, 'not_found');
      if (mine !== 'owner' && mine !== 'admin') return problem(res, 403, 'forbidden_role');
      if (o.kind === 'personal') return problem(res, 409, 'personal_org');
      if (req.method === 'POST' && !m[2]) {
        const role = String(body.org_role ?? 'member');
        if (role === 'admin' && mine !== 'owner') return problem(res, 403, 'forbidden_role');
        const inv: Invitation = { id: crypto.randomUUID(), org: o.id, email: String(body.email ?? ''), org_role: role, status: 'pending', expires_at: new Date(Date.now() + 14 * 864e5).toISOString(), created_at: new Date().toISOString() };
        for (const x of invitations.values()) if (x.org === o.id && x.email === inv.email && x.status === 'pending') x.status = 'revoked';
        invitations.set(inv.id, inv);
        return json(res, 201, { id: inv.id, status: inv.status, email: inv.email, org_role: inv.org_role, roles: [], expires_at: inv.expires_at, created_at: inv.created_at });
      }
      if (req.method === 'DELETE' && m[2]) {
        const inv = invitations.get(m[2]);
        if (inv && inv.org === o.id && inv.status === 'pending') inv.status = 'revoked';
        return json(res, 204, undefined);
      }
    }
    m = /^\/v1\/orgs\/([^/]+)\/transfer-ownership$/.exec(p);
    if (m && req.method === 'POST') {
      const o = visible(m[1]);
      const mine = o && roleOf(o.id, caller.sub);
      if (!o || !mine) return problem(res, 404, 'not_found');
      if (mine !== 'owner') return problem(res, 403, 'forbidden_role');
      const to = String(body.to_sub ?? '');
      if (!roleOf(o.id, to)) return problem(res, 422, 'validation_failed', { errors: [{ path: '/to_sub', code: 'not_a_member' }] });
      const keepAs = String(body.keep_as ?? 'admin');
      setMember(o.id, to, { org_role: 'owner' });
      setMember(o.id, caller.sub, { org_role: keepAs });
      return json(res, 200, { org: o.id, owner: to, keep_as: keepAs });
    }
    if (req.method === 'POST' && p === '/v1/invitations/accept-pending') {
      const email = opts.emailOf?.(caller.sub)?.toLowerCase() ?? null;
      const joined: unknown[] = [];
      for (const inv of invitations.values()) {
        if (inv.status !== 'pending' || !email || inv.email.toLowerCase() !== email || Date.parse(inv.expires_at) < Date.now()) continue;
        const o = orgs.get(inv.org);
        if (!o || o.status !== 'active' || o.kind === 'personal') continue;
        if (roleOf(o.id, caller.sub)) continue;
        const mm = setMember(o.id, caller.sub, { org_role: inv.org_role });
        inv.status = 'accepted';
        joined.push({ org: o.id, org_kind: o.kind, org_name: o.name, org_version: o.version, status: 'active', org_role: mm.org_role, roles: [], membership_version: mm.version, app_installation: o.installed ? 'enabled' : 'not_installed', invitation: inv.id });
      }
      return json(res, 200, { joined });
    }
    m = /^\/v1\/orgs\/([^/]+)\/members\/([^/]+)$/.exec(p);
    if (m) {
      const o = visible(m[1]);
      const mine = o && roleOf(o.id, caller.sub);
      if (!o || !mine) return problem(res, 404, 'not_found');
      const target = m[2] === 'me' ? caller.sub : m[2];
      const t = members.get(key(o.id, target));
      if (!t || t.status !== 'active') return problem(res, 404, 'not_found');
      const self = target === caller.sub;
      if (req.method === 'PATCH') {
        const role = String(body.org_role ?? t.org_role);
        if (o.kind === 'personal') return problem(res, 409, 'personal_org');
        const elevated = (r: string) => r === 'admin' || r === 'owner';
        if (mine !== 'owner' && (elevated(role) || elevated(t.org_role))) return problem(res, 403, 'forbidden_role');
        if (mine !== 'owner' && mine !== 'admin') return problem(res, 403, 'forbidden_role');
        if (!ifMatch(req, res, t.version)) return;
        if (t.org_role === 'owner' && role !== 'owner' && activeOwners(o.id) === 1) return problem(res, 409, 'last_owner');
        return json(res, 200, memberJson(setMember(o.id, target, { org_role: role })));
      }
      if (req.method === 'DELETE') {
        if (o.kind === 'personal' && self) return problem(res, 409, 'personal_org');
        if (!self) {
          if (mine !== 'owner' && mine !== 'admin') return problem(res, 403, 'forbidden_role');
          if ((t.org_role === 'admin' || t.org_role === 'owner') && mine !== 'owner') return problem(res, 403, 'forbidden_role');
        }
        if (!ifMatch(req, res, t.version)) return;
        if (t.org_role === 'owner' && activeOwners(o.id) === 1) return problem(res, 409, 'last_owner');
        endMember(o.id, target, self ? 'left' : 'removed');
        return json(res, 204, undefined);
      }
    }
    return problem(res, 404, 'not_found');
  }

  /** Idempotency-Key on every POST/PATCH/DELETE (§14.3): required; a repeat replays; reuse with another request is 422. */
  async function handleWrite(req: http.IncomingMessage, res: http.ServerResponse, url: URL, caller: Caller) {
    const raw = await readBody(req);
    const k = req.headers['idempotency-key'];
    if (typeof k !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(k)) return problem(res, 400, 'invalid_request', { detail: 'Idempotency-Key is required' });
    const hash = crypto.createHash('sha256').update(`${req.method} ${url.pathname}\n${raw}`).digest('hex');
    const store = `${caller.clientId}|${caller.sub}|${k}`;
    const prev = idem.get(store);
    if (prev) {
      if (prev.hash !== hash) return problem(res, 422, 'idempotency_key_reused');
      return json(res, prev.status, prev.body, { 'idempotent-replayed': 'true' });
    }
    let body: Record<string, unknown> = {};
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      return problem(res, 400, 'invalid_request');
    }
    // Capture what write() answers, to replay it.
    const origWriteHead = res.writeHead.bind(res);
    let status = 0;
    let captured: unknown;
    (res as unknown as { writeHead: (s: number, h?: unknown) => http.ServerResponse }).writeHead = (s: number, h?: unknown) => {
      status = s;
      return origWriteHead(s, h as http.OutgoingHttpHeaders);
    };
    const origEnd = res.end.bind(res);
    (res as unknown as { end: (b?: unknown) => http.ServerResponse }).end = (b?: unknown) => {
      captured = typeof b === 'string' && b ? JSON.parse(b) : undefined;
      if (status < 500) idem.set(store, { hash, status, body: captured });
      return origEnd(b as string);
    };
    write(req, res, url, caller, body);
  }

  /** Handle a /v1 path this module owns. False: not ours (the caller answers). */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, caller: Caller): Promise<boolean> {
    const p = url.pathname;
    const owned = p === '/v1/orgs' || p.startsWith('/v1/orgs/') || p === '/v1/invitations/accept-pending' || (p === '/v1/memberships' && url.searchParams.has('changed_since'));
    if (!owned && !state.apiOff) return false;
    if (state.apiOff) {
      problem(res, 404, 'not_found');
      return true;
    }
    const isWrite = req.method !== 'GET';
    if (isWrite && (p === '/v1/orgs' || p.startsWith('/v1/orgs/') || p === '/v1/invitations/accept-pending')) {
      state.writes.push(`${req.method} ${p}`);
      if (state.failWrites) {
        problem(res, state.failWrites, state.failWrites === 429 ? 'rate_limited' : 'unavailable', state.failWrites === 429 ? { retry_after: 7 } : {});
        return true;
      }
      if (p === '/v1/invitations/accept-pending' && !req.headers['idempotency-key']) req.headers['idempotency-key'] = `auto:${crypto.randomUUID()}`; // optional there (§15.2)
      await handleWrite(req, res, url, caller);
      return true;
    }
    // GET …/invitations takes the user token (owner/admin; §14.3).
    const invList = /^\/v1\/orgs\/([^/]+)\/invitations$/.exec(p);
    if (invList && caller.user) {
      const o = visible(invList[1]);
      const mine = o && roleOf(o.id, caller.sub);
      if (!o || !mine) problem(res, 404, 'not_found');
      else if (mine !== 'owner' && mine !== 'admin') problem(res, 403, 'forbidden_role');
      else
        json(res, 200, {
          org: o.id,
          invitations: [...invitations.values()]
            .filter((i) => i.org === o.id && i.status === 'pending')
            .map((i) => ({ id: i.id, status: i.status, email: i.email, org_role: i.org_role, roles: [], expires_at: i.expires_at, created_at: i.created_at })),
        });
      return true;
    }
    if (caller.user) {
      problem(res, 401, 'invalid_token');
      return true;
    }
    const need = (s: string) => {
      if (caller.scopes.includes(s)) return true;
      problem(res, 403, 'insufficient_scope');
      return false;
    };
    if (p === '/v1/memberships' && url.searchParams.has('changed_since')) {
      if (need('core:members.read')) delta(res, url);
      return true;
    }
    let m = /^\/v1\/orgs\/([^/]+)$/.exec(p);
    if (m) {
      if (!need('core:orgs.read')) return true;
      state.orgReadCount.set(m[1], (state.orgReadCount.get(m[1]) ?? 0) + 1);
      const fixed = state.orgReads.get(m[1]);
      const o = visible(m[1]);
      if (state.failOrgReads) problem(res, state.failOrgReads, 'unavailable');
      else if (fixed) json(res, fixed.status, fixed.body);
      else if (!o) problem(res, 404, 'not_found');
      else json(res, 200, orgJson(o));
      return true;
    }
    m = /^\/v1\/orgs\/([^/]+)\/members\/([^/]+)$/.exec(p);
    if (m) {
      if (!need('core:orgs.read')) return true;
      const o = visible(m[1]);
      const mm = o && members.get(key(o.id, m[2]));
      if (!o || !mm || (mm.status !== 'active' && mm.status !== 'suspended')) problem(res, 404, 'not_found');
      else json(res, 200, { ...memberJson(mm), org_version: o.version });
      return true;
    }
    m = /^\/v1\/orgs\/([^/]+)\/members$/.exec(p);
    if (m) {
      if (!need('core:members.read')) return true;
      const o = visible(m[1]);
      if (!o) {
        problem(res, 404, 'not_found');
        return true;
      }
      const statusAll = url.searchParams.get('status') === 'all';
      const list = [...members.values()].filter((x) => x.org === o.id && (x.status === 'active' || (statusAll && x.status === 'suspended'))).sort((a, b) => (a.sub < b.sub ? -1 : 1));
      const limit = Math.min(Number(url.searchParams.get('limit')) || 100, 500);
      const off = Number(url.searchParams.get('cursor') ?? 0) || 0;
      const page = list.slice(off, off + limit);
      json(res, 200, { org: o.id, org_version: o.version, members: page.map(memberJson), ...(off + limit < list.length ? { next_cursor: String(off + limit) } : {}), sync_token: `s_${seq}` });
      return true;
    }
    return false;
  }

  return { state, orgs, members, invitations, upsertOrg, setMember, endMember, uninstall, install, membershipsOf, hasSub, handle, currentToken: () => `s_${seq}` };
}

export type Directory = ReturnType<typeof createDirectory>;
