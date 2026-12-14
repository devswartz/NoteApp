// Moves uploads from before migration 042 ($DATA_DIR/files/<id><ext>) into the configured object store.
// docs/design/file-storage.md ("Migrating existing files"). Inside the app container, with the app's environment:
//
//   node --import tsx scripts/storage-migrate.ts --dry-run     what would move, and how many objects would be written
//   node --import tsx scripts/storage-migrate.ts               move, then verify every stored file
//   node --import tsx scripts/storage-migrate.ts --verify-only check every row's object; changes nothing
//   add --quiet for the summary alone
//
// Idempotent and safe while the server runs. Source files are left in place. Exit code 0 and a last line "PASS …"
// when every row that has a file is in the store and verified; "FAIL: …" (exit 1) otherwise.
import { migrateLegacyFiles } from '../server/storage/migrate.ts';
import { fileStorage } from '../server/storage/files.ts';

const args = new Set(process.argv.slice(2));
for (const a of args)
  if (!['--dry-run', '--verify-only', '--quiet'].includes(a)) {
    console.error(`Unknown option ${a}. Use --dry-run, --verify-only or --quiet.`);
    process.exit(2);
  }
const dryRun = args.has('--dry-run') || args.has('--verify-only');
const quiet = args.has('--quiet');

const { provider, prefix } = fileStorage();
console.log(`store: ${provider}, prefix "${prefix}"${dryRun ? ' (dry run)' : ''}`);

const r = await migrateLegacyFiles({
  dryRun,
  verify: !args.has('--dry-run'),
  log: quiet || args.has('--verify-only') ? undefined : (l) => console.log(l),
});
const mb = (r.bytes / 1048576).toFixed(1);
console.log(
  `legacy rows: ${r.legacy}; ${dryRun ? 'would move' : 'moved'}: ${r.migrated} (${mb} MB), objects ${dryRun ? 'to write' : 'written'}: ${r.uploaded}; ` +
    `missing on disk: ${r.missing.length}; size differs: ${r.sizeMismatch.length}; failed: ${r.failed.length}; verified: ${r.verified}, bad: ${r.unverified.length}`,
);
if (r.missing.length) console.log(`missing: ${r.missing.slice(0, 20).join(' ')}${r.missing.length > 20 ? ' …' : ''}`);
if (r.unverified.length) console.log(`bad: ${r.unverified.slice(0, 20).join(' ')}${r.unverified.length > 20 ? ' …' : ''}`);

// Rows whose file was already missing on disk are reported, not failed: there is nothing to move.
const problems = r.failed.length + r.unverified.length;
if (args.has('--dry-run')) console.log('PASS dry run (nothing changed)');
else if (problems) {
  console.log(`FAIL: ${r.failed.length} failed, ${r.unverified.length} bad`);
  process.exitCode = 1;
} else console.log(`PASS ${r.verified} stored files verified`);
// The database handle and timers would keep the process alive.
process.exit(process.exitCode ?? 0);
