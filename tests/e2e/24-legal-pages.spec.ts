// Public /privacy and /terms pages (legal/*.md): reachable signed out by plain URL, linked from the login screen.
import { expect, test } from '@playwright/test';

// The date each text was last changed (also in tests/legal.test.ts).
const PRIVACY_DATE = '29 December 2026';
const TERMS_DATE = '28 December 2026';

test('/privacy and /terms open signed out, with headings and the contact address', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'What we keep about you' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Deleting your data' })).toBeVisible();
  await expect(page.getByText(`Last updated: ${PRIVACY_DATE}`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'support@notiveloapp.com' }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText('{{');
  await expect(page.locator('body')).not.toContainText('TODO');

  await page.goto('/terms');
  await expect(page).toHaveURL(/\/terms$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeVisible();
  // The Terms name the Privacy Policy more than once: every such link leads to /privacy, and the first one opens it.
  const privacyLinks = page.getByRole('link', { name: 'Privacy Policy', exact: true });
  await expect(privacyLinks.first()).toBeVisible();
  for (const link of await privacyLinks.all()) await expect(link).toHaveAttribute('href', '/privacy');
  await privacyLinks.first().click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
});

test('the login screen links to the Privacy and Terms pages, and sign-up states the agreement', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Terms', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeVisible();
  await page.goto('/login');
  await page.getByRole('link', { name: 'Privacy', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();

  await page.goto('/login');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await expect(page.getByText('By creating an account you agree to the')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Privacy Policy' })).toBeVisible();
});

// The server sends the text in the HTML itself (server/legalPages.ts), so a reader without JavaScript (a store or
// OAuth verification check, a search engine) sees it; the app then draws the same markup over it.
const TEXTS = [
  { path: '/privacy', title: 'Privacy Policy', dated: PRIVACY_DATE },
  { path: '/terms', title: 'Terms of Service', dated: TERMS_DATE },
  { path: '/support', title: 'Support', dated: '' },
];

test('a plain GET of /privacy, /terms and /support has the text in the HTML; other pages get the empty shell', async ({ request }) => {
  for (const { path, title, dated } of TEXTS) {
    const res = await request.get(path);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/^text\/html/);
    expect(res.headers()['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers()['cache-control']).toBe('public, max-age=0');
    const html = await res.text();
    expect(html).toContain(`<title>${title} · Notivelo</title>`);
    // Inside Cloudflare's email opt-out comments, so its proxy leaves the contact address readable (server/legalPages.ts).
    expect(html).toContain(`<div id="root"><!--email_off--><div class="legal-page"><article class="legal-card">`);
    expect(html).toContain(`</article></div><!--/email_off--></div>`);
    expect(html).not.toContain('/cdn-cgi/l/email-protection');
    expect(html).toContain(`<h1>${title}</h1>`);
    if (dated) expect(html).toContain(`<p>Last updated: ${dated}</p>`);
    expect(html).toContain('<a href="mailto:support@notiveloapp.com">support@notiveloapp.com</a>');
    expect(html).not.toContain('{{');
    expect(html).not.toMatch(/Owner (notes|checklist)/);
    // The built page: its stylesheet and script are still there, once.
    expect(html.match(/<script type="module"/g)).toHaveLength(1);
    expect(html).toMatch(/<link rel="stylesheet"[^>]* href="\/assets\//);
  }
  const shell = await (await request.get('/login')).text();
  expect(shell).toContain('<div id="root"></div>');
  expect(shell).toBe(await (await request.get('/index.html')).text());
});

test('without JavaScript the pages show their text, styled, and their links work', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/terms');
  await expect(page).toHaveTitle('Terms of Service · Notivelo');
  await expect(page.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeVisible();
  await expect(page.getByText(`Last updated: ${TERMS_DATE}`)).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Liability' })).toBeVisible();
  await expect(page.getByText('Questions about these terms:')).toBeVisible();
  // The app's stylesheet applies: the text sits in its card.
  await expect(page.locator('.legal-card')).toHaveCSS('max-width', '720px');
  await expect(page.locator('.legal-card')).toHaveCSS('border-top-left-radius', '16px');
  await page.getByRole('link', { name: 'Privacy Policy', exact: true }).first().click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Deleting your data' })).toBeVisible();
  await expect(page.getByText('Questions or requests about your data:')).toBeVisible();
  await expect(page.getByRole('link', { name: /Back to Notivelo/ })).toHaveAttribute('href', '/');
  await context.close();
});

test('the app draws the same page over the text the server sent: no gap, nothing doubled', async ({ page, request }) => {
  // From the first moment the heading is there, note whether it is ever missing or doubled, and keep the node the server sent.
  await page.addInitScript(() => {
    const w = window as unknown as { legalWatch: { first: Element | null; missing: number; doubled: number } };
    w.legalWatch = { first: null, missing: 0, doubled: 0 };
    new MutationObserver(() => {
      const all = document.querySelectorAll('.legal-card h1');
      if (!w.legalWatch.first) w.legalWatch.first = all[0] ?? null;
      else if (all.length === 0) w.legalWatch.missing++;
      else if (all.length > 1) w.legalWatch.doubled++;
    }).observe(document, { childList: true, subtree: true });
  });
  for (const { path, title } of TEXTS) {
    const served = await (await request.get(path)).text();
    await page.goto(path);
    // The app has taken over when the heading is no longer the node that came with the HTML.
    await page.waitForFunction(() => {
      const w = window as unknown as { legalWatch: { first: Element | null } };
      const h1 = document.querySelector('.legal-card h1');
      return !!w.legalWatch.first && !!h1 && h1 !== w.legalWatch.first;
    });
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(300); // the session check has ended and the app has drawn its final routes
    await expect(page.getByRole('heading', { level: 1, name: title })).toHaveCount(1);
    await expect(page.locator('.legal-page')).toHaveCount(1);
    const watch = await page.evaluate(() => {
      const w = window as unknown as { legalWatch: { missing: number; doubled: number } };
      return { missing: w.legalWatch.missing, doubled: w.legalWatch.doubled };
    });
    expect(watch, `${path}: the text never left the page and never showed twice`).toEqual({ missing: 0, doubled: 0 });
    // What the app drew is what the server sent.
    const same = await page.evaluate((html) => {
      // The server's page has the two email opt-out comments around it in #root. They are not part of the page: the
      // app replaces everything in #root, so they are gone once it has drawn.
      const sentRoot = new DOMParser().parseFromString(html, 'text/html').getElementById('root')!;
      const kinds = [...sentRoot.childNodes].map((n) => (n.nodeType === Node.COMMENT_NODE ? `comment:${n.nodeValue}` : n.nodeName));
      const sent = sentRoot.querySelector('.legal-page')!.outerHTML;
      const drawn = document.querySelector('.legal-page')!.outerHTML.replaceAll(' data-discover="true"', '');
      const left = document.getElementById('root')!.innerHTML.includes('email_off');
      return { same: sent === drawn, sent: sent.length, drawn: drawn.length, kinds, left };
    }, served);
    expect(same.kinds, `${path}: what the server put in #root`).toEqual(['comment:email_off', 'DIV', 'comment:/email_off']);
    expect(same.left, `${path}: the comments are gone once the app has drawn`).toBe(false);
    expect(same.same, `${path}: served ${same.sent} characters, drawn ${same.drawn}`).toBe(true);
  }
  // The link back still leads into the app (signed out: the sign-in page).
  await page.getByRole('link', { name: /Back to Notivelo/ }).click();
  await expect(page).toHaveURL(/\/login/);
});
