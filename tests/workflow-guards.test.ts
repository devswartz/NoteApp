// Workflow rules that a careless edit would silently undo.
// - A workflow that runs on pull_request must not give a fork's code a self-hosted runner: every such job carries the
//   same-repository guard, or runs only on push or dispatch. (A fork can edit the workflow in its own pull request, so the
//   repository setting "require approval for all external contributors" has to stay on as well.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, '..', '.github', 'workflows');
const workflows = readdirSync(DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((file) => ({ file, text: readFileSync(join(DIR, file), 'utf8').replace(/\r\n/g, '\n') }));

/** The jobs of a workflow, by the repository's two-space layout: name, `if:` (folded lines joined) and the job's own text. */
function jobsOf(text: string) {
  const body = text.split(/^jobs:.*$/m)[1] ?? '';
  return body
    .split(/^(?=  [\w-]+:[ \t]*(?:#.*)?$)/m)
    .filter((p) => /^  [\w-]+:/.test(p))
    .map((p) => ({ name: /^  ([\w-]+):/.exec(p)![1], cond: (/^    if:(.*(?:\n {6,}.*)*)/m.exec(p)?.[1] ?? '').replace(/\s+/g, ' ').trim(), text: p }));
}

const SAME_REPO = 'github.event.pull_request.head.repo.full_name == github.repository';
const NEVER_ON_PR = /github\.event_name == '(push|workflow_dispatch)'|github\.event_name != 'pull_request' &&/;

test('no job of a pull_request workflow gives a fork a self-hosted runner', () => {
  const bad: string[] = [];
  let seen = 0;
  for (const { file, text } of workflows) {
    assert.doesNotMatch(text, /^  pull_request_target:/m, `${file}: pull_request_target runs with secrets on a fork's pull request`);
    if (!/^  pull_request:/m.test(text)) continue;
    const jobs = jobsOf(text);
    assert.ok(jobs.length > 0, `${file}: no jobs found (layout changed?)`);
    for (const j of jobs) {
      seen++;
      const hosted = /^    runs-on: (ubuntu|windows|macos)-[\w.-]+\s*$/m.test(j.text);
      if (!hosted && !j.cond.includes(SAME_REPO) && !NEVER_ON_PR.test(j.cond)) bad.push(`${file}: ${j.name}`);
    }
  }
  assert.ok(seen > 0, 'no pull_request workflow found');
  assert.deepEqual(bad, [], `jobs without "${SAME_REPO}" in their if:`);
});
