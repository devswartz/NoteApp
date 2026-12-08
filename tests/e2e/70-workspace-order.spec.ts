// Workspaces in your own order: drag a workspace by its grip in the notebook dropdown or in Settings → Workspaces
// (docs/design/drag-drop-rules.md: the pointer's height picks the gap, one accent line shows it). The order is the
// same in both places and is kept for the user (src/store/workspaceOrder.ts).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createPage, createTeam, createUser, openNotebookPicker, openPage, signInContext } from './helpers.ts';

/** Drag `grip` to just above (or below) `target` with the mouse, in steps, checking the indicator on the way. */
async function dragTo(page: Page, grip: Locator, target: Locator, where: 'above' | 'below') {
  const g = (await grip.boundingBox())!;
  const t = (await target.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  const y = where === 'above' ? t.y + 4 : t.y + t.height - 4;
  await page.mouse.move(g.x + g.width / 2, (g.y + y) / 2, { steps: 4 });
  await page.mouse.move(g.x + g.width / 2, y, { steps: 4 });
  await expect(page.locator('.list-reorder-indicator')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.list-reorder-indicator')).toHaveCount(0);
}

const groupIds = (page: Page) => page.locator('.nb-menu .nb-ws-group').evaluateAll((els) => els.map((e) => e.getAttribute('data-ws-id')));
const rowIds = (page: Page) => page.locator('.wsx-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-ws-id')));

test('drag workspaces into your own order in the notebook dropdown and in Settings → Workspaces', async ({ page, context, request }) => {
  const user = await createUser(request, 'Ollie Order');
  const p = await createPage(request, user, { notebook: 'Home', page: 'Hello' });
  const a = await createTeam(request, user, [], 'Alpha Works');
  const b = await createTeam(request, user, [], 'Beta Club');
  await createPage(request, user, { wsId: a, notebook: 'Alpha notes', page: 'A1' });
  await createPage(request, user, { wsId: b, notebook: 'Beta notes', page: 'B1' });
  await signInContext(context, user);
  await openPage(page, user.wsId, p.pageId);

  const menu = await openNotebookPicker(page);
  await expect(menu.locator('.nb-ws-group')).toHaveCount(3);
  await expect.poll(() => groupIds(page)).toEqual([user.wsId, a, b]);

  // Beta Club's grip, dragged above the first group: Beta first. The menu stays open.
  const beta = menu.locator(`.nb-ws-group[data-ws-id="${b}"]`);
  await beta.hover();
  await dragTo(page, beta.getByRole('button', { name: 'Move Beta Club' }), menu.locator(`.nb-ws-group[data-ws-id="${user.wsId}"]`), 'above');
  await expect.poll(() => groupIds(page)).toEqual([b, user.wsId, a]);
  // Dropping in place changes nothing (and shows no line).
  const ag = (await menu.getByRole('button', { name: 'Move Alpha Works' }).boundingBox())!;
  await page.mouse.move(ag.x + ag.width / 2, ag.y + ag.height / 2);
  await page.mouse.down();
  await page.mouse.move(ag.x + ag.width / 2, ag.y + ag.height / 2 + 10, { steps: 4 });
  await expect(page.locator('.list-reorder-indicator')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => groupIds(page)).toEqual([b, user.wsId, a]);
  // Clicking the grip doesn't fold the group.
  await expect(beta.getByRole('menuitem', { name: /Beta notes/ })).toBeVisible();

  // Kept after a reload, and Settings → Workspaces lists them in the same order.
  await page.reload();
  await openNotebookPicker(page);
  await expect.poll(() => groupIds(page)).toEqual([b, user.wsId, a]);
  await page.keyboard.press('Escape');
  await page.goto(`/w/${user.wsId}/settings?scope=workspaces`);
  await expect.poll(() => rowIds(page)).toEqual([b, user.wsId, a]);

  // Drag in Settings: Alpha to the top.
  const alphaRow = page.locator(`.wsx-row[data-ws-id="${a}"]`);
  await alphaRow.hover();
  await dragTo(page, alphaRow.getByRole('button', { name: 'Move Alpha Works' }), page.locator(`.wsx-row[data-ws-id="${b}"]`), 'above');
  await expect.poll(() => rowIds(page)).toEqual([a, b, user.wsId]);
  await expect(page).toHaveURL(/scope=workspaces$/); // the drag didn't open the row

  // Keyboard: Alt+↓ on a grip, and Move up in a row's menu.
  await page.locator(`.wsx-row[data-ws-id="${a}"]`).getByRole('button', { name: 'Move Alpha Works' }).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => rowIds(page)).toEqual([b, a, user.wsId]);
  await page.getByRole('button', { name: `Options for ${(await page.locator(`.wsx-row[data-ws-id="${user.wsId}"] .wsx-row-name`).textContent())!.trim()}` }).click();
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(() => rowIds(page)).toEqual([b, user.wsId, a]);

  // The dropdown follows.
  await openPage(page, user.wsId, p.pageId);
  await openNotebookPicker(page);
  await expect.poll(() => groupIds(page)).toEqual([b, user.wsId, a]);
});
