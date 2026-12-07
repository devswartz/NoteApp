// Prepares a release inside the pull request that ships it (no separate release PR any more; docs/RELEASING.md).
//
//   node scripts/release-prep.mjs patch|minor|major|X.Y.Z
//
// Sets the version in package.json and package-lock.json and makes sure CHANGELOG.md has a `## vX.Y.Z` section:
// an existing `## Unreleased` section is renamed, otherwise a stub with a TODO is added (release.yml refuses a section
// that still says TODO). Commit the three files with the change; after the merge, run the release (scripts/release.sh).
import { readFileSync, writeFileSync } from 'node:fs';

const arg = process.argv[2];
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const [ma, mi, pa] = pkg.version.split('.').map(Number);
const version =
  arg === 'patch' ? `${ma}.${mi}.${pa + 1}`
  : arg === 'minor' ? `${ma}.${mi + 1}.0`
  : arg === 'major' ? `${ma + 1}.0.0`
  : /^\d+\.\d+\.\d+$/.test(arg ?? '') ? arg
  : null;
if (!version) {
  console.error('usage: node scripts/release-prep.mjs patch|minor|major|X.Y.Z');
  process.exit(2);
}
const tag = `v${version}`;

// package.json: change only the version line, keep the formatting.
const pkgText = readFileSync('package.json', 'utf8');
writeFileSync('package.json', pkgText.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));

// package-lock.json: the top-level and the root package's version (npm writes 2-space JSON with a final newline).
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
lock.version = version;
if (lock.packages?.['']) lock.packages[''].version = version;
writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n');

// CHANGELOG.md
let log = readFileSync('CHANGELOG.md', 'utf8');
let what;
if (new RegExp(`^## ${tag.replace(/\./g, '\\.')}\\s*$`, 'm').test(log)) {
  what = `already has a ## ${tag} section`;
} else if (/^## Unreleased\s*$/im.test(log)) {
  log = log.replace(/^## Unreleased\s*$/im, `## ${tag}`);
  what = `## Unreleased renamed to ## ${tag}`;
} else {
  const at = log.search(/^## /m);
  const stub = `## ${tag}\n\n### Changed\n- TODO: what changed, for users (#PR).\n\n`;
  log = at < 0 ? `${log.trimEnd()}\n\n${stub}` : log.slice(0, at) + stub + log.slice(at);
  what = `## ${tag} stub added: replace its TODO`;
}
writeFileSync('CHANGELOG.md', log);

console.log(`${pkg.version} -> ${version}: package.json, package-lock.json; CHANGELOG.md ${what}.`);
console.log(`Commit them in this pull request. After the merge: scripts/release.sh <PR number>`);
