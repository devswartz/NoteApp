// The shared task-view cases (tests/contracts/task-views.json) live on main; this branch has a copy for the native apps'
// unit tests. This fails when the two differ. Line endings don't count.
//   node scripts/check-task-cases.mjs            compares with origin/main as last fetched (run `git fetch origin main` first)
//   node scripts/check-task-cases.mjs <git ref>  compares with that ref
// It only reads: a fetch from here (with --depth above all) would change the repository for every worktree that shares it.
// CI fetches main in the step before (.github/workflows/rewrite.yml).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = 'tests/contracts/task-views.json';
const root = fileURLToPath(new URL('..', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });

const ref = process.argv[2] ?? 'origin/main';
const has = (...args) => {
  try {
    return git(...args).trim() !== '';
  } catch {
    return false;
  }
};
if (!has('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) {
  console.log(`::error::There is no ${ref} here to compare with. Fetch it first: git fetch origin main`);
  process.exit(1);
}
if (!has('ls-tree', '--name-only', ref, '--', FILE)) {
  console.log(`::error::${FILE} is not on ${ref}. Fetch it first (git fetch origin main); the cases are changed on main and copied here`);
  process.exit(1);
}
const lines = (s) => s.replace(/\r\n/g, '\n');
const theirs = lines(git('show', `${ref}:${FILE}`));
const ours = lines(readFileSync(new URL(`../${FILE}`, import.meta.url), 'utf8'));
if (theirs === ours) {
  console.log(`${FILE} is the same as on ${ref}`);
  process.exit(0);
}
const byId = (s) => new Map(JSON.parse(s).cases.map((c) => [c.id, JSON.stringify(c)]));
const [a, b] = [byId(theirs), byId(ours)];
const ids = [...new Set([...a.keys(), ...b.keys()])].filter((id) => a.get(id) !== b.get(id));
console.log(`::error::${FILE} differs from ${ref}${ids.length ? ` (cases: ${ids.join(', ')})` : ' (outside the cases)'}. Change it on main, then copy it here: git checkout origin/main -- ${FILE}`);
process.exit(1);
