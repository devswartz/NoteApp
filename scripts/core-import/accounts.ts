// `export-accounts`: Notivelo users → the core's account import file, format `notivelo-account-import/1`
// (Church Platform core/service/src/import/README.md, schema.ts; sample-notivelo-import.json). The core operator
// loads it with `core-admin import <file> --dry-run --allow-existing`, then the same without --dry-run: the account
// top-up before N1 (accounts created in Notivelo since the core-v1.1 import). Ids unchanged: user_id = users.id = sub.
//
// THE FILE HOLDS EMAILS AND BCRYPT HASHES. It is written 0600, never overwritten, never printed; only counts are.
//
// Accounts only: `workspaces` is [] and every `workspace_ids` is []. Orgs and memberships come from the N1 plan
// (export/import), which classifies personal workspaces; the account import would make every workspace a team org.
//
// The core refuses the WHOLE file on any bad row, so rows it would reject are skipped here (counted by reason):
//   deleted_user_placeholder  the stand-in author of deleted users' content (never an account)
//   id_not_canonical_uuid     users.id is not a canonical lower-case UUID (v1-8, RFC 9562 variant)
//   linked_to_other_sub       users.external_sub is set to another id: the account already exists in the core
//   email_not_verified        email_verified_at is empty: the import takes the verified (attested) cohort only
//   invalid_email             the core's normalizeIdentifier rejects it (NFKC, trim, lower-case, 3-320, one @…)
//   duplicate_email           two users with the same normalized email (all of them are skipped)
//   no_password               password_hash is not bcrypt cost 10 ($2a$10$ / $2b$10$): the format needs one
import type { Db } from './db.ts';

export const ACCOUNT_FORMAT = 'notivelo-account-import/1';
const DELETED_USER_ID = 'deleted-user';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BCRYPT_10 = /^\$2[ab]\$10\$[./A-Za-z0-9]{53}$/;

/** One user row of the core's format; exactly these keys (the core refuses unknown fields). */
export interface AccountRow {
  user_id: string;
  email: string;
  bcrypt_hash: string;
  display_name: string;
  verified: true;
  workspace_ids: { workspace_id: string; role: string }[];
}
/** The whole file; exactly these keys. */
export interface AccountFile {
  workspaces: { workspace_id: string; name: string }[];
  users: AccountRow[];
}

export const SKIP_REASONS = [
  'deleted_user_placeholder',
  'id_not_canonical_uuid',
  'linked_to_other_sub',
  'email_not_verified',
  'invalid_email',
  'duplicate_email',
  'no_password',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export interface AccountCounts {
  /** Every row of `users`, the deleted-user placeholder included. */
  total: number;
  exported: number;
  /** Rows with a usable bcrypt cost-10 hash / without one (whatever else applies to them). */
  with_password: number;
  without_password: number;
  /** Exported rows whose external_sub = users.id (imported in v1.1; the core answers exists_same). */
  already_linked: number;
  /**
   * Users never linked (external_sub empty): exported (the core creates the account with sub = users.id;
   * load-mapping links it after the N1 import) / skipped (their N1 memberships would be unknown_account).
   */
  not_linked_exported: number;
  not_linked_skipped: number;
  skipped: Record<SkipReason, number>;
  /**
   * The never-linked skipped users by reason (= not_linked_skipped): they have no core account, so after the switch
   * to Notivelo-ID-only sign-in (AUTH_MODE=oidc) they cannot sign in. A risk to report (counts only).
   */
  no_core_account: Record<SkipReason, number>;
}

/** The core's normalizeIdentifier (core/service/src/webauthn.ts), kept identical. */
export function normalizeEmail(raw: string): string | null {
  const s = raw.normalize('NFKC').trim().toLowerCase();
  if (s.length < 3 || s.length > 320 || /\s/.test(s)) return null;
  const at = s.lastIndexOf('@');
  if (at < 1 || at === s.length - 1) return null;
  return s;
}

interface UserRow {
  id: string;
  email: string | null;
  name: string | null;
  password_hash: string | null;
  email_verified_at: string | null;
  external_sub: string | null;
}

/** Read every user and build the import file. Read-only. */
export function buildAccounts(db: Db): { file: AccountFile; counts: AccountCounts } {
  const rows = db
    .prepare('SELECT id, email, name, password_hash, email_verified_at, external_sub FROM users ORDER BY created_at, id')
    .all() as UserRow[];
  const zero = () => Object.fromEntries(SKIP_REASONS.map((r) => [r, 0])) as Record<SkipReason, number>;
  const skipped = zero();
  const noCore = zero();
  const counts: AccountCounts = { total: rows.length, exported: 0, with_password: 0, without_password: 0, already_linked: 0, not_linked_exported: 0, not_linked_skipped: 0, skipped, no_core_account: noCore };
  const candidates: { row: AccountRow; linked: boolean; notLinked: boolean }[] = [];
  const byEmail = new Map<string, number>();
  for (const u of rows) {
    const hash = typeof u.password_hash === 'string' && BCRYPT_10.test(u.password_hash) ? u.password_hash : null;
    if (hash) counts.with_password++;
    else counts.without_password++;
    const email = typeof u.email === 'string' ? normalizeEmail(u.email) : null;
    let why: SkipReason | null = null;
    if (u.id === DELETED_USER_ID) why = 'deleted_user_placeholder';
    else if (!UUID.test(u.id)) why = 'id_not_canonical_uuid';
    else if (u.external_sub && u.external_sub !== u.id) why = 'linked_to_other_sub';
    else if (!u.email_verified_at) why = 'email_not_verified';
    else if (!email) why = 'invalid_email';
    else if (!hash) why = 'no_password';
    if (why) {
      skipped[why]++;
      if (!u.external_sub && why !== 'deleted_user_placeholder') {
        counts.not_linked_skipped++;
        noCore[why]++;
      }
      continue;
    }
    byEmail.set(email!, (byEmail.get(email!) ?? 0) + 1);
    candidates.push({
      row: {
        user_id: u.id,
        email: email!,
        bcrypt_hash: hash!,
        // The core trims and takes at most 200 characters (empty → null on its side).
        display_name: Array.from((u.name ?? '').trim()).slice(0, 200).join('').trim(),
        verified: true,
        workspace_ids: [],
      },
      linked: u.external_sub === u.id,
      notLinked: !u.external_sub,
    });
  }
  const users: AccountRow[] = [];
  for (const c of candidates) {
    if ((byEmail.get(c.row.email) ?? 0) > 1) {
      skipped.duplicate_email++;
      if (c.notLinked) {
        counts.not_linked_skipped++;
        noCore.duplicate_email++;
      }
      continue;
    }
    users.push(c.row);
    if (c.linked) counts.already_linked++;
    if (c.notLinked) counts.not_linked_exported++;
  }
  counts.exported = users.length;
  return { file: { workspaces: [], users }, counts };
}

/** What the CLI prints: counts only (no id, email, name or hash). */
export function accountCountLines(c: AccountCounts): string[] {
  const sk = SKIP_REASONS.filter((r) => c.skipped[r]).map((r) => `${r} ${c.skipped[r]}`);
  const nSkipped = SKIP_REASONS.reduce((n, r) => n + c.skipped[r], 0);
  return [
    `users ${c.total}: with password ${c.with_password}, without password ${c.without_password}`,
    `exported ${c.exported} (already linked with sub = id ${c.already_linked}, never linked ${c.not_linked_exported}), skipped ${nSkipped}${sk.length ? `: ${sk.join(', ')}` : ''}`,
    `never linked (external_sub empty): exported ${c.not_linked_exported}, skipped ${c.not_linked_skipped}`,
    riskLine(c),
  ];
}

/** Users the top-up leaves without a core account: they cannot sign in once sign-in is Notivelo ID only. */
function riskLine(c: AccountCounts): string {
  const by = SKIP_REASONS.filter((r) => c.no_core_account[r]).map((r) => `${r} ${c.no_core_account[r]}`);
  return by.length
    ? `RISK after the switch to Notivelo ID sign-in: ${c.not_linked_skipped} user(s) get no core account and cannot sign in (${by.join(', ')})`
    : 'RISK after the switch to Notivelo ID sign-in: none (every user without a core account is exported)';
}
