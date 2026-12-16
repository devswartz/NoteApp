#!/usr/bin/env node
// Open-source licences of the npm packages we ship (docs/licences.md).
//
//   node scripts/licences.mjs check            fail (exit 1) if a shipped package has a banned licence, or one that is
//                                              neither on the allow-list nor a recorded exception
//   node scripts/licences.mjs notices [file]   write the third-party notices (licence texts and attributions) shown in
//                                              Settings → About → Third-party notices; default public/third-party-notices.json
//   node scripts/licences.mjs report           list every shipped package and its licence
//
// "Shipped" = everything package-lock.json does not mark dev-only: the web app's bundle, the server in the image, and
// the Capacitor/Tauri shells take their packages from `dependencies`. Policy: scripts/licence-policy.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const policy = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/licence-policy.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));

/** Every shipped package in the lock file: { name, version, dir, licence, installed }. */
export function shippedPackages() {
  const seen = new Map();
  for (const [p, meta] of Object.entries(lock.packages ?? {})) {
    if (!p || meta.dev || meta.link) continue;
    const name = meta.name ?? p.slice(p.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const dir = path.join(ROOT, p);
    let pkg = null;
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    } catch {
      /* not installed here (an optional package for another platform) */
    }
    let licence = meta.license ?? pkg?.license ?? pkg?.licenses;
    if (Array.isArray(licence)) licence = licence.map((l) => l.type ?? l).join(' OR ');
    else if (licence && typeof licence === 'object') licence = licence.type;
    const key = `${name}@${meta.version}`;
    if (seen.has(key)) continue;
    seen.set(key, { name, version: meta.version, dir, licence: licence || 'UNKNOWN', installed: !!pkg, pkg });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

// "Apache-2.0 WITH LLVM-exception" is judged as Apache-2.0: an exception only grants more.
const norm = (id) => id.trim().replace(/\s+WITH\s+.*$/i, '').replace(/^\(+|\)+$/g, '').replace(/\+$/, '').replace(/-(only|or-later)$/, '');
const isBanned = (id) => policy.banned.some((b) => norm(id).toUpperCase().startsWith(b.toUpperCase()));
const isAllowed = (id) => policy.allow.includes(norm(id));

/**
 * Verdict for an SPDX expression: 'allowed', 'banned' or 'unlisted'. "A OR B": the best choice; "A AND B": the worst.
 * Parentheses are handled one level deep, which covers what npm packages use.
 */
export function classify(expr) {
  const e = expr.trim().replace(/^\((.*)\)$/, '$1');
  const rank = { allowed: 0, unlisted: 1, banned: 2 };
  const pick = (xs, worst) => xs.reduce((a, b) => ((rank[b] > rank[a]) === worst ? b : a));
  const split = (s, op) => {
    const out = [];
    let depth = 0, cur = '';
    for (const tok of s.split(/(\(|\)|\s+)/)) {
      if (tok === '(') depth++;
      if (tok === ')') depth--;
      if (depth === 0 && tok.toUpperCase() === op) { out.push(cur); cur = ''; } else cur += tok;
    }
    out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
  };
  const ors = split(e, 'OR');
  if (ors.length > 1) return pick(ors.map(classify), false);
  const ands = split(e, 'AND');
  if (ands.length > 1) return pick(ands.map(classify), true);
  if (isBanned(e)) return 'banned';
  return isAllowed(e) ? 'allowed' : 'unlisted';
}

function check() {
  const pkgs = shippedPackages();
  const problems = [];
  const excepted = [];
  for (const p of pkgs) {
    const verdict = classify(p.licence);
    if (verdict === 'allowed') continue;
    const ex = policy.exceptions[p.name];
    if (verdict === 'unlisted' && ex && ex.declared === p.licence) { excepted.push(p); continue; }
    problems.push(`${p.name}@${p.version}: ${p.licence} (${verdict === 'banned' ? 'BANNED' : 'not on the allow-list'})`);
  }
  console.log(`Checked ${pkgs.length} shipped npm packages against scripts/licence-policy.json.`);
  for (const p of excepted) {
    const ex = policy.exceptions[p.name];
    console.log(`  exception: ${p.name}@${p.version} ${p.licence}: ${ex.status}`);
  }
  if (problems.length) {
    console.error(`\n${problems.length} licence problem(s):\n  ${problems.join('\n  ')}`);
    console.error('\nBanned licences (GPL, AGPL, LGPL-3, source-available) may not ship. Replace the package, or (not banned) record a');
    console.error('reviewed exception in scripts/licence-policy.json. See docs/licences.md.');
    process.exit(1);
  }
  console.log('No banned or unreviewed licences.');
}

const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicense)([._-]|$)/i;

function licenceText(p) {
  if (!p.installed) return '';
  let files = [];
  try {
    files = fs.readdirSync(p.dir).filter((f) => LICENCE_FILE.test(f)).sort();
  } catch {
    return '';
  }
  return files
    .map((f) => {
      try {
        const st = fs.statSync(path.join(p.dir, f));
        return st.isFile() && st.size < 200_000 ? fs.readFileSync(path.join(p.dir, f), 'utf8').replace(/\r\n/g, '\n').trim() : '';
      } catch {
        return '';
      }
    })
    .filter(Boolean)
    .join('\n\n');
}

function author(pkg) {
  const a = pkg?.author;
  if (!a) return undefined;
  return typeof a === 'string' ? a.replace(/\s*<[^>]*>/, '').replace(/\s*\([^)]*\)/, '') : a.name;
}

function repoUrl(pkg) {
  const r = pkg?.repository;
  const u = typeof r === 'string' ? r : r?.url;
  if (!u) return pkg?.homepage;
  return u
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^github:/, 'https://github.com/')
    .replace(/^([\w-]+\/[\w.-]+)$/, 'https://github.com/$1');
}

function notices(out) {
  const texts = [];
  const textIds = new Map();
  const packages = [];
  for (const p of shippedPackages()) {
    if (!p.installed) continue; // optional packages for other platforms aren't in this build
    if (p.name === 'noteapp') continue;
    const text = licenceText(p);
    let textId;
    if (text) {
      textId = textIds.get(text);
      if (textId === undefined) {
        textId = texts.length;
        texts.push(text);
        textIds.set(text, textId);
      }
    }
    packages.push({ name: p.name, version: p.version, licence: p.licence, author: author(p.pkg), url: repoUrl(p.pkg), text: textId });
  }
  // The Noto fonts the PDF export embeds are copied files, not npm packages (scripts/pdf-fonts.mjs): list them here.
  try {
    const fontText = fs.readFileSync(path.resolve(ROOT, 'public/fonts/pdf/LICENSE.txt'), 'utf8').replace(/\r\n/g, '\n').trim();
    let textId = texts.indexOf(fontText);
    if (textId < 0) textId = texts.push(fontText) - 1;
    packages.push({ name: 'Noto fonts (PDF export)', version: '-', licence: 'OFL-1.1', author: 'The Noto Project Authors', url: 'https://github.com/notofonts', text: textId });
  } catch {
    /* no bundled fonts in this checkout */
  }
  const file = path.resolve(ROOT, out ?? 'public/third-party-notices.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ format: 1, source: 'npm', packages, texts }) + '\n');
  console.log(`Wrote ${packages.length} packages (${texts.length} distinct licence texts) to ${path.relative(ROOT, file)}`);
}

function report() {
  for (const p of shippedPackages()) console.log(`${classify(p.licence).padEnd(8)} ${p.licence.padEnd(28)} ${p.name}@${p.version}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'check') check();
  else if (cmd === 'notices') notices(arg);
  else if (cmd === 'report') report();
  else {
    console.error('usage: node scripts/licences.mjs check | notices [file] | report');
    process.exit(2);
  }
}
