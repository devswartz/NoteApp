// Checks a running server: /privacy, /terms and /support have their text in the HTML (server/legalPages.ts).
// CI pipes this into the production image (the `docker` job in .github/workflows/ci.yml), which proves that the
// image holds legal/*.md where the server reads it. Plain Node, no dependencies:
//   node tests/helpers/legal-image-check.mjs [base URL]     (default http://127.0.0.1:$PORT, PORT default 3001)
const base = process.argv[2] ?? `http://127.0.0.1:${process.env.PORT || 3001}`;

for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${base}/api/health`)).ok) break;
  } catch {
    /* not up yet */
  }
  if (i >= 90) throw new Error('the server did not start');
  await new Promise((r) => setTimeout(r, 1000));
}

for (const [path, title, dated] of [
  ['/privacy', 'Privacy Policy', true],
  ['/terms', 'Terms of Service', true],
  ['/support', 'Support', false],
]) {
  const res = await fetch(base + path);
  const html = await res.text();
  const problems = [
    res.status === 200 || `status ${res.status}`,
    html.includes(`<title>${title} · `) || 'no page title',
    html.includes(`<h1>${title}</h1>`) || 'no heading',
    !dated || /<p>Last updated: \d{1,2} [A-Z][a-z]+ \d{4}<\/p>/.test(html) || 'no date',
    (html.match(/<h2>/g) ?? []).length >= 3 || 'no sections',
    /<a href="mailto:[^"]+@[^"]+">/.test(html) || 'no contact address',
    !html.includes('{{') || 'an unfilled placeholder',
    /<script type="module"[^>]* src="\/assets\//.test(html) || 'not the built page',
  ].filter((ok) => ok !== true);
  if (problems.length) throw new Error(`${path}: ${problems.join(', ')}`);
  console.log(`${path}: ${html.length} bytes, the text is in the HTML`);
}
const shell = await (await fetch(`${base}/login`)).text();
if (!shell.includes('<div id="root"></div>')) throw new Error('/login: not the empty shell');
console.log('/login: the empty shell');
