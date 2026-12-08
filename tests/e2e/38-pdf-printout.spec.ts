// PDF printouts (docs/design/pdf-printout.md): Insert → PDF printout puts each page of a PDF on
// the canvas as a locked image; text boxes and ink go on top; Export as PDF flattens them onto
// the original pages at their original size.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { OPS, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createPage, createUser, openPage, ribbon, signInContext } from './helpers.ts';

/** A two-page US Letter form. */
async function formPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2]) {
    const p = doc.addPage([612, 792]);
    p.drawText(`Consent form, page ${n}`, { x: 72, y: 720, size: 20, font });
    p.drawText('Name: ______________________', { x: 72, y: 660, size: 14, font });
    p.drawText('Signature: __________________', { x: 72, y: 600, size: 14, font });
  }
  return Buffer.from(await doc.save());
}

async function pdfText(bytes: Uint8Array) {
  const pdf = await getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false, verbosity: 0 } as Parameters<typeof getDocument>[0]).promise;
  const pages: { text: string; w: number; h: number; paths: number }[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const c = await page.getTextContent();
    const ops = await page.getOperatorList();
    const paths = ops.fnArray.filter((f) => f === OPS.constructPath).length;
    pages.push({ text: c.items.map((it) => ('str' in it ? it.str : '')).join(' '), w: Math.round(vp.width), h: Math.round(vp.height), paths });
  }
  return pages;
}

test('insert a 2-page PDF as a printout, write on it, export it flattened at the original size', async ({ page, context, request }) => {
  test.setTimeout(60_000);
  const user = await createUser(request, 'Pat Printout');
  const { pageId } = await createPage(request, user, { notebook: 'Forms', page: 'Consent form' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);

  // Insert → PDF printout.
  const chooser = page.waitForEvent('filechooser');
  await ribbon(page).getByRole('button', { name: 'Insert PDF', exact: true }).click();
  await (await chooser).setFiles({ name: 'consent.pdf', mimeType: 'application/pdf', buffer: await formPdf() });

  const pages = page.locator('.printout-page');
  await expect(pages).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByTestId('printout-chip')).toContainText('consent.pdf');
  await expect(page.getByTestId('printout-chip')).toContainText('2 pages');
  // Shown at real size (Letter: 816 × 1056 px), stacked, loaded, and locked.
  const rects = await pages.evaluateAll((els) => els.map((e) => ({ w: (e as HTMLImageElement).width, h: (e as HTMLImageElement).height, top: parseFloat((e as HTMLElement).style.top) })));
  expect(rects[0]).toMatchObject({ w: 816, h: 1056 });
  expect(rects[1]!.top).toBeGreaterThan(rects[0]!.top + 1056);
  await expect(pages.first()).toHaveClass(/is-locked/);
  await expect.poll(() => pages.first().evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(1000);

  // A click on the locked page starts a text box there: fill in the name.
  const first = (await pages.first().boundingBox())!;
  await page.mouse.click(first.x + 200, first.y + 170);
  await expect(page.locator('.canvas-box .ProseMirror:focus')).toBeVisible();
  await page.keyboard.type('Jane Example');
  await expect(page.locator('.canvas-box', { hasText: 'Jane Example' })).toBeVisible();

  // Sign page 1 with the pen (the pen toolbar is there on a page with a printout).
  await page.getByTestId('ink-toolbar').getByRole('button', { name: 'Pen' }).click();
  const sx = first.x + 230;
  const sy = first.y + 250;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(sx + i * 12, sy + (i % 2 ? -10 : 10), { steps: 2 });
  await page.mouse.up();
  await page.getByTestId('ink-toolbar').getByRole('button', { name: 'Select and type' }).click();

  // Unlock and lock again from the chip.
  await page.getByRole('button', { name: 'Unlock printout' }).click();
  await expect(pages.first()).toHaveClass(/is-unlocked/);
  await expect(page.getByRole('button', { name: 'Remove printout' })).toBeVisible();
  await page.getByRole('button', { name: 'Lock printout' }).click();
  await expect(pages.first()).toHaveClass(/is-locked/);

  // Export as PDF: the original pages, at Letter size, with the typed name on page 1.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Page options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export as PDF…' }).click();
  const file = await (await download).path();
  expect((await download).suggestedFilename()).toBe('Consent form.pdf');
  const bytes = new Uint8Array(readFileSync(file!));
  const out = await pdfText(bytes);
  expect(out).toHaveLength(2);
  expect(out.map((p) => [p.w, p.h])).toEqual([
    [612, 792],
    [612, 792],
  ]);
  expect(out[0]!.text).toContain('Consent form, page 1');
  expect(out[0]!.text).toContain('Jane Example');
  expect(out[1]!.text).toContain('Consent form, page 2');
  expect(out[1]!.text).not.toContain('Jane Example');
  // The signature is a filled path on page 1 only (the form itself has no paths).
  expect(out[0]!.paths).toBeGreaterThan(0);
  expect(out[1]!.paths).toBe(0);

  // Everything is still there after a reload.
  await page.reload();
  await expect(page.locator('.printout-page')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator('.canvas-box', { hasText: 'Jane Example' })).toBeVisible();
});
