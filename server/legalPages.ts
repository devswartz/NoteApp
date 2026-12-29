// /privacy, /terms and /support with their text in the HTML itself.
//
// The web app draws these pages with JavaScript (src/pages/Legal.tsx), so the plain shell (dist/index.html) holds no
// text: a reader without JavaScript (a store or OAuth verification check, a search engine, a text browser) saw an
// empty page. For these three addresses the server therefore sends the same shell with the rendered text already
// inside <div id="root"> and the page's title in <title>. The app then starts as on any other page and draws the same
// markup over it, so nothing changes for people.
//
// - One source: legal/*.md, the files the web bundle is built from, read from disk (the Dockerfile copies legal/).
//   The {{…}} placeholders are filled as the page fills them: APP_NAME, LEGAL_CONTACT_EMAIL, LEGAL_OPERATOR_NAME.
// - One renderer: shared/legalMarkdown.ts. It escapes all text and link targets and lets no HTML from the files or
//   from the environment values through, and it adds no script or style, so the app's CSP applies unchanged.
// - The text is wrapped in Cloudflare's <!--email_off--> comments, so its proxy leaves the contact address readable.
// - Read and rendered once, when the server starts. A missing file (or a shell without the expected markers) is
//   logged once and that address gets the plain shell, as before: the server never fails to start over this.
import fs from 'node:fs';
import path from 'node:path';
import type { RequestHandler } from 'express';
import { APP_NAME } from '../shared/config.ts';
import { LEGAL_DEFAULT_CONTACT_EMAIL, LEGAL_DEFAULT_OPERATOR_NAME, LEGAL_DOCS, escapeHtml, markdownHtml, type LegalDoc } from '../shared/legalMarkdown.ts';
import { log } from './log.ts';

const ROOT = '<div id="root"></div>';
// Cloudflare's Email Address Obfuscation rewrites addresses in HTML it passes on to "[email protected]" plus a script
// that puts them back: without JavaScript the contact address was unreadable. These comments are its documented
// opt-out (developers.cloudflare.com/waf/tools/scrape-shield/email-address-obfuscation). They sit around the page
// inside #root, not in it, so the markup is still exactly what the app draws; the app replaces all of #root.
export const EMAIL_OFF = '<!--email_off-->';
export const EMAIL_OFF_END = '<!--/email_off-->';
const TITLE = /<title>[^<]*<\/title>/;

/** The placeholder values, as GET /api/auth/config hands them to the page (server/routes/auth.ts). */
export function legalValues(env: Record<string, string | undefined> = process.env): Record<string, string> {
  return {
    CONTACT_EMAIL: env.LEGAL_CONTACT_EMAIL || LEGAL_DEFAULT_CONTACT_EMAIL,
    OPERATOR_NAME: env.LEGAL_OPERATOR_NAME || LEGAL_DEFAULT_OPERATOR_NAME,
    APP_NAME,
  };
}

/** What src/pages/Legal.tsx draws inside #root, as HTML. */
export function legalBodyHtml(source: string, values: Record<string, string>): string {
  const back = `<a class="link small" href="/">← Back to ${escapeHtml(values.APP_NAME ?? APP_NAME)}</a>`;
  return `<div class="legal-page"><article class="legal-card">${back}${markdownHtml(source, values)}</article></div>`;
}

/** The shell with one legal text in it; null when the shell has no empty #root or no <title> to fill. */
export function legalPageHtml(shell: string, doc: LegalDoc, source: string, values: Record<string, string>): string | null {
  if (shell.split(ROOT).length !== 2 || !TITLE.test(shell)) return null;
  // Function replacements: a "$" in the text must not be read as a replacement pattern.
  return shell
    .replace(TITLE, () => `<title>${escapeHtml(`${LEGAL_DOCS[doc].title} · ${values.APP_NAME ?? APP_NAME}`)}</title>`)
    .replace(ROOT, () => `<div id="root">${EMAIL_OFF}${legalBodyHtml(source, values)}${EMAIL_OFF_END}</div>`);
}

/** Builds the pages once. `dist` is the built web app, `legalDir` the folder with the Markdown files. */
export function buildLegalPages(dist: string, legalDir: string, env: Record<string, string | undefined> = process.env): Map<string, string> {
  const pages = new Map<string, string>();
  const missing: string[] = [];
  let shell: string;
  try {
    shell = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  } catch {
    return pages; // no built web app: nothing is served at all
  }
  const values = legalValues(env);
  for (const doc of Object.keys(LEGAL_DOCS) as LegalDoc[]) {
    try {
      const html = legalPageHtml(shell, doc, fs.readFileSync(path.join(legalDir, LEGAL_DOCS[doc].file), 'utf8'), values);
      if (html) pages.set(`/${doc}`, html);
      else missing.push(`/${doc} (index.html has no empty #root or no <title>)`);
    } catch {
      missing.push(`/${doc} (${path.join(legalDir, LEGAL_DOCS[doc].file)} cannot be read)`);
    }
  }
  if (missing.length) log.warn('legal pages: served without their text in the HTML (the page still draws it with JavaScript)', { pages: missing });
  return pages;
}

/**
 * GET /privacy, /terms, /support: the shell with the text in it. Any other address, and an address whose page
 * could not be built, goes on to the next handler (the plain shell). Cached like index.html: always revalidated
 * (an ETag of the content), so a new text shows at the next load.
 */
export function serveLegalPages(pages: Map<string, string>): RequestHandler {
  return (req, res, next) => {
    const html = req.method === 'GET' || req.method === 'HEAD' ? pages.get(req.path.replace(/\/+$/, '')) : undefined;
    if (html === undefined) return next();
    res.setHeader('Cache-Control', 'public, max-age=0');
    res.type('html').send(html);
  };
}
