// `accounts-receipt`: reads the core's account import receipt (format `notivelo-account-import-receipt/1`, written by
// `core-admin import <users.json> … --receipt <file>`; Church Platform core/service/src/import/notivelo.ts) and checks
// it against this Notivelo database (export-accounts' view). Prints counts only: the receipt holds ids and codes,
// never an email or a hash, and this never prints an id either.
//
// What the core (core-v1.10.1) does with --allow-existing for an account that already exists:
//   - same provenance (imported_from notivelo, source_ref user:<id>) and the email identifier points at it →
//     `exists_same`, left untouched. The password hash and the display name are NOT compared: a password changed in
//     Notivelo after the account was imported keeps the OLD password at the core, and the receipt cannot show it.
//     (A hash already rehashed to Argon2id at a core sign-in is also left as it is.)
//   - the email is not (or no longer) that account's identifier, or another account has it → `conflict`
//     (`import_conflict`), never overwritten.
// So `password_drift` counts only account problems whose code names the password (a core that compares hashes would
// report them); with core-v1.10.1 it is always 0 and says so.
import { buildAccounts } from './accounts.ts';
import type { Db } from './db.ts';

export const ACCOUNT_RECEIPT_FORMAT = 'notivelo-account-import-receipt/1';

type Tally = { created: number; exists_same: number; conflict: number; failed: number };
/** The fields of the core's ImportReceipt that are read here (it has more). */
export interface AccountReceipt {
  format: string;
  dryRun: boolean;
  status: 'completed' | 'completed_with_conflicts' | 'refused';
  refusal: string | null;
  cohortId: string;
  attestation: 'created' | 'exists_same' | null;
  input: { workspaces: number; users: number; memberships: number };
  counts: { accounts: Tally; organizations: Tally; memberships: Tally; installations: Tally };
  problems: { kind: string; id: string; code: string }[];
  validationErrors: { path: string; code: string }[];
}

const PASSWORD_CODE = /password|hash|credential/i;

export interface AccountReceiptCheck {
  ok: boolean;
  lines: string[];
  password_drift: number;
}

const REFUSALS: Record<string, string> = {
  target_not_empty: 'the core already has accounts: add --allow-existing',
  cohort_changed:
    'this --cohort id was already attested for another user list (new or removed users since): run again with a NEW --cohort id and the owner\'s --attested-on / --statement',
  validation_failed: 'the file has invalid rows (paths and codes below): nothing was written',
};

export function checkAccountReceipt(db: Db, file: string, r: AccountReceipt): AccountReceiptCheck {
  const lines: string[] = [];
  if (r?.format !== ACCOUNT_RECEIPT_FORMAT) return { ok: false, password_drift: 0, lines: [`${file}: not a core account import receipt (format ${JSON.stringify(r?.format ?? null)})`] };
  const { file: exported, counts } = buildAccounts(db);
  const linked = new Set<string>();
  const neverLinked = new Set<string>();
  const ex = db.prepare('SELECT id, external_sub FROM users').all() as { id: string; external_sub: string | null }[];
  const sub = new Map(ex.map((u) => [u.id, u.external_sub]));
  for (const u of exported.users) (sub.get(u.user_id) === u.user_id ? linked : neverLinked).add(u.user_id);

  const a = r.counts.accounts;
  lines.push(`Core account receipt ${file}: ${r.dryRun ? 'DRY RUN' : 'REAL'}, status ${r.status}${r.refusal ? ` (${r.refusal})` : ''}, cohort ${r.cohortId}, attestation ${r.attestation ?? '-'}`);
  if (r.refusal) lines.push(`  REFUSED: ${REFUSALS[r.refusal] ?? r.refusal}`);
  for (const v of r.validationErrors ?? []) lines.push(`  invalid: ${v.path} ${v.code}`);
  const sum = a.created + a.exists_same + a.conflict + a.failed;
  lines.push(`  input users ${r.input.users}; this database exports ${counts.exported} now${r.input.users === counts.exported ? '' : ' (DIFFERENT: an older file, or users changed since the export)'}`);
  lines.push(`  accounts: created ${a.created}, exists_same ${a.exists_same}, conflict ${a.conflict}, failed ${a.failed}`);
  if (!r.refusal && sum !== r.input.users) lines.push(`  accounts counted ${sum} ≠ input users ${r.input.users}`);
  // New accounts can only be users never linked here (linked = their core account already exists).
  if (a.created > neverLinked.size) lines.push(`  created ${a.created} > never-linked users exported ${neverLinked.size}: check the file is from this database`);
  const accountProblems = (r.problems ?? []).filter((p) => p.kind === 'account');
  const drift = accountProblems.filter((p) => PASSWORD_CODE.test(p.code));
  const other = accountProblems.filter((p) => !PASSWORD_CODE.test(p.code));
  const by = (ps: typeof accountProblems) => {
    let l = 0;
    let n = 0;
    let gone = 0;
    for (const p of ps) {
      if (linked.has(p.id)) l++;
      else if (neverLinked.has(p.id)) n++;
      else gone++;
    }
    return `already linked ${l}, never linked ${n}, not in this export ${gone}`;
  };
  if (other.length) lines.push(`  account conflicts ${other.length} (${by(other)}): email at the core differs or belongs to another core account; never overwritten`);
  lines.push(
    `  password_drift ${drift.length}${drift.length ? ` (${by(drift)})` : ''}: accounts the core reported because the password hash differs` +
      (drift.length ? '' : '. NOTE: core-v1.10.1 does not compare hashes or names on re-runs (exists_same), so 0 does not prove that no password changed since the import'),
  );
  const ok = r.status === 'completed' && !r.refusal && a.conflict === 0 && a.failed === 0 && sum === r.input.users;
  lines.push(ok ? '  CLEAN: completed, 0 conflicts, 0 failed' : '  NOT CLEAN: see above');
  return { ok, lines, password_drift: drift.length };
}
