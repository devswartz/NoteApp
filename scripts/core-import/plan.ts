// N1 export: read Notivelo's workspaces, members, roles, pending invites and users.external_sub (ids unchanged),
// classify each workspace as team or personal (change spec §1), and turn that into the core operator calls of spec
// §7 N1 / orgs contract §7, §7.1, §13.3. Pure functions over a DB handle; the CLI (cli.ts) does the I/O.
//
// THE PLAN HOLDS INVITATION EMAILS. It stays on the server (0600) and is never printed or committed.
import { columnsOf, type Db } from './db.ts';
import { sha256 } from './files.ts';

export const PLAN_FORMAT = 'notivelo-core-import-plan/1';
/** Stand-in author of content whose creator was deleted (server/db.ts DELETED_USER_ID): never a core account. */
const DELETED_USER_ID = 'deleted-user';

export type NvRole = 'owner' | 'admin' | 'member' | 'viewer';
export type CoreRole = 'owner' | 'admin' | 'member' | 'guest';
/** owner/admin/member 1:1, viewer → guest (as the v1.1 import; spec §7 N1). Unknown → guest (least privilege). */
export const coreRole = (r: string): CoreRole => (r === 'owner' || r === 'admin' || r === 'member' ? r : 'guest');

export interface PlanMember {
  user_id: string;
  sub: string;
  /** external_sub (linked/imported account) or user_id (never linked: the core account must exist with sub = id). */
  sub_source: 'external_sub' | 'user_id';
  role: NvRole;
  org_role: CoreRole;
  joined_at: string;
}

export interface PlanInvite {
  /** sha256("<workspace id>|<normalized email>"): the import key `notivelo:<key>`. */
  key: string;
  email: string;
  role: string;
  org_role: CoreRole;
  invited_by_sub: string | null;
  created_at: string;
  expires_at: string | null;
}

export type Classification = 'team' | 'personal' | 'ambiguous';

export interface PlanWorkspace {
  id: string;
  name: string;
  created_by: string | null;
  created_at: string;
  members: PlanMember[];
  invites: PlanInvite[];
  /** Expired invites (not imported), count only. */
  expired_invites: number;
  /**
   * Pending invites dropped because the email belongs to a user who is already a member of this workspace (matched
   * on the normalized email of local users), count only. The core's batch release would email them and leave the
   * invitation pending.
   */
  invites_dropped_already_member: number;
  classification: Classification;
  /** Why (machine-readable, also what summary prints). */
  reason: string;
  /** Classification after `--allow-ambiguous`: what the operations below do (team or personal). */
  effective: 'team' | 'personal';
  /** Personal: the owner's sub (the account whose core personal org this workspace maps to). */
  owner_sub: string | null;
  /** Workspace-level warnings that do not change the classification (e.g. no_owner). */
  warnings: string[];
  /** org_workspaces row at export time, if any. */
  existing_org_id: string | null;
}

export type OpKind = 'org' | 'personal_map' | 'membership' | 'invitation';

export interface PlanOp {
  kind: OpKind;
  workspace_id: string;
  method: 'PUT';
  /** Path under the core's /v1 base, e.g. /imports/orgs/<id>. */
  path: string;
  body: Record<string, unknown>;
  /** membership: the sub; invitation: the import key (never the email). */
  ref?: string;
}

export interface Plan {
  format: typeof PLAN_FORMAT;
  generated_at: string;
  driver: string;
  options: { personal: string[]; team: string[]; app_roles: 'legacy' | 'none' };
  /** Per user (ids only): which workspace is personal, or why none. */
  users: { user_id: string; sub: string; personal_workspace: string | null; note: string | null }[];
  workspaces: PlanWorkspace[];
  ops: PlanOp[];
  /** sha256 of workspaces + ops: the real run must use the plan its dry run checked. */
  plan_sha256: string;
}

export interface ExportOptions {
  personal?: string[];
  team?: string[];
  /** `legacy` (default): roles ["notivelo.<role>"] as the v1.1 import wrote them; `none`: roles []. */
  appRoles?: 'legacy' | 'none';
  now?: Date;
  driver?: string;
}

interface UserRow {
  id: string;
  email: string | null;
  external_sub: string | null;
}
interface WsRow {
  id: string;
  name: string;
  created_by: string | null;
  created_at: string;
}
interface MemberRow {
  workspace_id: string;
  user_id: string;
  role: string;
  joined_at: string;
}
interface InviteRow {
  workspace_id: string;
  email: string;
  role: string;
  invited_by: string | null;
  created_at: string;
  expires_at: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isCanonicalUuid = (s: string) => UUID.test(s) && s !== '00000000-0000-0000-0000-000000000000';

/** Email match key: NFKC, trimmed, lower-case (the core's normalizeIdentifier, without its validity checks). */
const emailKey = (s: string) => s.normalize('NFKC').trim().toLowerCase();

export const inviteKey = (workspaceId: string, email: string) => sha256(`${workspaceId}|${email.trim().toLowerCase()}`);

export class PlanError extends Error {}

/** Read everything and build the plan. Read-only. */
export function buildPlan(db: Db, opts: ExportOptions = {}): Plan {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const forcePersonal = new Set(opts.personal ?? []);
  const forceTeam = new Set(opts.team ?? []);
  for (const id of forcePersonal) if (forceTeam.has(id)) throw new PlanError(`workspace ${id} is in both --personal and --team`);
  const appRoles = opts.appRoles ?? 'legacy';

  const users = new Map<string, UserRow>();
  for (const u of db.prepare('SELECT id, email, external_sub FROM users ORDER BY id').all() as UserRow[]) if (u.id !== DELETED_USER_ID) users.set(u.id, u);
  const subOf = (userId: string | null): { sub: string; source: 'external_sub' | 'user_id' } | null => {
    if (!userId) return null;
    const u = users.get(userId);
    if (!u) return null;
    return u.external_sub ? { sub: u.external_sub, source: 'external_sub' } : { sub: u.id, source: 'user_id' };
  };

  const wsRows = db.prepare('SELECT id, name, created_by, created_at FROM workspaces ORDER BY created_at, id').all() as WsRow[];
  const members = db.prepare('SELECT workspace_id, user_id, role, joined_at FROM workspace_members ORDER BY workspace_id, user_id').all() as MemberRow[];
  const invites = db
    .prepare('SELECT workspace_id, email, role, invited_by, created_at, expires_at FROM workspace_invites ORDER BY workspace_id, email')
    .all() as InviteRow[];
  const mapped = new Map<string, string>();
  for (const r of db.prepare('SELECT org_id, workspace_id FROM org_workspaces').all() as { org_id: string; workspace_id: string }[]) mapped.set(r.workspace_id, r.org_id);
  // Re-sync after N1 (migration 039): a workspace that load-mapping already mapped keeps its class. A kept-id team org
  // stays team even if it is solo now; a personal map is immutable at the core, so it stays personal. Only workspaces
  // without such a mapping (created since) are classified by the rule below.
  const mappedKind = new Map<string, 'team' | 'personal'>();
  const owCols = columnsOf(db, 'org_workspaces');
  if (owCols.includes('kind') && owCols.includes('mapped_by'))
    for (const r of db.prepare('SELECT workspace_id, kind, mapped_by FROM org_workspaces').all() as { workspace_id: string; kind: string; mapped_by: string | null }[])
      if (r.mapped_by) mappedKind.set(r.workspace_id, r.kind === 'personal' ? 'personal' : 'team');

  const known = new Set(wsRows.map((w) => w.id));
  for (const id of [...forcePersonal, ...forceTeam]) if (!known.has(id)) throw new PlanError(`override names an unknown workspace ${id}`);

  const byWs = new Map<string, PlanWorkspace>();
  for (const w of wsRows) {
    byWs.set(w.id, {
      id: w.id,
      name: w.name,
      created_by: w.created_by,
      created_at: w.created_at,
      members: [],
      invites: [],
      expired_invites: 0,
      invites_dropped_already_member: 0,
      classification: 'team',
      reason: 'shared',
      effective: 'team',
      owner_sub: null,
      warnings: [],
      existing_org_id: mapped.get(w.id) ?? null,
    });
  }
  for (const m of members) {
    const ws = byWs.get(m.workspace_id);
    const s = subOf(m.user_id);
    if (!ws) continue;
    if (!s) {
      ws.warnings.push('member_without_user');
      continue;
    }
    ws.members.push({ user_id: m.user_id, sub: s.sub, sub_source: s.source, role: m.role as NvRole, org_role: coreRole(m.role), joined_at: m.joined_at });
  }
  // Normalized email → user ids (to drop invites of people who are already members).
  const usersByEmail = new Map<string, string[]>();
  for (const u of users.values()) {
    if (typeof u.email !== 'string') continue;
    const k = emailKey(u.email);
    usersByEmail.set(k, [...(usersByEmail.get(k) ?? []), u.id]);
  }
  const memberSet = new Set(members.map((m) => `${m.workspace_id}|${m.user_id}`));
  for (const i of invites) {
    const ws = byWs.get(i.workspace_id);
    if (!ws) continue;
    if (i.expires_at && i.expires_at <= nowIso) {
      ws.expired_invites++;
      continue;
    }
    if ((usersByEmail.get(emailKey(i.email)) ?? []).some((uid) => memberSet.has(`${i.workspace_id}|${uid}`))) {
      ws.invites_dropped_already_member++;
      continue;
    }
    ws.invites.push({
      key: inviteKey(i.workspace_id, i.email),
      email: i.email.trim().toLowerCase(),
      role: i.role,
      org_role: coreRole(i.role),
      invited_by_sub: subOf(i.invited_by)?.sub ?? null,
      created_at: i.created_at,
      expires_at: i.expires_at,
    });
  }

  // ── Classification (spec §1): per user, the OLDEST workspace they created whose only member is that user and
  // which has no pending invites. At most one per user; a workspace with other members is never personal. ──
  const all = [...byWs.values()];
  const soleMember = (w: PlanWorkspace) => (w.members.length === 1 ? w.members[0] : null);
  const candidates = new Map<string, PlanWorkspace[]>(); // user id → candidates, oldest first
  const hasMappedPersonal = new Set<string>(); // users whose personal workspace is already mapped (re-sync)
  for (const w of all) {
    const sole = soleMember(w);
    const prior = mappedKind.get(w.id);
    if (prior === 'team') {
      w.classification = 'team';
      w.reason = 'mapped_team';
      continue;
    }
    if (prior === 'personal') {
      if (sole && !w.invites.length) {
        w.classification = 'personal';
        w.reason = 'mapped_personal';
        hasMappedPersonal.add(sole.user_id);
      } else {
        // The core personal org has exactly one member: the new members or invites cannot be imported.
        w.classification = 'ambiguous';
        w.reason = 'mapped_personal_not_solo';
        if (w.created_by) hasMappedPersonal.add(w.created_by);
      }
      continue;
    }
    if (w.members.length === 0) {
      w.classification = 'ambiguous';
      w.reason = 'no_members';
      continue;
    }
    if (!sole) {
      w.reason = 'shared';
      continue;
    }
    const creatorKnown = !!w.created_by && users.has(w.created_by);
    if (!creatorKnown) {
      w.classification = 'ambiguous';
      w.reason = 'creator_unknown';
      continue;
    }
    if (sole.user_id !== w.created_by) {
      w.classification = 'ambiguous';
      w.reason = 'solo_not_creator';
      continue;
    }
    if (w.invites.length) {
      w.reason = 'pending_invites';
      continue;
    }
    const list = candidates.get(sole.user_id) ?? [];
    list.push(w);
    candidates.set(sole.user_id, list);
  }
  for (const [userId, list] of candidates) {
    if (hasMappedPersonal.has(userId)) {
      for (const w of list) w.reason = 'owner_has_personal';
      continue;
    }
    list.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
    const oldest = list[0];
    const tied = list.filter((w) => w.created_at === oldest.created_at);
    if (tied.length > 1) {
      for (const w of tied) {
        w.classification = 'ambiguous';
        w.reason = 'created_at_tie';
      }
      for (const w of list.slice(tied.length)) w.reason = 'not_oldest_solo';
      continue;
    }
    oldest.classification = 'personal';
    oldest.reason = 'oldest_solo';
    for (const w of list.slice(1)) w.reason = 'not_oldest_solo';
  }

  // ── Overrides ──
  for (const id of forceTeam) {
    const w = byWs.get(id)!;
    if (mappedKind.get(id) === 'personal') throw new PlanError(`--team ${id}: it is mapped to a personal org at the core (immutable); it cannot become team in a re-sync`);
    if (mappedKind.get(id) === 'team') continue; // already a kept-id team org: the override changes nothing
    w.classification = 'team';
    w.reason = 'override_team';
  }
  for (const id of forcePersonal) {
    const w = byWs.get(id)!;
    if (mappedKind.has(id)) throw new PlanError(`--personal ${id}: it is already mapped at the core (${mappedKind.get(id)}); a re-sync keeps that`);
    const sole = soleMember(w);
    if (!sole) throw new PlanError(`--personal ${id}: a workspace with ${w.members.length ? 'other members' : 'no members'} is never personal`);
    if (w.invites.length) throw new PlanError(`--personal ${id}: it has pending invites (revoke them first or keep it team)`);
    // The override replaces this user's automatic choice (which becomes team).
    for (const other of all) {
      if (other.id !== id && other.classification === 'personal' && soleMember(other)?.user_id === sole.user_id) {
        if (forcePersonal.has(other.id)) throw new PlanError(`--personal names two workspaces of the same user (${other.id}, ${id})`);
        if (mappedKind.get(other.id) === 'personal') throw new PlanError(`--personal ${id}: this user's personal workspace ${other.id} is already mapped at the core`);
        other.classification = 'team';
        other.reason = 'other_personal_override';
      }
    }
    w.classification = 'personal';
    w.reason = 'override_personal';
  }

  // The user whose core personal org a personal workspace maps to: its sole member, or (a mapped personal workspace
  // that is no longer solo) its creator, who was the sole member when it was mapped.
  const ownerOf = (w: PlanWorkspace) => soleMember(w)?.user_id ?? w.created_by ?? '';
  for (const w of all) {
    // A mapped personal workspace stays personal even when ambiguous (the core mapping is immutable; --allow-ambiguous
    // must not turn it into a kept-id team org).
    w.effective = w.classification === 'personal' || mappedKind.get(w.id) === 'personal' ? 'personal' : 'team';
    w.owner_sub = w.effective === 'personal' ? (soleMember(w)?.sub ?? subOf(w.created_by)?.sub ?? null) : null;
    if (w.effective === 'team' && w.members.length && !w.members.some((m) => m.role === 'owner')) w.warnings.push('no_owner');
    if (w.members.some((m) => m.sub_source === 'user_id')) w.warnings.push('member_not_linked');
    // The core takes only canonical lower-case UUIDs as kept org ids and subs (400 invalid_request otherwise).
    if (!isCanonicalUuid(w.id)) w.warnings.push('id_not_canonical_uuid');
    if (w.members.some((m) => !isCanonicalUuid(m.sub))) w.warnings.push('sub_not_canonical_uuid');
    w.warnings = [...new Set(w.warnings)];
  }

  // ── Per-user view (ids only) ──
  const personalOf = new Map<string, string>();
  for (const w of all) if (w.effective === 'personal') personalOf.set(ownerOf(w), w.id);
  const memberOf = new Set(members.map((m) => m.user_id));
  const userList = [...users.values()].map((u) => {
    const s = subOf(u.id)!;
    const ws = personalOf.get(u.id) ?? null;
    let note: string | null = null;
    if (!ws) {
      const cands = all.filter((w) => w.classification === 'ambiguous' && w.members.some((m) => m.user_id === u.id));
      note = cands.length ? 'ambiguous_candidate' : memberOf.has(u.id) ? 'no_candidate' : 'no_workspaces';
    }
    return { user_id: u.id, sub: s.sub, personal_workspace: ws, note };
  });

  const ops = buildOps(all, appRoles);
  const plan: Plan = {
    format: PLAN_FORMAT,
    generated_at: nowIso,
    driver: opts.driver ?? 'unknown',
    options: { personal: [...forcePersonal], team: [...forceTeam], app_roles: appRoles },
    users: userList,
    workspaces: all,
    ops,
    plan_sha256: '',
  };
  plan.plan_sha256 = planHash(plan);
  return plan;
}

export const planHash = (p: Pick<Plan, 'workspaces' | 'ops'>) => sha256(JSON.stringify({ w: p.workspaces, o: p.ops }));

/** The calls, in order: orgs and personal maps first, then memberships, then invitations. */
export function buildOps(workspaces: PlanWorkspace[], appRoles: 'legacy' | 'none'): PlanOp[] {
  const orgOps: PlanOp[] = [];
  const memberOps: PlanOp[] = [];
  const inviteOps: PlanOp[] = [];
  for (const w of workspaces) {
    if (w.effective === 'personal') {
      orgOps.push({
        kind: 'personal_map',
        workspace_id: w.id,
        method: 'PUT',
        path: `/imports/app-workspaces/notivelo/${w.id}`,
        body: { kind: 'personal', owner_sub: w.owner_sub, name: w.name, source_ref: `workspace:${w.id}` },
      });
      // A core personal org takes no imported members or invitations (409 personal_org): the owner is its owner.
      continue;
    }
    orgOps.push({
      kind: 'org',
      workspace_id: w.id,
      method: 'PUT',
      path: `/imports/orgs/${w.id}`,
      body: { kind: 'team', name: w.name, source: 'notivelo', source_ref: `workspace:${w.id}`, created_at: w.created_at, apps: ['notivelo'] },
    });
    for (const m of w.members) {
      memberOps.push({
        kind: 'membership',
        workspace_id: w.id,
        method: 'PUT',
        path: `/imports/memberships/${w.id}/${m.sub}`,
        body: { org_role: m.org_role, status: 'active', roles: appRoles === 'legacy' ? [`notivelo.${m.role}`] : [], joined_at: m.joined_at },
        ref: m.sub,
      });
    }
    for (const i of w.invites) {
      const body: Record<string, unknown> = { email: i.email, org_role: i.org_role, roles: [] };
      if (i.invited_by_sub) body.invited_by_sub = i.invited_by_sub;
      if (i.expires_at) body.expires_at = i.expires_at;
      inviteOps.push({ kind: 'invitation', workspace_id: w.id, method: 'PUT', path: `/imports/invitations/${w.id}/notivelo:${i.key}`, body, ref: i.key });
    }
  }
  return [...orgOps, ...memberOps, ...inviteOps];
}

export function checkPlan(p: Plan): void {
  if (p?.format !== PLAN_FORMAT) throw new PlanError(`not a ${PLAN_FORMAT} file`);
  if (planHash(p) !== p.plan_sha256) throw new PlanError('the plan file was changed after export (hash mismatch): export again');
}

export const unresolvedAmbiguous = (p: Plan) => p.workspaces.filter((w) => w.classification === 'ambiguous');
