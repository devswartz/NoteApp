// N1 import tool: Notivelo workspaces, memberships and pending invites → the identity core (operator imports).
// Runbook: docs/design/core-org-import.md. Run with the server's tooling and DB settings (same env as the server):
//
//   node --import tsx scripts/core-import/cli.ts export       --out <plan.json> [--personal <ws>]… [--team <ws>]… [--app-roles legacy|none] [--force]
//   node --import tsx scripts/core-import/cli.ts export-accounts --out <users.json>   (the core's account import file, 0600, never overwritten)
//   node --import tsx scripts/core-import/cli.ts accounts-receipt --receipt <core account import receipt>…   (counts only; exit 1 unless clean)
//   node --import tsx scripts/core-import/cli.ts summary      --plan <plan.json> [--receipt <receipt.json>]…
//   node --import tsx scripts/core-import/cli.ts import       --plan <plan.json> --receipts <dir> --dry-run [--on-conflict keep_higher]                       <core options>
//   node --import tsx scripts/core-import/cli.ts import       --plan <plan.json> --receipts <dir> --dry-run-receipt <file> [--on-conflict keep_higher] [--allow-ambiguous] <core options>
//   node --import tsx scripts/core-import/cli.ts load-mapping --plan <plan.json> --receipt <real receipt> --backup-dir <dir>
//   node --import tsx scripts/core-import/cli.ts diff         [--out <report.json>] <core options>
//   node --import tsx scripts/core-import/cli.ts restore-mapping --backup <org_workspaces-backup-….json>   (rollback)
//
// Core options: [--core-url https://<core>/v1] [--core-internal http://<lan address>:8080] and a token:
//   --token-file <file>  (a bearer access token, first line), or
//   --key-file <pkcs8 pem> --client-id <id> --kid <kid> [--scope "<scopes>"]  (private_key_jwt client_credentials)
// Defaults come from the server env: CORE_API_URL / CORE_ISSUER, CORE_INTERNAL_URL; for `diff` also
// CORE_SERVICE_KEY_FILE, CORE_SERVICE_KEY_ID and the client `notivelo-core`.
//
// Never prints the plan (it holds invitation emails), the accounts file (emails, bcrypt hashes), a token or a key. Exit codes: 0 clean, 1 differences or
// refusals found, 2 usage or setup error.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CoreClient, coreTarget, tokenFromFile, tokenFromKey, type TokenSource } from './core-client.ts';
import { type AccountReceipt, checkAccountReceipt } from './account-receipt.ts';
import { accountCountLines, buildAccounts } from './accounts.ts';
import { type Db, openDb } from './db.ts';
import { diffAll, diffLines } from './diff.ts';
import { readJson, stamp, writePrivateJson } from './files.ts';
import { loadMapping, restoreMapping } from './load-mapping.ts';
import { buildPlan, checkPlan, type Plan } from './plan.ts';
import { type Receipt, runPlan } from './run.ts';
import { summaryLines } from './summary.ts';

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Tests inject a database handle; the CLI opens the server's database. */
  openDb?: (readonly: boolean) => { db: Db; driver: string; close: () => void };
  env?: NodeJS.ProcessEnv;
}

class UsageError extends Error {}

const MULTI = new Set(['personal', 'team', 'receipt']);
const FLAGS = new Set(['dry-run', 'force', 'allow-ambiguous']);

function parseArgs(argv: string[]): { cmd: string; one: Map<string, string>; many: Map<string, string[]>; flags: Set<string> } {
  const [cmd, ...rest] = argv;
  const one = new Map<string, string>();
  const many = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UsageError(`unexpected argument ${a}`);
    const name = a.slice(2);
    if (FLAGS.has(name)) {
      flags.add(name);
      continue;
    }
    const v = rest[++i];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`--${name} needs a value`);
    if (MULTI.has(name)) many.set(name, [...(many.get(name) ?? []), v]);
    else one.set(name, v);
  }
  // A repeatable option given exactly once is also a single value (load-mapping reads --receipt as one file; summary takes several).
  for (const [name, vals] of many) if (vals.length === 1) one.set(name, vals[0]);
  return { cmd: cmd ?? '', one, many, flags };
}

function need(one: Map<string, string>, name: string): string {
  const v = one.get(name);
  if (!v) throw new UsageError(`--${name} is required`);
  return v;
}

function coreClient(one: Map<string, string>, env: NodeJS.ProcessEnv, defaults: { clientId: string; scope: string; keyFromEnv: boolean }): CoreClient {
  const target = coreTarget({ coreUrl: one.get('core-url'), internal: one.get('core-internal') }, env);
  let token: TokenSource;
  const tokenFile = one.get('token-file');
  const keyFile = one.get('key-file') ?? (defaults.keyFromEnv ? env.CORE_SERVICE_KEY_FILE : undefined);
  if (tokenFile) token = tokenFromFile(tokenFile);
  else if (keyFile) {
    const kid = one.get('kid') ?? (defaults.keyFromEnv ? env.CORE_SERVICE_KEY_ID : undefined);
    if (!kid) throw new UsageError('--kid is required with --key-file');
    token = tokenFromKey(target, { keyFile, clientId: one.get('client-id') ?? defaults.clientId, kid, scope: one.get('scope') ?? defaults.scope });
  } else throw new UsageError('a token is required: --token-file <file> or --key-file <pem> --kid <kid> [--client-id <id>]');
  return new CoreClient(target, token);
}

function loadPlan(file: string): Plan {
  const p = readJson<Plan>(file);
  checkPlan(p);
  return p;
}

export async function main(argv: string[], io: Io = { out: (l) => console.log(l), err: (l) => console.error(l) }): Promise<number> {
  const env = io.env ?? process.env;
  const open = io.openDb ?? ((readonly: boolean) => openDb({ readonly }));
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(argv);
  } catch (err) {
    io.err(`core-import: ${(err as Error).message}`);
    return 2;
  }
  const { cmd, one, many, flags } = args;
  try {
    switch (cmd) {
      case 'export': {
        const out = need(one, 'out');
        const appRoles = one.get('app-roles') ?? 'legacy';
        if (appRoles !== 'legacy' && appRoles !== 'none') throw new UsageError('--app-roles is legacy or none');
        const h = open(true);
        const plan = (() => {
          try {
            return buildPlan(h.db, { personal: many.get('personal'), team: many.get('team'), appRoles, driver: h.driver });
          } finally {
            h.close();
          }
        })();
        writePrivateJson(out, plan, flags.has('force'));
        const amb = plan.workspaces.filter((w) => w.classification === 'ambiguous').length;
        io.out(`plan written to ${out} (0600; holds invitation emails: keep it on this server, never print or commit it)`);
        io.out(`workspaces ${plan.workspaces.length}, calls ${plan.ops.length}, ambiguous ${amb}, plan ${plan.plan_sha256.slice(0, 12)}`);
        io.out(`review: node --import tsx scripts/core-import/cli.ts summary --plan ${out}`);
        return 0;
      }
      case 'export-accounts': {
        const out = need(one, 'out');
        if (flags.has('force')) throw new UsageError('export-accounts never overwrites: remove the old file first');
        const h = open(true);
        const r = (() => {
          try {
            return buildAccounts(h.db);
          } finally {
            h.close();
          }
        })();
        writePrivateJson(out, r.file);
        io.out(`accounts written to ${out} (0600; holds emails and bcrypt hashes: hand it over root-to-root, never print, copy into chat or commit it)`);
        for (const l of accountCountLines(r.counts)) io.out(l);
        return 0;
      }
      case 'accounts-receipt': {
        const files = many.get('receipt') ?? [];
        if (!files.length) throw new UsageError('--receipt is required (the core's account import receipt; repeatable)');
        const h = open(true);
        try {
          let ok = true;
          for (const f of files) {
            const r = checkAccountReceipt(h.db, path.basename(f), readJson<AccountReceipt>(f));
            for (const l of r.lines) io.out(l);
            ok &&= r.ok;
          }
          return ok ? 0 : 1;
        } finally {
          h.close();
        }
      }
      case 'summary': {
        const plan = loadPlan(need(one, 'plan'));
        const receipts = (many.get('receipt') ?? []).map((f) => ({ file: path.basename(f), receipt: readJson<Receipt>(f) }));
        for (const l of summaryLines(plan, receipts)) io.out(l);
        return 0;
      }
      case 'import': {
        const plan = loadPlan(need(one, 'plan'));
        const dir = need(one, 'receipts');
        const dryRun = flags.has('dry-run');
        const drFile = one.get('dry-run-receipt');
        if (dryRun && drFile) throw new UsageError('--dry-run and --dry-run-receipt exclude each other');
        if (!dryRun && !drFile) throw new UsageError('pass --dry-run, or --dry-run-receipt <file> for the real run');
        const onConflict = one.get('on-conflict') ?? null;
        if (onConflict !== null && onConflict !== 'keep_higher') throw new UsageError('--on-conflict is keep_higher (memberships only)');
        const core = coreClient(one, env, { clientId: 'core-import', scope: 'core:import', keyFromEnv: false });
        const receipt = await runPlan(plan, core, {
          dryRun,
          onConflict,
          allowAmbiguous: flags.has('allow-ambiguous'),
          dryRunReceipt: drFile ? readJson<Receipt>(drFile) : undefined,
          log: io.err,
        });
        const file = path.join(dir, `receipt-${dryRun ? 'dry-run' : 'real'}-${stamp()}.json`);
        writePrivateJson(file, receipt);
        io.out(`receipt written to ${file}`);
        for (const l of summaryLines(plan, [{ file: path.basename(file), receipt }]).slice(summaryLines(plan).length)) io.out(l);
        const t = receipt.totals;
        return receipt.aborted || t.conflicts || t.unknown_account || t.errors ? 1 : 0;
      }
      case 'load-mapping': {
        const plan = loadPlan(need(one, 'plan'));
        const receipt = readJson<Receipt>(need(one, 'receipt'));
        const h = open(false);
        try {
          const r = loadMapping(h.db, plan, receipt, { backupDir: need(one, 'backup-dir') });
          io.out(`backup of org_workspaces and core_ignored_orgs: ${r.backup_file}`);
          io.out(`org_workspaces: inserted ${r.inserted}, updated ${r.updated}, unchanged ${r.unchanged}; core_ignored_orgs added ${r.ignored_added}`);
          io.out(
            `users (sub = users.id): linked ${r.users_linked}, already linked ${r.users_already_linked}, ` +
              `not confirmed by the receipt ${r.users_unconfirmed}, conflict ${r.users_link_conflict}`,
          );
          for (const s of r.skipped) io.out(`skipped workspace ${s.workspace_id}: ${s.why}`);
          for (const id of r.unmapped) io.out(`UNMAPPED workspace ${id} (not in this plan: export and import again)`);
          return r.skipped.length || r.unmapped.length || r.users_unconfirmed || r.users_link_conflict ? 1 : 0;
        } finally {
          h.close();
        }
      }
      case 'restore-mapping': {
        const backup = readJson<Parameters<typeof restoreMapping>[1]>(need(one, 'backup'));
        const h = open(false);
        try {
          const r = restoreMapping(h.db, backup);
          io.out(`restored org_workspaces ${r.org_workspaces} rows, core_ignored_orgs ${r.core_ignored_orgs} rows; users unlinked ${r.users_unlinked}`);
          return 0;
        } finally {
          h.close();
        }
      }
      case 'diff': {
        const core = coreClient(one, env, { clientId: env.CORE_SERVICE_CLIENT_ID || 'notivelo-core', scope: 'core:orgs.read core:members.read', keyFromEnv: true });
        const h = open(true);
        try {
          const r = await diffAll(h.db, core);
          const out = one.get('out');
          if (out) writePrivateJson(out, r, flags.has('force'));
          for (const l of diffLines(r)) io.out(l);
          return r.total_difference === 0 ? 0 : 1;
        } finally {
          h.close();
        }
      }
      default:
        throw new UsageError(`unknown command "${cmd}" (export, export-accounts, accounts-receipt, summary, import, load-mapping, diff, restore-mapping; see docs/design/core-org-import.md)`);
    }
  } catch (err) {
    io.err(`core-import ${cmd}: ${(err as Error).message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`core-import: ${(err as Error).message}`);
      process.exit(2);
    },
  );
}
