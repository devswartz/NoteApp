// CI: name the flaky e2e tests (failed, then passed on the retry) of a Playwright run, from its JSON report
// (ci.yml adds the json reporter: e2e-results.json). Writes them to the job summary and as warnings,
// and sets the step output flaky=true|false (ci.yml keeps the report of a run with flaky tests). Never fails the job.
// Usage: node tests/e2e/flaky-summary.mjs e2e-results.json
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'e2e-results.json';
const out = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
if (!existsSync(file)) {
  console.log(`No ${file}: nothing to report.`);
  out('flaky', 'false');
  process.exit(0);
}
const report = JSON.parse(readFileSync(file, 'utf8'));
const flaky = [];
const walk = (suite, titles) => {
  for (const s of suite.suites ?? []) walk(s, s.title ? [...titles, s.title] : titles);
  for (const spec of suite.specs ?? []) {
    for (const t of spec.tests ?? []) {
      if (t.status !== 'flaky') continue;
      const failed = (t.results ?? []).find((r) => r.status !== 'passed');
      const msg = (failed?.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0];
      flaky.push({ where: `${spec.file}:${spec.line}`, project: t.projectName, title: [...titles.slice(1), spec.title].join(' › '), msg });
    }
  }
};
walk(report, []);
out('flaky', flaky.length ? 'true' : 'false');
if (!flaky.length) {
  console.log('No flaky tests.');
  process.exit(0);
}
const lines = [`### ${flaky.length} flaky e2e test${flaky.length === 1 ? '' : 's'} (failed, then passed on the retry)`, ''];
for (const f of flaky) {
  lines.push(`- [${f.project}] \`${f.where}\` ${f.title}${f.msg ? `: ${f.msg}` : ''}`);
  console.log(`::warning file=tests/e2e/${f.where.split(':')[0]},line=${f.where.split(':')[1]}::Flaky (passed on retry): ${f.title}`);
}
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
