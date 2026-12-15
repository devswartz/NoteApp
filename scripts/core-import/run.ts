// Run a plan's operator calls against the core (orgs contract §13.3): `?dry_run=true` (same statements, rolled
// back) or real. Produces a receipt with NO emails: per call the kind, workspace id, sub or invitation key, status,
// result and refusal code; plus totals (conflicts, unknown_account, per-kind counts).
import type { CoreClient } from './core-client.ts';
import { filterPlan, type OpKind, type Plan, PlanError, unresolvedAmbiguous, type WorkspaceFilter } from './plan.ts';

export const RECEIPT_FORMAT = 'notivelo-core-import-receipt/1';

export interface ReceiptRow {
  /** account_probe (dry run only): a rolled-back personal map for a sub whose memberships could not be checked. */
  kind: OpKind | 'account_probe';
  workspace_id: string;
  /** membership: sub; invitation: import key (hash). */
  ref?: string;
  status: number;
  /** created | mapped_existing | exists_same | updated | conflict | unknown_account | dry_run_dependent | error */
  outcome: string;
  /** The core's `result` (2xx) or `code` (refusal). */
  code: string | null;
  /** personal_map / org: the org id the core answered with. */
  org?: string | null;
  request_id: string | null;
  /** membership conflict (409): the core's current org role and status, and the org role this plan asked for. */
  current_org_role?: string | null;
  current_status?: string | null;
  plan_org_role?: string;
}

export interface ReceiptTotals {
  calls: number;
  ok: number;
  conflicts: number;
  unknown_account: number;
  errors: number;
  /** Dry run only: memberships/invitations of an org the same dry run would create (404 because it was rolled back). */
  dry_run_dependent: number;
  per_kind: Record<string, Record<string, number>>;
}

export interface Receipt {
  format: typeof RECEIPT_FORMAT;
  mode: 'dry_run' | 'real';
  plan_sha256: string;
  /** `keep_higher`: memberships were sent with ?on_conflict=keep_higher (higher org role wins, app roles unioned). */
  on_conflict?: 'keep_higher' | null;
  core_api: string;
  started_at: string;
  finished_at: string;
  /** `--only` / `--exclude` were given: the workspaces this run covered and the ones it left out (absent: all). */
  filter?: { included: string[]; filtered_out: string[] } | null;
  aborted: string | null;
  rows: ReceiptRow[];
  totals: ReceiptTotals;
}

const OK = new Set(['created', 'mapped_existing', 'exists_same', 'updated']);

export function totalsOf(rows: ReceiptRow[]): ReceiptTotals {
  const t: ReceiptTotals = { calls: rows.length, ok: 0, conflicts: 0, unknown_account: 0, errors: 0, dry_run_dependent: 0, per_kind: {} };
  for (const r of rows) {
    const k = (t.per_kind[r.kind] ??= {});
    k[r.outcome] = (k[r.outcome] ?? 0) + 1;
    if (OK.has(r.outcome)) t.ok++;
    else if (r.outcome === 'conflict') t.conflicts++;
    else if (r.outcome === 'unknown_account') t.unknown_account++;
    else if (r.outcome === 'dry_run_dependent') t.dry_run_dependent++;
    else t.errors++;
  }
  return t;
}

/** A receipt the real run may follow: a dry run of this very plan with 0 conflicts, 0 unknown_account, 0 errors. */
export function checkDryRunReceipt(plan: Plan, r: Receipt, onConflict: 'keep_higher' | null = null, included: string[] | null = null): void {
  if (r?.format !== RECEIPT_FORMAT) throw new PlanError('--dry-run-receipt is not a receipt file');
  if (r.mode !== 'dry_run') throw new PlanError('--dry-run-receipt is not from a dry run');
  if (r.plan_sha256 !== plan.plan_sha256) throw new PlanError('--dry-run-receipt is for another plan (export changed): dry-run this plan first');
  if ((r.on_conflict ?? null) !== onConflict)
    throw new PlanError(`--dry-run-receipt was made ${r.on_conflict ? 'with' : 'without'} --on-conflict keep_higher: dry-run again with the same option as the real run`);
  const had = r.filter?.included ?? null;
  if (JSON.stringify(had) !== JSON.stringify(included))
    throw new PlanError(`--dry-run-receipt covered ${had ? `only ${had.length} workspace(s)` : 'all workspaces'} but this run covers ${included ? `only ${included.length}` : 'all'}: dry-run again with the same --only/--exclude as the real run`);
  if (r.aborted) throw new PlanError(`the dry run was aborted (${r.aborted})`);
  const t = r.totals;
  if (t.conflicts || t.unknown_account || t.errors)
    throw new PlanError(`the dry run had ${t.conflicts} conflicts, ${t.unknown_account} unknown_account, ${t.errors} errors: fix them first`);
}

export async function runPlan(
  fullPlan: Plan,
  core: CoreClient,
  o: { dryRun: boolean; onConflict?: string | null; allowAmbiguous?: boolean; dryRunReceipt?: Receipt; log?: (line: string) => void } & WorkspaceFilter,
): Promise<Receipt> {
  // --only / --exclude: everything below (refusals, calls, probes) sees just the included workspaces.
  const { plan, filter } = filterPlan(fullPlan, o);
  const log = o.log ?? (() => {});
  if (o.onConflict != null && o.onConflict !== 'keep_higher') throw new PlanError('on_conflict must be keep_higher (memberships only)');
  const onConflict = o.onConflict === 'keep_higher' ? 'keep_higher' : null;
  if (!o.dryRun) {
    const amb = unresolvedAmbiguous(plan);
    if (amb.length && !o.allowAmbiguous)
      throw new PlanError(`${amb.length} ambiguous workspace(s): resolve each with --personal/--team at export (or pass --allow-ambiguous to import them as team)`);
    if (!o.dryRunReceipt) throw new PlanError('a real run needs --dry-run-receipt <the clean dry run of this plan>');
    checkDryRunReceipt(plan, o.dryRunReceipt, onConflict, filter?.included ?? null);
  }
  const started = new Date().toISOString();
  const rows: ReceiptRow[] = [];
  const createdInDryRun = new Set<string>();
  let aborted: string | null = null;
  for (const [i, op] of plan.ops.entries()) {
    // Org calls also sync a renamed workspace's name (same provenance only; any other difference stays 409).
    // Memberships: only with --on-conflict keep_higher (re-runs on the owner's word; off by default).
    const params = [
      ...(o.dryRun ? ['dry_run=true'] : []),
      ...(op.kind === 'org' ? ['on_conflict=update_name'] : []),
      ...(op.kind === 'membership' && onConflict ? ['on_conflict=keep_higher'] : []),
    ];
    const res = await core.request(op.method, `${op.path}${params.length ? `?${params.join('&')}` : ''}`, op.body);
    const j = res.json ?? {};
    const result = j.result;
    const refusal = j.code;
    const code = typeof result === 'string' ? result : typeof refusal === 'string' ? refusal : null;
    let outcome: string;
    if (res.status >= 200 && res.status < 300) outcome = code && OK.has(code) ? code : 'exists_same';
    else if (res.status === 409) outcome = 'conflict';
    else if (res.status === 422 && code === 'unknown_account') outcome = 'unknown_account';
    else if (o.dryRun && res.status === 404 && (op.kind === 'membership' || op.kind === 'invitation') && createdInDryRun.has(op.workspace_id))
      outcome = 'dry_run_dependent';
    else outcome = 'error';
    if (o.dryRun && op.kind === 'org' && outcome === 'created') createdInDryRun.add(op.workspace_id);
    const row: ReceiptRow = { kind: op.kind, workspace_id: op.workspace_id, status: res.status, outcome, code, request_id: res.requestId };
    if (op.ref) row.ref = op.ref;
    if (op.kind === 'membership' && outcome === 'conflict') {
      row.current_org_role = typeof j.current_org_role === 'string' ? j.current_org_role : null;
      row.current_status = typeof j.current_status === 'string' ? j.current_status : null;
      row.plan_org_role = String(op.body.org_role);
    }
    if (op.kind === 'org' || op.kind === 'personal_map') {
      const org = j.org ?? j.id;
      row.org = typeof org === 'string' ? org : op.kind === 'org' && OK.has(outcome) ? op.workspace_id : null;
    }
    rows.push(row);
    if ((i + 1) % 25 === 0) log(`  ${i + 1}/${plan.ops.length} calls`);
    if (res.status === 401 || res.status === 403) {
      aborted = `core answered ${res.status} (${code ?? 'no code'}): the token is missing, expired or lacks core:import`;
      break;
    }
  }
  if (o.dryRun && !aborted) await probeAccounts(plan, core, rows);
  return {
    format: RECEIPT_FORMAT,
    mode: o.dryRun ? 'dry_run' : 'real',
    plan_sha256: plan.plan_sha256,
    on_conflict: onConflict,
    ...(filter ? { filter } : {}),
    core_api: core.target.api,
    started_at: started,
    finished_at: new Date().toISOString(),
    aborted,
    rows,
    totals: totalsOf(rows),
  };
}

/**
 * The core runs every import call in its own transaction, so in a dry run the memberships and invitations of an org
 * that does not exist yet answer 404 and their accounts go unchecked. Check those accounts with a rolled-back
 * personal map (`PUT /imports/app-workspaces/notivelo/probe:<sub>?dry_run=true`, kind personal, owner_sub): it
 * answers 422 unknown_account for a sub that is not a core account and writes nothing.
 */
async function probeAccounts(plan: Plan, core: CoreClient, rows: ReceiptRow[]): Promise<void> {
  const confirmed = new Set<string>();
  for (const r of rows) if (r.kind === 'membership' && r.ref && OK.has(r.outcome)) confirmed.add(r.ref);
  for (const w of plan.workspaces) if (w.owner_sub && rows.some((r) => r.kind === 'personal_map' && r.workspace_id === w.id && OK.has(r.outcome))) confirmed.add(w.owner_sub);
  const toCheck = new Map<string, string>(); // sub → first workspace that needs it
  for (const r of rows) {
    if (r.outcome !== 'dry_run_dependent') continue;
    const op = plan.ops.find((x) => x.kind === r.kind && x.workspace_id === r.workspace_id && x.ref === r.ref);
    const subs = r.kind === 'membership' ? [r.ref] : [op?.body.invited_by_sub];
    for (const sub of subs) if (typeof sub === 'string' && !confirmed.has(sub) && !toCheck.has(sub)) toCheck.set(sub, r.workspace_id);
  }
  for (const [sub, workspaceId] of toCheck) {
    const res = await core.request('PUT', `/imports/app-workspaces/notivelo/${encodeURIComponent(`probe:${sub}`)}?dry_run=true`, {
      kind: 'personal',
      owner_sub: sub,
      name: 'account probe (dry run)',
      source_ref: `probe:${sub}`,
    });
    const refusal = res.json?.code;
    const result = res.json?.result;
    const code = typeof refusal === 'string' ? refusal : typeof result === 'string' ? result : null;
    const outcome = res.status >= 200 && res.status < 300 ? 'exists_same' : res.status === 422 && code === 'unknown_account' ? 'unknown_account' : 'error';
    rows.push({ kind: 'account_probe', workspace_id: workspaceId, ref: sub, status: res.status, outcome, code, request_id: res.requestId });
  }
}
