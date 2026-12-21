// The page "⋯" menu must fit a short screen (phone in landscape) and scroll inside itself, not run off the bottom.
import { test, expect } from '@playwright/test';
import { createPage, createUser, openPage, signInContext } from './helpers.ts';

test.describe('page menu on a short viewport', () => {
  test.use({ viewport: { width: 667, height: 300 }, hasTouch: true });

  test('fits on screen and scrolls to its last item', async ({ page, context, request }) => {
    const user = await createUser(request, 'Short Menu');
    const { pageId } = await createPage(request, user, { page: 'Menu page' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await page.getByRole('main').getByRole('button', { name: 'Page options', exact: true }).click();
    const menu = page.locator('.popover.menu-scroll');
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(300);
    // It overflows its own height, so it can scroll; scrolling reaches the end and stays there.
    const m = await menu.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
    expect(m.sh).toBeGreaterThan(m.ch);
    await menu.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(300);
    expect(await menu.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const last = menu.getByRole('menuitem').last();
    const lb = (await last.boundingBox())!;
    expect(lb.y + lb.height).toBeLessThanOrEqual(300);
  });
});
