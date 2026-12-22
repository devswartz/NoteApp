// The shared task-view cases (tests/contracts/task-views.json) live on main; this branch has a copy for the native apps'
// unit tests. This fails when the two differ. Line endings don't count.
//   node scripts/check-task-cases.mjs            compares with origin/main (fetches it first)
//   node scripts/check-task-cases.mjs <git ref>  compares with that ref, no fetch
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = 'tests/contracts/task-views.json';
const root = fileURLToPath(new URL('..', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });

let ref = process.argv[2];
if (!ref) {
  git('fetch', '--quiet', '--depth=1', 'origin', 'main');
  ref = 'FETCH_HEAD';
}
if (!git('ls-tree', '--name-only', ref, '--', FILE).trim()) {
  console.log(`::warning::${FILE} is not on main yet: nothing to compare with`);
  process.exit(0);
}
const lines = (s) => s.replace(/\r\n/g, '\n');
const theirs = lines(git('show', `${ref}:${FILE}`));
const ours = lines(readFileSync(new URL(`../${FILE}`, import.meta.url), 'utf8'));
if (theirs === ours) {
  console.log(`${FILE} is the same as on main`);
  process.exit(0);
}
const byId = (s) => new Map(JSON.parse(s).cases.map((c) => [c.id, JSON.stringify(c)]));
const [a, b] = [byId(theirs), byId(ours)];
const ids = [...new Set([...a.keys(), ...b.keys()])].filter((id) => a.get(id) !== b.get(id));
console.log(`::error::${FILE} differs from main${ids.length ? ` (cases: ${ids.join(', ')})` : ' (outside the cases)'}. Change it on main, then copy it here: git checkout origin/main -- ${FILE}`);
process.exit(1);
