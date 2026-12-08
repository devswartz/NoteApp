// Request access on a phone: ask from a page link, and decide on the request screen (tap targets, nothing sideways).
import { expect, test } from '@playwright/test';
import { api, createPage, createTeam, createUser, pageUrl, signInContext } from './helpers.ts';

test('phone: ask from a page you cannot open; the owner approves on the phone', async ({ browser, request }) => {
  const owner = await createUser(request, 'Pip Owner');
  const max = await createUser(request, 'Max Member');
  const ws = await createTeam(request, owner, [{ user: max, role: 'member' }], 'Crew');
  const nb = await createPage(request, owner, { wsId: ws, notebook: 'Rota', page: 'Week 1', visibility: 'private' });
  const device = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

  const maxCtx = await browser.newContext(device);
  await signInContext(maxCtx, max);
  const mp = await maxCtx.newPage();
  await mp.goto(pageUrl(ws, nb.pageId));
  await mp.getByRole('button', { name: 'Request access' }).click();
  await mp.getByRole('dialog', { name: 'Request access' }).getByRole('button', { name: 'Send request' }).click();
  await expect(mp.getByTestId('request-pending')).toBeVisible();
  expect(await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  const { incoming } = await api<{ incoming: { id: string }[] }>(request, 'GET', '/access-requests', owner.token);
  const ownerCtx = await browser.newContext(device);
  await signInContext(ownerCtx, owner);
  const op = await ownerCtx.newPage();
  await op.goto(`/w/${ws}/requests/${incoming[0]!.id}`);
  const card = op.getByTestId('access-request');
  await expect(card).toContainText('Max Member');
  const approve = card.getByRole('button', { name: 'Approve' });
  expect((await approve.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await op.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await approve.click();
  await expect(card).toHaveAttribute('data-status', 'approved');

  // Max's pending note turns into the notebook: the page opens.
  await expect(mp.locator('.toast', { hasText: 'approved your request' })).toBeVisible();
  await mp.goto(pageUrl(ws, nb.pageId));
  await expect(mp.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
  await maxCtx.close();
  await ownerCtx.close();
});
