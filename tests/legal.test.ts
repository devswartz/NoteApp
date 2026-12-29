// The legal pages' Markdown renderer (src/lib/markdown.tsx) and the files in legal/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown, safeHref } from '../src/lib/markdown.tsx';
import { markdownHtml } from '../shared/legalMarkdown.ts';

const values = { CONTACT_EMAIL: 'support@notiveloapp.com', OPERATOR_NAME: 'Notivelo', APP_NAME: 'Notivelo' };
const render = (source: string) => renderToStaticMarkup(createElement(Markdown, { source, values }));

test('privacy.md and terms.md render with headings and no leftover placeholders or comments', () => {
  for (const [file, title] of [
    ['legal/privacy.md', 'Privacy Policy'],
    ['legal/terms.md', 'Terms of Service'],
  ]) {
    const html = render(fs.readFileSync(file, 'utf8'));
    assert.match(html, new RegExp(`<h1>${title}</h1>`));
    assert.ok((html.match(/<h2>/g) ?? []).length >= 5, `${file} has sections`);
    assert.match(html, /Last updated/);
    assert.match(html, /href="mailto:support@notiveloapp\.com"/);
    assert.doesNotMatch(html, /\{\{|TODO|lawyer|<!--/);
  }
  assert.match(render(fs.readFileSync('legal/privacy.md', 'utf8')), /Settings → Profile → Delete account/);
});

// The date each text was last changed. A release that changes a text sets that text's date to the day it goes live
// (the same dates are in tests/e2e/24-legal-pages.spec.ts). The shared sign-in records the newest of them as the
// version a new account accepted, so it has to be told before the release.
const LAST_UPDATED = { 'legal/privacy.md': '29 December 2026', 'legal/terms.md': '28 December 2026' };

test('the published texts carry their date and no draft marker', () => {
  for (const [file, date] of Object.entries(LAST_UPDATED)) {
    const html = render(fs.readFileSync(file, 'utf8'));
    assert.ok(html.includes(`<p>Last updated: ${date}</p>`), `${file} is dated ${date}`);
    assert.doesNotMatch(html, /\[(WAITING|DRAFT|OPTION|DATE|release date)|FILL IN/i, file);
  }
  const privacy = render(fs.readFileSync('legal/privacy.md', 'utf8'));
  assert.match(privacy, /href="https:\/\/id\.notiveloapp\.com\/account"/);
  assert.match(privacy, /signed out everywhere, within about 15 minutes/);
});

// The store listings and the apps link to <web app>/privacy and <web app>/terms (docs/MOBILE.md): the addresses
// must stay, and must open without signing in.
test('/privacy and /terms are routes of the web app that need no sign-in', () => {
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  const routers = app.split('<BrowserRouter>').slice(1);
  assert.equal(routers.length, 3, 'the router while the app starts, the "confirm your email" router and the main router');
  for (const router of routers) {
    // In the main router, everything after "{user ? (" depends on being signed in.
    const open = router.split('{user ? (')[0];
    assert.match(open, /<Route path="\/privacy" element=\{<LegalPage doc="privacy" \/>\} \/>/);
    assert.match(open, /<Route path="\/terms" element=\{<LegalPage doc="terms" \/>\} \/>/);
  }
  // The page itself asks for nothing that needs a session: only the public /auth/config.
  const page = fs.readFileSync('src/pages/Legal.tsx', 'utf8');
  assert.deepEqual([...page.matchAll(/get<[^(]*\('([^']+)'/g)].map((m) => m[1]), ['/auth/config']);
});

// The server writes the text into the HTML of /privacy, /terms and /support (server/legalPages.ts) with the same parser
// the page uses: what it writes is exactly what the page draws.
test('the HTML the server writes equals what the page draws, for every text', () => {
  for (const file of ['legal/privacy.md', 'legal/terms.md', 'legal/support.md']) {
    const md = fs.readFileSync(file, 'utf8');
    assert.equal(markdownHtml(md, values), render(md), file);
  }
  const tricky = '# A & B <i>\n\nx **b *not* [l](/a?b=1&c="2")** `<c>` *e* [bad](javascript:x) me@example.com \'q\' {{APP_NAME}} {{OTHER}}\n\n1. one\n   more\n2) two\n\n- a <b>\n\n### h3 [x](https://example.com/?a=1&b=2)';
  assert.equal(markdownHtml(tricky, values), render(tricky));
  assert.match(markdownHtml(tricky, values), /&lt;i&gt;.*href="\/a\?b=1&amp;c=&quot;2&quot;".*\{\{OTHER\}\}/s);
});

test('an email address that is a link\'s text is one link, not a link in a link', () => {
  assert.equal(render('Email [a@example.com](mailto:a@example.com) or b@example.com.'), '<p>Email <a href="mailto:a@example.com">a@example.com</a> or <a href="mailto:b@example.com">b@example.com</a>.</p>');
  assert.equal(render('[**c@example.com** now](/support)'), '<p><a href="/support"><strong>c@example.com</strong> now</a></p>');
  for (const file of ['legal/privacy.md', 'legal/terms.md', 'legal/support.md']) assert.doesNotMatch(render(fs.readFileSync(file, 'utf8')), /<a [^>]*>(?:(?!<\/a>).)*<a /s, file);
});

test('support.md renders with a contact email and links to the policies', () => {
  const html = render(fs.readFileSync('legal/support.md', 'utf8'));
  assert.match(html, /<h1>Support<\/h1>/);
  assert.match(html, /href="mailto:support@notiveloapp\.com"/);
  assert.match(html, /href="\/privacy"/);
  assert.doesNotMatch(html, /\{\{|<!--/);
});

test('headings, lists, links, bold and italic render', () => {
  const html = render('# T\n\nHello **bold** and *it* and `c`.\n\n- a\n- b\n\n1. x\n2. y\n\n[Terms](/terms) [Web](https://example.com)');
  assert.match(html, /<h1>T<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>it<\/em>/);
  assert.match(html, /<ul><li>a<\/li><li>b<\/li><\/ul>/);
  assert.match(html, /<ol><li>x<\/li><li>y<\/li><\/ol>/);
  assert.match(html, /href="\/terms"/);
  assert.match(html, /href="https:\/\/example.com"/);
});

test('raw HTML is shown as text, never executed', () => {
  const html = render('# Hi <script>alert(1)</script>\n\n<img src=x onerror=alert(1)> and <b>x</b>');
  assert.doesNotMatch(html, /<script|<img|<b>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('unsafe link targets are not turned into links; comments are dropped', () => {
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('//evil.example'), null);
  assert.equal(safeHref('data:text/html,x'), null);
  const html = render('[x](javascript:alert(1)) <!-- secret\nnote --> done');
  assert.doesNotMatch(html, /href=|secret/);
  assert.match(html, /x/);
});
