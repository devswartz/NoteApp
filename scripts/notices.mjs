#!/usr/bin/env node
// Third-party notices for the native apps, and the licence check for their own package managers (docs/licences.md).
// Run at build time by each app's CI job; the output is bundled and shown in Settings → About → Third-party notices.
//
//   node scripts/notices.mjs --out <file> [--rust] [--nuget <project.assets.json>] [--gradle <runtime-deps.tsv>] [--swiftpm <project.yml>]
//
//   --rust     the crates the core ships (normal dependencies of nv-core, without proc-macros; from `cargo metadata`)
//   --nuget    the Windows app's NuGet packages (obj/project.assets.json after restore)
//   --gradle   the Android app's release runtime dependencies (./gradlew :app:listRuntimeDependencies)
//   --swiftpm  the Apple app's Swift packages (project.yml): remote packages are listed; there are none today
//
// NuGet, Gradle and SwiftPM packages are checked against scripts/licence-policy.json (the Rust core is checked by
// cargo-deny, deny.toml): the command fails on a banned licence, or one that is neither allowed nor a named exception.
// Output format (the same as the web's public/third-party-notices.json, plus `source`):
//   { format: 1, packages: [{ name, version, licence, author?, url?, text?, source }], texts: [string] }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const policy = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/licence-policy.json'), 'utf8'));
const TEXTS = path.join(ROOT, 'scripts/licence-texts');

// ───────── Policy ─────────

const norm = (id) => id.trim().replace(/\s+WITH\s+.*$/i, '').replace(/^\(+|\)+$/g, '').replace(/\+$/, '').replace(/-(only|or-later)$/, '');
const isBanned = (id) => policy.banned.some((b) => norm(id).toUpperCase().startsWith(b.toUpperCase()));
const isAllowed = (id) => policy.allow.includes(norm(id));

/** 'allowed' | 'banned' | 'unlisted' for an SPDX expression ("A OR B": the best choice; "A AND B": the worst). */
export function classify(expr) {
  const e = expr.trim().replace(/^\((.*)\)$/, '$1');
  const rank = { allowed: 0, unlisted: 1, banned: 2 };
  const pick = (xs, worst) => xs.reduce((a, b) => ((rank[b] > rank[a]) === worst ? b : a));
  const split = (s, op) => {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const tok of s.split(/(\(|\)|\s+)/)) {
      if (tok === '(') depth++;
      if (tok === ')') depth--;
      if (depth === 0 && tok.toUpperCase() === op) {
        out.push(cur);
        cur = '';
      } else cur += tok;
    }
    out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
  };
  const ors = split(e.replace(/\//g, ' OR '), 'OR');
  if (ors.length > 1) return pick(ors.map(classify), false);
  const ands = split(e, 'AND');
  if (ands.length > 1) return pick(ands.map(classify), true);
  if (isBanned(e)) return 'banned';
  return isAllowed(e) ? 'allowed' : 'unlisted';
}

const problems = [];
function checkPackage(source, p) {
  const verdict = classify(p.licence);
  if (verdict === 'allowed') return;
  const ex = policy.exceptions[p.name];
  if (verdict === 'unlisted' && ex && ex.declared === p.licence) {
    console.log(`  exception (${source}): ${p.name}@${p.version} ${p.licence}: ${ex.status}`);
    return;
  }
  problems.push(`${source} ${p.name}@${p.version}: ${p.licence} (${verdict === 'banned' ? 'BANNED' : 'not on the allow-list'})`);
}

// ───────── Licence texts ─────────

const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicense)([._-]|$)/i;

function filesText(dir, only) {
  let names = [];
  try {
    names = only ? [only] : fs.readdirSync(dir).filter((f) => LICENCE_FILE.test(f)).sort();
  } catch {
    return '';
  }
  return names
    .map((f) => {
      try {
        const p = path.join(dir, f);
        const st = fs.statSync(p);
        return st.isFile() && st.size < 200_000 ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').trim() : '';
      } catch {
        return '';
      }
    })
    .filter(Boolean)
    .join('\n\n');
}

/** The standard text of a licence (scripts/licence-texts/<SPDX>.txt), for packages that don't carry one. */
function standardText(licence) {
  for (const id of licence.split(/\s+(?:OR|AND)\s+|\//)) {
    const f = path.join(TEXTS, `${norm(id)}.txt`);
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').trim();
  }
  return '';
}

// ───────── Sources ─────────

function rustPackages() {
  const meta = JSON.parse(
    execFileSync('cargo', ['metadata', '--format-version', '1', '--locked'], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' }),
  );
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const isProcMacro = (p) => p.targets.every((t) => t.kind.includes('proc-macro'));
  const start = meta.packages.find((p) => p.name === 'nv-core' && p.source == null);
  const seen = new Set();
  const queue = [start.id];
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of nodes.get(id)?.deps ?? []) {
      // Normal dependencies only: build scripts, dev-dependencies and proc-macros run at build time and don't ship.
      if (!d.dep_kinds.some((k) => k.kind == null)) continue;
      const p = byId.get(d.pkg);
      if (p && !isProcMacro(p)) queue.push(d.pkg);
    }
  }
  return [...seen]
    .map((id) => byId.get(id))
    .filter((p) => p.source != null)
    .map((p) => {
      const dir = path.dirname(p.manifest_path);
      const licence = p.license ?? (p.license_file ? `SEE LICENSE IN ${p.license_file}` : 'UNKNOWN');
      const text = (p.license_file ? filesText(dir, p.license_file) : filesText(dir)) || standardText(licence);
      return { name: p.name, version: p.version, licence, author: p.authors?.[0]?.replace(/\s*<[^>]*>/, ''), url: p.repository ?? p.homepage ?? undefined, text, source: 'Rust core' };
    });
}

const xmlTag = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => ({ attrs: m[1] ?? '', body: m[2].trim() }));

function nugetPackages(assetsFile) {
  const assets = JSON.parse(fs.readFileSync(assetsFile, 'utf8'));
  const folders = Object.keys(assets.packageFolders ?? {});
  const out = [];
  for (const [key, lib] of Object.entries(assets.libraries ?? {})) {
    if (lib.type !== 'package') continue;
    const [name, version] = key.split('/');
    const dir = folders.map((f) => path.join(f, lib.path)).find((d) => fs.existsSync(d));
    let licence = 'UNKNOWN';
    let url;
    let author;
    let text = '';
    if (dir) {
      const nuspec = fs.readdirSync(dir).find((f) => f.endsWith('.nuspec'));
      const xml = nuspec ? fs.readFileSync(path.join(dir, nuspec), 'utf8') : '';
      const lic = xmlTag(xml, 'license')[0];
      if (lic && /type="expression"/.test(lic.attrs)) licence = lic.body;
      else if (lic && /type="file"/.test(lic.attrs)) {
        licence = `SEE LICENSE IN ${lic.body}`;
        text = filesText(dir, lic.body);
      } else {
        const u = xmlTag(xml, 'licenseUrl')[0]?.body;
        if (u) licence = `SEE LICENSE AT ${u}`;
      }
      url = xmlTag(xml, 'projectUrl')[0]?.body;
      author = xmlTag(xml, 'authors')[0]?.body;
      text = text || filesText(dir) || standardText(licence);
    }
    const p = { name, version, licence, author, url, text, source: 'NuGet' };
    checkPackage('NuGet', p);
    out.push(p);
  }
  return out;
}

/** Maven licence names as written in POMs → SPDX ids. */
const MAVEN_LICENCES = [
  [/apache.*2/i, 'Apache-2.0'],
  [/^mit\b|the mit license/i, 'MIT'],
  [/bsd.*3|new bsd|revised bsd/i, 'BSD-3-Clause'],
  [/bsd.*2|simplified bsd/i, 'BSD-2-Clause'],
  [/mozilla public license.*2|mpl.?2/i, 'MPL-2.0'],
  [/lesser general public license.*2\.1|lgpl.*2\.1/i, 'LGPL-2.1-or-later'],
  [/lesser general public license.*3|lgpl.*3/i, 'LGPL-3.0'],
  [/affero/i, 'AGPL-3.0'],
  [/general public license.*2|gpl.*2/i, 'GPL-2.0'],
  [/general public license.*3|gpl.*3/i, 'GPL-3.0'],
  [/eclipse public license.*2|epl.*2/i, 'EPL-2.0'],
  [/eclipse public license.*1|epl.*1/i, 'EPL-1.0'],
  [/isc/i, 'ISC'],
  [/unlicense/i, 'Unlicense'],
  [/cc0/i, 'CC0-1.0'],
];
const mavenSpdx = (name, url) => MAVEN_LICENCES.find(([re]) => re.test(name) || re.test(url ?? ''))?.[1] ?? name;

function gradleCachePom(group, artifact, version) {
  const base = path.join(process.env.GRADLE_USER_HOME ?? path.join(os.homedir(), '.gradle'), 'caches/modules-2/files-2.1', group, artifact, version);
  try {
    for (const h of fs.readdirSync(base)) {
      const f = path.join(base, h, `${artifact}-${version}.pom`);
      if (fs.existsSync(f)) return f;
    }
  } catch {
    /* not in the cache */
  }
  return '';
}

/** The <licenses> of a POM, following <parent> POMs in the Gradle cache when it has none. */
function pomLicences(pomFile, depth = 0) {
  if (!pomFile || !fs.existsSync(pomFile) || depth > 5) return { licences: [], url: undefined, author: undefined };
  const xml = fs.readFileSync(pomFile, 'utf8');
  const block = xmlTag(xml, 'licenses')[0]?.body ?? '';
  const licences = xmlTag(block, 'license').map((l) => ({ name: xmlTag(l.body, 'name')[0]?.body ?? '', url: xmlTag(l.body, 'url')[0]?.body }));
  const noParent = xml.replace(/<parent>[\s\S]*?<\/parent>/, '').replace(/<dependencies>[\s\S]*?<\/dependencies>/g, '').replace(/<licenses>[\s\S]*?<\/licenses>/, '');
  const url = xmlTag(noParent, 'url')[0]?.body;
  const author = xmlTag(xmlTag(noParent, 'organization')[0]?.body ?? '', 'name')[0]?.body ?? xmlTag(xmlTag(noParent, 'developer')[0]?.body ?? '', 'name')[0]?.body;
  if (licences.length) return { licences, url, author };
  const parent = xmlTag(xml, 'parent')[0]?.body;
  if (!parent) return { licences, url, author };
  const g = xmlTag(parent, 'groupId')[0]?.body;
  const a = xmlTag(parent, 'artifactId')[0]?.body;
  const v = xmlTag(parent, 'version')[0]?.body;
  const up = pomLicences(gradleCachePom(g, a, v), depth + 1);
  return { licences: up.licences, url: url ?? up.url, author: author ?? up.author };
}

function gradlePackages(tsvFile) {
  const out = [];
  for (const line of fs.readFileSync(tsvFile, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [group, artifact, version, pom] = line.split('\t');
    const info = pomLicences(pom || gradleCachePom(group, artifact, version));
    // Several <license> entries in a POM mean a choice (JNA: LGPL-2.1 or Apache-2.0).
    // A package that declares no licence can get one from scripts/licence-policy.json "overrides" (with the reason).
    const licence = info.licences.length
      ? [...new Set(info.licences.map((l) => mavenSpdx(l.name, l.url)))].join(' OR ')
      : (policy.overrides?.[`${group}:${artifact}`]?.licence ?? 'UNKNOWN');
    const p = { name: `${group}:${artifact}`, version, licence, author: info.author, url: info.url, text: standardText(licence), source: 'Android' };
    checkPackage('Gradle', p);
    out.push(p);
  }
  return out;
}

function swiftpmPackages(projectYml) {
  // xcodegen's `packages:` block: local packages have `path:`, remote ones `url:`. NotiveloCore (the Rust core) is local.
  const yml = fs.readFileSync(projectYml, 'utf8');
  const block = yml.match(/^packages:\n((?:[ \t]+.*\n|\n)*)/m)?.[1] ?? '';
  const out = [];
  for (const m of block.matchAll(/^ {2}(\S+):\n((?: {4}.*\n)*)/gm)) {
    const url = m[2].match(/url:\s*(\S+)/)?.[1];
    if (!url) continue;
    const version = m[2].match(/(?:from|exactVersion|version):\s*"?([^"\s]+)/)?.[1] ?? '';
    const p = { name: m[1], version, licence: policy.exceptions[m[1]]?.declared ?? 'UNKNOWN', url, text: '', source: 'Swift package' };
    checkPackage('SwiftPM', p);
    out.push(p);
  }
  return out;
}

// ───────── Main ─────────

function write(out, all) {
  const texts = [];
  const textIds = new Map();
  const packages = all
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
    .map(({ text, ...p }) => {
      let id;
      if (text) {
        id = textIds.get(text);
        if (id === undefined) {
          id = texts.length;
          texts.push(text);
          textIds.set(text, id);
        }
      }
      return { ...p, text: id };
    });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ format: 1, packages, texts }) + '\n');
  console.log(`Wrote ${packages.length} packages (${texts.length} distinct licence texts) to ${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const val = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const out = val('--out');
  const all = [];
  if (args.includes('--rust')) all.push(...rustPackages());
  if (val('--nuget')) all.push(...nugetPackages(val('--nuget')));
  if (val('--gradle')) all.push(...gradlePackages(val('--gradle')));
  if (val('--swiftpm')) all.push(...swiftpmPackages(val('--swiftpm')));
  if (problems.length) {
    console.error(`\n${problems.length} licence problem(s):\n  ${problems.join('\n  ')}`);
    console.error('\nBanned licences (GPL, AGPL, LGPL-3, source-available) may not ship. See docs/licences.md.');
    process.exit(1);
  }
  if (out) write(path.resolve(out), all);
  else console.log(`Checked ${all.length} packages; no banned or unreviewed licences.`);
}
