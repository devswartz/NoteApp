#!/usr/bin/env node
// .xcresult -> JUnit XML for the BDD summary (docs/testing/bdd.md, sections 8 and 10).
//
//   node scripts/bdd/xcresult-junit.mjs <bundle.xcresult | test-results.json> [--out junit.xml]
//
// Reads `xcrun xcresulttool get test-results tests --path <bundle> --format json` (Xcode 16+), or that JSON from a file.
// One <testsuite> per XCTest class, one <testcase> per test method. A skipped test keeps its XCTSkip message
// ("pending: …" / "known-gap: …"), a failed one its first failure message. Writes to stdout without --out.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { writeJunit } from './junit.mjs';
import { parseArgs } from './gen.mjs';

const seconds = (node) => {
  if (typeof node.durationInSeconds === 'number') return node.durationInSeconds;
  const m = /([\d.]+)\s*s/.exec(node.duration ?? '');
  return m ? parseFloat(m[1]) : 0;
};

const MESSAGE_TYPES = new Set(['Failure Message', 'Skip Message', 'Expected Failure', 'Test Value', 'Runtime Warning']);

function messages(node, out = []) {
  for (const c of node.children ?? []) {
    if (MESSAGE_TYPES.has(c.nodeType) && c.name) out.push({ type: c.nodeType, text: c.name });
    messages(c, out);
  }
  return out;
}

function outcome(result) {
  const r = (result ?? '').toLowerCase();
  if (r === 'passed' || r === 'expected failure') return 'passed';
  if (r === 'skipped') return 'skipped';
  return 'failed';
}

/** Converts the test-results JSON to suites for writeJunit. */
export function convert(json) {
  const suites = new Map();
  const visit = (node, suiteName) => {
    if (node.nodeType === 'Test Case') {
      const name = suiteName ?? 'XCTest';
      if (!suites.has(name)) suites.set(name, []);
      const msgs = messages(node);
      const kind = outcome(node.result);
      let message = '';
      if (kind === 'skipped') {
        message = (msgs.find((m) => /^(pending|known-gap):/.test(m.text)) ?? msgs[0])?.text ?? '';
        const prefixed = /((?:pending|known-gap):[\s\S]*)$/.exec(message);
        if (prefixed) message = prefixed[1].trim();
      } else if (kind === 'failed') {
        message = (msgs.find((m) => m.type === 'Failure Message') ?? msgs[0])?.text ?? `result: ${node.result}`;
      }
      suites.get(name).push({ classname: name, name: node.name, time: seconds(node), outcome: kind, message, details: msgs.map((m) => m.text).join('\n') });
      return;
    }
    const nextSuite = node.nodeType === 'Test Suite' ? node.name : suiteName;
    for (const c of node.children ?? []) visit(c, nextSuite);
  };
  for (const n of json.testNodes ?? []) visit(n, undefined);
  return [...suites].map(([name, cases]) => ({ name, cases }));
}

function main() {
  const argv = process.argv.slice(2);
  const input = argv[0] && !argv[0].startsWith('--') ? argv.shift() : null;
  const opts = parseArgs(argv);
  if (!input) {
    console.error('usage: node scripts/bdd/xcresult-junit.mjs <bundle.xcresult | test-results.json> [--out junit.xml]');
    process.exit(2);
  }
  const raw = input.endsWith('.json')
    ? fs.readFileSync(input, 'utf8')
    : execFileSync('xcrun', ['xcresulttool', 'get', 'test-results', 'tests', '--path', input, '--format', 'json'], {
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
      });
  const xml = writeJunit(convert(JSON.parse(raw)));
  if (opts.out) fs.writeFileSync(opts.out, xml);
  else process.stdout.write(xml);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
