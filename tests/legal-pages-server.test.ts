// /privacy, /terms and /support carry their text in the HTML the server sends (server/legalPages.ts): a plain GET,
// signed out and without JavaScript, shows the whole text. The built web app (dist/) isn't there when unit tests run,
// so the server gets a stand-in dist/ made from the repository's index.html; the texts are the real legal/*.md.
import './helpers/env.ts'; // first: before any server module loads
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createServer } from '../server/app.ts';
import { appCsp } from '../server/security.ts';
import { buildLegalPages, legalPageHtml, legalValues } from '../server/legalPages.ts';
import { escapeHtml, stripComments } from '../shared/legalMarkdown.ts';

const DOCS = [
  { path: '/privacy', file: 'legal/privacy.md', title: 'Privacy Policy' },
  { path: '/terms', file: 'legal/terms.md', title: 'Terms of Service' },
  { path: '/support', file: 'legal/support.md', title: 'Support' },
];
const VALUES: Record<string, string> = { CONTACT_EMAIL: 'support@notiveloapp.com', OPERATOR_NAME: 'Notivelo', APP_NAME: 'Notivelo' };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-legal-'));
const dist = path.join(tmp, 'dist');
// What `vite build` makes of index.html, near enough: the name filled in, the entry script pointing at a built file.
const shell = fs.readFileSync('index.html', 'utf8').replaceAll('%APP_NAME%', 'Notivelo').replace('/src/main.tsx', '/assets/index-abc123.js');
const servers: http.Server[] = [];

async function start(opts: { dist: string; legalDir?: string }) {
  const { server, collab, events } = createServer(opts);
  for (const wss of [collab, events]) wss.on('error', () => {});
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let origin: string;
before(async () => {
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist, 'index.html'), shell);
  origin = await start({ dist });
});
after(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The file's paragraphs that are plain sentences (no Markdown marks, lists or headings), as they appear in HTML. */
function plainParagraphs(md: string): string[] {
  return stripComments(md)
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim().replace(/\s*\n\s*/g, ' '))
    .filter((p) => p && !/^(#|[-*]\s|\d+[.)]\s)/.test(p) && !/[*`[\]@]/.test(p.replace(/\{\{CONTACT_EMAIL\}\}/g, '')) && !p.includes('{{CONTACT_EMAIL}}'))
    .map((p) => escapeHtml(p.replace(/\{\{([A-Z_]+)\}\}/g, (m, k: string) => VALUES[k] ?? m)));
}

/** Everything inside <div id="root"> … </div> (the last thing before the entry script). */
const wholeRootOf = (html: string) => /<div id="root">([\s\S]*)<\/div>\s*<script type="module"/.exec(html)?.[1] ?? '';
/** The page inside #root: what stands between Cloudflare's opt-out comments ('' when they are not exactly around it). */
const rootOf = (html: string) => /^<!--email_off-->([\s\S]*)<!--\/email_off-->$/.exec(wholeRootOf(html))?.[1] ?? '';

test('a plain GET of /privacy, /terms and /support returns the whole text in the HTML, signed out', async () => {
  for (const doc of DOCS) {
    const md = fs.readFileSync(doc.file, 'utf8');
    const r = await fetch(origin + doc.path);
    assert.equal(r.status, 200, doc.path);
    assert.match(r.headers.get('content-type') ?? '', /^text\/html; charset=utf-8$/i, doc.path);
    const html = await r.text();
    const root = rootOf(html);

    assert.ok(html.includes(`<title>${doc.title} · Notivelo</title>`), `${doc.path}: the page title`);
    assert.ok(root.startsWith('<div class="legal-page"><article class="legal-card"><a class="link small" href="/">← Back to Notivelo</a>'), `${doc.path}: the page's frame`);
    assert.ok(root.includes(`<h1>${doc.title}</h1>`), `${doc.path}: the heading`);

    // The date is the one in the file (the policies have one; the support page does not).
    const date = /^Last updated: .+$/m.exec(stripComments(md))?.[0].trim();
    if (doc.path !== '/support') assert.match(date ?? '', /^Last updated: \d{1,2} [A-Z][a-z]+ \d{4}$/, `${doc.file} has a date`);
    if (date) assert.ok(root.includes(`<p>${date}</p>`), `${doc.path}: ${date}`);

    // Every section heading, and every plain paragraph from the first to the last: beginning, middle and end.
    const headings = [...stripComments(md).matchAll(/^## (.+?)\s*$/gm)].map((m) => m[1]);
    for (const h of headings) assert.ok(root.includes(`<h2>${escapeHtml(h)}</h2>`), `${doc.path}: section "${h}"`);
    const paras = plainParagraphs(md);
    assert.ok(paras.length >= { '/privacy': 12, '/terms': 4, '/support': 1 }[doc.path]!, `${doc.file}: enough plain paragraphs to check (${paras.length})`);
    let at = 0;
    for (const p of paras) {
      const i = root.indexOf(p, at);
      assert.ok(i >= 0, `${doc.path}: in order, the paragraph "${p.slice(0, 60)}…"`);
      at = i + p.length;
    }
    // The last block of the file is the last thing on the page.
    assert.match(root, /<\/(p|ul|ol)><\/article><\/div>$/, `${doc.path}: the frame is closed after the last block`);
    if (doc.path !== '/support') assert.match(root, /support@notiveloapp\.com<\/a>\.<\/p><\/article><\/div>$/, `${doc.path}: ends with the contact line`);
    assert.ok(root.includes('<a href="mailto:support@notiveloapp.com">support@notiveloapp.com</a>'), `${doc.path}: the contact address`);

    // Nothing unfilled, no owner notes, no script or style of its own.
    assert.doesNotMatch(root, /\{\{|\}\}|<!--|Owner (notes|checklist)|lawyer|<script|<style|\son\w+=|style=/i, doc.path);
    // Around the text the shell is untouched.
    assert.equal(html.replace(wholeRootOf(html), '').replace(`<title>${doc.title} · Notivelo</title>`, '<title>Notivelo</title>'), shell, `${doc.path}: the rest of the page is index.html`);
  }
});

test('known sentences from the start, the middle and the end of the policies are in the HTML', async () => {
  const privacy = rootOf(await (await fetch(`${origin}/privacy`)).text());
  const terms = rootOf(await (await fetch(`${origin}/terms`)).text());
  for (const h of ['The short version', 'What we keep about you', 'Third parties', 'Deleting your data', 'Contact']) assert.ok(privacy.includes(`<h2>${h}</h2>`), h);
  assert.match(privacy, /Settings → Profile → Delete account/);
  assert.match(privacy, /Questions or requests about your data: <a href="mailto:support@notiveloapp\.com">/);
  for (const h of ['Your account', 'What you must not do', 'Liability', 'Changes to these terms', 'Contact']) assert.ok(terms.includes(`<h2>${h}</h2>`), h);
  assert.match(terms, /<a href="\/privacy">Privacy Policy<\/a>/);
  assert.match(terms, /If you keep using the app after a change, you accept the new terms\./);
  assert.match(terms, /Questions about these terms: <a href="mailto:support@notiveloapp\.com">/);
});

// Cloudflare's Email Address Obfuscation turns addresses in proxied HTML into "[email protected]" and a script: without
// JavaScript the contact address was unreadable. Its documented opt-out comments stand around the text.
test('the text is inside Cloudflare\'s email opt-out comments, and only the legal pages have them', async () => {
  for (const doc of DOCS) {
    const html = await (await fetch(origin + doc.path)).text();
    const whole = wholeRootOf(html);
    assert.ok(whole.startsWith('<!--email_off--><div class="legal-page">'), `${doc.path}: opens right inside #root`);
    assert.ok(whole.endsWith('</article></div><!--/email_off-->'), `${doc.path}: closes after the page`);
    assert.equal(html.split('<!--email_off-->').length, 2, `${doc.path}: one opening comment`);
    assert.equal(html.split('<!--/email_off-->').length, 2, `${doc.path}: one closing comment`);
    // Every address and every mailto link of the page lies between the two comments.
    const [before, rest] = html.split('<!--email_off-->');
    const [inside, afterIt] = rest.split('<!--/email_off-->');
    assert.doesNotMatch(before + afterIt, /mailto:|[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}/i, `${doc.path}: no address outside the comments`);
    assert.ok(inside.includes('<a href="mailto:support@notiveloapp.com">support@notiveloapp.com</a>'), `${doc.path}: the contact link is inside`);
    // The comments are not part of the page's own markup (what the app draws): they are #root's first and last child.
    assert.doesNotMatch(inside, /<!--/, `${doc.path}: no comment inside the page`);
    assert.equal(inside, rootOf(html));
  }
  for (const p of ['/', '/login', '/privacy/more']) assert.doesNotMatch(await (await fetch(origin + p)).text(), /email_off/, p);
});

test('the legal pages keep the web app headers: the app CSP, revalidated caching, a content ETag', async () => {
  for (const doc of DOCS) {
    const r = await fetch(origin + doc.path);
    const body = await r.text();
    assert.equal(r.headers.get('content-security-policy'), appCsp(new URL(origin).host), doc.path);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=0', 'like index.html: always revalidated');
    const etag = r.headers.get('etag');
    assert.ok(etag, 'an ETag');
    // (fetch adds "Cache-Control: no-cache" to a conditional request, which asks for the full page: use http.)
    const again = await new Promise<number>((resolve, reject) => http.get(origin + doc.path, { headers: { 'if-none-match': etag } }, (res) => (res.resume(), resolve(res.statusCode ?? 0))).on('error', reject));
    assert.equal(again, 304, 'unchanged: 304');
    const head = await fetch(origin + doc.path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(body)));
    // With a trailing slash too.
    assert.equal(await (await fetch(`${origin}${doc.path}/`)).text(), body);
  }
});

test('every other address still gets index.html, byte for byte', async () => {
  for (const p of ['/', '/login', '/w/abc/p/def', '/privacy/more', '/terms.html', '/privacypolicy', '/oauth/consent']) {
    const r = await fetch(origin + p);
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), shell, p);
  }
  assert.notEqual((await fetch(`${origin}/api/privacy`)).status, 200, 'not under /api');
  assert.equal((await fetch(`${origin}/privacy`, { method: 'POST' })).status, 404);
});

test('placeholder values from the server settings are escaped, never HTML', () => {
  const env = { LEGAL_CONTACT_EMAIL: 'legal@example.org', LEGAL_OPERATOR_NAME: '<script>alert(1)</script> & "Sons" $& $1 [x](javascript:alert(1)) <img src=x onerror=alert(1)>' };
  const pages = buildLegalPages(dist, path.resolve('legal'), env);
  assert.deepEqual([...pages.keys()], ['/privacy', '/terms', '/support']);
  for (const [p, html] of pages) {
    const root = rootOf(html);
    assert.doesNotMatch(root, /<script|<img|javascript:[^<]*"|onerror="/, p);
    assert.doesNotMatch(root, /support@notiveloapp\.com/, `${p}: the contact address is the server's`);
    assert.ok(root.includes('href="mailto:legal@example.org"'), p);
    assert.equal(html.replace(wholeRootOf(html), '').replace(/<title>[^<]*<\/title>/, '<title>Notivelo</title>'), shell, `${p}: nothing leaks outside #root`);
  }
  assert.ok(rootOf(pages.get('/terms')!).includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Sons&quot; $&amp; $1'), 'the operator name is shown as text');
  assert.deepEqual(legalValues({}), VALUES);
});

test('a missing text or an unexpected index.html: the plain shell and one warning, never a failure', async () => {
  const warnings: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => (warnings.push(String(chunk)), true)) as typeof process.stderr.write;
  let other: string;
  try {
    other = await start({ dist, legalDir: path.join(tmp, 'no-such-folder') });
    assert.equal(buildLegalPages(path.join(tmp, 'no-dist'), 'legal').size, 0, 'no built web app: nothing to do, no warning');
  } finally {
    process.stderr.write = write;
  }
  assert.equal(warnings.filter((w) => /legal pages/.test(w)).length, 1, warnings.join(''));
  assert.match(warnings.join(''), /privacy.*terms.*support/s);
  for (const doc of DOCS) {
    const r = await fetch(other + doc.path);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), shell, `${doc.path}: today's shell`);
  }
  // A shell without an empty #root, or without a <title>, is left alone.
  assert.equal(legalPageHtml('<html><head><title>x</title></head><body></body></html>', 'privacy', '# T', VALUES), null);
  assert.equal(legalPageHtml('<html><head></head><body><div id="root"></div></body></html>', 'privacy', '# T', VALUES), null);
});
