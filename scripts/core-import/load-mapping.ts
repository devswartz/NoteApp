// After the REAL import: exactly one org_workspaces row per workspace (change spec §1) and the leftover kept-id
// orgs of remapped personal workspaces in core_ignored_orgs. Needs migration 039 (N0: org_workspaces.kind,
// mapped_by; core_ignored_orgs), checked at run time. Backs up the current rows to a file first. Idempotent.
// Also links plan members that were never linked (sub_source user_id: sub = users.id): users.external_sub = users.id,
// but only for subs the real receipt confirms as core accounts (a membership or personal map the core accepted).
// Otherwise their first core sign-in would have to fall back to email linking.
import crypto from 'node:crypto';
import path from 'node:path';

import { type Db, hasOrgAuthoritySchema } from './db.ts';
import { stamp, writePrivateJson } from './files.ts';
import { type Plan, PlanError } from './plan.ts';
import { RECEIPT_FORMAT, type Receipt } from './run.ts';

export const LEFTOVER_REASON = 'leftover_kept_id_org_of_personal_workspace';
const OK = new Set(['created', 'mapped_existing', 'exists_same', 'updated']);

export interface LoadReport {
  backup_file: string;
  inserted: number;
  updated: number;
  unchanged: number;
  ignored_added: number;
  /** Workspaces in the plan that were not mapped, with why (ids only). */
  skipped: { workspace_id: string; why: string }[];
  /** Workspaces in the database with no org_workspaces row afterwards (e.g. created after the export). */
  unmapped: string[];
  /** Members with sub = users.id: linked now / already linked to that sub / not confirmed by the receipt / conflict. */
  users_linked: number;
  users_already_linked: number;
  users_unconfirmed: number;
  /** external_sub set to another sub, or the sub already used by another user: left alone. */
  users_link_conflict: number;
}

interface Row {
  org_id: string;
  workspace_id: string;
  org_name: string | null;
  created_at: string;
  kind: string;
  mapped_by: string | null;
}

export function loadMapping(db: Db, fullPlan: Plan, receipt: Receipt, o: { backupDir: string; now?: Date }): LoadReport {
  const schema = hasOrgAuthoritySchema(db);
  if (!schema.ok) throw new PlanError(`migration 039 (core org authority) is not applied here: missing ${schema.missing.join(', ')}. Deploy N0 first.`);
  if (receipt?.format !== RECEIPT_FORMAT || receipt.mode !== 'real') throw new PlanError('--receipt must be the receipt of the REAL import');
  if (receipt.plan_sha256 !== fullPlan.plan_sha256) throw new PlanError('--receipt is for another plan');
  // A receipt of an --only/--exclude run covers just its included workspaces: the others are not touched or reported.
  const inc = receipt.filter ? new Set(receipt.filter.included) : null;
  const plan: Plan = inc ? { ...fullPlan, workspaces: fullPlan.workspaces.filter((w) => inc.has(w.id)) } : fullPlan;
  const nowIso = (o.now ?? new Date()).toISOString();

  // Members whose sub is their users.id (never linked), and which of those subs the core confirmed.
  const unlinked = new Set<string>();
  for (const w of plan.workspaces) for (const m of w.members) if (m.sub_source === 'user_id') unlinked.add(m.user_id);
  const confirmed = new Set<string>();
  for (const r of receipt.rows) {
    if (!OK.has(r.outcome)) continue;
    if (r.kind === 'membership' && r.ref) confirmed.add(r.ref);
    if (r.kind === 'personal_map') {
      const owner = plan.workspaces.find((w) => w.id === r.workspace_id)?.owner_sub;
      if (owner) confirmed.add(owner);
    }
  }
  const extSub = db.prepare("SELECT external_sub FROM users WHERE id = ? AND id <> 'deleted-user'");
  const unlinkedNow = [...unlinked].filter((id) => {
    const u = extSub.get(id) as { external_sub: string | null } | undefined;
    return !!u && !u.external_sub;
  });

  // 1. Backup, before anything changes.
  const backup = {
    format: 'notivelo-org-workspaces-backup/1',
    taken_at: nowIso,
    org_workspaces: db.prepare('SELECT * FROM org_workspaces ORDER BY workspace_id').all(),
    core_ignored_orgs: db.prepare('SELECT * FROM core_ignored_orgs ORDER BY org_id').all(),
    /** Users whose external_sub was NULL before this run and which it may link (restore-mapping unlinks them). */
    users_unlinked_before: unlinkedNow.sort(),
  };
  const backupFile = path.join(o.backupDir, `org_workspaces-backup-${stamp(o.now)}-${crypto.randomBytes(3).toString('hex')}.json`);
  writePrivateJson(backupFile, backup);

  // 2. What each workspace maps to, from the receipt.
  const orgOk = new Map<string, string | null>(); // workspace id → org id answered (personal) / ws id (team)
  for (const r of receipt.rows) if ((r.kind === 'org' || r.kind === 'personal_map') && OK.has(r.outcome)) orgOk.set(r.workspace_id, r.org ?? null);
  const exists = new Set((db.prepare('SELECT id FROM workspaces').all() as { id: string }[]).map((r) => r.id));
  const report: LoadReport = {
    backup_file: backupFile,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    ignored_added: 0,
    skipped: [],
    unmapped: [],
    users_linked: 0,
    users_already_linked: 0,
    users_unconfirmed: 0,
    users_link_conflict: 0,
  };

  const byWs = db.prepare('SELECT org_id, workspace_id, org_name, created_at, kind, mapped_by FROM org_workspaces WHERE workspace_id = ?');
  const byOrg = db.prepare('SELECT workspace_id FROM org_workspaces WHERE org_id = ?');
  const del = db.prepare('DELETE FROM org_workspaces WHERE workspace_id = ?');
  const ins = db.prepare('INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at, kind, mapped_by) VALUES (?, ?, ?, ?, ?, ?)');
  const upd = db.prepare('UPDATE org_workspaces SET kind = ?, mapped_by = ? WHERE workspace_id = ?');
  const ignored = db.prepare('SELECT 1 AS x FROM core_ignored_orgs WHERE org_id = ?');
  const ignore = db.prepare('INSERT OR IGNORE INTO core_ignored_orgs (org_id, reason, created_at) VALUES (?, ?, ?)');

  const subTaken = db.prepare('SELECT id FROM users WHERE external_sub = ?');
  const link = db.prepare('UPDATE users SET external_sub = ?, external_linked_at = ? WHERE id = ? AND external_sub IS NULL');

  db.transaction(() => {
    for (const id of [...unlinked].sort()) {
      const u = extSub.get(id) as { external_sub: string | null } | undefined;
      if (!u) continue; // deleted since the export
      if (u.external_sub === id) report.users_already_linked++;
      else if (u.external_sub) report.users_link_conflict++;
      else if (!confirmed.has(id)) report.users_unconfirmed++;
      else if ((subTaken.all(id) as { id: string }[]).some((x) => x.id !== id)) report.users_link_conflict++;
      else {
        link.run(id, nowIso, id);
        report.users_linked++;
      }
    }
    for (const w of plan.workspaces) {
      if (!exists.has(w.id)) {
        report.skipped.push({ workspace_id: w.id, why: 'deleted_since_export' });
        continue;
      }
      if (!orgOk.has(w.id)) {
        report.skipped.push({ workspace_id: w.id, why: 'not_imported' });
        continue;
      }
      const personal = w.effective === 'personal';
      const orgId = personal ? orgOk.get(w.id) : w.id;
      if (!orgId) {
        report.skipped.push({ workspace_id: w.id, why: 'no_org_in_receipt' });
        continue;
      }
      const kind = personal ? 'personal' : 'team';
      const mappedBy = personal ? 'personal_map' : 'kept';
      const holder = byOrg.get(orgId) as { workspace_id: string } | undefined;
      if (holder && holder.workspace_id !== w.id) throw new PlanError(`org ${orgId} is already mapped to workspace ${holder.workspace_id}, not ${w.id}: nothing written`);
      const cur = byWs.get(w.id) as Row | undefined;
      if (cur && cur.org_id === orgId) {
        if (cur.kind === kind && cur.mapped_by === mappedBy) report.unchanged++;
        else {
          upd.run(kind, mappedBy, w.id);
          report.updated++;
        }
      } else {
        if (cur) del.run(w.id);
        ins.run(orgId, w.id, cur?.org_name ?? null, cur?.created_at ?? nowIso, kind, mappedBy);
        if (cur) report.updated++;
        else report.inserted++;
      }
      if (personal && !ignored.get(w.id)) {
        ignore.run(w.id, LEFTOVER_REASON, nowIso);
        report.ignored_added++;
      }
    }
  })();

  const mappedNow = new Set((db.prepare('SELECT workspace_id FROM org_workspaces').all() as { workspace_id: string }[]).map((r) => r.workspace_id));
  report.unmapped = [...exists].filter((id) => !mappedNow.has(id)).sort();
  return report;
}

/**
 * Rollback (spec §7 N1): put org_workspaces and core_ignored_orgs back exactly as a load-mapping backup file has
 * them. One transaction; columns the backup has that the table lacks (or the reverse) are left to their defaults.
 */
export function restoreMapping(
  db: Db,
  backup: { format?: string; org_workspaces?: Record<string, unknown>[]; core_ignored_orgs?: Record<string, unknown>[]; users_unlinked_before?: string[] },
): { org_workspaces: number; core_ignored_orgs: number; users_unlinked: number } {
  if (backup?.format !== 'notivelo-org-workspaces-backup/1' || !Array.isArray(backup.org_workspaces)) throw new PlanError('not a load-mapping backup file');
  const restore = (table: string, rows: Record<string, unknown>[]) => {
    const have = new Set((db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name));
    if (!have.size) {
      if (rows.length) throw new PlanError(`table ${table} does not exist here`);
      return 0;
    }
    db.prepare(`DELETE FROM ${table}`).run();
    for (const r of rows) {
      const cols = Object.keys(r).filter((c) => have.has(c) && /^\w+$/.test(c));
      db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => r[c] as string | number | null));
    }
    return rows.length;
  };
  // Users this load linked (external_sub = their own id): back to NULL, as before.
  const unlink = db.prepare('UPDATE users SET external_sub = NULL, external_linked_at = NULL WHERE id = ? AND external_sub = ?');
  return db.transaction(() => ({
    org_workspaces: restore('org_workspaces', backup.org_workspaces ?? []),
    core_ignored_orgs: restore('core_ignored_orgs', backup.core_ignored_orgs ?? []),
    users_unlinked: (backup.users_unlinked_before ?? []).reduce((n, id) => n + Number(unlink.run(id, id).changes ?? 0), 0),
  }))();
}
