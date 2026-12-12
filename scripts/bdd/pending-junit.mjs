#!/usr/bin/env node
// JUnit XML that reports every scenario of a platform as skipped, for a platform whose generated tests can't run yet
// (phase 1: Apple and Android, until their drivers wire the generated sources into a test target).
//
//   node scripts/bdd/pending-junit.mjs --platform mac|ipad|android|web|windows --reason "<why>" --out <junit.xml>
//                                      [--features features] [--tags "@smoke"]
//
// Scenarios keep the status their tags give them (known-gap: / pending: with the description); the rest are
// "pending: <reason>". Not-applicable scenarios are left out (n/a), as gen.mjs does.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLATFORMS, displayName, loadFeatures, loadVocabulary, pascal, repoPath, statusFor, tagFilter } from './model.mjs';
import { parseArgs } from './gen.mjs';
import { writeJunit } from './junit.mjs';

export function pendingJunit({ platform, reason, featuresDir, tags }) {
  if (!PLATFORMS.includes(platform)) throw new Error(`unknown --platform "${platform}" (${PLATFORMS.join(', ')})`);
  const vocab = loadVocabulary(path.join(featuresDir, 'vocabulary.json'));
  const { features } = loadFeatures(featuresDir, vocab);
  const filter = tagFilter(tags);
  const suites = [];
  for (const f of features) {
    const cases = [];
    for (const sc of f.scenarios) {
      if (!filter(sc.tags)) continue;
      const st = statusFor(sc, platform);
      if (!st) continue;
      cases.push({ classname: `Bdd_${pascal(f.key)}`, name: displayName(f, sc), time: 0, outcome: 'skipped', message: st.skip ?? `pending: ${reason}` });
    }
    if (cases.length) suites.push({ name: f.name, cases });
  }
  return writeJunit(suites);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.platform || !opts.reason || !opts.out) {
    console.error('usage: node scripts/bdd/pending-junit.mjs --platform <p> --reason "<why>" --out <junit.xml> [--features features] [--tags "@smoke"]');
    process.exit(2);
  }
  const xml = pendingJunit({
    platform: opts.platform,
    reason: opts.reason,
    featuresDir: path.resolve(opts.features ?? repoPath('features')),
    tags: opts.tags,
  });
  fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
  fs.writeFileSync(opts.out, xml);
  console.log(`bdd pending-junit: ${opts.platform} -> ${opts.out}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
