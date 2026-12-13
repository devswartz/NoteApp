// Shared model for the BDD kit (docs/testing/bdd.md): reads features/*.feature and features/vocabulary.json,
// matches every step against the vocabulary and works out each scenario's status per platform (section 4).
// Used by gen.mjs, lint.mjs and summary.mjs. No platform code here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AstBuilder, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import { IdGenerator } from '@cucumber/messages';
import { CucumberExpression, ParameterTypeRegistry } from '@cucumber/cucumber-expressions';

export const PLATFORMS = ['web', 'windows', 'mac', 'ipad', 'android'];
export const APPLE = ['mac', 'ipad'];

/** Loads vocabulary.json and compiles each pattern to a Cucumber Expression. */
export function loadVocabulary(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const registry = new ParameterTypeRegistry();
  const ids = new Set();
  const steps = raw.steps.map((s) => {
    if (ids.has(s.id)) throw new Error(`${file}: duplicate step id "${s.id}"`);
    ids.add(s.id);
    return { ...s, expression: new CucumberExpression(s.pattern, registry) };
  });
  return { values: raw.values ?? {}, steps, file };
}

/** All vocabulary entries matching a step text, each with its arguments as strings. */
export function matchStep(vocab, text) {
  const hits = [];
  for (const s of vocab.steps) {
    const m = s.expression.match(text);
    if (m) hits.push({ id: s.id, entry: s, args: m.map((a) => String(a.getValue(null))) });
  }
  return hits;
}

function parseFeatureFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  const parser = new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher());
  return parser.parse(source);
}

const tagNames = (tags) => (tags ?? []).map((t) => t.name);

/** One line of description text: trimmed, whitespace runs collapsed. */
export function oneLine(text) {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Parses every .feature in `dir` (sorted by name). Returns features with their scenarios; each scenario has
 * its inherited tags, its steps (background first), and the match result of every step. Problems that make
 * a file unusable (parse errors) are returned in `errors`, not thrown.
 */
export function loadFeatures(dir, vocab) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.feature'))
    .sort();
  const features = [];
  const errors = [];
  for (const f of files) {
    const file = path.join(dir, f);
    let doc;
    try {
      doc = parseFeatureFile(file);
    } catch (e) {
      errors.push({ file, line: 0, message: `parse error: ${e.message}` });
      continue;
    }
    if (!doc.feature) continue;
    features.push(buildFeature(file, doc.feature, vocab));
  }
  return { features, errors };
}

function buildFeature(file, feature, vocab) {
  const key = path.basename(file, '.feature');
  const out = {
    file: file.split(path.sep).join('/'),
    key,
    name: feature.name.trim(),
    tags: tagNames(feature.tags),
    line: feature.location.line,
    scenarios: [],
  };
  const walk = (children, inheritedTags, backgroundSteps) => {
    let bg = backgroundSteps;
    for (const child of children) {
      if (child.background) {
        bg = [...bg, ...child.background.steps];
      } else if (child.rule) {
        walk(child.rule.children, [...inheritedTags, ...tagNames(child.rule.tags)], bg);
      } else if (child.scenario) {
        const sc = child.scenario;
        const ownTags = tagNames(sc.tags);
        const steps = [...bg, ...sc.steps].map((st) => {
          const text = st.text.trim();
          return {
            keyword: st.keyword.trim(),
            text,
            line: st.location.line,
            hasArgument: Boolean(st.docString || st.dataTable),
            matches: matchStep(vocab, text),
          };
        });
        out.scenarios.push({
          name: sc.name.trim(),
          keyword: sc.keyword.trim(),
          isOutline: sc.examples.length > 0 || /outline|template/i.test(sc.keyword),
          line: sc.location.line,
          description: oneLine(sc.description),
          ownTags,
          tags: [...new Set([...inheritedTags, ...ownTags])],
          steps,
        });
      }
    }
  };
  walk(feature.children, out.tags, []);
  return out;
}

/** Platforms a scenario applies to (section 4): its platform tags, or all five when it has none. */
export function applicablePlatforms(tags) {
  const p = PLATFORMS.filter((x) => tags.includes(`@${x}`));
  return p.length ? p : [...PLATFORMS];
}

/**
 * Status of a scenario on one platform, before the runtime: null = not applicable (n/a, not generated);
 * { skip: null } = run; { skip: "pending: …" | "known-gap: …" } = generated as a skipped test.
 */
export function statusFor(scenario, platform) {
  if (!applicablePlatforms(scenario.tags).includes(platform)) return null;
  const why = scenario.description || 'no reason given';
  if (scenario.tags.includes(`@known-gap-${platform}`)) return { skip: `known-gap: ${why}` };
  if (scenario.tags.includes(`@pending-${platform}`)) return { skip: `pending: ${why}` };
  return { skip: null };
}

/** Keeps scenarios that match a simple tag filter: "@smoke", "@smoke and @web", "not @smoke", "@a or @b". */
export function tagFilter(expr) {
  if (!expr) return () => true;
  const ors = expr.split(/\s+or\s+/i).map((part) =>
    part.split(/\s+and\s+/i).map((t) => {
      const s = t.trim();
      const neg = /^not\s+/i.test(s);
      return { tag: s.replace(/^not\s+/i, '').trim(), neg };
    }),
  );
  return (tags) => ors.some((ands) => ands.every(({ tag, neg }) => tags.includes(tag) !== neg));
}

// ---- names ----------------------------------------------------------------------------------------------

/** "locked-pages" -> "LockedPages". */
export function pascal(key) {
  const s = key
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
  return /^[0-9]/.test(s) ? `F${s}` : s || 'Feature';
}

/** "Ticking a task doesn't scroll" -> "Ticking_a_task_doesnt_scroll" (ASCII identifier, first letter upper case). */
export function snake(name) {
  const ascii = name.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  let s = ascii
    .replace(/['’]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!s) s = 'Scenario';
  if (/^[0-9]/.test(s)) s = `S_${s}`;
  return s[0].toUpperCase() + s.slice(1);
}

/** Method names for a feature's scenarios, unique within the class (suffix _2, _3 …). */
export function methodNames(scenarios) {
  const seen = new Map();
  return scenarios.map((sc) => {
    const base = snake(sc.name);
    const n = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

/** The display name of a test: "<Feature> › <Scenario>". */
export const displayName = (feature, scenario) => `${feature.name} › ${scenario.name}`;

/** Resolves the repo-relative default paths from this script's location. */
export function repoPath(...parts) {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', ...parts);
}
