// PDF printouts on a phone (docs/design/pdf-printout.md): the page menu's Import PDF… makes a titled
// page holding only the printout (no blank text box), and Print puts out exactly its pages.
import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createPage, createUser, signInContext } from './helpers.ts';

async function twoPagePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [w, h] of [
    [612, 792],
    [595, 842],
  ] as const) {
    const p = doc.addPage([w, h]);
    p.drawText('Permission slip', { x: 60, y: h - 80, size: 20, font });
  }
  return Buffer.from(await doc.save());
}

test('mobile: Import PDF… makes a titled page with only the printout, and Print outputs its pages', async ({ page, context, request }) => {
  test.setTimeout(60_000);
  const user = await createUser(request, 'Mo Mobile');
  const { pageId } = await createPage(request, user, { notebook: 'School', page: 'Existing' });
  await signInContext(context, user);
  await page.addInitScript(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => void (window as unknown as { __printed: number }).__printed++;
  });
  await page.goto(`/w/${user.wsId}/p/${pageId}`);
  await expect(page.locator('.sync-live')).toBeAttached({ timeout: 15_000 });

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('main').getByRole('button', { name: 'Page options' }).tap();
  await page.getByRole('menuitem', { name: 'Import PDF…' }).tap();
  await (await chooser).setFiles({ name: 'Permission slip.pdf', mimeType: 'application/pdf', buffer: await twoPagePdf() });

  await expect(page).not.toHaveURL(new RegExp(pageId));
  await expect(page.locator('textarea.page-title')).toHaveValue('Permission slip');
  await expect(page.locator('.printout-page')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator('.canvas-box')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/printout-mobile-import.png' });

  await page.getByRole('main').getByRole('button', { name: 'Page options' }).tap();
  await page.getByRole('menuitem', { name: /^Print( Ctrl|$)/ }).tap();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
  const sheets = page.locator('#print-root .print-sheet');
  await expect(sheets).toHaveCount(2);
  await expect(page.locator('#print-root .print-page')).toHaveCount(0);
  expect(await sheets.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.size))).toEqual(['612x792', '595x842']);

  // Settings → Printing is there on a phone too.
  await page.goto(`/w/${user.wsId}/settings?scope=personal&s=printing`);
  await expect(page.getByTestId('print-titles').getByLabel(/Print page titles/)).toBeChecked();
});
