// Full local vs core comparison of memberships (spec §7 N1 exit: "full diff local vs core = 0"). For every
// workspace: its org (org_workspaces, else the kept id), the local members (workspace_members → sub, role mapped as
// the import does) against GET /v1/orgs/{org}/members?status=all (every page). Output: counts and workspace ids only.
import type { CoreClient } from './core-client.ts';
import { columnsOf, type Db } from './db.ts';
import { coreRole } from './plan.ts';

export interface WorkspaceDiff {
  workspace_id: string;
  org_id: string;
  kind: string;
  local: number;
  core: number;
  missing_in_core: number;
  extra_in_core: number;
  role_mismatch: number;
  not_active: number;
  /** org_not_visible (404), unmapped (039 applied but no row), error:<status> */
  problem: string | null;
  difference: number;
}

export interface DiffReport {
  workspaces: WorkspaceDiff[];
  total_difference: number;
}

export async function diffAll(db: Db, core: CoreClient): Promise<DiffReport> {
  const hasKind = columnsOf(db, 'org_workspaces').includes('kind');
  const rows = db.prepare(`SELECT org_id, workspace_id${hasKind ? ', kind' : ''} FROM org_workspaces`).all() as { org_id: string; workspace_id: string; kind?: string }[];
  const map = new Map(rows.map((r) => [r.workspace_id, r]));
  const workspaces = db.prepare('SELECT id FROM workspaces ORDER BY created_at, id').all() as { id: string }[];
  const members = db
    .prepare('SELECT m.workspace_id, m.role, coalesce(u.external_sub, u.id) AS sub FROM workspace_members m JOIN users u ON u.id = m.user_id')
    .all() as { workspace_id: string; role: string; sub: string }[];
  const local = new Map<string, Map<string, string>>();
  for (const m of members) {
    let s = local.get(m.workspace_id);
    if (!s) local.set(m.workspace_id, (s = new Map()));
    s.set(m.sub, coreRole(m.role));
  }

  const out: WorkspaceDiff[] = [];
  for (const { id } of workspaces) {
    const row = map.get(id);
    const kind = row?.kind ?? 'team';
    const orgId = row?.org_id ?? id;
    const want = new Map(local.get(id) ?? []);
    // A personal org has exactly one member, the owner.
    if (kind === 'personal') for (const k of want.keys()) want.set(k, 'owner');
    const d: WorkspaceDiff = { workspace_id: id, org_id: orgId, kind, local: want.size, core: 0, missing_in_core: 0, extra_in_core: 0, role_mismatch: 0, not_active: 0, problem: null, difference: 0 };
    if (hasKind && !row) d.problem = 'unmapped';
    const got = new Map<string, { role: string; status: string }>();
    let cursor: string | null = null;
    for (;;) {
      const res = await core.request('GET', `/orgs/${orgId}/members?status=all&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (res.status === 404) {
        d.problem = 'org_not_visible';
        break;
      }
      if (res.status !== 200) {
        d.problem = `error:${res.status}`;
        break;
      }
      for (const m of (res.json?.members ?? []) as { sub: string; org_role: string; status: string }[]) got.set(m.sub, { role: m.org_role, status: m.status });
      const next = res.json?.next_cursor;
      cursor = typeof next === 'string' && next ? next : null;
      if (!cursor) break;
    }
    d.core = got.size;
    for (const [sub, role] of want) {
      const g = got.get(sub);
      if (!g) d.missing_in_core++;
      else {
        if (g.role !== role) d.role_mismatch++;
        if (g.status !== 'active') d.not_active++;
      }
    }
    for (const sub of got.keys()) if (!want.has(sub)) d.extra_in_core++;
    d.difference = d.missing_in_core + d.extra_in_core + d.role_mismatch + d.not_active + (d.problem ? 1 : 0);
    out.push(d);
  }
  return { workspaces: out, total_difference: out.reduce((n, d) => n + d.difference, 0) };
}

export function diffLines(r: DiffReport): string[] {
  const lines = [['workspace id', 'org id', 'kind', 'local', 'core', 'missing', 'extra', 'role', 'inactive', 'problem'].join('\t')];
  for (const d of r.workspaces)
    lines.push([d.workspace_id, d.org_id, d.kind, d.local, d.core, d.missing_in_core, d.extra_in_core, d.role_mismatch, d.not_active, d.problem ?? (d.difference ? '' : 'ok')].join('\t'));
  const bad = r.workspaces.filter((d) => d.difference).length;
  lines.push('');
  lines.push(`Workspaces ${r.workspaces.length}, with differences ${bad}, total difference ${r.total_difference}${r.total_difference ? '' : ' (CLEAN)'}`);
  return lines;
}
