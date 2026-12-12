// Small JUnit XML reader and writer for the BDD kit (no dependencies). Reads the JUnit dialects the four platforms
// produce (Playwright, JunitXml.TestLogger, the Android instrumentation runner, xcresult-junit.mjs): <testsuites>
// or a bare <testsuite>, <testcase> with <failure>/<error>/<skipped>, <properties>, <system-out>.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decode(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

export function encode(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

/** Parses XML into { name, attrs, children, text } nodes. Tolerant: ignores the prolog, comments, doctype and PIs. */
export function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const attrs = {};
      const ar = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let a;
      while ((a = ar.exec(m[4] ?? ''))) attrs[a[1]] = decode(a[2] ?? a[3] ?? '');
      const node = { name: m[3], attrs, children: [], text: '' };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] !== undefined) top.text += decode(m[6]);
  }
  return root;
}

const find = (node, name) => node.children.find((c) => c.name === name);

function* walk(node) {
  for (const c of node.children) {
    yield c;
    yield* walk(c);
  }
}

/**
 * Reads the test cases of a JUnit XML document:
 * [{ suite, classname, name, time, outcome: 'passed'|'failed'|'skipped', message, properties, systemOut }].
 * Also returns the summed suite time (seconds).
 */
export function readJunit(xml) {
  const doc = parseXml(xml);
  const cases = [];
  let suiteTime = 0;
  for (const n of walk(doc)) {
    if (n.name === 'testsuite') {
      const t = parseFloat(n.attrs.time);
      if (Number.isFinite(t)) suiteTime += t;
      for (const c of n.children) {
        if (c.name !== 'testcase') continue;
        const failure = find(c, 'failure') ?? find(c, 'error');
        const skipped = find(c, 'skipped');
        const props = {};
        const pnode = find(c, 'properties');
        if (pnode) for (const p of pnode.children) if (p.name === 'property') props[p.attrs.name] = p.attrs.value ?? p.text;
        const out = [find(c, 'system-out'), find(c, 'system-err')].filter(Boolean).map((x) => x.text).join('\n');
        let outcome = 'passed';
        let message = '';
        if (failure) {
          outcome = 'failed';
          message = failure.attrs.message || failure.text.trim();
        } else if (skipped) {
          outcome = 'skipped';
          message = skipped.attrs.message || skipped.text.trim();
        }
        cases.push({
          suite: n.attrs.name ?? '',
          classname: c.attrs.classname ?? '',
          name: c.attrs.name ?? '',
          time: parseFloat(c.attrs.time) || 0,
          outcome,
          message,
          properties: props,
          systemOut: out,
        });
      }
    }
  }
  if (!suiteTime) suiteTime = cases.reduce((s, c) => s + c.time, 0);
  return { cases, time: suiteTime };
}

/** Writes JUnit XML. suites: [{ name, cases: [{ classname, name, time, outcome, message }] }]. */
export function writeJunit(suites) {
  const L = ['<?xml version="1.0" encoding="UTF-8"?>'];
  const all = suites.flatMap((s) => s.cases);
  const count = (cases, o) => cases.filter((c) => c.outcome === o).length;
  const sum = (cases) => cases.reduce((t, c) => t + (c.time || 0), 0).toFixed(3);
  L.push(`<testsuites tests="${all.length}" failures="${count(all, 'failed')}" skipped="${count(all, 'skipped')}" time="${sum(all)}">`);
  for (const s of suites) {
    L.push(
      `  <testsuite name="${encode(s.name)}" tests="${s.cases.length}" failures="${count(s.cases, 'failed')}" errors="0" skipped="${count(s.cases, 'skipped')}" time="${sum(s.cases)}">`,
    );
    for (const c of s.cases) {
      const open = `    <testcase classname="${encode(c.classname)}" name="${encode(c.name)}" time="${(c.time || 0).toFixed(3)}"`;
      if (c.outcome === 'failed') L.push(`${open}>`, `      <failure message="${encode(c.message ?? '')}">${encode(c.details ?? c.message ?? '')}</failure>`, '    </testcase>');
      else if (c.outcome === 'skipped') L.push(`${open}>`, `      <skipped message="${encode(c.message ?? '')}"/>`, '    </testcase>');
      else L.push(`${open}/>`);
    }
    L.push('  </testsuite>');
  }
  L.push('</testsuites>');
  return `${L.join('\n')}\n`;
}
