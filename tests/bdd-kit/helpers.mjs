// Shared helpers for the BDD kit tests: a throwaway features dir with a small vocabulary.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FEATURES = path.join(REPO, 'features');

export const VOCAB = {
  version: 1,
  values: { menuItem: ['Duplicate', 'Save as template…'] },
  steps: [
    { id: 'app.signed_in_sample', pattern: 'I am signed in with sample data', params: [] },
    { id: 'nav.open_page', pattern: 'I open the page {string}', params: ['page title'] },
    { id: 'edit.type', pattern: 'I type {string}', params: ['text'] },
    { id: 'menu.has', pattern: 'the open menu has {string}', params: ['menuItem'] },
    { id: 'task.count', pattern: 'the page has {int} task(s)', params: ['count'] },
  ],
};

export function tempDir(prefix = 'bdd-kit-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A features dir with the given files ({ 'name.feature': text }) and VOCAB (or `vocab`). */
export function featuresDir(files, vocab = VOCAB) {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'vocabulary.json'), JSON.stringify(vocab, null, 2));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

// Tags inherit: the feature's set applies to every scenario, a scenario adds platforms.
export const SAMPLE_FEATURE = `@web @mac
Feature: Sample "quoted" feature

  Background:
    Given I am signed in with sample data

  @smoke
  Scenario: Typing odd text
    When I open the page "Task page"
    And I type "say \\"hi\\" … 😀 $x \\\\ done"
    Then the page has 2 tasks
    And the open menu has "Save as template…"

  @ipad @pending-mac
  Scenario: Pending on the Mac only
    Mac can't do it yet.
    When I open the page "Welcome"

  @windows
  Scenario: Windows too
    When I open the page "Welcome"
`;
