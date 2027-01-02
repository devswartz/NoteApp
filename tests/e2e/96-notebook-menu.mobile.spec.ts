// Phones: a long-press on a notebook row of the drawer's dropdown opens that notebook's menu, not the open one's.
import { expect, test } from '@playwright/test';
import { createPage, createUser, openNotebookPicker, openPage, signInContext } from './helpers.ts';

test('phone: long-press on a non-active notebook opens its menu', async ({ page, context, request }) => {
  const user = await createUser(request, 'Lena Longpress');
  const alpha = await createPage(request, user, { notebook: 'Alpha', page: 'A page' });
  await createPage(request, user, { notebook: 'Bravo', page: 'B page' });
  await signInContext(context, user);
  await openPage(page, user.wsId, alpha.pageId);

  await page.goto(`/w/${user.wsId}/notes`); // the Notes screen has the drawer button
  const menu = await openNotebookPicker(page);
  const box = (await menu.getByRole('menuitem', { name: /Bravo/ }).boundingBox())!;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await expect(page.getByRole('menuitem', { name: 'Delete notebook' })).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.getByRole('menuitem', { name: 'Delete notebook' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete “Bravo”?' })).toBeVisible();
});
