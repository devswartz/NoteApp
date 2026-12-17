// Cutover helpers for the core org authority (spec §7 N1-N3; docs/design/core-org-authority.md). Every output is
// counts and workspace ids only: no emails, names or subs.
//
//   fullDiff()        local workspace_members vs the core's member lists (GET /v1/orgs/{org}/members, §3.3), live.
//                     Usable before the N1 import (team workspaces keep their id as org id) and before cutover.
//   snapshotPreCore() copy workspace_members into workspace_members_pre_core (the frozen rollback copy).
//   rebuildCheck()    rebuild workspace_members from core_memberships x org_workspaces x users.external_sub and diff
//                     it with the snapshot; `apply` really truncates and rebuilds (mapped workspaces only).
import { now } from '../db.ts';
import { all, first, inTx, run, value } from '../platform/db/index.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';
import { fetchOrgMembers, roleFromCore } from './coreDirectory.ts';
import { logMismatchRow, roleForCached } from './orgSync.ts';
import type { Role } from '../../shared/types.ts';

const SCOPE = 'core cutover';

export interface WorkspaceDiff {
  workspaceId: string;
  localOnly: number;
  coreOnly: number;
  coreOnlyNoAccount: number;
  roleDiff: number;
  localUnlinked: number;
  notVisible: boolean;
}

export interface FullDiff {
  workspaces: number;
  equal: number;
  differing: WorkspaceDiff[];
  totals: Omit<WorkspaceDiff, 'workspaceId' | 'notVisible'> & { notVisible: number };
}

/** Local vs core for every workspace. `log`: also record each difference in workspace_authority_mismatches. */
export async function fullDiff(opts: { log?: boolean } = {}): Promise<FullDiff> {
  const workspaces = await withSystemScope(SCOPE, (db) =>
    all<{ id: string; org_id: string | null }>(db, 'SELECT w.id, o.org_id FROM workspaces w LEFT JOIN org_workspaces o ON o.workspace_id = w.id ORDER BY w.id', []),
  );
  const out: FullDiff = { workspaces: workspaces.length, equal: 0, differing: [], totals: { localOnly: 0, coreOnly: 0, coreOnlyNoAccount: 0, roleDiff: 0, localUnlinked: 0, notVisible: 0 } };
  for (const w of workspaces) {
    const org = w.org_id ?? w.id; // before N1 a team workspace's org id is its own id (kept-id import)
    const local = await withSystemScope(SCOPE, (db) =>
      all<{ user_id: string; role: Role; sub: string | null }>(db, 'SELECT m.user_id, m.role, u.external_sub AS sub FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?', [w.id]),
    );
    const core = await fetchOrgMembers(org);
    const d: WorkspaceDiff = { workspaceId: w.id, localOnly: 0, coreOnly: 0, coreOnlyNoAccount: 0, roleDiff: 0, localUnlinked: 0, notVisible: core === null };
    const coreBySub = new Map((core ?? []).filter((m) => m.status === 'active').map((m) => [m.sub, roleFromCore(m.org_role)]));
    const record = async (kind: string, userId: string | null, sub: string | null, l: string | null, c: string | null) => {
      if (opts.log) await logMismatchRow({ source: 'full_diff', kind, workspace_id: w.id, org_id: org, user_id: userId, sub, local: l, core: c });
    };
    for (const m of local) {
      if (!m.sub) {
        d.localUnlinked++;
        await record('user_not_linked', m.user_id, null, m.role, null);
        continue;
      }
      const c = coreBySub.get(m.sub);
      coreBySub.delete(m.sub);
      if (!c) {
        d.localOnly++;
        await record('local_only', m.user_id, m.sub, m.role, null);
      } else if (c !== m.role) {
        d.roleDiff++;
        await record('role', m.user_id, m.sub, m.role, c);
      }
    }
    for (const [sub, role] of coreBySub) {
      const userId = await withSystemScope(SCOPE, (db) => repo.userForSub(db, sub));
      if (userId) d.coreOnly++;
      else d.coreOnlyNoAccount++;
      await record(userId ? 'core_only' : 'core_only_no_account', userId ?? null, sub, null, role);
    }
    const differs = d.notVisible || d.localOnly || d.coreOnly || d.coreOnlyNoAccount || d.roleDiff || d.localUnlinked;
    if (!differs) out.equal++;
    else out.differing.push(d);
    out.totals.localOnly += d.localOnly;
    out.totals.coreOnly += d.coreOnly;
    out.totals.coreOnlyNoAccount += d.coreOnlyNoAccount;
    out.totals.roleDiff += d.roleDiff;
    out.totals.localUnlinked += d.localUnlinked;
    if (d.notVisible) out.totals.notVisible++;
  }
  return out;
}

/** Copy workspace_members into workspace_members_pre_core. Refuses when a snapshot exists, unless `replace`. */
export async function snapshotPreCore(opts: { replace?: boolean } = {}): Promise<{ rows: number }> {
  const ts = now();
  return withSystemScope(SCOPE, (db) =>
    inTx(db, async (tx) => {
      const existing = Number((await value<number>(tx, 'SELECT COUNT(*) AS n FROM workspace_members_pre_core', [])) ?? 0);
      if (existing && !opts.replace) throw new Error(`workspace_members_pre_core already holds ${existing} rows; pass --replace to take a new snapshot`);
      await run(tx, 'DELETE FROM workspace_members_pre_core', []);
      const rows = await run(
        tx,
        `INSERT INTO workspace_members_pre_core (workspace_id, user_id, role, joined_at, via_org, membership_version, synced_at, snapshot_at)
         SELECT workspace_id, user_id, role, joined_at, via_org, membership_version, synced_at, ? FROM workspace_members`,
        [ts],
      );
      return { rows };
    }),
  );
}

export interface RebuildCheck {
  snapshotRows: number;
  rebuiltRows: number;
  same: number;
  roleDiff: number;
  onlyInSnapshot: number;
  onlyInRebuild: number;
  /** Workspaces with no org_workspaces row: not rebuilt (their rows stay as they are). */
  unmappedWorkspaces: number;
  /** Snapshot rows of mapped workspaces whose account has no external_sub (they would lose access). */
  unlinkedUsers: number;
  differingWorkspaces: string[];
  applied: boolean;
}

/** The rows a rebuild would produce for the mapped workspaces. */
async function rebuiltRows(db: Parameters<typeof repo.memberRow>[0]) {
  const rows = await all<{ workspace_id: string; user_id: string; org_id: string; status: string; org_role: string; membership_version: number; org_status: string | null }>(
    db,
    `SELECT o.workspace_id, u.id AS user_id, c.org_id, c.status, c.org_role, c.membership_version, o.org_status
       FROM core_memberships c JOIN org_workspaces o ON o.org_id = c.org_id JOIN users u ON u.external_sub = c.sub`,
    [],
  );
  const out = new Map<string, { workspace_id: string; user_id: string; role: Role; org: string; version: number }>();
  for (const r of rows) {
    const role = roleForCached(r, r.org_status);
    if (role) out.set(`${r.workspace_id}|${r.user_id}`, { workspace_id: r.workspace_id, user_id: r.user_id, role, org: r.org_id, version: Number(r.membership_version) });
  }
  return out;
}

/**
 * Diff the rebuild with the snapshot (counts only). `apply`: in one transaction, delete workspace_members of every
 * mapped workspace and insert the rebuilt rows (a cache rebuild: grants, teams and shares are not touched).
 */
export async function rebuildCheck(opts: { apply?: boolean } = {}): Promise<RebuildCheck> {
  const ts = now();
  return withSystemScope(SCOPE, (db) =>
    inTx(db, async (tx) => {
      const snap = await all<{ workspace_id: string; user_id: string; role: Role }>(tx, 'SELECT workspace_id, user_id, role FROM workspace_members_pre_core', []);
      if (!snap.length && (await first(tx, 'SELECT 1 AS x FROM workspace_members', []))) throw new Error('take the snapshot first (snapshot), then check the rebuild against it');
      const mapped = new Set((await all<{ workspace_id: string }>(tx, 'SELECT workspace_id FROM org_workspaces', [])).map((x) => x.workspace_id));
      const unmappedWorkspaces = Number((await value<number>(tx, 'SELECT COUNT(*) AS n FROM workspaces w WHERE NOT EXISTS (SELECT 1 FROM org_workspaces o WHERE o.workspace_id = w.id)', [])) ?? 0);
      const rebuilt = await rebuiltRows(tx);
      const r: RebuildCheck = { snapshotRows: snap.length, rebuiltRows: rebuilt.size, same: 0, roleDiff: 0, onlyInSnapshot: 0, onlyInRebuild: 0, unmappedWorkspaces, unlinkedUsers: 0, differingWorkspaces: [], applied: false };
      const differing = new Set<string>();
      const seen = new Set<string>();
      for (const s of snap) {
        if (!mapped.has(s.workspace_id)) continue;
        const key = `${s.workspace_id}|${s.user_id}`;
        seen.add(key);
        const b = rebuilt.get(key);
        if (!b) {
          r.onlyInSnapshot++;
          differing.add(s.workspace_id);
          if (!(await repo.userSub(tx, s.user_id))) r.unlinkedUsers++;
        } else if (b.role !== s.role) {
          r.roleDiff++;
          differing.add(s.workspace_id);
        } else r.same++;
      }
      for (const [key, b] of rebuilt)
        if (!seen.has(key)) {
          r.onlyInRebuild++;
          differing.add(b.workspace_id);
        }
      r.differingWorkspaces = [...differing].sort();
      if (opts.apply) {
        // A diff, never delete-all-then-insert: each workspace_members row written fires the change-feed triggers,
        // and a delete followed by an insert is a 'left' then a 'joined' for that person (on 2026-12-15 that made
        // native apps drop every workspace's notebooks). Unchanged rows only get their org link and sync time.
        // joined_at of a kept row is left alone (the order account deletion hands ownership by).
        const current = new Map<string, Role>();
        for (const j of await all<{ workspace_id: string; user_id: string; role: Role }>(tx, 'SELECT workspace_id, user_id, role FROM workspace_members', []))
          if (mapped.has(j.workspace_id)) current.set(`${j.workspace_id}|${j.user_id}`, j.role);
        for (const key of current.keys())
          if (!rebuilt.has(key)) {
            const [ws, user] = key.split('|');
            await run(tx, 'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [ws, user]);
          }
        for (const [key, b] of rebuilt) {
          if (current.has(key))
            await run(tx, 'UPDATE workspace_members SET role = ?, via_org = ?, membership_version = ?, synced_at = ? WHERE workspace_id = ? AND user_id = ?', [
              b.role,
              b.org,
              b.version,
              ts,
              b.workspace_id,
              b.user_id,
            ]);
          else
            await run(tx, 'INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, via_org, membership_version, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
              b.workspace_id,
              b.user_id,
              b.role,
              ts,
              b.org,
              b.version,
              ts,
            ]);
        }
        r.applied = true;
      }
      return r;
    }),
  );
}

/** Roll back to the snapshot: workspace_members := workspace_members_pre_core (for a `core` → `local` rollback drill). */
export async function restoreSnapshot(): Promise<{ rows: number }> {
  return withSystemScope(SCOPE, (db) =>
    inTx(db, async (tx) => {
      const n = Number((await value<number>(tx, 'SELECT COUNT(*) AS n FROM workspace_members_pre_core', [])) ?? 0);
      if (!n) throw new Error('workspace_members_pre_core is empty: nothing to restore');
      // A diff, as rebuildCheck: rows that are the same stay, so the change feed sees only real joins, leaves and
      // role changes (a delete-all-then-insert would tell every member they left and joined again).
      const keep = `EXISTS (SELECT 1 FROM workspaces w WHERE w.id = p.workspace_id) AND EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id)`;
      await run(
        tx,
        `DELETE FROM workspace_members WHERE NOT EXISTS (SELECT 1 FROM workspace_members_pre_core p
           WHERE p.workspace_id = workspace_members.workspace_id AND p.user_id = workspace_members.user_id)`,
        [],
      );
      await run(
        tx,
        `UPDATE workspace_members SET
           role = (SELECT p.role FROM workspace_members_pre_core p WHERE p.workspace_id = workspace_members.workspace_id AND p.user_id = workspace_members.user_id),
           joined_at = (SELECT p.joined_at FROM workspace_members_pre_core p WHERE p.workspace_id = workspace_members.workspace_id AND p.user_id = workspace_members.user_id),
           via_org = (SELECT p.via_org FROM workspace_members_pre_core p WHERE p.workspace_id = workspace_members.workspace_id AND p.user_id = workspace_members.user_id),
           membership_version = (SELECT p.membership_version FROM workspace_members_pre_core p WHERE p.workspace_id = workspace_members.workspace_id AND p.user_id = workspace_members.user_id),
           synced_at = (SELECT p.synced_at FROM workspace_members_pre_core p WHERE p.workspace_id = workspace_members.workspace_id AND p.user_id = workspace_members.user_id)`,
        [],
      );
      await run(
        tx,
        `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, via_org, membership_version, synced_at)
         SELECT p.workspace_id, p.user_id, p.role, p.joined_at, p.via_org, p.membership_version, p.synced_at FROM workspace_members_pre_core p
         WHERE ${keep} AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = p.workspace_id AND m.user_id = p.user_id)`,
        [],
      );
      const rows = Number((await value<number>(tx, 'SELECT COUNT(*) AS n FROM workspace_members', [])) ?? 0);
      return { rows };
    }),
  );
}
