// The core's /v1 organizations and memberships reads (Church Platform core-v18-orgs-contract v0.4.1 §3, §14.4), as
// typed calls. docs/design/core-org-authority.md. Every call uses the notivelo-core service token
// (server/identity/serviceToken.ts via core.ts coreApiRequest). Shapes are parsed leniently: unknown fields are
// ignored, unknown enum values are kept as strings and mapped by the caller (contract §8).
import { CoreError, coreApiRequest } from './core.ts';
import { log } from '../log.ts';
import type { Role } from '../../shared/types.ts';

export interface CoreOrg {
  id: string;
  kind: string;
  name: string | null;
  status: string;
  version: number;
  /** The calling app's installation status ('enabled', 'suspended', …), when the answer had one. */
  installation: string | null;
  /** closed_at of a closed org, when the answer had one (the core's full read gains it after core-v1.18; its short form has it). */
  closedAt?: string | null;
}

export interface CoreMember {
  sub: string;
  display_name: string | null;
  status: string;
  org_role: string;
  membership_version: number;
}

/** One row of a delta (§3.4): the latest state of (org, sub); `ended` rows carry `reason`. */
export interface CoreChange {
  org: string;
  sub: string;
  status: string;
  org_role: string;
  membership_version: number;
  reason: string | null;
  display_name: string | null;
}

export interface CoreDeltaPage {
  changes: CoreChange[];
  orgs: { id: string; name: string | null; status: string; version: number }[];
  /** False when the core cut the page's orgs[] at 1000 entries (v0.4); absent (old core) = true unless 1000 entries. */
  orgsComplete: boolean;
  nextCursor: string | null;
  syncToken: string;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ── Role mapping (spec §3.1; owner decision 2026-12-12) ──

const unknownRolesLogged = new Set<string>();

/**
 * Core org_role → Notivelo role: owner → owner, admin → admin, member → member, guest → viewer, anything else →
 * viewer (least privilege, logged once per value). App roles (`roles`) are never read: Notivelo writes `roles: []`.
 */
export function roleFromCore(orgRole: string): Role {
  switch ((orgRole ?? '').toLowerCase()) {
    case 'owner':
      return 'owner';
    case 'admin':
      return 'admin';
    case 'member':
      return 'member';
    case 'guest':
      return 'viewer';
    default: {
      const k = String(orgRole).slice(0, 40);
      if (!unknownRolesLogged.has(k)) {
        unknownRolesLogged.add(k);
        log.warn('unknown core org_role, treated as viewer', { orgRole: k });
      }
      return 'viewer';
    }
  }
}

/** Notivelo role → core org_role (for comparisons and, later, writes). */
export const coreRoleOf = (role: Role): string => (role === 'viewer' ? 'guest' : role);

// ── Reads ──

function parseOrg(r: Record<string, unknown>): CoreOrg | null {
  const id = str(r.id);
  if (!id) return null;
  const inst = r.installation && typeof r.installation === 'object' ? (r.installation as Record<string, unknown>) : null;
  return { id, kind: str(r.kind) ?? 'team', name: str(r.name), status: str(r.status) ?? 'active', version: num(r.version), installation: inst ? str(inst.status) : null, closedAt: isoTime(r.closed_at) };
}

/** A timestamp the core sent, as ISO text; null when absent or unreadable. */
const isoTime = (v: unknown): string | null => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/** GET /v1/orgs/{id} (§3.1). Null on 404 (unknown, not installed or not visible). */
export async function fetchOrg(orgId: string): Promise<CoreOrg | null> {
  const r = await coreApiRequest('GET', `/orgs/${encodeURIComponent(orgId)}`);
  if (r.status === 404) return null;
  if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw new CoreError(`core /orgs returned ${r.status}`, r.status, r.body);
  return parseOrg(r.body as Record<string, unknown>);
}

/**
 * GET /v1/orgs/{id} for a decision that deletes content (the closed-org retention job, server/identity/orgRetention.ts).
 * Unlike fetchOrg nothing is assumed: `status` is what the answer said, or null when it said none (fetchOrg reads a
 * missing status as active). A closed org is answered 200 with status "closed" for an app that was ever installed in
 * it, in full or (once the core purged it) as a short form of id, kind, status and closed_at; closed_at may be missing
 * from the full form. `found: false` is a 404: the org is alive without this app, or unknown; never "closed".
 * The status is trimmed and lower-cased ("Closed" is closed); one outside the statuses the core has (ORG_STATUSES) is
 * no usable answer: `status` is null and the caller neither deletes on it nor stores it. `kind` is lower-cased too.
 * `kind` on the answer itself is what the core said, "personal" or "team", and null when it said none or something
 * else (`org.kind` reads a missing kind as team, as fetchOrg does): the account erasure takes null as unknown.
 * Throws CoreError on anything else (unreachable, 5xx, 401, 403, 429, a body that is not an org).
 */
export const ORG_STATUSES = ['active', 'suspended', 'closing', 'closed'] as const;
export type OrgRecheck = { found: false } | { found: true; status: string | null; kind: 'personal' | 'team' | null; closedAt: string | null; org: CoreOrg };
export async function recheckOrg(orgId: string, opts: { key?: boolean } = {}): Promise<OrgRecheck> {
  const r = await coreApiRequest('GET', `/orgs/${encodeURIComponent(orgId)}`, { key: opts.key });
  if (r.status === 404) return { found: false };
  if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw new CoreError(`core /orgs returned ${r.status}`, r.status, r.body);
  const body = r.body as Record<string, unknown>;
  const org = parseOrg(body);
  if (!org || org.id !== orgId) throw new CoreError('core /orgs answered with another org', r.status, null);
  const said = str(body.status)?.trim().toLowerCase() ?? null;
  const status = said && (ORG_STATUSES as readonly string[]).includes(said) ? said : null;
  const read: CoreOrg = { ...org, kind: org.kind.trim().toLowerCase(), status: status ?? org.status };
  const k = str(body.kind)?.trim().toLowerCase();
  return { found: true, status, kind: k === 'personal' || k === 'team' ? k : null, closedAt: org.closedAt ?? null, org: read };
}

/** GET /v1/orgs/{org}/members/{sub} (§3.5, the point lookup). Null on 404 (not a member, or the org isn't visible). */
export async function fetchMember(orgId: string, sub: string): Promise<(CoreMember & { org_version: number }) | null> {
  const r = await coreApiRequest('GET', `/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(sub)}`);
  if (r.status === 404) return null;
  if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw new CoreError(`core member lookup returned ${r.status}`, r.status, r.body);
  const b = r.body as Record<string, unknown>;
  return {
    sub: str(b.sub) ?? sub,
    display_name: str(b.display_name),
    status: str(b.status) ?? 'active',
    org_role: str(b.org_role) ?? 'guest',
    membership_version: num(b.membership_version),
    org_version: num(b.org_version),
  };
}

/** GET /v1/orgs/{org}/members (§3.3), every page (status=all). Null on 404. */
export async function fetchOrgMembers(orgId: string): Promise<CoreMember[] | null> {
  const out: CoreMember[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10_000; i++) {
    const q = new URLSearchParams({ limit: '500', status: 'all', ...(cursor ? { cursor } : {}) });
    const r = await coreApiRequest('GET', `/orgs/${encodeURIComponent(orgId)}/members?${q}`);
    if (r.status === 404) return null;
    if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw new CoreError(`core /orgs/members returned ${r.status}`, r.status, r.body);
    const b = r.body as { members?: unknown; next_cursor?: unknown };
    for (const m of Array.isArray(b.members) ? (b.members as Record<string, unknown>[]) : []) {
      const sub = str(m.sub);
      if (sub) out.push({ sub, display_name: str(m.display_name), status: str(m.status) ?? 'active', org_role: str(m.org_role) ?? 'guest', membership_version: num(m.membership_version) });
    }
    cursor = str(b.next_cursor);
    if (!cursor) return out;
  }
  throw new CoreError('core /orgs/members: too many pages');
}

/** The delta was refused: the token expired (410) or is not accepted (400). Do a full read from s_0. */
export class SyncTokenExpired extends Error {}

/** GET /v1/memberships?changed_since= (§3.4, §14.4): one page. */
export async function fetchDeltaPage(token: string, cursor: string | null, limit = 1000): Promise<CoreDeltaPage> {
  const q = new URLSearchParams({ changed_since: token, limit: String(limit), ...(cursor ? { cursor } : {}) });
  const r = await coreApiRequest('GET', `/memberships?${q}`);
  if (r.status === 410 || r.status === 400) throw new SyncTokenExpired(`core delta refused the token (${r.status})`);
  if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw new CoreError(`core delta returned ${r.status}`, r.status, r.body);
  const b = r.body as Record<string, unknown>;
  const syncToken = str(b.sync_token);
  if (!syncToken) throw new CoreError('core delta: no sync_token');
  const changes = (Array.isArray(b.changes) ? (b.changes as Record<string, unknown>[]) : []).flatMap((c): CoreChange[] => {
    const org = str(c.org);
    const sub = str(c.sub);
    if (!org || !sub) return [];
    const status = str(c.status) ?? 'active';
    // No role on a live entry: the least one. On an ended entry (those ended by an account erasure carry none):
    // unknown, never guest; orgSync endedRole decides what the mirror records.
    const role = str(c.org_role) ?? (status === 'active' || status === 'suspended' ? 'guest' : 'unknown');
    return [{ org, sub, status, org_role: role, membership_version: num(c.membership_version), reason: str(c.reason), display_name: str(c.display_name) }];
  });
  const orgs = (Array.isArray(b.orgs) ? (b.orgs as Record<string, unknown>[]) : []).flatMap((o) => {
    const id = str(o.id);
    return id ? [{ id, name: str(o.name), status: str(o.status) ?? 'active', version: num(o.version) }] : [];
  });
  const orgsComplete = typeof b.orgs_complete === 'boolean' ? b.orgs_complete : orgs.length < 1000;
  return { changes, orgs, orgsComplete, nextCursor: str(b.next_cursor), syncToken };
}
