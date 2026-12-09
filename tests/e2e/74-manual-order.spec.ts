// Manual order and the workspaces link:
//   - the Tasks page: a row dragged by its grip stays where it was dropped (the view's sort becomes Manual), also after
//     a reload; Alt+↓ and the grip's Move up work too;
//   - "Manage workspaces…" at the bottom of the notebook dropdown opens Settings → Workspaces.
import { expect, test, type Page } from '@playwright/test';
import {
  api,
  createTask,
  createUser,
  listTasks,
  openNotebookPicker,
  ribbon,
  signInContext,
  taskRow,
  tasksUrl,
} from './helpers.ts';

const rowTitles = (page: Page) => page.locator('.task-row .task-title').allInnerTexts();

test('Tasks page: drag a row by its grip; the order (Manual) sticks after a reload', async ({ page, context, request }) => {
  const user = await createUser(request, 'Ollie Order');
  for (const t of await listTasks(request, user)) await api(request, 'DELETE', `/tasks/${t.id}`, user.token);
  for (const t of ['Apple', 'Banana', 'Cherry', 'Damson']) await createTask(request, user, user.wsId, { title: t });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  await ribbon(page).getByRole('button', { name: 'Sort' }).click();
  await page.getByRole('menuitem', { name: 'Name' }).click();
  await expect.poll(() => rowTitles(page)).toEqual(['Apple', 'Banana', 'Cherry', 'Damson']);

  // Drag Damson's grip to the top half of Apple's row.
  const grip = taskRow(page, 'Damson').locator('.task-reorder-grip');
  await taskRow(page, 'Damson').hover();
  const g = (await grip.boundingBox())!;
  const a = (await taskRow(page, 'Apple').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y - 20, { steps: 4 });
  await page.mouse.move(g.x + g.width / 2, a.y + 4, { steps: 6 });
  await expect(page.locator('.list-reorder-indicator')).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Apple', 'Banana', 'Cherry']);

  // Alt+↓ on a focused row moves it one place; the grip's menu has Move up.
  await taskRow(page, 'Apple').locator('.task-title-btn').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Banana', 'Apple', 'Cherry']);
  await taskRow(page, 'Cherry').hover();
  await taskRow(page, 'Cherry').locator('.task-reorder-grip').click();
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Banana', 'Cherry', 'Apple']);

  // All tasks opens sorted Manual from now on, in that order.
  await page.reload();
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Banana', 'Cherry', 'Apple']);

  // Selecting rows: once one is picked, a click anywhere on another row (its title, its tick) toggles it, with the
  // pointer over the row and no text selected; Shift-click adds a range.
  await taskRow(page, 'Damson').hover();
  await taskRow(page, 'Damson').locator('.task-select').click();
  await taskRow(page, 'Banana').locator('.task-title').click();
  await expect(taskRow(page, 'Banana')).toHaveClass(/ is-selected/);
  expect(await taskRow(page, 'Cherry').locator('.task-title').evaluate((el) => [getComputedStyle(el).cursor, getComputedStyle(el).userSelect])).toEqual(['pointer', 'none']);
  await taskRow(page, 'Apple').locator('.task-check').first().click({ modifiers: ['Shift'] });
  await expect(taskRow(page, 'Cherry')).toHaveClass(/ is-selected/);
  await expect(taskRow(page, 'Apple')).toHaveClass(/ is-selected/);
  await expect(taskRow(page, 'Apple')).not.toHaveClass(/ is-done/);
  expect(await page.evaluate(() => String(window.getSelection() ?? '').trim())).toBe('');
  await expect(page.getByRole('toolbar', { name: 'Bulk actions' })).toContainText('4 selected');
});

test('Manage workspaces… at the bottom of the notebook dropdown opens Settings → Workspaces', async ({ page, context, request }) => {
  const user = await createUser(request, 'Wanda Spaces');
  await signInContext(context, user);
  await page.goto(`/w/${user.wsId}`);
  const menu = await openNotebookPicker(page);
  const item = menu.getByRole('menuitem', { name: 'Manage workspaces…' });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page).toHaveURL(/\/settings\?scope=workspaces/);
  await expect(page.getByRole('heading', { name: 'Workspaces' }).first()).toBeVisible();
});
