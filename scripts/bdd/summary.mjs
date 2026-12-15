#!/usr/bin/env node
// BDD summary (docs/testing/bdd.md, section 10): JUnit XML from bdd-out/<platform>/ -> bdd-out/summary.md.
//
//   node scripts/bdd/summary.mjs <bdd-out> [--platforms all|web,windows,apple,android] [--features features] [--tags "@smoke"]
//                                [--label "release v1.6.0"] [--web-sha <sha>] [--native-sha <sha>]
//
// Per platform dir (web, windows, mac, ipad, android): every *.xml below it (JUnit), flaky.txt (lines "<platform>\t<Feature ›
// Scenario>", written by the runtimes when attempt 2 passed), setup-failed.txt (written by a CI job whose setup broke) and
// ui-suite-failed.txt (bdd.yml with ui_suites: the platform's existing slow UI suite failed; counted as one failure).
// A skipped test is pending or known gap by its message prefix ("pending:" / "known-gap:"). Where a reporter drops the
// message (JunitXml.TestLogger, the Android runner), from skips.tsv ("<Feature> › <Scenario>\t<message>", written by the
// runtimes), else from the scenario's tags in features/ (a runtime only skips for a tag or a missing step).
//
// Writes <bdd-out>/summary.md, appends it to $GITHUB_STEP_SUMMARY when set, prints it.
// Exit 1 if any requested platform has a failed scenario, has no results, or reported setup failed. Pending, known gap,
// n/a and flaky never fail it.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLATFORMS, displayName, loadFeatures, loadVocabulary, methodNames, pascal, statusFor, tagFilter } from './model.mjs';
import { parseArgs } from './gen.mjs';
import { readJunit } from './junit.mjs';

/** "all", "web,apple" … -> platform list (apple = mac + ipad). */
export function expandPlatforms(spec) {
  if (!spec || spec === 'all') return [...PLATFORMS];
  const out = [];
  for (const raw of spec.split(/[\s,]+/).filter(Boolean)) {
    const list = raw === 'apple' ? ['mac', 'ipad'] : raw === 'all' ? PLATFORMS : [raw];
    for (const p of list) {
      if (!PLATFORMS.includes(p)) throw new Error(`unknown platform "${p}"`);
      if (!out.includes(p)) out.push(p);
    }
  }
  return PLATFORMS.filter((p) => out.includes(p));
}

function xmlFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...xmlFiles(p));
    else if (e.name.toLowerCase().endsWith('.xml')) out.push(p);
  }
  return out.sort();
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Scenario index from the features: per platform, lookup keys -> { display, status }, plus the n/a count. */
function scenarioIndex(featuresDir, tags) {
  if (!featuresDir || !fs.existsSync(path.join(featuresDir, 'vocabulary.json'))) return null;
  try {
    const vocab = loadVocabulary(path.join(featuresDir, 'vocabulary.json'));
    const { features } = loadFeatures(featuresDir, vocab);
    const filter = tagFilter(tags);
    const index = { total: 0, platforms: {} };
    for (const p of PLATFORMS) index.platforms[p] = { keys: new Map(), na: 0, applicable: 0 };
    for (const f of features) {
      const scenarios = f.scenarios.filter((s) => filter(s.tags));
      index.total += scenarios.length;
      const methods = methodNames(scenarios);
      scenarios.forEach((sc, i) => {
        const disp = displayName(f, sc);
        for (const p of PLATFORMS) {
          const st = statusFor(sc, p);
          const pi = index.platforms[p];
          if (!st) {
            pi.na++;
            continue;
          }
          pi.applicable++;
          const entry = { display: disp, skip: st.skip };
          for (const k of [disp, `${pascal(f.key)}|${methods[i]}`]) pi.keys.set(norm(k), entry);
        }
      });
    }
    return index;
  } catch {
    return null;
  }
}

/** Finds a test case's scenario: by display name, else by class (Bdd_<Feature> / <Feature>Bdd) + method name. */
function lookup(pi, tc) {
  if (!pi) return null;
  const byName = pi.keys.get(norm(tc.name));
  if (byName) return byName;
  const cls = (tc.classname || tc.suite).split('.').pop() ?? '';
  const feat = cls.replace(/^Bdd_/, '').replace(/Bdd$/, '');
  const method = tc.name.replace(/\(.*\)$/, '').replace(/^test_/, '').split('.').pop() ?? '';
  return pi.keys.get(norm(`${feat}|${method}`)) ?? null;
}

const skipReason = (tc) => {
  const candidates = [tc.message, tc.properties.skip, tc.properties.fixme, ...Object.values(tc.properties), tc.systemOut];
  for (const c of candidates) {
    if (!c) continue;
    const m = /(?:^|\n|\s)((?:pending|known-gap):[^\n]*)/.exec(String(c));
    if (m) return m[1].trim();
  }
  return '';
};

/** Classifies one platform's results. */
export function classifyPlatform(dir, platform, index) {
  const pi = index?.platforms[platform] ?? null;
  const res = {
    platform,
    present: false,
    setupFailed: '',
    passed: 0,
    failed: 0,
    flaky: 0,
    pending: 0,
    knownGap: 0,
    na: pi ? pi.na : null,
    time: 0,
    failures: [],
    flakies: [],
    listed: [],
    missingSteps: new Map(),
  };
  const setup = path.join(dir, 'setup-failed.txt');
  if (fs.existsSync(setup)) res.setupFailed = fs.readFileSync(setup, 'utf8').trim() || 'setup failed';
  // bdd.yml with ui_suites: the platform's existing slow suite (FlaUI, emulator, XCUITest, e2e) ran in the same job.
  const uiFailed = path.join(dir, 'ui-suite-failed.txt');
  if (fs.existsSync(uiFailed)) {
    res.failed++;
    res.failures.push({ name: 'existing UI suite', message: fs.readFileSync(uiFailed, 'utf8').trim().split(/\r?\n/)[0] || 'failed' });
  }
  const flakyNames = new Set();
  const flakyFile = path.join(dir, 'flaky.txt');
  if (fs.existsSync(flakyFile)) {
    for (const line of fs.readFileSync(flakyFile, 'utf8').split(/\r?\n/)) {
      const name = line.includes('\t') ? line.split('\t').slice(1).join('\t') : line;
      if (name.trim()) flakyNames.add(norm(name.trim()));
    }
  }
  // skips.tsv: "<Feature> › <Scenario>\t<reason>" from the runtimes, for reporters that drop the skip message.
  const skips = new Map();
  const skipsFile = path.join(dir, 'skips.tsv');
  if (fs.existsSync(skipsFile)) {
    for (const line of fs.readFileSync(skipsFile, 'utf8').split(/\r?\n/)) {
      const tab = line.indexOf('\t');
      if (tab > 0) skips.set(norm(line.slice(0, tab)), line.slice(tab + 1).trim());
    }
  }
  for (const file of xmlFiles(dir)) {
    let parsed;
    try {
      parsed = readJunit(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!parsed.cases.length && !/<testsuite/.test(fs.readFileSync(file, 'utf8'))) continue;
    res.present = true;
    res.time += parsed.time;
    for (const tc of parsed.cases) {
      const sc = lookup(pi, tc);
      const name = sc?.display ?? tc.name;
      if (tc.outcome === 'failed') {
        res.failed++;
        res.failures.push({ name, message: tc.message.split(/\r?\n/)[0] });
      } else if (tc.outcome === 'skipped') {
        const reason =
          skipReason(tc) ||
          skips.get(norm(name)) ||
          skips.get(norm(tc.name)) ||
          sc?.skip ||
          'pending: skipped (the reason was not reported)';
        if (reason.startsWith('known-gap:')) {
          res.knownGap++;
          res.listed.push({ name, reason: reason.replace(/^known-gap:\s*/, 'known gap: ') });
        } else {
          res.pending++;
          const missing = /step "([^"]+)" is not implemented/.exec(reason);
          if (missing) res.missingSteps.set(missing[1], (res.missingSteps.get(missing[1]) ?? 0) + 1);
          else res.listed.push({ name, reason });
        }
      } else if (flakyNames.has(norm(name)) || flakyNames.has(norm(tc.name))) {
        res.flaky++;
        res.flakies.push(name);
      } else res.passed++;
    }
  }
  return res;
}

const fmtTime = (s) => {
  if (!s) return '–';
  const m = Math.floor(s / 60);
  const sec = Math.round(s - m * 60);
  return m ? `${m}m ${String(sec).padStart(2, '0')}s` : `${sec}s`;
};

/** Builds the markdown and the exit code. */
export function summarize(outDir, { platforms = 'all', featuresDir, tags, label, webSha, nativeSha } = {}) {
  const wanted = expandPlatforms(platforms);
  const index = scenarioIndex(featuresDir, tags);
  const results = wanted.map((p) => classifyPlatform(path.join(outDir, p), p, index));

  const refs = [webSha && `web ${webSha.slice(0, 7)}`, nativeSha && `native ${nativeSha.slice(0, 7)}`].filter(Boolean).join(', ');
  const head = [`## BDD: ${index ? `${index.total} scenarios` : 'results'}`, label ? `, ${label}` : '', refs ? ` (${refs})` : ''].join('');
  const L = [head, ''];
  L.push('| Platform | Passed | Failed | Flaky | Pending | Known gap | n/a | Time |');
  L.push('|---|---|---|---|---|---|---|---|');
  let bad = false;
  for (const r of results) {
    if (!r.present || r.setupFailed) {
      bad = true;
      const what = r.setupFailed ? `setup failed: ${r.setupFailed.split(/\r?\n/)[0]}` : 'no results (the job did not finish)';
      L.push(`| ${r.platform} | ${what} | | | | | ${r.na ?? '–'} | |`);
      continue;
    }
    if (r.failed) bad = true;
    L.push(`| ${r.platform} | ${r.passed} | ${r.failed} | ${r.flaky} | ${r.pending} | ${r.knownGap} | ${r.na ?? '–'} | ${fmtTime(r.time)} |`);
  }
  const failures = results.flatMap((r) => r.failures.map((f) => `- ${r.platform} · ${f.name} — ${f.message}`));
  if (failures.length) L.push('', '### Failed', ...failures);
  const flakies = results.flatMap((r) => r.flakies.map((n) => `- ${r.platform} · ${n}`));
  if (flakies.length) L.push('', '### Flaky (passed on retry)', ...flakies);
  // One line per scenario, except a reason shared by more than 3 scenarios of a platform (e.g. "driver not wired yet"),
  // which is one line with the count.
  const listed = results.flatMap((r) => {
    const byReason = new Map();
    for (const x of r.listed) byReason.set(x.reason, [...(byReason.get(x.reason) ?? []), x.name]);
    return [...byReason].flatMap(([reason, names]) =>
      names.length > 3 ? [`- ${r.platform} · ${names.length} scenarios — ${reason}`] : names.map((n) => `- ${r.platform} · ${n} — ${reason}`),
    );
  });
  const missing = results
    .filter((r) => r.missingSteps.size)
    .map((r) => {
      const steps = [...r.missingSteps].sort((a, b) => b[1] - a[1]).map(([id, n]) => `\`${id}\` ×${n}`);
      const total = [...r.missingSteps.values()].reduce((a, b) => a + b, 0);
      return `- ${r.platform} · ${total} scenario(s) pending on steps not implemented yet: ${steps.join(', ')}`;
    });
  if (listed.length || missing.length) L.push('', '### Pending and known gaps', ...listed, ...missing);
  L.push('');
  return { markdown: L.join('\n'), exitCode: bad ? 1 : 0, results };
}

function main() {
  const argv = process.argv.slice(2);
  const outDir = argv[0] && !argv[0].startsWith('--') ? argv.shift() : 'bdd-out';
  const opts = parseArgs(argv);
  const featuresDir = opts.features ? path.resolve(opts.features) : fs.existsSync('features') ? path.resolve('features') : null;
  const { markdown, exitCode } = summarize(outDir, {
    platforms: opts.platforms,
    featuresDir,
    tags: opts.tags,
    label: opts.label,
    webSha: opts['web-sha'],
    nativeSha: opts['native-sha'],
  });
  if (opts.check) {
    // --check=1 (a platform job's last step, so its own check goes red when a scenario failed; the summary job stays the one
    // report): no summary.md, no step summary; prints the table and the failures, exits like the full run.
    const lines = markdown.split('\n');
    const end = lines.findIndex((l) => /^### (Flaky|Pending)/.test(l));
    console.log((end < 0 ? lines : lines.slice(0, end)).join('\n'));
    process.exitCode = exitCode;
    return;
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'summary.md'), markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  console.log(markdown);
  process.exitCode = exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
