// What the owner reviews before the real import: ONLY workspace names, ids, member and invite COUNTS, the
// classification (team / personal / ambiguous with the reason) and receipt totals. Never an email or a user name.
import type { Plan } from './plan.ts';
import type { Receipt } from './run.ts';

const REASONS: Record<string, string> = {
  shared: 'has other members',
  oldest_solo: "oldest solo workspace its creator made",
  not_oldest_solo: 'solo, but its creator has an older solo workspace',
  pending_invites: 'solo, but has pending invites',
  no_members: 'AMBIGUOUS: no members at all',
  creator_unknown: 'AMBIGUOUS: solo, creator unknown or deleted',
  solo_not_creator: 'AMBIGUOUS: solo, but its only member did not create it',
  created_at_tie: 'AMBIGUOUS: creator has several oldest solo workspaces with the same created_at',
  override_team: 'override --team',
  override_personal: 'override --personal',
  other_personal_override: 'override --personal chose another workspace of this user',
};

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ');

export function summaryLines(plan: Plan, receipts: { file: string; receipt: Receipt }[] = []): string[] {
  const out: string[] = [];
  const ws = plan.workspaces;
  const count = (k: string) => ws.filter((w) => w.classification === k).length;
  out.push(`Notivelo → core import plan, exported ${plan.generated_at} (${plan.driver}), plan ${plan.plan_sha256.slice(0, 12)}`);
  out.push(`Workspaces: ${ws.length} (team ${count('team')}, personal ${count('personal')}, ambiguous ${count('ambiguous')})`);
  if (plan.options.personal.length || plan.options.team.length)
    out.push(`Overrides: --personal ${plan.options.personal.length}, --team ${plan.options.team.length}; app roles: ${plan.options.app_roles}`);
  out.push('');
  out.push(['class', 'workspace id', 'members', 'invites', 'name', 'reason'].join('\t'));
  const order = { ambiguous: 0, personal: 1, team: 2 } as const;
  for (const w of [...ws].sort((a, b) => order[a.classification] - order[b.classification] || a.created_at.localeCompare(b.created_at))) {
    const warn = w.warnings.length ? ` [${w.warnings.join(', ')}]` : '';
    const dropped = w.invites_dropped_already_member ?? 0;
    const exp = `${w.expired_invites ? ` (+${w.expired_invites} expired, skipped)` : ''}${dropped ? ` (+${dropped} already member, dropped)` : ''}`;
    out.push([w.classification.toUpperCase(), w.id, String(w.members.length), `${w.invites.length}${exp}`, JSON.stringify(clean(w.name)), `${REASONS[w.reason] ?? w.reason}${warn}`].join('\t'));
  }
  const users = plan.users;
  const notes = (n: string) => users.filter((u) => u.note === n).length;
  out.push('');
  out.push(
    `Users: ${users.length}; with a personal workspace ${users.filter((u) => u.personal_workspace).length}; ` +
      `no candidate ${notes('no_candidate')}; only ambiguous candidates ${notes('ambiguous_candidate')}; in no workspace ${notes('no_workspaces')}`,
  );
  const unlinked = new Set(ws.flatMap((w) => w.members.filter((m) => m.sub_source === 'user_id').map((m) => m.user_id))).size;
  if (unlinked) out.push(`Members without users.external_sub (sub = user id; the core account must exist): ${unlinked}`);
  out.push(`Invites: pending ${ws.reduce((n, w) => n + w.invites.length, 0)}, expired ${ws.reduce((n, w) => n + w.expired_invites, 0)}, invites_dropped_already_member ${ws.reduce((n, w) => n + (w.invites_dropped_already_member ?? 0), 0)}`);
  const kinds: Record<string, number> = {};
  for (const op of plan.ops) kinds[op.kind] = (kinds[op.kind] ?? 0) + 1;
  out.push(`Calls: ${plan.ops.length} (${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(', ')})`);
  const amb = ws.filter((w) => w.classification === 'ambiguous');
  if (amb.length) out.push(`ACTION: ${amb.length} ambiguous workspace(s): decide each with --personal <id> or --team <id> and export again.`);

  for (const { file, receipt: r } of receipts) {
    const t = r.totals;
    out.push('');
    out.push(
      `Receipt ${file}: ${r.mode === 'dry_run' ? 'DRY RUN' : 'REAL'} ${r.finished_at}, plan ${r.plan_sha256.slice(0, 12)}${r.plan_sha256 === plan.plan_sha256 ? '' : ' (OTHER PLAN)'}` +
        `${r.on_conflict ? `, memberships on_conflict=${r.on_conflict}` : ''}`,
    );
    if (r.filter) {
      const names = new Map(plan.workspaces.map((w) => [w.id, w.name]));
      out.push(`  FILTERED (--only/--exclude): ${r.filter.included.length} workspace(s) processed, ${r.filter.filtered_out.length} filtered out`);
      for (const id of r.filter.filtered_out) out.push(`    filtered out: ${id} ${JSON.stringify(clean(names.get(id) ?? ''))}`);
    }
    if (r.aborted) out.push(`  ABORTED: ${r.aborted}`);
    out.push(`  calls ${t.calls}, ok ${t.ok}, conflicts ${t.conflicts}, unknown_account ${t.unknown_account}, errors ${t.errors}, dry-run dependent ${t.dry_run_dependent}`);
    for (const [k, by] of Object.entries(t.per_kind)) out.push(`  ${k}: ${Object.entries(by).map(([o, n]) => `${o} ${n}`).join(', ')}`);
    for (const row of r.rows.filter((x) => (x.outcome === 'conflict' && x.kind !== 'membership') || x.outcome === 'unknown_account' || x.outcome === 'error'))
      out.push(`  ${row.outcome}: ${row.kind} workspace ${row.workspace_id} → ${row.status} ${row.code ?? ''}`);
    // Membership conflicts: workspace id and old (core) / new (plan) role only, so ops and the owner can decide
    // (leave them, or re-run with --on-conflict keep_higher: higher org role wins, app roles unioned).
    const mc = r.rows.filter((x) => x.kind === 'membership' && x.outcome === 'conflict');
    if (mc.length) {
      out.push(`  membership conflicts ${mc.length} (workspace, core role now → role in this plan):`);
      for (const row of mc) {
        const old = `${row.current_org_role ?? '?'}${row.current_status && row.current_status !== 'active' ? `/${row.current_status}` : ''}`;
        const same = row.current_org_role === row.plan_org_role && (row.current_status ?? 'active') === 'active';
        out.push(`    workspace ${row.workspace_id}: ${old} → ${row.plan_org_role ?? '?'}${same ? ' (app roles differ)' : ''}`);
      }
      out.push('  decide: keep the core as it is, or re-run (dry run first) with --on-conflict keep_higher');
    }
    if (!t.conflicts && !t.unknown_account && !t.errors && !r.aborted) out.push('  CLEAN: 0 conflicts, 0 unknown_account, 0 errors');
  }
  return out;
}
