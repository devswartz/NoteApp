// Workspaces in your own order on a phone: the grips are always shown (no hover), a touch drag in Settings →
// Workspaces reorders them, and the Notes screen and the drawer's notebook dropdown follow.
import { expect, test, type Page } from '@playwright/test';
import { createPage, createTeam, createUser, openNotebookPicker, openPage, signInContext } from './helpers.ts';

const rowIds = (page: Page) => page.locator('.wsx-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-ws-id')));

/** A one-finger drag through CDP (real touch events, so pointerType is 'touch'). */
async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page);
  const at = (x: number, y: number) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from.x, from.y) });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from.x, from.y + ((to.y - from.y) * i) / 8) });
  }
  await expect(page.locator('.list-reorder-indicator')).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('phone: touch-drag a workspace in Settings → Workspaces; Notes and the dropdown follow', async ({ page, context, request }) => {
  const user = await createUser(request, 'Tia Touch');
  const p = await createPage(request, user, { notebook: 'Pocket', page: 'P1' });
  const a = await createTeam(request, user, [], 'Allotment');
  await createPage(request, user, { wsId: a, notebook: 'Seeds', page: 'S1' });
  await signInContext(context, user);
  await openPage(page, user.wsId, p.pageId);

  await page.goto(`/w/${user.wsId}/settings?scope=workspaces`);
  await expect.poll(() => rowIds(page)).toEqual([user.wsId, a]);
  const grip = page.locator(`.wsx-row[data-ws-id="${a}"]`).getByRole('button', { name: 'Move Allotment' });
  // No hover on a phone: the grip shows anyway, and the list doesn't scroll sideways.
  await expect(grip).toBeVisible();
  expect(Number(await grip.evaluate((e) => getComputedStyle(e).opacity))).toBeGreaterThan(0.3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  const g = (await grip.boundingBox())!;
  const top = (await page.locator(`.wsx-row[data-ws-id="${user.wsId}"]`).boundingBox())!;
  await touchDrag(page, { x: g.x + g.width / 2, y: g.y + g.height / 2 }, { x: g.x + g.width / 2, y: top.y + 6 });
  await expect.poll(() => rowIds(page)).toEqual([a, user.wsId]);
  await expect(page).toHaveURL(/scope=workspaces$/); // the drag didn't open the row

  // The Notes screen and the drawer's dropdown list Allotment first.
  await page.goto(`/w/${user.wsId}/notes`);
  await expect
    .poll(() => page.locator('.drill-ws-group').evaluateAll((els) => els.map((e) => e.getAttribute('data-ws-id'))))
    .toEqual([a, user.wsId]);
  await openNotebookPicker(page);
  await expect
    .poll(() => page.locator('.nb-menu .nb-ws-group').evaluateAll((els) => els.map((e) => e.getAttribute('data-ws-id'))))
    .toEqual([a, user.wsId]);
});
