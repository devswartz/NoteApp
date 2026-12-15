#!/usr/bin/env node
// Fetch the private suite packages (combined-app plan: @suite/contracts, @suite-app/<app>-web) before `npm ci`.
//
// The packages are npm-pack tarballs attached to GitHub releases of private repos. package.json depends on them as
// `file:vendor/suite/<asset>.tgz` and package-lock.json holds each tarball's sha512 integrity. The tarballs are never
// committed (this repo is public: vendor/suite/*.tgz is git-ignored). This script downloads every tarball that
// package.json names and that is missing, then checks it against the lockfile integrity, so `npm ci` installs
// exactly the locked bytes.
//
// Where each tarball comes from: vendor/suite/sources.json, { "<asset>.tgz": { "repo": "owner/name", "tag": "…" } }.
//
// The token (fine-grained, read-only "Contents" on those repos), first one found:
//   SUITE_PACKAGES_TOKEN        env (CI: the repo secret of the same name)
//   SUITE_PACKAGES_TOKEN_FILE   path to a file holding it
//   /run/secrets/suite_packages_token   a BuildKit secret mount (Dockerfile), never a layer
// No token is needed when every tarball is already there (e.g. fetched on the runner before `docker build`).
//
//   node scripts/fetch-suite-packages.mjs           fetch what is missing, verify everything
//   node scripts/fetch-suite-packages.mjs --check   verify only, never download
// A no-op (exit 0) while package.json has no file:vendor/suite/ dependency. Docs: docs/combined-app/suite-packages.md
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = 'vendor/suite/';
const checkOnly = process.argv.includes('--check');

const readJson = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const fail = (msg) => {
  console.error(`fetch-suite-packages: ${msg}`);
  process.exit(1);
};

/** { name, file } for every dependency on a vendored suite tarball. */
function wanted() {
  const pkg = readJson('package.json');
  const out = [];
  for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
    for (const [name, spec] of Object.entries(deps ?? {})) {
      const m = /^file:(?:\.\/)?(.+)$/.exec(String(spec));
      if (m && m[1].startsWith(VENDOR) && m[1].endsWith('.tgz')) out.push({ name, file: m[1] });
    }
  }
  return out;
}

/** The lockfile integrity of package `name` (sha512-…), or null. */
function lockedIntegrity(name, file) {
  const lock = readJson('package-lock.json');
  const e = lock.packages?.[`node_modules/${name}`];
  if (!e) return null;
  if (e.resolved && e.resolved.replace(/^file:(?:\.\/)?/, '') !== file) fail(`${name}: lockfile resolves ${e.resolved}, package.json says file:${file}`);
  return e.integrity ?? null;
}

function token() {
  if (process.env.SUITE_PACKAGES_TOKEN?.trim()) return process.env.SUITE_PACKAGES_TOKEN.trim();
  for (const f of [process.env.SUITE_PACKAGES_TOKEN_FILE, '/run/secrets/suite_packages_token']) {
    if (f && fs.existsSync(f)) {
      const t = fs.readFileSync(f, 'utf8').trim();
      if (t) return t;
    }
  }
  return null;
}

async function gh(url, tok, accept) {
  // fetch drops Authorization when the asset download redirects to the storage host, as it must.
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${tok}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'notivelo-ci' },
    redirect: 'follow',
  });
  if (!res.ok) fail(`${url}: HTTP ${res.status}${res.status === 404 ? ' (no such release/asset, or the token cannot read the repo)' : ''}`);
  return res;
}

async function download(file, tok) {
  const asset = path.basename(file);
  const src = readJson(`${VENDOR}sources.json`)[asset];
  if (!src?.repo || !src?.tag) fail(`${asset}: not in ${VENDOR}sources.json`);
  const rel = await (await gh(`https://api.github.com/repos/${src.repo}/releases/tags/${encodeURIComponent(src.tag)}`, tok, 'application/vnd.github+json')).json();
  const a = (rel.assets ?? []).find((x) => x.name === asset);
  if (!a) fail(`${asset}: release ${src.repo}@${src.tag} has no such asset`);
  const body = Buffer.from(await (await gh(a.url, tok, 'application/octet-stream')).arrayBuffer());
  const dest = path.join(root, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(`${dest}.part`, body);
  fs.renameSync(`${dest}.part`, dest);
  console.log(`fetch-suite-packages: ${asset} from ${src.repo}@${src.tag} (${body.length} bytes)`);
}

function verify({ name, file }) {
  const want = lockedIntegrity(name, file);
  if (!want) {
    // Adding or bumping a package: the tarball is new, `npm install` will lock it. CI must never get here.
    if (process.env.CI) fail(`${name}: no integrity in package-lock.json (run npm install and commit the lockfile)`);
    console.warn(`fetch-suite-packages: ${name} is not locked yet: run npm install and commit package-lock.json`);
    return;
  }
  const [alg, b64] = want.split('-', 2);
  const got = createHash(alg).update(fs.readFileSync(path.join(root, file))).digest('base64');
  if (got !== b64) fail(`${file}: ${alg} does not match package-lock.json (wrong release asset, or the lockfile is stale)`);
}

const deps = wanted();
if (!deps.length) {
  console.log('fetch-suite-packages: no file:vendor/suite/ dependencies, nothing to do');
  process.exit(0);
}
const missing = deps.filter((d) => !fs.existsSync(path.join(root, d.file)));
if (missing.length) {
  if (checkOnly) fail(`missing: ${missing.map((d) => d.file).join(', ')}`);
  const tok = token();
  if (!tok) fail(`missing ${missing.map((d) => d.file).join(', ')} and no token (SUITE_PACKAGES_TOKEN, SUITE_PACKAGES_TOKEN_FILE or the suite_packages_token build secret)`);
  for (const d of missing) await download(d.file, tok);
}
for (const d of deps) verify(d);
console.log(`fetch-suite-packages: ${deps.length} package(s) match the lockfile`);
