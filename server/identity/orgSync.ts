// The sync module: the only code that writes the core-fed caches (docs/design/core-org-authority.md; spec §2, §3).
// Runs only when WORKSPACE_AUTHORITY is shadow or core.
//
//   shadow  fills core_memberships (+ the org cache columns of org_workspaces) and nothing else; local stays the truth.
//   core    also rebuilds workspace_members for every (org, sub) that changed: an active membership of a mapped org with
//           a linked account (users.external_sub) is a member with the mapped role (owner, admin, member, guest →
//           viewer; viewer while the org is closing or closed); anything else ends through applyMembershipEnded.
//           Unmapped visible team orgs with Notivelo installed get a workspace with id = org id (owner decision Q12),
//           never when that id exists as a workspace or the org is in core_ignored_orgs.
//
// Paths: sign-in (?sub=, syncForSignIn), the delta sweep (every 15 min, at start, after app.installed;
// runDeltaSweep), the point lookup on a stale or missing row (ensureFreshMembership, TTL), and the webhook worker
// (webhookInbox.ts) which calls applyChanges / applyOrgUpdate below.
import { newId, now } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withSystemScope, type Db } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import { log } from '../log.ts';
import { publish } from '../events.ts';
import { accessChanged } from '../access.ts';
import { createWorkspace } from '../workspaces.ts';
import { coreAuthority, coreReads, workspaceAuthority } from './authority.ts';
import { CoreError } from './core.ts';
import { SyncTokenExpired, fetchDeltaPage, fetchMember, fetchOrg, fetchOrgMembers, roleFromCore, type CoreChange, type CoreOrg } from './coreDirectory.ts';
import { membershipEndedEffects, removeMembershipRows } from './membershipEnded.ts';
import { alert } from './serviceToken.ts';
import { webhookSecrets } from './webhookSecrets.ts';
import type { Role } from '../../shared/types.ts';

const SYNC = 'core sync';

/** Positive TTL of a workspace_members row in core mode: 5 min once webhooks are configured, else 60 s (spec §3). */
export function positiveTtlMs(): number {
  const v = Number(process.env.CORE_MEMBERSHIP_TTL_S);
  if (Number.isFinite(v) && v > 0) return v * 1000;
  return webhooksConfigured() ? 300_000 : 60_000;
}
export const NEGATIVE_TTL_MS = 60_000;
const webhooksConfigured = () => webhookSecrets().length > 0;

/** Live effects collected inside a transaction and run after it commits. */
interface Effects {
  ended: { ws: string; user: string }[];
  members: Set<string>;
  usersChanged: Set<string>;
  access: boolean;
}
const newEffects = (): Effects => ({ ended: [], members: new Set(), usersChanged: new Set(), access: false });

function runEffects(e: Effects) {
  for (const x of e.ended) membershipEndedEffects(x.ws, x.user);
  for (const ws of e.members) publish({ type: 'members', workspaceId: ws });
  if (e.usersChanged.size) publish({ type: 'workspaces' }, { userIds: [...e.usersChanged] });
  if (e.access) accessChanged();
}

/** The Notivelo role a cached membership gives (null: none). Not active → none; a closing/closed org → viewer at most. */
export function roleForCached(row: { status: string; org_role: string } | undefined, orgStatus: string | null): Role | null {
  if (!row || row.status !== 'active') return null;
  if (orgStatus === 'suspended' || orgStatus === 'not_visible' || orgStatus === 'uninstalled') return null;
  const role = roleFromCore(row.org_role);
  return orgStatus === 'closing' || orgStatus === 'closed' ? 'viewer' : role;
}

/**
 * core mode: make workspace_members agree with the cache for one (org, sub). Inside the caller's transaction; the
 * live effects go to `fx`. No-op for an unmapped org or a sub without a Notivelo account.
 */
async function reconcilePair(tx: Db, org: string, sub: string, ts: string, fx: Effects): Promise<void> {
  const map = await repo.orgMap(tx, org);
  if (!map) return;
  const userId = await repo.userForSub(tx, sub);
  if (!userId) return;
  const row = await repo.membershipRow(tx, sub, org);
  const role = roleForCached(row, map.org_status);
  if (!role && row?.status === 'suspended') {
    // Suspended (account disabled at the core): no access, but nothing else is taken away; lifting it re-adds the row.
    if (await repo.deleteMemberOnly(tx, map.workspace_id, userId)) {
      fx.members.add(map.workspace_id);
      fx.usersChanged.add(userId);
      fx.access = true;
    }
    return;
  }
  if (!role) {
    if (await repo.memberRow(tx, map.workspace_id, userId)) {
      await removeMembershipRows(tx, map.workspace_id, userId);
      fx.ended.push({ ws: map.workspace_id, user: userId });
    }
    return;
  }
  const r = await repo.upsertCoreMember(tx, map.workspace_id, userId, role, org, Number(row!.membership_version), ts);
  if (r !== 'same') {
    fx.members.add(map.workspace_id);
    fx.usersChanged.add(userId);
    if (r === 'changed') fx.access = true;
  }
}

/** core mode: reconcile every cached membership of one org (after an org status change or an auto-create). */
async function reconcileOrg(tx: Db, org: string, ts: string, fx: Effects): Promise<void> {
  const map = await repo.orgMap(tx, org);
  if (!map) return;
  const subs = new Set((await repo.membershipsOfOrg(tx, org)).map((r) => r.sub));
  for (const sub of subs) await reconcilePair(tx, org, sub, ts, fx);
  // Members of the workspace the core doesn't list for this org at all (a full rebuild covers the rest).
  for (const m of await repo.membersOfWorkspace(tx, map.workspace_id)) {
    const sub = await repo.userSub(tx, m.user_id);
    if (sub && subs.has(sub)) continue;
    if (!sub) continue; // unlinked accounts are reported by the cutover check, never removed here
    await removeMembershipRows(tx, map.workspace_id, m.user_id);
    fx.ended.push({ ws: map.workspace_id, user: m.user_id });
  }
}

// ── Applying core data ──

/** Org cache update (delta orgs[], org.updated). core mode: the name goes to workspaces.name; a status change re-caps roles. */
async function applyOrgRow(tx: Db, o: { id: string; name: string | null; status: string; version: number; closedAt?: string | null }, ts: string, fx: Effects, core: boolean): Promise<void> {
  const prev = await repo.applyOrgInfo(tx, o, ts, o.closedAt);
  if (!prev || !core) return;
  if (o.name && (await repo.setWorkspaceName(tx, prev.workspace_id, o.name))) {
    for (const m of await repo.membersOfWorkspace(tx, prev.workspace_id)) fx.usersChanged.add(m.user_id);
  }
  if ((prev.org_status ?? 'active') !== o.status) await reconcileOrg(tx, o.id, ts, fx);
}

/**
 * Apply membership changes (delta page or webhook) and org rows in one transaction; `token` (the delta's, with its last
 * page) is stored in the same transaction. Returns the orgs seen that have no workspace (auto-create candidates).
 */
export async function applyChanges(
  changes: CoreChange[],
  orgs: { id: string; name: string | null; status: string; version: number }[],
  opts: { token?: { value: string; full: boolean }; fresh?: boolean } = {},
): Promise<{ applied: number; unmapped: string[] }> {
  const core = coreAuthority();
  const fx = newEffects();
  const ts = now();
  const out = await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      let applied = 0;
      const unmapped = new Set<string>();
      for (const c of changes) {
        const live = c.status === 'active' || c.status === 'suspended';
        const wrote = live
          ? await repo.storeMembership(tx, { sub: c.sub, org: c.org, status: c.status, org_role: c.org_role, membership_version: c.membership_version, display_name: c.display_name }, ts, !opts.fresh)
          : await endCached(tx, c.sub, c.org, ts, c.membership_version, !opts.fresh, c.org_role);
        if (!wrote) {
          // A repeat: still refresh synced_at so a full read knows it was listed.
          await repo.touchMembership(tx, c.sub, c.org, ts);
          continue;
        }
        applied++;
        const map = await repo.orgMap(tx, c.org);
        // A live membership proves the org is visible again (re-installed after app.uninstalled, or a 404 that passed).
        if (live && map && (map.org_status === 'uninstalled' || map.org_status === 'not_visible')) await repo.setOrgStatus(tx, c.org, 'active', ts);
        if (core) await reconcilePair(tx, c.org, c.sub, ts, fx);
        if (live && !map) unmapped.add(c.org);
      }
      for (const o of orgs) await applyOrgRow(tx, o, ts, fx, core);
      if (opts.token) await repo.storeSyncToken(tx, opts.token.value, ts, opts.token.full);
      return { applied, unmapped: [...unmapped] };
    }),
  );
  runEffects(fx);
  return out;
}

/** The role of an ended membership nobody stated a role for. Never an access role: an ended row gives no access. */
export const UNKNOWN_ROLE = 'unknown';
const CORE_ROLES = new Set(['owner', 'admin', 'member', 'guest']);

/**
 * The role to record for a membership THE CORE SAID ENDED (membership.removed, an ended delta entry). `stated` is the
 * event's own org_role when it carries one (planned for core 1.19.0 on membership.removed, provisional name; ordinary
 * ended delta entries carry it, those ended by an account erasure do not). Without one: in the core only its owner can
 * be a member of a personal org, so for an org mapped as personal here the ended membership was the owner's. Anything
 * else is unknown, never "guest": the account erasure reads the role to decide whose a personal workspace is.
 */
async function endedRole(tx: Db, org: string, stated: unknown): Promise<{ role: string; stated: boolean }> {
  const s = typeof stated === 'string' ? stated.trim().toLowerCase() : '';
  if (CORE_ROLES.has(s)) return { role: s, stated: true };
  return { role: (await repo.orgMap(tx, org))?.kind === 'personal' ? 'owner' : UNKNOWN_ROLE, stated: false };
}

/**
 * Correct the role of an existing row the core says ended. A stated role replaces what is stored. The inferred owner
 * (personal org) only replaces the stand-in "unknown": any other stored role may be one the core stated, and a stated
 * role is never replaced by a guess. (Stand-in rows from before "unknown" existed say guest and stay guest.)
 */
async function noteEndedRole(tx: Db, sub: string, org: string, cur: { org_role: string }, r: { role: string; stated: boolean }): Promise<void> {
  const have = (cur.org_role ?? '').toLowerCase();
  if (r.role === UNKNOWN_ROLE || have === r.role) return;
  if (r.stated || have === UNKNOWN_ROLE) await repo.setMembershipRole(tx, sub, org, r.role);
}

/** End a cached membership (creating an ended row if we never saw it, so its version is remembered). */
async function endCached(tx: Db, sub: string, org: string, ts: string, version: number, newer: boolean, stated: unknown): Promise<boolean> {
  const cur = await repo.membershipRow(tx, sub, org);
  const r = await endedRole(tx, org, stated);
  if (!cur) return repo.storeMembership(tx, { sub, org, status: 'ended', org_role: r.role, membership_version: version }, ts, newer);
  if (newer && Number(cur.membership_version) >= version && version > 0) return false;
  await noteEndedRole(tx, sub, org, cur, r);
  if (cur.status === 'ended' && Number(cur.membership_version) >= version) return false;
  return repo.endMembership(tx, sub, org, ts, version);
}

/**
 * A membership.removed or a 404: end it now, whatever version we hold (removals apply at once).
 * `removed`: the core said a membership ended (membership.removed; `role` is the event's org_role, if any): the row
 * records whose it was (endedRole). Without it (a lookup answered 404: "not a member, or the org is not visible")
 * nothing says there ever was a membership, and a row made here carries the role "unknown".
 */
export async function endNow(sub: string, org: string, version = 0, removed?: { role?: unknown }): Promise<void> {
  const core = coreAuthority();
  const fx = newEffects();
  const ts = now();
  await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      const cur = await repo.membershipRow(tx, sub, org);
      const r = removed ? await endedRole(tx, org, removed.role) : { role: UNKNOWN_ROLE, stated: false };
      if (cur) await noteEndedRole(tx, sub, org, cur, r);
      if (cur && cur.status === 'ended' && Number(cur.membership_version) >= version) {
        if (core) await reconcilePair(tx, org, sub, ts, fx);
        return;
      }
      if (cur) await repo.endMembership(tx, sub, org, ts, version);
      else await repo.storeMembership(tx, { sub, org, status: 'ended', org_role: r.role, membership_version: version }, ts, false);
      if (core) await reconcilePair(tx, org, sub, ts, fx);
    }),
  );
  runEffects(fx);
}

/** org.updated / orgs_complete:false: re-read one org. 404 → not visible: its memberships end, the mapping stays. */
export async function refreshOrg(org: string): Promise<'updated' | 'not_visible' | 'unmapped'> {
  return applyOrgRead(org, await fetchOrg(org));
}

/**
 * Apply one fresh read of an org (`o` null: the core answered 404). Also used by the closed-org retention job for an
 * org the core no longer reports as closed (server/identity/orgRetention.ts).
 *
 * A read older than what is stored (its version is below the stored one) does not replace the status. Our own markers
 * (uninstalled, not_visible) carry no version and are replaced by the core's answer; a read without a version (the
 * core's short form of a purged org) is applied too. A closed org stays closed on a 404: our marker would take it out
 * of the retention job for good, with nobody the wiser; the job itself decides what a 404 means there.
 */
export async function applyOrgRead(org: string, o: CoreOrg | null): Promise<'updated' | 'not_visible' | 'unmapped'> {
  const core = coreAuthority();
  const fx = newEffects();
  const ts = now();
  const r = await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      const cur = await repo.orgMap(tx, org);
      if (!cur) return 'unmapped' as const;
      if (!o) {
        if (cur.org_status !== 'closed') await repo.setOrgStatus(tx, org, 'not_visible', ts);
        for (const m of await repo.membershipsOfOrg(tx, org)) if (m.status !== 'ended') await repo.endMembership(tx, m.sub, org, ts, Number(m.membership_version));
        if (core) await reconcileOrg(tx, org, ts, fx);
        return 'not_visible' as const;
      }
      const before = cur.org_status ?? null;
      await applyOrgRow(tx, { id: o.id, name: o.name, status: o.status, version: o.version, closedAt: o.closedAt }, ts, fx, core);
      const stale = o.version > 0 && cur.org_version !== null && Number(cur.org_version) > o.version;
      if (before !== o.status && !stale) {
        // Our own markers (uninstalled, not_visible) carry no version: the core's answer replaces them.
        await repo.setOrgStatus(tx, org, o.status, ts, o.closedAt);
        if (core) await reconcileOrg(tx, org, ts, fx);
      }
      return 'updated' as const;
    }),
  );
  runEffects(fx);
  return r;
}

/**
 * org.closed: the workspace becomes read-only (Q10): status closed, every role capped to viewer (members were already
 * removed by the core). The retention clock (server/identity/orgRetention.ts) starts at the core's closed_at, or now
 * when the event has none; a repeat keeps the clock, and an event older than what is stored (its org_version is below
 * the stored one: the org was changed again since, e.g. reopened) is ignored.
 */
export async function markOrgClosed(org: string, version: number, closedAt?: string | null): Promise<void> {
  const core = coreAuthority();
  const fx = newEffects();
  const ts = now();
  await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      const map = await repo.orgMap(tx, org);
      if (!map) return;
      if (version > 0 && map.org_version !== null && Number(map.org_version) > version) {
        log.info('org.closed older than the stored org version: ignored', { workspaceId: map.workspace_id });
        return;
      }
      const start = closedAt && !Number.isNaN(Date.parse(closedAt)) ? new Date(closedAt).toISOString() : null;
      await repo.applyOrgInfo(tx, { id: org, name: null, status: 'closed', version }, ts, start);
      await repo.setOrgStatus(tx, org, 'closed', ts, start);
      if (core) await reconcileOrg(tx, org, ts, fx);
    }),
  );
  runEffects(fx);
}

/** app.uninstalled: stop serving the org (every membership ends; data stays by Notivelo's own retention). */
export async function markAppUninstalled(org: string): Promise<void> {
  const core = coreAuthority();
  const fx = newEffects();
  const ts = now();
  await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      for (const m of await repo.membershipsOfOrg(tx, org)) if (m.status !== 'ended') await repo.endMembership(tx, m.sub, org, ts, Number(m.membership_version));
      // A closed org stays closed (see applyOrgRead): 'uninstalled' would take it out of the retention job unnoticed.
      const map = await repo.orgMap(tx, org);
      if (map && map.org_status !== 'closed') await repo.setOrgStatus(tx, org, 'uninstalled', ts);
      if (core) await reconcileOrg(tx, org, ts, fx);
    }),
  );
  runEffects(fx);
}

// ── Auto-create (core mode, owner decision Q12) ──

const notTeam = new Map<string, number>();

/**
 * Create the workspace for an unmapped core org: core mode only; a visible `team` (or church/business) org with
 * Notivelo enabled, not ignored, whose id is not already a workspace (that is a mismatch, logged). The first owner with a
 * Notivelo account becomes the creator (seeded team content); members follow from the cache. Null when skipped.
 */
export async function autoCreateWorkspace(org: string): Promise<string | null> {
  if (!coreAuthority()) return null;
  const skipUntil = notTeam.get(org);
  if (skipUntil && skipUntil > Date.now()) return null;
  const pre = await withSystemScope(SYNC, async (db) => ({
    mapped: !!(await repo.orgMap(db, org)),
    ignored: await repo.orgIgnored(db, org),
    taken: await repo.workspaceIdTaken(db, org),
  }));
  if (pre.mapped || pre.ignored) return null;
  if (pre.taken) {
    await logMismatchRow({ source: 'auto_create', kind: 'workspace_id_taken', workspace_id: org, org_id: org, user_id: null, sub: null, local: 'workspace exists, not mapped', core: 'org visible' });
    return null;
  }
  const o = await fetchOrg(org);
  const kind = (o?.kind ?? '').toLowerCase();
  if (!o || o.status !== 'active' || (o.installation && o.installation !== 'enabled') || kind === 'personal') {
    notTeam.set(org, Date.now() + 3600_000);
    return null;
  }
  const fx = newEffects();
  const ts = now();
  const ws = await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      if ((await repo.orgMap(tx, org)) || (await repo.workspaceIdTaken(tx, org))) return null;
      const members = (await repo.membershipsOfOrg(tx, org)).filter((m) => m.status === 'active');
      const rank = (r: string) => ['owner', 'admin', 'member'].indexOf(r.toLowerCase()) + 1 || 9;
      members.sort((a, b) => rank(a.org_role) - rank(b.org_role));
      let creator: string | null = null;
      for (const m of members) if ((creator = (await repo.userForSub(tx, m.sub)) ?? null)) break;
      if (!creator) return null; // nobody with a Notivelo account yet: retried after the next sweep or sign-in
      const id = await createWorkspace(creator, (o.name || 'Workspace').slice(0, 100), false, tx, org);
      await repo.insertAutoMapping(tx, org, id, 'team', o.name, o.version, o.status, ts);
      // The creator row createWorkspace made is replaced by the core's role in the reconcile.
      await reconcileOrg(tx, org, ts, fx);
      return id;
    }),
  );
  runEffects(fx);
  if (ws) log.info('workspace auto-created for core org', { workspaceId: ws });
  return ws;
}

async function autoCreateAll(candidates: string[]): Promise<void> {
  if (!coreAuthority()) return;
  const more = await withSystemScope(SYNC, (db) => repo.unmappedLiveOrgs(db, 200));
  for (const org of new Set([...candidates, ...more])) {
    try {
      await autoCreateWorkspace(org);
    } catch (err) {
      log.warn('auto-create of a workspace failed', { err: errText(err) });
    }
  }
}

// ── The delta sweep (§3.4, §6.1, §6.2) ──

export interface SweepStatus {
  lastSuccessAt: string | null;
  lastFullAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  running: boolean;
}
const sweep: SweepStatus = { lastSuccessAt: null, lastFullAt: null, consecutiveFailures: 0, lastError: null, running: false };
export const sweepStatus = (): SweepStatus => ({ ...sweep });
let sweepInFlight: Promise<{ changes: number; full: boolean }> | null = null;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * GET /v1/memberships?changed_since=<stored token or s_0>, every page. Each page is one transaction; the token goes with
 * the last page. 410/400 on the token → a full read from s_0, after which cached rows it did not list end. A page with
 * orgs_complete:false → every mapped org is re-read afterwards. Single-flight; no-op in local mode.
 */
export function runDeltaSweep(): Promise<{ changes: number; full: boolean }> {
  if (!coreReads()) return Promise.resolve({ changes: 0, full: false });
  sweepInFlight ??= (async () => {
    sweep.running = true;
    try {
      const r = await sweepOnce();
      sweep.lastSuccessAt = now();
      if (r.full) sweep.lastFullAt = sweep.lastSuccessAt;
      sweep.consecutiveFailures = 0;
      sweep.lastError = null;
      return r;
    } catch (err) {
      sweep.consecutiveFailures++;
      sweep.lastError = errText(err).slice(0, 300);
      log.warn('core delta sweep failed', { err: sweep.lastError, failures: sweep.consecutiveFailures });
      if (sweep.consecutiveFailures === 2) alert('core_sweep_missed', { failures: sweep.consecutiveFailures });
      throw err;
    } finally {
      sweep.running = false;
      sweepInFlight = null;
    }
  })();
  return sweepInFlight;
}

async function sweepOnce(): Promise<{ changes: number; full: boolean }> {
  const stored = await withSystemScope(SYNC, (db) => repo.syncToken(db));
  try {
    return await readDelta(stored?.sync_token ?? 's_0', !stored);
  } catch (err) {
    if (!(err instanceof SyncTokenExpired) || !stored) throw err;
    log.warn('core sync token refused: full read from s_0');
    return readDelta('s_0', true);
  }
}

async function readDelta(token: string, full: boolean): Promise<{ changes: number; full: boolean }> {
  const startedAt = now();
  let cursor: string | null = null;
  let total = 0;
  let complete = true;
  const unmapped = new Set<string>();
  for (let page = 0; page < 100_000; page++) {
    const p = await fetchDeltaPage(token, cursor);
    if (!p.orgsComplete) complete = false;
    const last = !p.nextCursor;
    const r = await applyChanges(p.changes, p.orgs, last ? { token: { value: p.syncToken, full } } : {});
    total += r.applied;
    for (const o of r.unmapped) unmapped.add(o);
    if (last) break;
    cursor = p.nextCursor;
  }
  if (full) await endUnseen(startedAt);
  if (!complete) {
    const orgs = await withSystemScope(SYNC, (db) => repo.mappedOrgIds(db));
    for (const org of orgs) await refreshOrg(org);
  }
  await autoCreateAll([...unmapped]);
  await fillDisplayNames();
  return { changes: total, full };
}

/**
 * Display names for core members without a Notivelo account (member lists, Q13): deltas carry none, so the org's
 * member list (§3.3) is read for mapped orgs that still lack one (at most 20 orgs per sweep). Best effort.
 */
async function fillDisplayNames(maxOrgs = 20): Promise<void> {
  try {
    const orgs = await withSystemScope(SYNC, (db) => repo.orgsMissingDisplayNames(db, maxOrgs));
    for (const org of orgs) {
      const list = await fetchOrgMembers(org);
      if (!list) continue;
      await withSystemScope(SYNC, (db) =>
        inTx(db, async (tx) => {
          for (const m of list) await repo.setDisplayName(tx, m.sub, org, m.display_name ?? '');
        }),
      );
    }
  } catch (err) {
    log.warn('core display names not fetched', { err: errText(err) });
  }
}

/** After a full read: live cached rows it did not list are no longer visible to Notivelo; they end. */
async function endUnseen(before: string): Promise<void> {
  const gone = await withSystemScope(SYNC, (db) => repo.membershipsNotSeenSince(db, before));
  for (const g of gone) await endNow(g.sub, g.org_id);
}

/** Start the 15-minute sweep (CORE_SWEEP_INTERVAL_MS) and run one now. Each tick checks the flag. Returns a stop function. */
export function startDeltaSweep(everyMs = Number(process.env.CORE_SWEEP_INTERVAL_MS) || 15 * 60_000): () => void {
  const tick = () => void runDeltaSweep().catch(() => undefined);
  const first = setTimeout(tick, 2000);
  first.unref();
  const t = setInterval(tick, everyMs);
  t.unref();
  return () => {
    clearTimeout(first);
    clearInterval(t);
  };
}

// ── Sign-in (?sub=) ──

export interface SubMembership {
  org: string;
  org_kind: string;
  org_name: string | null;
  status: string;
  org_role: string;
  membership_version: number;
  app_installation: string;
}

/**
 * shadow/core: store what GET /v1/memberships?sub= said (§3.2 reconcile rule: every cached membership of `sub` not
 * listed as active with Notivelo enabled ends) and, in core mode, rebuild the user's workspace_members from it and
 * auto-create workspaces for unmapped team orgs. Then the accept-pending seam.
 */
export async function applySubMemberships(sub: string, userId: string | null, memberships: SubMembership[]): Promise<{ added: string[]; removed: string[] }> {
  const core = coreAuthority();
  const fx = newEffects();
  const ts = now();
  const live = memberships.filter((m) => (m.status === 'active' || m.status === 'suspended') && m.app_installation === 'enabled');
  const candidates: string[] = [];
  const found: { personal: SubMembership | null } = { personal: null };
  await withSystemScope(SYNC, (db) =>
    inTx(db, async (tx) => {
      const listed = new Set<string>();
      for (const m of live) {
        listed.add(m.org);
        await repo.storeMembership(tx, { sub, org: m.org, status: m.status, org_role: m.org_role, membership_version: m.membership_version, org_kind: m.org_kind, org_name: m.org_name }, ts, false);
        if (!(await repo.orgMap(tx, m.org)) && m.status === 'active') {
          if (m.org_kind !== 'personal') candidates.push(m.org);
          else if (m.org_role === 'owner') found.personal = m;
        }
      }
      for (const r of await repo.membershipsOfSub(tx, sub)) if (!listed.has(r.org_id) && r.status !== 'ended') await repo.endMembership(tx, sub, r.org_id, ts, Number(r.membership_version));
      if (!core || !userId) return;
      for (const r of await repo.membershipsOfSub(tx, sub)) await reconcilePair(tx, r.org_id, sub, ts, fx);
    }),
  );
  runEffects(fx);
  if (core && userId) {
    await autoCreateAll(candidates);
    if (found.personal) await ensurePersonalWorkspace(found.personal, userId, sub).catch((err) => log.warn('personal workspace not created', { err: errText(err) }));
    await acceptPendingInvitationsSeam(userId, sub);
  }
  return { added: [...fx.members], removed: fx.ended.map((e) => e.ws) };
}

/**
 * After a core-mode ?sub= reconcile (sign-in, the native link, a re-sync after accept-pending): hand out the Notivelo-only
 * extras (teams, notebooks) of core invitations addressed to the user's email for workspaces they now belong to (Q4,
 * core_invite_grants). The accept-pending call itself needs the user-bound token, so the web sign-in makes it
 * (server/identity/routes.ts afterCoreSignIn); the core also auto-accepts at sign-in (core-v1.10, Q5). Never throws.
 */
export async function acceptPendingInvitationsSeam(userId: string, _sub: string): Promise<void> {
  try {
    const { applyInviteGrantsFor } = await import('./writeThrough.ts');
    await applyInviteGrantsFor(userId);
  } catch (err) {
    log.warn('invite extras not applied', { err: errText(err) });
  }
}

/**
 * Personal workspace in core mode (spec §1 "Personal"): the account's personal org (org_kind personal in ?sub=, the user
 * its owner) has no org_workspaces row and is not in core_ignored_orgs → a workspace with id = the org id, personal
 * seed content, org_workspaces kind personal (mapped_by personal_new). This holds whatever else the user owns: a user
 * whose only solo workspace was imported as a team (an N1 override) still gets one for their minted personal org.
 * Never for an ignored org; an id already taken by an unmapped workspace is logged as a mismatch and skipped.
 * Single-flight per user (concurrent sign-ins, the native link), and the create itself re-checks the mapping.
 */
const personalFlights = new Map<string, Promise<string | null>>();
export function ensurePersonalWorkspace(m: SubMembership, userId: string, sub: string): Promise<string | null> {
  if (!coreAuthority()) return Promise.resolve(null);
  let p = personalFlights.get(userId);
  if (!p) {
    p = ensurePersonalOnce(m, userId, sub).finally(() => personalFlights.delete(userId));
    personalFlights.set(userId, p);
  }
  return p;
}

async function ensurePersonalOnce(m: SubMembership, userId: string, sub: string): Promise<string | null> {
  const pre = await withSystemScope(SYNC, async (db) => ({
    mapped: !!(await repo.orgMap(db, m.org)),
    ignored: await repo.orgIgnored(db, m.org),
    taken: await repo.workspaceIdTaken(db, m.org),
  }));
  if (pre.mapped || pre.ignored) return null;
  if (pre.taken) {
    await logMismatchRow({ source: 'personal_create', kind: 'workspace_id_taken', workspace_id: m.org, org_id: m.org, user_id: userId, sub, local: 'workspace exists, not mapped', core: 'personal org' });
    return null;
  }
  const name = await withSystemScope(SYNC, async (db) => (await repo.userName(db, userId)) ?? '');
  const label = `${(name.split(' ')[0] || 'My').slice(0, 80)}'s Space`;
  const { createMappedWorkspace } = await import('./writeThrough.ts');
  const id = await createMappedWorkspace({ id: m.org, name: m.org_name, status: 'active', version: 0 }, userId, sub, label, 'personal');
  // The owner membership with its real version.
  await applyChanges([{ org: m.org, sub, status: m.status, org_role: m.org_role, membership_version: m.membership_version, reason: null, display_name: null }], [], { fresh: true });
  return id;
}

// ── Point lookup with TTL (§3.5) ──

const lookups = new Map<string, Promise<void>>();
const negative = new Map<string, number>();

/** Tests: forget negative-cache entries and in-flight lookups. */
export function resetLookupCache() {
  lookups.clear();
  negative.clear();
  notTeam.clear();
}

/**
 * core mode: before using a workspace_members row, make sure it is fresh. A row older than the positive TTL, a missing
 * row (not within the 60 s negative cache) or `force` (sensitive actions) triggers one §3.5 lookup per (org, sub),
 * shared by concurrent callers. 200 → stored and applied; 404 → the membership ends now and is negative-cached.
 * A core outage keeps the current state (existing access continues, ADR-063; nothing new is granted).
 */
export async function ensureFreshMembership(workspaceId: string, userId: string, force = false): Promise<void> {
  if (workspaceAuthority() !== 'core') return;
  const st = await withSystemScope(SYNC, async (db) => {
    const map = await repo.orgMapOfWorkspace(db, workspaceId);
    if (!map) return null;
    const sub = await repo.userSub(db, userId);
    if (!sub) return null;
    return { org: map.org_id, sub, row: await repo.memberRow(db, workspaceId, userId) };
  });
  if (!st) return;
  const key = `${st.org}|${st.sub}`;
  if (!force) {
    if (st.row?.synced_at && Date.now() - Date.parse(st.row.synced_at) < positiveTtlMs()) return;
    if (!st.row && (negative.get(key) ?? 0) > Date.now()) return;
  }
  let p = lookups.get(key);
  if (!p) {
    p = (async () => {
      try {
        const m = await fetchMember(st.org, st.sub);
        if (!m) {
          negative.set(key, Date.now() + NEGATIVE_TTL_MS);
          await endNow(st.sub, st.org);
          return;
        }
        negative.delete(key);
        await applyChanges([{ org: st.org, sub: st.sub, status: m.status, org_role: m.org_role, membership_version: m.membership_version, reason: null, display_name: m.display_name }], [], { fresh: true });
        // Same version as stored: nothing was rewritten, but the row is confirmed fresh.
        await withSystemScope(SYNC, (db) => repo.touchMember(db, workspaceId, userId, now()));
      } catch (err) {
        log.warn('core point lookup failed; keeping the cached membership', { err: errText(err), status: err instanceof CoreError ? err.status : undefined });
      } finally {
        lookups.delete(key);
      }
    })();
    lookups.set(key, p);
  }
  await p;
}

// ── Mismatch log (shared with shadow.ts) ──

export async function logMismatchRow(m: repo.Mismatch): Promise<boolean> {
  return withSystemScope(SYNC, (db) => repo.logMismatch(db, newId(), m, now()));
}
