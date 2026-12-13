// Operator CLI for the core org authority (docs/design/core-org-authority.md "Cutover"). Ships in the image (server/),
// runs against the server's database and core config (same env as the server):
//
//   node --import tsx server/identity/orgAuthorityCli.ts status
//   node --import tsx server/identity/orgAuthorityCli.ts diff [--log]          local vs core, live (counts + workspace ids)
//   node --import tsx server/identity/orgAuthorityCli.ts sweep                 one delta sweep now (shadow/core only)
//   node --import tsx server/identity/orgAuthorityCli.ts snapshot [--replace]  workspace_members → workspace_members_pre_core
//   node --import tsx server/identity/orgAuthorityCli.ts rebuild-check         rebuild vs snapshot (rolled back)
//   node --import tsx server/identity/orgAuthorityCli.ts rebuild --apply       truncate and rebuild workspace_members
//   node --import tsx server/identity/orgAuthorityCli.ts restore-snapshot --yes  workspace_members := snapshot (drill)
//
// Prints JSON with counts and workspace ids only (no emails, names or subs). Exit 0 ok, 1 error, 2 usage.
import { workspaceAuthority, authorityProblem } from './authority.ts';
import { fullDiff, rebuildCheck, restoreSnapshot, snapshotPreCore } from './cutover.ts';
import { runDeltaSweep, sweepStatus } from './orgSync.ts';
import { inboxStatus } from './webhookInbox.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/coreAuthority/repo.ts';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (f: string) => rest.includes(f);
const print = (o: unknown) => process.stdout.write(`${JSON.stringify(o, null, 2)}\n`);

async function main(): Promise<number> {
  switch (cmd) {
    case 'status':
      print({
        mode: workspaceAuthority(),
        problem: authorityProblem(),
        sweep: sweepStatus(),
        syncToken: !!(await withSystemScope('core cutover', (db) => repo.syncToken(db))),
        inbox: await inboxStatus(),
        mismatches: await withSystemScope('core cutover', (db) => repo.openMismatchCounts(db)),
      });
      return 0;
    case 'diff':
      print(await fullDiff({ log: flag('--log') }));
      return 0;
    case 'sweep':
      if (workspaceAuthority() === 'local') {
        process.stderr.write('the sweep runs in shadow or core only (WORKSPACE_AUTHORITY)\n');
        return 1;
      }
      print(await runDeltaSweep());
      return 0;
    case 'snapshot':
      print(await snapshotPreCore({ replace: flag('--replace') }));
      return 0;
    case 'rebuild-check':
      print(await rebuildCheck());
      return 0;
    case 'rebuild':
      if (!flag('--apply')) {
        process.stderr.write('rebuild changes workspace_members: pass --apply (or use rebuild-check)\n');
        return 2;
      }
      print(await rebuildCheck({ apply: true }));
      return 0;
    case 'restore-snapshot':
      if (!flag('--yes')) {
        process.stderr.write('restore-snapshot replaces every workspace_members row with the snapshot: pass --yes\n');
        return 2;
      }
      print(await restoreSnapshot());
      return 0;
    default:
      process.stderr.write('usage: orgAuthorityCli.ts status | diff [--log] | sweep | snapshot [--replace] | rebuild-check | rebuild --apply | restore-snapshot --yes\n');
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  },
);
