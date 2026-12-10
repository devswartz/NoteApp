// Printing a page's PDF printouts (docs/design/pdf-printout.md, "Print"): the same flattened PDF that
// Export as PDF downloads (src/printout/exportPage.ts: original pages, ink and filled-in text), each of
// its pages rendered to an image and laid out as one sheet of exactly its size. Named @page rules give
// every sheet its own paper size and no margins, so a Letter form prints on Letter, an A4 page on A4,
// a landscape page landscape. Loaded on first use (pdf.js and pdf-lib are not in the main bundle).
import type * as Y from 'yjs';

/** Object URLs of the last job's sheets, freed when the next job is prepared. */
let urls: string[] = [];

const pt = (n: number) => `${Math.round(n * 100) / 100}pt`;

/**
 * The printout pages of `doc` as print sheets: a <style> with their @page sizes first, then one
 * `.print-sheet` per page. `surface`: the open canvas (text positions as on screen), or null.
 * `alone`: nothing else prints in this job, so the default page size is the first sheet's too
 * (for print engines without named pages).
 */
export async function printoutSheets(doc: Y.Doc, title: string, surface: HTMLElement | null, alone: boolean): Promise<HTMLElement[]> {
  for (const u of urls) URL.revokeObjectURL(u);
  urls = [];
  const [{ exportPrintoutPdf }, { openPdf, renderPage }] = await Promise.all([import('../printout/exportPage.ts'), import('../printout/render.ts')]);
  const bytes = await exportPrintoutPdf(doc, title, surface);
  const { doc: pdf, sizes } = await openPdf(bytes, Number.MAX_SAFE_INTEGER);
  const style = document.createElement('style');
  const rules = new Map<string, string>();
  const sheets: HTMLElement[] = [];
  try {
    for (let i = 0; i < sizes.length; i++) {
      const { pw, ph } = sizes[i]!;
      const name = `printout-${Math.round(pw * 100)}x${Math.round(ph * 100)}`;
      rules.set(name, `@page ${name} { size: ${pt(pw)} ${pt(ph)}; margin: 0; @bottom-right { content: none; } }`);
      const file = await renderPage(pdf, i + 1);
      const url = URL.createObjectURL(file);
      urls.push(url);
      const sheet = document.createElement('div');
      sheet.className = 'print-sheet';
      sheet.dataset.size = `${pw}x${ph}`;
      sheet.style.setProperty('page', name);
      // A hair under the paper's height, so rounding never spills a blank sheet after it.
      sheet.style.width = pt(pw);
      sheet.style.height = `calc(${pt(ph)} - 1px)`;
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      img.decoding = 'sync';
      sheet.append(img);
      sheets.push(sheet);
    }
  } finally {
    void pdf.destroy();
  }
  const first = sizes[0];
  style.textContent = [...rules.values(), alone && first ? `@page { size: ${pt(first.pw)} ${pt(first.ph)}; margin: 0; @bottom-right { content: none; } }` : ''].join('\n');
  const holder = document.createElement('div');
  holder.className = 'print-sheet-style';
  holder.append(style);
  return [holder, ...sheets];
}
