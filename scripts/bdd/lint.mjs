#!/usr/bin/env node
// BDD lint (docs/testing/bdd.md, sections 3 and 4). Seconds, no app.
//
//   node scripts/bdd/lint.mjs [--features features]
//
// Fails (exit 1) when:
//   - a .feature does not parse, uses Scenario Outline / Examples, or a step has a doc string or data table;
//   - a step matches no vocabulary entry, or more than one;
//   - a step argument is not in the vocabulary's value list for that parameter (values.<name> in vocabulary.json);
//   - a scenario does not start with "I am signed in with sample data" (in the scenario or its Background);
//   - two scenarios in a feature have the same name (or the same generated method name);
//   - a tag is unknown, @flaky-<platform> is used (forbidden), @pending-/@known-gap- names an unknown platform or one the
//     scenario does not apply to, or both are set for the same platform;
//   - a scenario with @pending-<p> or @known-gap-<p> has no description;
//   - a @known-gap-<p> description lacks `Known gap <p>: PARITY.md §<n> "<row name>"`.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLATFORMS, applicablePlatforms, loadFeatures, loadVocabulary, methodNames, repoPath } from './model.mjs';
import { parseArgs } from './gen.mjs';

const FIXED_TAGS = new Set(['@smoke', ...PLATFORMS.map((p) => `@${p}`)]);
const FIRST_STEP = 'app.signed_in_sample';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Lints a features dir; returns a list of { file, line, message }. */
export function lint(featuresDir) {
  const problems = [];
  let vocab;
  try {
    vocab = loadVocabulary(path.join(featuresDir, 'vocabulary.json'));
  } catch (e) {
    return [{ file: path.join(featuresDir, 'vocabulary.json'), line: 0, message: e.message }];
  }
  const { features, errors } = loadFeatures(featuresDir, vocab);
  problems.push(...errors);

  for (const f of features) {
    const report = (line, message) => problems.push({ file: f.file, line, message });

    for (const t of f.tags) {
      if (!FIXED_TAGS.has(t) && !/^@(pending|known-gap|flaky)-/.test(t)) report(f.line, `unknown tag ${t} on the feature`);
    }

    const names = new Map();
    for (const sc of f.scenarios) {
      const where = `scenario "${sc.name}"`;
      if (names.has(sc.name)) report(sc.line, `${where}: same name as the scenario on line ${names.get(sc.name)}`);
      else names.set(sc.name, sc.line);
      if (sc.isOutline) report(sc.line, `${where}: Scenario Outline / Examples are not supported (section 3)`);

      // Tags.
      const applies = applicablePlatforms(sc.tags);
      const pending = new Set();
      const gaps = new Set();
      for (const t of sc.tags) {
        if (FIXED_TAGS.has(t)) continue;
        const m = /^@(pending|known-gap|flaky)-(.+)$/.exec(t);
        if (!m) {
          report(sc.line, `${where}: unknown tag ${t} (allowed: @smoke, @<platform>, @pending-<platform>, @known-gap-<platform>)`);
          continue;
        }
        const [, kind, p] = m;
        if (kind === 'flaky') {
          report(sc.line, `${where}: ${t} is not allowed; fix the scenario or tag it @pending-${p} with the reason (section 4)`);
          continue;
        }
        if (!PLATFORMS.includes(p)) {
          report(sc.line, `${where}: ${t} names an unknown platform "${p}" (${PLATFORMS.join(', ')})`);
          continue;
        }
        if (!applies.includes(p)) report(sc.line, `${where}: ${t} but the scenario does not apply to ${p} (not tagged @${p})`);
        (kind === 'pending' ? pending : gaps).add(p);
      }
      for (const p of pending) if (gaps.has(p)) report(sc.line, `${where}: both @pending-${p} and @known-gap-${p}`);
      if ((pending.size || gaps.size) && !sc.description) {
        report(sc.line, `${where}: a scenario with @pending-* or @known-gap-* needs a description line saying why`);
      }
      for (const p of gaps) {
        const re = new RegExp(`Known gap ${escapeRe(p)}: PARITY\\.md §\\d+[A-Za-z]? "[^"]+"`);
        if (!re.test(sc.description)) {
          report(sc.line, `${where}: @known-gap-${p} needs \`Known gap ${p}: PARITY.md §<n> "<row name>"\` in the description`);
        }
      }

      // Steps.
      if (!sc.steps.length) report(sc.line, `${where}: has no steps`);
      sc.steps.forEach((st, i) => {
        if (st.hasArgument) report(st.line, `step "${st.text}": doc strings and data tables are not supported`);
        if (st.matches.length === 0) {
          report(st.line, `step "${st.text}" matches no phrase in vocabulary.json`);
          return;
        }
        if (st.matches.length > 1) {
          report(st.line, `step "${st.text}" matches more than one phrase: ${st.matches.map((m) => m.id).join(', ')}`);
          return;
        }
        const { entry, args } = st.matches[0];
        (entry.params ?? []).forEach((param, k) => {
          const allowed = vocab.values[param];
          if (allowed && k < args.length && !allowed.includes(args[k])) {
            report(st.line, `step "${st.text}": "${args[k]}" is not an allowed ${param} (${allowed.map((v) => `"${v}"`).join(', ')})`);
          }
        });
        if (i === 0 && st.matches[0].id !== FIRST_STEP) {
          report(st.line, `${where}: must start with "I am signed in with sample data" (in the scenario or a Background)`);
        }
      });
    }

    const methods = methodNames(f.scenarios);
    const seen = new Map();
    f.scenarios.forEach((sc, i) => {
      const m = methods[i].replace(/_\d+$/, '').toLowerCase();
      if (seen.has(m) && seen.get(m) !== sc.name) {
        report(sc.line, `scenario "${sc.name}": its test method name clashes with "${seen.get(m)}"; reword one of them`);
      } else seen.set(m, sc.name);
    });
  }
  return problems;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const featuresDir = path.resolve(opts.features ?? repoPath('features'));
  const problems = lint(featuresDir);
  for (const p of problems) {
    const rel = path.relative(process.cwd(), path.resolve(p.file)).split(path.sep).join('/');
    console.error(`${rel}:${p.line}: ${p.message}`);
  }
  if (problems.length) {
    console.error(`bdd lint: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log('bdd lint: ok');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
