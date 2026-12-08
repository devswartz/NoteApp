// PDF printouts, round two (docs/design/pdf-printout.md): inserting on a blank page leaves no empty
// box above the printout; Import → PDF… makes a titled page holding only the printout; Print and
// Export as PDF output exactly the imported pages, one sheet per PDF page at its own size, after
// the page's text when it has any; Settings → Printing → Page titles decides the title.
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createPage, createUser, openPage, ribbon, signInContext } from './helpers.ts';

/** Letter portrait, A4 landscape, Legal portrait (PDF points). */
const SIZES: [number, number][] = [
  [612, 792],
  [842, 595],
  [612, 1008],
];

/** A three-page form, each page a different size. */
async function threePageForm(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  SIZES.forEach(([w, h], i) => {
    const p = doc.addPage([w, h]);
    p.drawText(`Application form, page ${i + 1}`, { x: 60, y: h - 80, size: 20, font });
    p.drawText('Name: ______________________', { x: 60, y: h - 140, size: 14, font });
  });
  return Buffer.from(await doc.save());
}

async function pdfPages(bytes: Uint8Array) {
  const pdf = await getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false, verbosity: 0 } as Parameters<typeof getDocument>[0]).promise;
  const out: { w: number; h: number; text: string }[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const c = await page.getTextContent();
    out.push({ w: Math.round(vp.width), h: Math.round(vp.height), text: c.items.map((it) => ('str' in it ? it.str : '')).join(' ') });
  }
  return out;
}

async function stubPrint(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => {
      (window as unknown as { __printed: number }).__printed++;
    };
  });
}
const printed = (page: Page) => page.evaluate(() => (window as unknown as { __printed: number }).__printed);

/** What the prepared print job puts on paper (Chromium's print of the page, CSS page sizes honoured). */
async function printedPdf(page: Page) {
  const bytes = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  // E2E_PRINT_DIR=<dir>: keep each printed PDF to look at.
  if (process.env.E2E_PRINT_DIR) writeFileSync(`${process.env.E2E_PRINT_DIR}/${test.info().title.slice(0, 20).replace(/\W+/g, '-')}-${Date.now()}.pdf`, bytes);
  return pdfPages(new Uint8Array(bytes));
}

async function insertPdf(page: Page, name: string) {
  const chooser = page.waitForEvent('filechooser');
  await ribbon(page).getByRole('button', { name: 'Insert PDF', exact: true }).click();
  await (await chooser).setFiles({ name, mimeType: 'application/pdf', buffer: await threePageForm() });
}

const pageMenu = (page: Page, item: string) =>
  page
    .getByRole('button', { name: 'Page options', exact: true })
    .click()
    .then(() => page.getByRole('menuitem', { name: item === 'Print' ? /^Print( Ctrl|$)/ : item }).click());

test('inserting a PDF on a page with only an empty box removes the box and puts the printout at the top', async ({ page, context, request }) => {
  test.setTimeout(60_000);
  const user = await createUser(request, 'Bea Blank');
  const { pageId } = await createPage(request, user, { notebook: 'Forms', page: 'Blank form' });
  await signInContext(context, user);
  const editor = await openPage(page, user.wsId, pageId);
  // Type and delete: the page now has a stored, empty box (what a click and a stray key leave).
  await editor.click();
  await page.keyboard.type('x');
  await expect(page.locator('.canvas-box:not(.is-ready)')).toHaveCount(1);
  await page.keyboard.press('Backspace');

  await insertPdf(page, 'form.pdf');
  await expect(page.locator('.printout-page')).toHaveCount(3, { timeout: 20_000 });
  await expect(page.locator('.canvas-box')).toHaveCount(0);
  // At the top: only the header chip's room above the first page.
  const top = await page.locator('.printout-page').first().evaluate((e) => parseFloat((e as HTMLElement).style.top));
  expect(top).toBeLessThanOrEqual(40);
  // No "Type '/' for commands…" anywhere.
  await expect(page.locator('[data-placeholder]')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/printout-blank-insert.png' });

  // A page with text keeps it, and the printout goes under it.
  const { pageId: other } = await createPage(request, user, { notebook: 'Forms 2', page: 'With notes' });
  const ed2 = await openPage(page, user.wsId, other);
  await ed2.click();
  await page.keyboard.type('Notes before the form');
  await insertPdf(page, 'form.pdf');
  await expect(page.locator('.printout-page')).toHaveCount(3, { timeout: 20_000 });
  const box = (await page.locator('.canvas-box', { hasText: 'Notes before the form' }).boundingBox())!;
  const first = (await page.locator('.printout-page').first().boundingBox())!;
  expect(first.y).toBeGreaterThan(box.y + box.height);
});

test('Import → PDF… makes a titled page with only the printout; Print and Export output its pages at their own sizes', async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const user = await createUser(request, 'Ivo Import');
  await createPage(request, user, { notebook: 'Paperwork', page: 'Existing' });
  await signInContext(context, user);
  await stubPrint(page);
  await page.goto(`/w/${user.wsId}/notes`);
  await ribbon(page).getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('menuitem', { name: 'Markdown files…' })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'PDF…' }).click();
  await (await chooser).setFiles({ name: 'Rental application.v2.pdf', mimeType: 'application/pdf', buffer: await threePageForm() });

  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.locator('textarea.page-title')).toHaveValue('Rental application.v2');
  await expect(page.locator('.printout-page')).toHaveCount(3, { timeout: 20_000 });
  await expect(page.locator('.canvas-box')).toHaveCount(0);
  await expect.poll(() => page.locator('.printout-page').evaluateAll((els) => els.every((e) => (e as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await page.screenshot({ path: 'test-results/printout-import-page.png' });

  // Export as PDF: exactly the three pages, at their sizes.
  const download = page.waitForEvent('download');
  await pageMenu(page, 'Export as PDF…');
  const exported = await pdfPages(new Uint8Array(readFileSync((await (await download).path())!)));
  expect(exported.map((p) => [p.w, p.h])).toEqual(SIZES);
  expect(exported[1]!.text).toContain('Application form, page 2');

  // Print: one sheet per PDF page, each at its own size; no title, no app chrome, no blank sheet.
  await pageMenu(page, 'Print');
  await expect.poll(() => printed(page)).toBe(1);
  const root = page.locator('#print-root');
  await expect(root.locator('.print-sheet')).toHaveCount(3);
  await expect(root.locator('.print-page')).toHaveCount(0);
  const onPaper = await printedPdf(page);
  expect(onPaper.map((p) => [p.w, p.h])).toEqual(SIZES);
  await page.emulateMedia({ media: 'print' });
  await page.screenshot({ path: 'test-results/printout-print-only.png', fullPage: true });
});

test('a page with text prints the text first, then the printout pages; Page titles: print, ask, or leave out', async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const user = await createUser(request, 'Tia Titles');
  const { pageId } = await createPage(request, user, { notebook: 'Leases', page: 'Lease notes' });
  await signInContext(context, user);
  await stubPrint(page);
  const editor = await openPage(page, user.wsId, pageId);
  await editor.click();
  await page.keyboard.type('Call the landlord before signing');
  await insertPdf(page, 'lease.pdf');
  await expect(page.locator('.printout-page')).toHaveCount(3, { timeout: 20_000 });
  // Fill in page 1 of the form.
  const first = (await page.locator('.printout-page').first().boundingBox())!;
  await page.mouse.click(first.x + 220, first.y + 150);
  // The new box has the focus (not the notes box above), so no keystroke lands there.
  await expect(page.locator('.canvas-box').filter({ hasNotText: 'Call the landlord' }).locator('.ProseMirror:focus')).toBeVisible();
  await page.keyboard.type('Jo Tenant');
  await expect(page.locator('.canvas-box', { hasText: 'Jo Tenant' })).toBeVisible();
  await page.mouse.click(first.x + first.width + 200, first.y - 100);

  // Default: titles print. Text page (title on top), then the three printout sheets at their sizes.
  await pageMenu(page, 'Print');
  await expect.poll(() => printed(page)).toBe(1);
  const root = page.locator('#print-root');
  await expect(root.locator('.print-sheet')).toHaveCount(3);
  await expect(root.locator('.print-page .print-title')).toHaveText('Lease notes');
  await expect(root.locator('.print-page')).toContainText('Call the landlord before signing');
  await expect(root.locator('.print-page')).not.toContainText('Jo Tenant'); // filled-in text prints on its form page
  let onPaper = await printedPdf(page);
  expect(onPaper).toHaveLength(4);
  expect(onPaper.slice(1).map((p) => [p.w, p.h])).toEqual(SIZES);
  expect(onPaper[0]!.text).toContain('Lease notes');
  expect(onPaper[0]!.text).not.toMatch(/Jo|Tenant|signingJ/);
  await page.emulateMedia({ media: 'print' });
  await page.screenshot({ path: 'test-results/printout-print-mixed.png', fullPage: true });
  await page.emulateMedia({ media: null });

  // Ask me every time: the dialog's box, unticked, leaves the title out (and is remembered as the next default).
  await page.goto(`/w/${user.wsId}/settings?scope=personal&s=printing`);
  await page.getByTestId('print-titles').getByLabel(/Ask me every time/).check();
  await page.screenshot({ path: 'test-results/printout-settings.png' });
  await openPage(page, user.wsId, pageId);
  await expect(page.locator('.printout-page')).toHaveCount(3);
  await pageMenu(page, 'Print');
  const dialog = page.getByRole('dialog', { name: 'Print' });
  await expect(dialog.getByLabel('Include page title')).toBeChecked();
  await dialog.getByLabel('Include page title').uncheck();
  await dialog.getByRole('button', { name: 'Print', exact: true }).click();
  await expect.poll(() => printed(page)).toBe(1); // a reload reset the counter
  await expect(root.locator('.print-sheet')).toHaveCount(3);
  await expect(root.locator('.print-title')).toHaveCount(0);
  await expect(root.locator('.print-page')).toContainText('Call the landlord before signing');

  // Export as PDF on a page with text gives the same output (the print dialog's Save as PDF); the box remembers.
  await pageMenu(page, 'Export as PDF…');
  const exportDialog = page.getByRole('dialog', { name: 'Export as PDF' });
  await expect(exportDialog.getByLabel('Include page title')).not.toBeChecked();
  await exportDialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect.poll(() => printed(page)).toBe(2);
  await expect(root.locator('.print-sheet')).toHaveCount(3);
  await expect(root.locator('.print-title')).toHaveCount(0);
  onPaper = await printedPdf(page);
  expect(onPaper).toHaveLength(4);
  // The text sheet is real text, without the title; the printout sheets are the flattened pages as images.
  expect(onPaper[0]!.text).toContain('Call the landlord before signing');
  expect(onPaper[0]!.text).not.toContain('Lease notes');

  // A page holding only printouts never asks and never gets a title sheet.
  await page.locator('.canvas-box', { hasText: 'Call the landlord' }).locator('.ProseMirror').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.mouse.click(first.x + first.width + 200, first.y - 100);
  await expect(page.locator('.canvas-box', { hasText: 'Call the landlord' })).toHaveCount(0);
  await pageMenu(page, 'Print');
  await expect.poll(() => printed(page)).toBe(3);
  await expect(page.getByRole('dialog', { name: 'Print' })).toHaveCount(0);
  await expect(root.locator('.print-page')).toHaveCount(0);
  await expect(root.locator('.print-sheet')).toHaveCount(3);
});
