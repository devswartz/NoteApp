#!/usr/bin/env node
// The string-catalog rule for the web app (docs/i18n.md).
//
//   node scripts/i18n.mjs check      (npm run i18n; runs in CI) fails when
//                                    - t('key') uses a key that src/i18n/en.json doesn't have, or a key's text is empty/TODO
//                                    - a file has more hard-coded user-facing strings than src/i18n/baseline.json allows
//                                      (new files: none). Existing strings are grandfathered; the count may only go down.
//   node scripts/i18n.mjs extract    adds every key used in t('…') but missing from en.json, as "TODO", and lists unused keys
//   node scripts/i18n.mjs baseline   rewrites baseline.json from today's counts (after moving strings into the catalog;
//                                    never to let new hard-coded text in)
//
// "Hard-coded user-facing string" is a heuristic for .tsx files: JSX text with a word in it, and the attributes people
// read (title, placeholder, aria-label, alt, label, description, hint) given as a plain string literal.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const CATALOG = path.join(SRC, 'i18n/en.json');
const BASELINE = path.join(SRC, 'i18n/baseline.json');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'generated' || e.name === 'node_modules') continue;
      walk(p, out);
    } else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** Keys passed to t('…') (string literals only). */
function usedKeys(source) {
  const keys = [];
  for (const m of stripComments(source).matchAll(/\bt\(\s*['"]([\w.-]+)['"]/g)) keys.push(m[1]);
  return keys;
}

const JSX_TEXT = />([^<>{}`]*[A-Za-z]{2,}[^<>{}`]*)</g;
const ATTR = /\s(?:title|placeholder|aria-label|alt|label|description|hint)="([^"]*[A-Za-z]{2,}[^"]*)"/g;

/** Hard-coded user-facing strings in a .tsx file (heuristic; see the header). */
export function hardCoded(source) {
  // Drop comments so prose in them doesn't count.
  const s = stripComments(source);
  const hits = [];
  for (const m of s.matchAll(JSX_TEXT)) {
    const text = m[1].trim();
    // Skip TypeScript generics and comparisons that look like JSX text (`a < b > c`, `Array<Foo>`).
    if (!text || /[;=()]|=>|&&|\|\|/.test(text)) continue;
    hits.push(text);
  }
  for (const m of s.matchAll(ATTR)) hits.push(m[1]);
  return hits;
}

function counts() {
  const out = {};
  for (const f of walk(SRC)) {
    if (!f.endsWith('.tsx')) continue;
    const n = hardCoded(fs.readFileSync(f, 'utf8')).length;
    if (n) out[rel(f)] = n;
  }
  return out;
}

function readCatalog() {
  return JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
}

function allUsed() {
  const used = new Map();
  for (const f of walk(SRC)) for (const k of usedKeys(fs.readFileSync(f, 'utf8'))) used.set(k, rel(f));
  return used;
}

function check() {
  const errors = [];
  const catalog = readCatalog();
  for (const [k, v] of Object.entries(catalog)) if (!v || v === 'TODO') errors.push(`src/i18n/en.json: "${k}" has no English text`);
  for (const [k, file] of allUsed()) if (!(k in catalog)) errors.push(`${file}: t('${k}') is not in src/i18n/en.json (npm run i18n -- extract)`);
  const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : {};
  const now = counts();
  for (const [file, n] of Object.entries(now)) {
    const allowed = baseline[file] ?? 0;
    if (n > allowed) {
      const sample = hardCoded(fs.readFileSync(path.join(ROOT, file), 'utf8')).slice(-3).map((x) => JSON.stringify(x)).join(', ');
      errors.push(`${file}: ${n} hard-coded user-facing strings, baseline allows ${allowed}. Put new text in src/i18n/en.json and use t() (e.g. ${sample}).`);
    }
  }
  const lowered = Object.entries(baseline).filter(([f, n]) => (now[f] ?? 0) < n).length;
  if (errors.length) {
    console.error(`i18n: ${errors.length} problem(s). See docs/i18n.md.\n  ${errors.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`i18n: ${Object.keys(catalog).length} catalog keys; no new hard-coded strings.${lowered ? ` ${lowered} file(s) are below their baseline: run \`node scripts/i18n.mjs baseline\` to lock that in.` : ''}`);
}

function extract() {
  const catalog = readCatalog();
  const used = allUsed();
  let added = 0;
  for (const k of [...used.keys()].sort()) if (!(k in catalog)) { catalog[k] = 'TODO'; added++; }
  const sorted = Object.fromEntries(Object.entries(catalog));
  fs.writeFileSync(CATALOG, JSON.stringify(sorted, null, 2) + '\n');
  console.log(`Added ${added} key(s) to src/i18n/en.json${added ? ' as "TODO": write their English text' : ''}.`);
  const unused = Object.keys(catalog).filter((k) => !used.has(k));
  if (unused.length) console.log(`Not used in src/ (dynamic keys, or remove them): ${unused.join(', ')}`);
}

function baseline() {
  const now = counts();
  const sorted = Object.fromEntries(Object.keys(now).sort().map((k) => [k, now[k]]));
  fs.writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + '\n');
  console.log(`Wrote src/i18n/baseline.json: ${Object.keys(now).length} files, ${Object.values(now).reduce((a, b) => a + b, 0)} grandfathered strings.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] ?? 'check';
  if (cmd === 'check') check();
  else if (cmd === 'extract') extract();
  else if (cmd === 'baseline') baseline();
  else {
    console.error('usage: node scripts/i18n.mjs check | extract | baseline');
    process.exit(2);
  }
}
