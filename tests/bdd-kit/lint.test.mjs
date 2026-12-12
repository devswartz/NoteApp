// lint.mjs: the real features pass; each rule fails on a small bad feature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lint } from '../../scripts/bdd/lint.mjs';
import { FEATURES, VOCAB, featuresDir } from './helpers.mjs';

const scenario = (tags, body, description = '') =>
  `@web @android\nFeature: Lint sample\n\n  ${tags}\n  Scenario: The one\n${description ? `    ${description}\n` : ''}    Given I am signed in with sample data\n${body}`;

const problems = (text, vocab) => lint(featuresDir({ 'lint.feature': text }, vocab)).map((p) => p.message);

test('the real features pass the lint', () => {
  assert.deepEqual(lint(FEATURES), []);
});

test('a clean scenario passes', () => {
  assert.deepEqual(problems(scenario('@smoke', '    When I open the page "Welcome"\n')), []);
});

test('a step that matches no vocabulary phrase fails', () => {
  const msgs = problems(scenario('@smoke', '    When I wave at the page\n'));
  assert.equal(msgs.length, 1);
  assert.match(msgs[0], /step "I wave at the page" matches no phrase in vocabulary\.json/);
});

test('a step that matches two phrases fails', () => {
  const vocab = { ...VOCAB, steps: [...VOCAB.steps, { id: 'nav.open_any', pattern: 'I open the {word} {string}', params: ['kind', 'name'] }] };
  const msgs = problems(scenario('@smoke', '    When I open the page "Welcome"\n'), vocab);
  assert.match(msgs.join('\n'), /matches more than one phrase: nav\.open_page, nav\.open_any/);
});

test('an argument outside the value list fails', () => {
  const msgs = problems(scenario('@smoke', '    Then the open menu has "Delete everything"\n'));
  assert.match(msgs.join('\n'), /"Delete everything" is not an allowed menuItem/);
});

test('@flaky-<platform> is forbidden', () => {
  const msgs = problems(scenario('@flaky-web', '    When I open the page "Welcome"\n'));
  assert.match(msgs.join('\n'), /@flaky-web is not allowed/);
});

test('@pending-<platform> needs a description', () => {
  const msgs = problems(scenario('@pending-android', '    When I open the page "Welcome"\n'));
  assert.match(msgs.join('\n'), /needs a description line/);
  assert.deepEqual(problems(scenario('@pending-android', '    When I open the page "Welcome"\n', 'Not automatable yet: the emulator has no X.')), []);
});

test('@known-gap-<platform> needs a description with the PARITY row', () => {
  const body = '    When I open the page "Welcome"\n';
  assert.match(problems(scenario('@known-gap-android', body)).join('\n'), /needs a description line/);
  assert.match(
    problems(scenario('@known-gap-android', body, 'Android has no lock screen yet.')).join('\n'),
    /needs `Known gap android: PARITY\.md §<n> "<row name>"`/,
  );
  // The PARITY ref must name the same platform as the tag.
  assert.match(
    problems(scenario('@known-gap-android', body, 'Known gap web: PARITY.md §11 "Lock / unlock a private page".')).join('\n'),
    /Known gap android/,
  );
  assert.deepEqual(problems(scenario('@known-gap-android', body, 'Known gap android: PARITY.md §11 "Lock / unlock a private page".')), []);
});

test('pending or known gap on a platform the scenario does not apply to fails', () => {
  const msgs = problems(scenario('@pending-mac', '    When I open the page "Welcome"\n', 'Why not.'));
  assert.match(msgs.join('\n'), /@pending-mac but the scenario does not apply to mac/);
});

test('unknown tags and unknown platforms fail', () => {
  assert.match(problems(scenario('@wip', '    When I open the page "Welcome"\n')).join('\n'), /unknown tag @wip/);
  assert.match(problems(scenario('@pending-linux', '    When I open the page "Welcome"\n', 'Why.')).join('\n'), /unknown platform "linux"/);
});

test('both pending and known gap for one platform fail', () => {
  const msgs = problems(scenario('@pending-web @known-gap-web', '    When I open the page "Welcome"\n', 'Known gap web: PARITY.md §2 "Row".'));
  assert.match(msgs.join('\n'), /both @pending-web and @known-gap-web/);
});

test('a scenario must start with the sample data step', () => {
  const text = '@web\nFeature: No setup\n\n  Scenario: Straight in\n    When I open the page "Welcome"\n';
  assert.match(problems(text).join('\n'), /must start with "I am signed in with sample data"/);
});

test('duplicate scenario names and Scenario Outline fail', () => {
  const dup = `@web\nFeature: Dups\n\n  Scenario: Same\n    Given I am signed in with sample data\n\n  Scenario: Same\n    Given I am signed in with sample data\n`;
  assert.match(problems(dup).join('\n'), /same name as the scenario on line 4/);
  const outline = `@web\nFeature: Outline\n\n  Scenario Outline: Many\n    Given I am signed in with sample data\n    When I open the page "<p>"\n\n    Examples:\n      | p |\n      | Welcome |\n`;
  assert.match(problems(outline).join('\n'), /Scenario Outline \/ Examples are not supported/);
});

test('a parse error is reported, not thrown', () => {
  const msgs = problems('Feature: Broken\n  Scenario: x\n    Given I am signed in with sample data\n  Examples without outline\n  | a |\n');
  assert.ok(msgs.some((m) => /parse error/.test(m)), msgs.join('\n'));
});
